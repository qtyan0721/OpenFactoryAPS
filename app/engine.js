/* Independent scheduling example. Times are integer minutes from 08:00. */
const Planner = (() => {
  'use strict';
  const time = m => String(8 + Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
  const names = {base:'基準案',hand:'手動案',ga:'遺伝的アルゴリズム',sa:'焼きなまし法',mix:'GA → SA',exact:'全列挙'};
  function model(mode='factory'){
    const jobs=[], lanes=[];
    const add=(id,label,group,due,rel,ops,pred=[])=>{
      jobs.push({id,label,group,due,rel,pred,ops:ops.map(([name,min,...resources],i)=>({name,min,resources,key:id+'.'+i}))});
    };
    if(mode==='tiny'){
      lanes.push(['加工機 01','加工']);
      for(const [id,g,m,d] of [['A','X',20,25],['B','Y',15,85],['C','X',25,90],['D','Y',20,120],['E','X',15,155]])
        add(id,'品目群 '+g,g,d,0,[['加工',m,0]]);
    }else{
      lanes.push(['集合機 01','線材'],['分割機 01','線材'],['成長炉 01','半導体'],['測定機 01','半導体'],['分離機 01','半導体'],['組立台 01','組立'],['組立台 02','組立'],['検査機 01','検査']);
      add('E11','エピウェハ 甲','E',265,0,[['エピ成長',150,2],['面内測定',45,3],['個片化',55,4]]);
      add('W21','3芯束線','W',235,0,[['集合',90,0],['分割',40,1]]);
      add('W22','4芯束線','W',160,15,[['集合',60,0],['分割',55,1]]);
      add('E12','エピウェハ 乙','E',415,0,[['エピ成長',120,2],['面内測定',50,3],['個片化',70,4]]);
      add('A31','端子ユニット','A',210,0,[['組立',100,5,6],['最終検査',60,7]]);
      add('A32','制御ユニット','C',180,25,[['組立',75,5,6],['最終検査',35,7]]);
      add('A33','端子ユニット','A',325,0,[['組立',105,5,6],['最終検査',50,7]]);
      add('M08','複合モジュール','M',445,0,[['複合組立',95,5,6],['最終検査',40,7]],['E11','W21']);
    }
    const by=Object.fromEntries(jobs.map(j=>[j.id,j]));
    const choice=Object.fromEntries(jobs.map(j=>[j.id,j.ops[0].resources[0]]));
    if(mode==='factory')choice.A33=6;
    const start={order:jobs.map(j=>j.id),choice,delays:{}};
    const setup=mode==='tiny'?{initial:'X',defaults:[10],changes:[{m:0,from:'X',to:'Y',minutes:20}]}:
      {initial:null,defaults:[15,15,15,15,15,15,15,10],changes:[]};
    return {mode,jobs,by,lanes,start,fixed:jobs[0].id,setup};
  }
  const copy=x=>({order:[...x.order],choice:{...x.choice},delays:{...x.delays}});
  function setup(data,from,to,m){
    if(from===to || !from)return 0;
    const pair=data.setup.changes.find(c=>c.m===m&&c.from===from&&c.to===to);
    return pair?.minutes??data.setup.defaults[m];
  }
  function calendar(data){
    const lanes=data.lanes.map(()=>[]);
    for(const {m,start,end} of data.stops||[]){
      if(!Number.isInteger(m)||!lanes[m]||!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<=start||end>525600)
        throw Error('設備の停止時間が不正です。');
      lanes[m].push({start,end});
    }
    return lanes.map(lane=>{
      const out=[];
      for(const z of lane.sort((u,v)=>u.start-v.start)){
        const prev=out.at(-1);
        if(prev&&z.start<=prev.end) prev.end=Math.max(prev.end,z.end);
        else out.push(z);
      }
      return out;
    });
  }
  function decode(data,x,base=null){
    const stops=calendar(data);
    if(x.order.length!==data.jobs.length||x.order[0]!==data.fixed||new Set(x.order).size!==x.order.length||x.order.some(i=>!data.by[i]))throw Error('製番の重複、欠落または固定違反');
    const free=data.lanes.map(()=>0), prev=data.lanes.map(()=>data.setup.initial);
    const rows=[],done={},sequence=x.order.slice(),sum=data.lanes.map(()=>0);
    let late=0,minutes=0,change=0,makespan=0,prep=0;
    while(sequence.length){
      const i=sequence.findIndex(id=>data.by[id].pred.every(p=>done[p]!==undefined));
      if(i<0)throw Error('工程に循環または未登録の前提条件');
      const id=sequence.splice(i,1)[0],j=data.by[id];
      let ready=Math.max(j.rel,...j.pred.map(p=>done[p].end));
      for(const [k,op] of j.ops.entries()){
        const m=k===0?x.choice[id]:op.resources[0];
        if(!op.resources.includes(m))throw Error('不適合設備');
        const wait=x.delays[op.key]??0;
        if(!Number.isInteger(wait)||wait<0||wait>660)throw Error('開始下限が範囲外');
        const possible=Math.max(free[m],ready,wait),s=setup(data,prev[m],j.group,m);
        let a=possible;
        for(const z of stops[m]){
          if(a+s+op.min<=z.start)break;
          if(a<z.end)a=z.end;
        }
        const b=a+s+op.min;
        if(id===data.fixed&&k===0&&a!==0)throw Error('先頭工程は固定');
        const old=base?.ops[op.key],moved=!!old&&(old.m!==m||old.a!==a||old.b!==b);
        rows.push({key:op.key,k,m,id,a,b,s,op,ready,stopped:a>possible,free:free[m],wait,moved,fixed:id===data.fixed&&k===0});
        ready=b;free[m]=b;prev[m]=j.group;prep+=s;sum[m]+=s+op.min;change+=Number(moved);
      }
      const delay=Math.max(0,ready-j.due);
      done[id]={end:ready,delay};late+=Number(delay>0);minutes+=delay;makespan=Math.max(makespan,ready);
    }
    const score=[late,minutes,prep,change,makespan];
    return {x:copy(x),score,done,rows,ops:Object.fromEntries(rows.map(r=>[r.key,r])),sum};
  }
  function cmp(a,b){for(let i=0;i<a.score.length;i++){const d=a.score[i]-b.score[i];if(d)return d;}return 0;}
  function generator(seed){let a=seed>>>0;return ()=>{a=(Math.imul(1664525,a)+1013904223)>>>0;return a/4294967296;};}
  function optimize(data,start,base,mode,seed=42,budget=1200,protect=false){
    if(!Number.isInteger(budget)||budget<72||budget>50000)throw Error('評価回数を確認');
    const random=generator(seed), index=n=>Math.floor(random()*n);
    let best=start,count=0,winning=0;
    const evaluate=x=>{count++;const y=decode(data,x,base);if((!protect||y.score[1]<=start.score[1])&&cmp(y,best)<0){best=y;winning=count;}return y;};
    const N=start.x.order.length;
    const alt=data.jobs.filter(j=>j.ops[0].resources.length>1);
    function mutate(x){
      const y=copy(x);
      if(alt.length&&random()<0.33){
        const j=alt[index(alt.length)],ms=j.ops[0].resources.filter(m=>m!==y.choice[j.id]);
        y.choice[j.id]=ms[index(ms.length)];
      }else{
        const i=1+index(N-1),j=1+(i-1+1+index(N-2))%(N-1);
        if(random()<.5)[y.order[i],y.order[j]]=[y.order[j],y.order[i]];
        else y.order.splice(j,0,...y.order.splice(i,1));
      }
      return y;
    }
    function cross(a,b){
      const k=1+index(N-1), y=copy(a);
      const front=a.order.slice(0,k);
      y.order=front.concat(b.order.filter(id=>!front.includes(id)));
      for(const job of alt)if(random()<.5)y.choice[job.id]=b.choice[job.id];
      return y;
    }
    function ga(until){
      let pool=[start];
      while(pool.length<24){
        let x=start.x;
        for(let k=0;k<N;k++)x=mutate(x);
        pool.push(evaluate(x));
      }
      while(count<until){
        pool.sort(cmp);const next=pool.slice(0,2);
        const select=()=>pool[Math.min(index(pool.length),index(pool.length))].x;
        while(next.length<24 && count<until){
          let child=cross(select(),select());
          if(random()<.63)child=mutate(child);
          next.push(evaluate(child));
        }
        pool=next;
      }
    }
    function sa(until){
      const from=count;let current=best;
      while(count<until){
        const T=1.8*Math.pow(.003,(count-from)/Math.max(1,until-from-1));
        const next=evaluate(mutate(current.x));
        const i=next.score.findIndex((v,j)=>v!==current.score[j]);
        if(i<0||cmp(next,current)<0||random()<Math.exp(-(next.score[i]-current.score[i])/[1,25,20,2,30][i]/T))current=next;
      }
    }
    if(mode==='ga')ga(budget);
    else if(mode==='sa')sa(budget);
    else if(mode==='mix'){ga(Math.floor(budget/2));sa(budget);}
    else if(mode==='exact'&&data.mode==='tiny'){
      const permute=(pre,rest)=>{if(!rest.length)evaluate({...start.x,order:pre});
        else for(let i=0;i<rest.length;i++)permute([...pre,rest[i]],rest.filter((_,j)=>i!==j));};
      permute([data.fixed],start.x.order.slice(1));
    }else throw Error('探索方式を確認');
    return {...best,mode,count,seed,winning,protect_lateness:protect};
  }
  return {model,decode,optimize,cmp,copy,time,names,calendar};
})();
if(typeof module!=='undefined')module.exports=Planner;
