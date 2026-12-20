'use strict';
// The Rust engine owns placement and inventory. Here we index the result and
// generate single-event alternatives that can be replayed on either client.
const Planning = (() => {
  const end=44640;
  const overlap=(a,b,x,y)=>Math.max(0,Math.min(b,y)-Math.max(a,x));
  const movement=(w,r)=>!!w.baseline&&(r.a!==w.baseline[0]||r.b!==w.baseline[1]||r.lane!==w.baseline_lane||(r.worker??null)!==(w.baseline_assignment?.worker??null)||JSON.stringify(r.team)!==JSON.stringify(w.baseline_assignment?.team));
  function index(view){
    const orders=view.delivery.orders;
    const by=new Map(), groups=new Map(), runs=new Map(), machines=new Map();
    const tasks=view.state.work.map((w,i)=>{
      const r=view.schedule[i],key=w.order||'#'+w.ticket,order=orders[key];
      const task={w,r,key,order,inputs:new Set(),outputs:new Set(),changed:movement(w,r),
        waiting:w.inputs.some(k=>k.startsWith('@')),late:order?.margin<0};
      by.set(w.id,task);
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(task);
      if(w.run){
        if(!runs.has(w.run))runs.set(w.run,[]);
        runs.get(w.run).push(task);
      }
      return task;
    });
    for(const t of tasks){
      for(const k of t.w.inputs){
        const source=by.get(view.state.lots[k].producer);
        if(source){t.inputs.add(source);source.outputs.add(t);}
      }
      // One furnace run occupies one machine interval regardless of wafer count.
      if(t.r.a!=null&&(!t.w.run||view.state.runs[t.w.run].slots[0].work===t.w.id)){
        if(!machines.has(t.r.lane))machines.set(t.r.lane,[]);
        machines.get(t.r.lane).push(t);
      }
    }
    return {tasks,by,groups,runs,machines};
  }
  function chain(start,runs){
    const reached=new Set();
    function walk(root,direction){
      const seen=new Set();
      const visit=t=>{
        if(!t||seen.has(t))return;
        seen.add(t);reached.add(t);
        if(t.w.run)runs.get(t.w.run).forEach(visit);
        t[direction].forEach(visit);
      };
      visit(root);
    }
    walk(start,'inputs');walk(start,'outputs');
    return reached;
  }
  // Half-open intervals. Leave closed time out of the denominator, but show
  // real work during a stop as a conflict rather than painting it idle.
  function utilization(model,closed,lane,from,to){
    return usage(model.machines.get(lane)||[],closed[lane]||[],from,to);
  }
  function usage(jobs,outages,from,to){
    let used=0,setup=0,conflict=false;
    let available=to-from;
    for(const [a,b] of outages)available-=overlap(a,b,from,to);
    for(const {r} of jobs){
      const busy=overlap(r.a,r.b,from,to);
      if(!busy)continue;
      used+=busy;
      setup+=overlap(r.a,Math.min(r.a+r.setup,r.b),from,to);
      conflict ||= outages.some(([a,b])=>overlap(a,b,Math.max(from,r.a),Math.min(to,r.b))>0);
    }
    const pct=available>0?Math.round(used*100/available):null;
    return {used,available,pct,setup,conflict:conflict||used>available};
  }
  function score(v,base){
    const orders=Object.values(v.delivery.orders);
    const late=orders.filter(o=>o.margin<0);
    const blocked=v.schedule.filter(r=>r.a==null).length;
    let changed=0,setup=0;
    for(const [i,r] of v.schedule.entries()){
      const w=v.state.work[i];
      if(r.status==='pending'&&(!w.run||v.state.runs[w.run].slots[0].work===w.id))setup+=r.setup;
      const b=base?.schedule[i];
      if(b&&(JSON.stringify(b.team)!==JSON.stringify(r.team)||['a','b','lane','setup','worker','tool'].some(k=>b[k]!==r[k])))changed++;
    }
    return {unknown:orders.filter(o=>o.eta==null).length,blocked,late:late.length,
      minutes:late.reduce((n,o)=>n-o.margin,0),changed,setup};
  }
  function compare(a,b){
    for(const k of ['unknown','blocked','late','minutes','changed','setup']){
      if(a[k]!==b[k])return a[k]-b[k];
    }
    return 0;
  }
  function differences(base,next){
    const orders=Object.values(next.delivery.orders).map(o=>[base.delivery.orders[o.id],o]);
    const changed=orders.filter(([b,o])=>b&&b.eta!==o.eta);
    const worse=changed.filter(([b,o])=>b.eta!=null&&(o.eta==null||(o.margin<0&&o.margin<b.margin)));
    const lost=next.schedule.filter((r,i)=>r.a==null&&base.schedule[i].a!=null);
    return {changed,worse,lost};
  }
  function condition(v,edits){
    const rules=structuredClone(v.state.rules||{overrides:[]});
    for(const edit of edits){
      const old=rules.overrides.find(o=>o.id===edit.id);
      if(old)Object.assign(old,edit);
      else rules.overrides.push({...edit});
    }
    return {type:'rules',rules};
  }
  function candidates(v,active,capacity){
    const model=index(v),state=v.state;
    const targets=[...model.groups.values()].filter(ts=>ts[0].late||ts[0].order.eta==null);
    if(active&&model.groups.has(active)){
      const ts=model.groups.get(active);
      if(!targets.includes(ts))targets.push(ts);
    }
    targets.sort((a,b)=>Number(b[0].key===active)-Number(a[0].key===active)||
      (a[0].order.margin??-Infinity)-(b[0].order.margin??-Infinity));
    const stock=[],priority=[],alternate=[],seen=new Set();
    for(const tasks of targets){
      const movable=tasks.filter(t=>!t.r.locked&&t.w.start==null&&!t.w.run&&v.route_lanes[t.w.id]);
      const key=tasks[0].key;
      for(const {w,r} of movable){
        for(const k of w.inputs.filter(x=>x.startsWith('@'))){
          const token=(w.order||w.id)+'|'+k;
          if(seen.has(token))continue;
          seen.add(token);
          const mat=state.lots[k].material;
          let need=0;
          for(const t of tasks){
            if(!w.order&&w!==t.w)continue;
            t.w.inputs.forEach((id,j)=>{if(id===k)need+=t.w.spec.inputs[j].qty;});
          }
          const choices=Object.values(state.lots).filter(l=>l.counts&&l.material.item===mat.item&&
            l.material.unit===mat.unit&&capacity(l)>=need).sort((a,b)=>capacity(a)-capacity(b));
          for(const l of choices.slice(0,2)){
            stock.push({title:key+'　材料を振替',detail:k+' → '+l.id+'　'+need+' '+mat.unit,
              cmd:{type:'mrp_rebind',job:w.id,supply:k.slice(1),lot:l.id}});
          }
        }
        const explicit=state.rules?.overrides.find(o=>o.id===w.id)?.lane;
        for(const lane of v.route_lanes[w.id]){
          if(lane===r.lane||explicit!=null)continue;
          alternate.push({title:key+'　代替設備',detail:w.id+' → '+v.lanes[lane],
            cmd:condition(v,[{id:w.id,lane}])});
        }
      }
      const edits=movable.filter(t=>!state.rules?.overrides.some(o=>o.id===t.w.id&&o.urgent))
        .map(t=>({id:t.w.id,urgent:true}));
      if(edits.length)priority.push({title:key+'　特急扱い',detail:edits.length+' 作業とその前工程を優先',cmd:condition(v,edits)});
    }
    // Bound replay work on large plans and give each intervention a turn.
    return [...stock.slice(0,4),...priority.slice(0,4),...alternate.slice(0,4)];
  }
  // Stack parallel operations of the same order without obscuring any bar.
  function pack(items){
    const tracks=[];
    for(const t of [...items].sort((x,y)=>x.r.a-y.r.a||x.r.b-y.r.b)){
      let track=tracks.find(a=>a.at(-1).r.b<=t.r.a);
      if(!track){track=[];tracks.push(track);}
      track.push(t);
    }
    return tracks.length?tracks:[[]];
  }
  // A scoped row owns the complete requirement, including deliberately empty values.
  const exact=(rules,code,rev=0)=>rules?.processes?.find(p=>p.code===code&&(p.revision??0)===rev);
  const requirement=(rules,code,rev)=>exact(rules,code,rev)||exact(rules,code);
  function editRequirement(rules,code,rev){
    const row=exact(rules,code,rev);
    if(row)return row;
    const next=structuredClone(exact(rules,code)??{code,alternatives:[]});
    if(rev)next.revision=rev;
    rules.processes.push(next);
    return next;
  }
  return {exact,requirement,editRequirement,end,overlap,index,chain,utilization,usage,score,compare,condition,candidates,differences,pack};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=Planning;
