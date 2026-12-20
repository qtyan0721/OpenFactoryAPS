'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const m=require('../app/masters.js');
const p=require('../app/planning.js');
const gantt=require('../app/gantt.js');
const workers=[{id:'A',skills:['S']},{id:'B',skills:['S2']},{id:'C',skills:['S2'],profile:{efficiency:{S2:120}}}];
const common={code:'FIT',skill:'S',alternatives:[7],crew:{counts:[0,1,0],skills:[null,null,null]}};
const scoped={code:'FIT',revision:2,skill:'S2',alternatives:[],crew:{counts:[0,1,0],skills:[null,null,null],min_efficiency:[0,120,0]}};
const rules={processes:[common,scoped],workers};
const work=(revision,start=null)=>({spec:{code:'FIT'},revision,start});
test('Gantt authorizes the lead role against the work revision and its minimum',()=>{
  const v={state:{rules}};
  assert.deepEqual(gantt.qualified(v,{w:work(1)}),['A']);
  assert.deepEqual(gantt.qualified(v,{w:work(2)}),['C']);
  assert.deepEqual(gantt.qualified(v,{w:work(3)}),['A']);
  assert.equal(p.requirement(rules,'FIT',2),scoped);
  const draft=structuredClone(rules);
  const v1=p.editRequirement(draft,'FIT',1);
  v1.crew.counts[1]=2;
  v1.alternatives.length=0;
  assert.deepEqual(draft.processes.slice(0,2),rules.processes);
  assert.equal(p.editRequirement(draft,'FIT',0),draft.processes[0]);
  assert.equal(p.editRequirement(draft,'FIT',1),v1);
  assert.equal(draft.processes.length,3);
});
function def(rev){
  const route={code:'HAR',revision:rev,steps:[{key:'A',code:'FIT',revision:rev}]};
  const bom={T:{item:'端子',qty:rev,unit:'個'},T2:{item:'端子',qty:3,unit:'個'}};
  const inputs=Object.entries(bom).map(([k,material],i)=>({material,source:'@'+k,step:'A',input:i+1}));
  return {route,bom,inputs};
}
const d1=def(1),d2=def(2);
const catalog={routes:{HAR:[d1,d2]},orders:{OLD:{id:'OLD',route:'HAR',revision:1}}};
test('impact of a common row excludes overrides and started work',()=>{
  const state={catalog,rules,masters:{FIT:[{},{}]},work:[work(1),work(2),work(1,0)]};
  const draft=structuredClone(rules);
  draft.processes[0].tool='J4';
  const result=m.impacts(state,draft);
  assert.equal(result.length,1);
  assert.deepEqual(result[0].routes,[d1.route]);
  assert.deepEqual(result[0].pending,[work(1)]);
  assert.equal(result[0].rev,1);
});
test('BOM comparison distinguishes duplicate items, removed slots and input-only changes',()=>{
  assert.deepEqual(m.delta(d1,d1),[]);
  assert.deepEqual(m.delta(d1,d2,10)[0],['変更','材料 @T','端子　10個','端子　20個']);
  const split=m.whereUsed(catalog,'端子');
  assert.deepEqual(split.map(x=>x.orders.length),[1,1,0,0]);
  const moved=structuredClone(d1);
  moved.inputs[0].source='B.1';
  assert.deepEqual(m.delta(d1,moved),[['変更','投入 A #1','@T → 端子　1個','B.1 → 端子　1個']]);
  delete moved.bom.T;
  assert.equal(m.delta(d1,moved)[0][0],'削除');
  assert.equal(m.delta(moved,d1)[0][0],'追加');
});

test('frozen work stays out of the impact list and Gantt uses its captured condition',()=>{
  const frozen={...work(2),frozen_condition:common};
  const state={catalog,rules,masters:{FIT:[{},{}]},work:[frozen,work(2)]};
  assert.deepEqual(gantt.qualified({state},{w:frozen}),['A']);
  assert.deepEqual(m.usage(state,'FIT',2).pending,[work(2)]);
  assert.deepEqual(m.usage(state,'FIT',2).frozen,[frozen]);
});
test('where-used separates unissued needs, pending reservations and actual consumption',()=>{
  const material={item:'端子',unit:'個',qty:2};
  const op={id:'ACTUAL',spec:{inputs:[material]},inputs:['LOT'],start:0};
  const state={catalog,work:[op,{...op,id:'PLAN',start:null}],mrp:{plan:{demands:[
    {id:'F',kind:'route',route:'HAR',revision:2,sets:5}
  ]}}};
  const r=m.materialUsage(state,'端子');
  assert.deepEqual(r.forecast.map(n=>n.qty),[10,15]);
  assert.deepEqual(r.consumed,[{id:'ACTUAL',ref:'LOT',qty:2,unit:'個'}]);
  assert.deepEqual(r.reserved,[{id:'PLAN',ref:'LOT',qty:2,unit:'個'}]);
});
