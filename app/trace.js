// Traverse the bipartite lot / operation graph in one direction at a time.
// A bundle carries an input-channel index until it is separated. This avoids
// reporting every constituent as an ancestor of every separated wire.
const Genealogy=(()=>{
  const kinds={gather:'集合',separate:'解束',split:'分割・切断',assemble:'組立',process:'加工',inspect:'検査',dice:'チップ化'};
  function walk(state,root,forward,includePlan=false,stopAtAssembly=false){
    if(!Object.hasOwn(state.lots,root))throw Error('ロットがありません。');
    const queue=[{key:root,channel:null,ports:[],depth:0}],visited=new Set(),edges=[];
    const work=new Map(state.work.map(w=>[w.id,w]));
    const consumers=new Map();
    const returns=new Set(Object.values(state.tracking?.owner||{}));
    for(const w of state.work)for(const input of w.inputs){
      if(!consumers.has(input))consumers.set(input,[]);
      consumers.get(input).push(w);
    }
    while(queue.length){
      const {key,channel,ports,depth}=queue.shift(),tag=key+':'+channel+':'+ports.join(',');
      if(visited.has(tag))continue;
      visited.add(tag);
      const lot=state.lots[key];
      const related=forward?(consumers.get(key)||[]):[work.get(lot.producer)].filter(Boolean);
      for(const w of related){
        if(!includePlan&&w.end===null)continue;
        if(stopAtAssembly&&['assemble','dismantle'].includes(w.spec.kind))continue;
        const children=forward?w.outputs:w.inputs;
        const filter=forward?'separate':'gather';
        const remember=forward?'gather':'separate';
        const pack=forward?(w.spec.kind==='assemble'&&returns.has(w.id)):w.spec.kind==='dismantle';
        const unpack=w.spec.kind===(forward?'dismantle':'assemble');
        const part=forward?w.inputs.indexOf(key):lot.port;
        for(const [i,other] of children.entries()){
          if(w.spec.kind===filter&&channel!==null&&i!==channel)continue;
          if(unpack&&ports.length&&ports.at(-1)!==i)continue;
          const from=forward?key:other,to=forward?other:key;
          const input=w.inputs.indexOf(from),output=w.outputs.indexOf(to);
          edges.push({from,to,w,depth:depth+1,input,output});
          const next=w.spec.kind===remember?part:w.spec.kind===filter?null:channel;
          const path=pack?[...ports,part]:unpack?ports.slice(0,-1):ports;
          queue.push({key:other,channel:next,ports:path,depth:depth+1});
        }
      }
    }
    return edges;
  }
  // Production days run from 08:00 to 08:00. Separate elapsed running
  // time from the projected remainder and retain the originally issued lane.
  function daily(state,rows){
    const cells=new Map(),issued=new Set(),cycles=new Set();
    function add(lane,a,b,key){
      while(a<b){
        const day=Math.floor(a/1440),end=Math.min(b,(day+1)*1440);
        const id=day+':'+lane;
        if(!cells.has(id))cells.set(id,{day,lane,baseline:0,actual:0,remaining:0});
        cells.get(id)[key]+=end-a;a=end;
      }
    }
    const byId=new Map(state.work.map(w=>[w.id,w]));
    for(const r of rows){
      const w=byId.get(r.id),lane=r.lane??w.spec.lane;
      if(w.baseline&&(!w.baseline_run||!issued.has(w.baseline_run))){
        add(w.baseline_lane,...w.baseline,'baseline');
        if(w.baseline_run)issued.add(w.baseline_run);
      }
      if(w.run&&cycles.has(w.run))continue;
      if(w.run)cycles.add(w.run);
      if(r.status==='done')add(lane,r.a,r.b,'actual');
      if(r.status==='pending')add(lane,r.a,r.b,'remaining');
      if(r.status==='running'){
        add(lane,r.a,state.clock,'actual');
        add(lane,state.clock,r.b,'remaining');
      }
    }
    return [...cells.values()].sort((x,y)=>x.day-y.day||x.lane-y.lane);
  }
  return {walk,kinds,daily};
})();
if(typeof module!=='undefined')module.exports=Genealogy;
