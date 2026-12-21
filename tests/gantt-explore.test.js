'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {relatives,request,outcome}=require('../app/gantt-explore.js');
const planning=require('../app/planning.js');
function sample(){
  const by=new Map(),runs=new Map();
  for(const id of 'ABCDEFGH')by.set(id,{w:{id},inputs:new Set(),outputs:new Set()});
  for(const [x,y] of ['AB','AC','BD','CD','BE','DF','GH']){
    by.get(x).outputs.add(by.get(y));by.get(y).inputs.add(by.get(x));
  }
  return {by,runs};
}
const ids=set=>[...set].sort().join('');

test('集合と分割で、選択した枝の兄弟や合流点の別の投入をたどらない',()=>{
  const model=sample(),route=relatives(model,'B');
  assert.equal(ids(route.before),'A');
  assert.equal(ids(route.after),'DEF');
  assert.equal(ids(relatives(model,'D').before),'ABC');
  assert.equal(ids(relatives(model,'A').after),'BCDEF');
  assert.equal(ids(relatives(model,'unknown').same),'');
});
test('炉の同時処理は一群として前後を追跡し、重複しない',()=>{
  const model=sample(),slots=['D','G'].map(k=>model.by.get(k));
  for(const t of slots)t.w.run='R';
  model.runs.set('R',slots);
  const route=relatives(model,'G');
  assert.equal(ids(route.same),'DG');
  assert.equal(ids(route.before),'ABC');
  assert.equal(ids(route.after),'FH');
  assert.equal(ids(relatives(model,'H').before),'ABCDG');
});
test('表示とドロップは同じ5分刻み。移動先なし、縦移動、複数選択に対応',()=>{
  const track={},d={ids:['J'],track,start:120,x:100,unit:0.5},v={lanes:['設備A']};
  assert.equal(request(d,null,140,v,String),null);
  assert.equal(request(d,track,104,v,String),null);
  assert.equal(request(d,track,131,v,String).detail,'開始下限 135');
  assert.deepEqual(request(d,{dataset:{worker:'W'}},100,v,String),{delta:0,resource:{worker:'W'},detail:'担当 W'});
  d.ids.push('K');
  const m=request(d,{dataset:{lane:'0'},hasAttribute:()=>true},77,v,String);
  assert.deepEqual(m,{resource:{lane:0},detail:'設備 設備A　-10 分',delta:-10});
});
function plan(a,b,eta,margin){
  const order={id:'SO',eta,margin},next={id:'OTHER',eta:150,margin:5};
  return {valid_forecasts:true,delivery:{orders:{SO:order,OTHER:next}},state:{work:[{id:'J'}]},
    schedule:[{id:'J',status:'pending',a,b,setup:0}]};
}
const base=plan(20,30,90,10);
const result=next=>outcome(base,next,{key:'SO',w:{id:'J'},order:base.delivery.orders.SO},planning,String,(x,y)=>x+'〜'+y);

test('開始下限ではなく再計算の時刻を使い、他製番の納期悪化も集計する',()=>{
  const next=plan(55,70,120,-20);
  Object.assign(next.delivery.orders.OTHER,{eta:180,margin:-25});
  const r=result(next);
  assert.ok(r.bad);
  assert.match(r.body,/55〜70/);
  assert.match(r.body,/90 → 120/);
  assert.match(r.body,/0 → 2 件　遅れ 0 → 45 分　悪化 2件/);
});
test('見込不明、割付不能および無効な予測を成功と誤認させない',()=>{
  const u=result(plan(30,40,null,null));
  assert.match(u.body,/90 → 未定/);
  assert.match(u.body,/納期不明　0 → 1 件/);
  assert.equal(u.bad,true);
  for(const v of [plan(null,null,null,null),{...base,valid_forecasts:false}]){
    const r=result(v);assert.equal(r.bad,true);assert.match(r.body,/移動できません/);
  }
});
