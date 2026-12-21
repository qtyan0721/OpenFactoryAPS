'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const gantt=require('../app/gantt.js');
const p={code:'FIN',revision:1,crew:{counts:[1,1,0],skills:['A','B',null],
  min_efficiency:[100,120,0],load:0,unload:0}};
const workers=[{id:'W1',skills:['A']},{id:'W2',skills:['B'],profile:{efficiency:{B:125}}},
  {id:'W3',skills:['B']},{id:'W4',skills:['A'],profile:{efficiency:{A:80}}}];
const w={id:'JOB1-1-A',revision:1,spec:{code:'FIN'}};
const view={state:{rules:{workers,processes:[p]}},schedule:[{id:w.id,setup:0}]};

test('zero setup uses the processing qualification and minimum in both assignment controls',()=>{
  for(const t of [{w},{w,r:view.schedule[0]},{w:{...w,frozen_condition:p}}]){
    assert.equal(gantt.skill(view,t),'B');
    assert.deepEqual(gantt.qualified(view,t),['W2']);
  }
});
test('a real changeover or loading phase still uses the setup qualification and minimum',()=>{
  const fixed={...p,crew:{...p.crew,load:5}};
  for(const t of [{w,r:{setup:5}},{w:{...w,frozen_condition:fixed},r:{setup:5}}]){
    assert.equal(gantt.skill(view,t),'A');
    assert.deepEqual(gantt.qualified(view,t),['W1']);
  }
});
test('an automatic processing phase leaves unloading as the first duty, or no lead at all',()=>{
  const c={counts:[1,0,1],skills:['A',null,'B'],min_efficiency:[100,0,120],load:0,unload:5};
  const frozen={...w,frozen_condition:{...p,crew:c}};
  assert.deepEqual(gantt.qualified(view,{w:frozen}),['W2']);
  const unattended={...p,crew:{...c,counts:[1,0,0],min_efficiency:[100,0,0],unload:0}};
  assert.deepEqual(gantt.qualified(view,{w:{...w,frozen_condition:unattended}}),[]);
});
test('blocked work keeps both possible leads with their own minimums until setup is known',()=>{
  const blocked={id:w.id,status:'blocked',setup:0};
  const v={...view,schedule:[blocked]};
  for(const t of [{w},{w,r:blocked},{w:{...w,frozen_condition:p},r:blocked}]){
    assert.deepEqual(gantt.qualified(v,t),['W1','W2']);
    assert.match(gantt.skill(v,t),/A.*B/);
  }
  const loaded={...p,crew:{...p.crew,load:5}};
  assert.deepEqual(gantt.qualified(v,{w:{...w,frozen_condition:loaded}}),['W1']);
  const sameSkill={...p,crew:{...p.crew,skills:['B','B',null]}};
  assert.deepEqual(gantt.qualified(v,{w:{...w,frozen_condition:sameSkill}}),['W2','W3']);
});
