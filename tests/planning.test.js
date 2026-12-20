'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const P=require('../app/planning.js');

function sample(){
  const ops=[['x',0,0,20,'batch',[]],['y',0,0,20,'batch',[]],
    ['a',1,40,70,null,['x1']],['b',1,70,90,null,['y1']],['c',2,90,110,null,['a1','b1']]];
  const state={work:[],lots:{},runs:{batch:{slots:[{work:'x'},{work:'y'}]}}};
  const schedule=[];
  for(const [id,lane,a,b,run,inputs] of ops){
    state.work.push({id,run,inputs,order:'A',baseline:[a,b],baseline_lane:lane});
    state.lots[id+'1']={producer:id};
    schedule.push({id,lane,a,b,setup:5,status:'pending'});
  }
  return {state,schedule,delivery:{orders:{A:{id:'A',eta:110,margin:-10}}}};
}
test('parallel siblings share one resource interval and one setup in total',()=>{
  const s=sample(),m=P.index(s);
  assert.equal(m.machines.get(0).length,1);
  assert.deepEqual(P.utilization(m,[],0,0,60),{used:20,available:60,pct:33,setup:5,conflict:false});
  assert.equal(P.score(s).setup,20);
  assert.equal(P.pack(m.tasks).length,2);
  assert.equal(P.pack(m.machines.get(1)).length,1);
  assert.equal(P.chain(m.by.get('x'),m.runs).size,5);
  assert.equal(P.chain(m.by.get('c'),m.runs).size,5);
});
test('load cells exclude stops, clip setups, and flag work during a closure',()=>{
  const m=P.index(sample()),closed=[[],[[0,40],[90,120]]];
  assert.deepEqual(P.utilization(m,closed,1,0,70),{used:30,available:30,pct:100,setup:5,conflict:false});
  assert.deepEqual(P.utilization(m,closed,1,72,90),{used:18,available:18,pct:100,setup:3,conflict:false});
  assert.deepEqual(P.utilization(m,closed,1,90,120),{used:0,available:0,pct:null,setup:0,conflict:false});
  assert.equal(P.utilization(m,[[[0,20]]],0,0,20).conflict,true);
});
test('delay comparisons flag hidden losses, gains and side effects',()=>{
  const a=sample(),b=sample();
  b.schedule[0].a=null;
  b.delivery.orders.A={id:'A',eta:null,margin:null};
  assert(P.compare(P.score(b),P.score(a))>0);
  assert.equal(P.differences(a,b).lost.length,1);
  assert.equal(P.differences(a,b).worse[0][1].id,'A');
  b.delivery.orders.A={id:'A',eta:130,margin:-30};
  assert.equal(P.differences(a,b).worse.length,1);
  b.delivery.orders.A={id:'A',eta:100,margin:0};
  assert.equal(P.differences(a,b).worse.length,0);
  assert.equal(P.score(b,a).changed,1);
});
test('quick edits preserve unrelated constraints and never mutate the current plan',()=>{
  const s=sample();
  s.state.rules={overrides:[{id:'a',family:'X',urgent:true,earliest:38,lane:0}],freeze:5};
  const cmd=P.condition(s,[{id:'a',lane:1},{id:'b',earliest:28}]);
  assert.equal(cmd.type,'rules');
  assert.deepEqual(cmd.rules,{overrides:[{id:'a',family:'X',urgent:true,earliest:38,lane:1},{id:'b',earliest:28}],freeze:5});
  assert.equal(s.state.rules.overrides[0].lane,0);
  assert.equal(s.state.rules.overrides.length,1);
});
