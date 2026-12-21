'use strict';
// Pure projections of the Rust result. IDs in a view are never allocation
// instructions until all edited rows pass validation and a full replay.
const Gantt=(()=>{
  const engine=typeof module!=='undefined'&&module.exports?require('./planning.js'):Planning;
  function leadRequirements(v,t){
    const p=t.w.frozen_condition??engine.requirement(v.state.rules,t.w.spec.code,t.w.revision);
    const c=p?.crew;
    if(!c)return p?.skill?[{key:p.skill,minimum:0}]:[];
    // The priority editor passes only the work. The Gantt also passes its row.
    // A blocked row has no computed changeover. Match the kernel's possible
    // leads until the sequence determines whether setup actually takes time.
    const row=t.r??v.schedule?.find(r=>r.id===t.w.id);
    const unknown=row?.status==='blocked'||row?.setup==null;
    const leads=[];
    for(let k=0;k<c.counts.length;k++){
      if(!c.counts[k])continue;
      if(k===0&&!c.load&&!unknown&&!row.setup)continue;
      leads.push({key:c.skills[k]||p.skill,minimum:c.min_efficiency?.[k]??0});
      if(k!==0||c.load||!unknown)break;
    }
    return leads;
  }
  const skill=(v,t)=>[...new Set(leadRequirements(v,t).map(p=>p.key))].join('・')||null;
  const actors=r=>r?.team?[...new Set(r.team.duties.map(d=>d.worker))]:r?.worker?[r.worker]:[];
  const label=r=>actors(r).join('・');
  const phase=d=>d.shared?'監視':['段取り','加工','取出し','全体'][d.phase];
  function pieces(r){
    return r?.team?.duties||(!r?.worker?[]:[{worker:r.worker,a:r.a,b:r.b,phase:3}]);
  }
  function union(tasks){
    const spans=[];
    for(const t of [...tasks].sort((x,y)=>x.r.a-y.r.a||y.r.b-x.r.b)){
      const prev=spans.at(-1);
      if(prev&&prev.r.b>t.r.a)prev.r.b=Math.max(prev.r.b,t.r.b);
      else spans.push({...t,r:{...t.r}});
    }
    return spans;
  }
  function qualified(v,t){
    const leads=leadRequirements(v,t),rules=v.state.rules;
    if(!leads.length)return [];
    return rules.workers.filter(w=>
      (!rules.labor||rules.labor.support||!w.profile?.support)&&
      leads.some(({key,minimum})=>w.skills.includes(key)&&(w.profile?.efficiency?.[key]??100)>=minimum)
    ).map(w=>w.id);
  }
  const movable=(v,t)=>!!(t&&t.r.status==='pending'&&!t.r.locked&&!t.w.run&&v.route_lanes[t.w.id]);
  function people(v,model,visible){
    const rows=new Map(),notAssigned={record:[],automatic:[],blocked:[]};
    function row(id){
      if(!rows.has(id))rows.set(id,{person:id,name:id,bars:[],base:[],all:[],skills:[],
        closed:Object.hasOwn(v.worker_closed,id)?v.worker_closed[id]:[],registered:false});
      return rows.get(id);
    }
    for(const w of v.state.rules?.workers||[]){
      Object.assign(row(w.id),{skills:w.skills,registered:true,hasShift:!!(w.shifts?.length||v.state.rules?.labor&&w.profile?.roster.length),helper:!!w.profile?.support,extra:v.state.rules?.labor?.overtime?w.profile?.extra||[]:[]});
    }
    const baselines=new Set();
    for(const t of model.tasks){
      const {r,w}=t;
      const group=model.runs.get(w.run)||[t];
      const shown=group.some(m=>visible.has(m));
      if(w.baseline&&shown&&(!w.baseline_run||!baselines.has(w.baseline_run))){
        for(const d of pieces({...w.baseline_assignment,a:w.baseline[0],b:w.baseline[1]})){
          row(d.worker).base.push({...t,w:{...w,baseline:[d.a,d.b]}});
        }
        if(w.baseline_run)baselines.add(w.baseline_run);
      }
      if(r.a==null){
        if(visible.has(t))notAssigned.blocked.push(t);
        continue;
      }
      const duties=pieces(r);
      if(!duties.length){
        if(visible.has(t))notAssigned[w.start!=null&&!r.team?'record':'automatic'].push(t);
        continue;
      }
      if(w.run&&v.state.runs[w.run].slots[0].work!==w.id)continue;
      for(const d of duties){
        const worker=row(d.worker);
        const task=r.team?{...t,source:t,duty:d,r:{...r,worker:d.worker,a:d.a,b:d.b,setup:d.phase===3?r.setup:0}}:t;
        worker.all.push(task);
        if(shown)worker.bars.push(task);
      }
    }
    for(const v of rows.values())v.paid=union(v.all);
    return {rows:[...rows.values()],notAssigned};
  }
  function utilization(row,from,to){
    return engine.usage(row.paid||row.all,row.closed,from,to);
  }
  // Actual time in the past is never an opening, even if the record is empty.
  function openings(row,from,to,clock){
    if(!row.hasShift)return [];
    const busy=row.closed.concat(row.all.map(({r})=>[r.a,r.b])).sort((a,b)=>a[0]-b[0]);
    const slots=[];
    let cursor=Math.max(from,clock);
    for(const [a,b] of busy){
      if(cursor>=to||a>=to)break;
      if(a>cursor)slots.push([cursor,a]);
      cursor=Math.max(cursor,b);
    }
    if(cursor<to)slots.push([cursor,to]);
    return slots;
  }
  // Waiting time is per immediate link. It excludes the successor's setup.
  // Parallel branches can overlap, therefore durations must not be summed.
  function waits(tasks){
    const links=[];
    for(const t of tasks)for(const pred of t.inputs){
      const minutes=t.r.a==null||pred.r.b==null?null:t.r.a-pred.r.b;
      links.push({pred,t,minutes});
    }
    return links.sort((a,b)=>(b.minutes??-1)-(a.minutes??-1));
  }
  function batch(v,model,ids,delta,resource={}){
    if(!ids.length||new Set(ids).size!==ids.length)throw Error('移動する作業を選択してください。');
    if(!Number.isSafeInteger(delta)||Math.abs(delta)>44640)throw Error('移動量は31日以内の整数分で入力してください。');
    if(!delta&&resource.lane==null&&!resource.worker)throw Error('移動量または変更先を指定してください。');
    return ids.map(id=>{
      const t=model.by.get(id);
      if(!movable(v,t))throw Error(id+' は移動できません。選択を確認してください。');
      const edit={id};
      if(delta){
        const earliest=t.r.a+delta;
        if(earliest<v.state.clock||earliest>=44640)throw Error(id+' が実績時点より前、または31日の計画期間外になります。');
        edit.earliest=earliest;
      }
      if(resource.lane!=null){
        if(!v.route_lanes[id].includes(resource.lane))throw Error(id+' はこの工程で使用できない設備です。計画は変更していません。');
        edit.lane=resource.lane;
      }
      if(resource.worker){
        if(!qualified(v,t).includes(resource.worker))throw Error(id+' に必要な資格を持つ担当者を指定してください。');
        edit.worker=resource.worker;
      }
      return edit;
    });
  }
  return {skill,actors,label,phase,pieces,qualified,movable,people,utilization,openings,waits,batch};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=Gantt;
