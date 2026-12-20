// Synthetic stress run, including process startup, JSON I/O, and native computation.
// Validate each solution independently outside the timed window.
const {spawnSync}=require('node:child_process'),assert=require('node:assert/strict'),validate=require('./validate.cjs');
const input=require('../examples/factory.json'),P=require('../app/engine.js');
const cli='target/release/schedule-core'+(process.platform==='win32'?'.exe':'');
function make(copies){
  const model=structuredClone(input.model);
  if(copies===1)return model;
  model.jobs=[];model.start={order:[],choice:{},delays:{}};model.fixed='0-E11';
  for(let n=0;n<copies;n++){
    const f=id=>n+'-'+id;
    for(const job of input.model.jobs){
      const j=structuredClone(job);
      j.pred=j.pred.map(f);j.id=f(j.id);j.ops.forEach(o=>o.key=f(o.key));
      j.rel+=n*280;j.due+=n*280;
      model.jobs.push(j);model.start.order.push(j.id);
      model.start.choice[j.id]=input.model.start.choice[job.id];
    }
  }
  return model;
}
for(const protect_lateness of [false,true])for(const n of [1,15]){
 const model=make(n),d={...model,by:Object.fromEntries(model.jobs.map(j=>[j.id,j]))};
 const base=P.decode(d,d.start);
 const results=[];
 for(const mode of ['ga','sa','mix']){
   const times=[];let saved;
   for(let i=0;i<6;i++){
     const text=JSON.stringify({...input,mode,model,protect_lateness});
     const before=performance.now();
     const result=spawnSync(cli,[],{input:text,encoding:'utf8'});
     const elapsed=performance.now()-before;
     assert.equal(result.status,0,result.stderr);
     const p=JSON.parse(result.stdout);validate(d,p);if(protect_lateness)assert(p.score[1]<=base.score[1]);
     assert.deepEqual(P.decode(d,p.x,base).score,p.score);assert(P.cmp(p,base)<=0);
     if(i){times.push(Number(elapsed.toFixed(2)));assert.deepEqual(saved,p.score);}else{saved=p.score;}
   }
   results.push({mode,ms:times,medianMs:times.slice().sort((a,b)=>a-b)[2],score:saved});
 }
 console.log(JSON.stringify({protect_lateness,jobs:model.jobs.length,ops:base.rows.length,budget:input.budget,seed:input.seed,base:base.score,results}));
}
