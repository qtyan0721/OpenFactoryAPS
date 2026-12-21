'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const G=require('../app/setup-guide.js');
const X=require('../app/excel.js');
const {MasterBulk}=require('../app/engineering.js');
const fresh=()=>({catalog:{items:{},machines:[],routes:{}},masters:{}});
const example=(kind='assemble')=>G.sample(kind);
const build=(d,s=fresh())=>G.build(d,s);
const recipe=(d,s)=>build(d,s).catalog.masters[0];

test('guided assembly creates linked material slots and six entries without receipts or orders',()=>{
  const d=example(),p=build(d),c=p.catalog;
  assert.deepEqual(Object.keys(p),['catalog']);
  assert.equal(c.items.length,3);
  assert.deepEqual(c.machines,[{code:'DEMO01',name:'組立台 A'}]);
  assert.deepEqual(c.masters[0].inputs,[{item:'LEAD',qty:1},{item:'PIN',qty:2}]);
  assert.deepEqual(c.routes[0].steps,[{key:'S1',code:'CRIMP',revision:1,sources:['@M1','@M2']}]);
  d.items[0].name='変更後';d.outputs[0].qty='2';
  assert.equal(c.items[0].name,'切断線');
  assert.equal(c.masters[0].outputs[0].qty,1);
});
test('reuse existing equipment and parts, issue the next revisions without overwriting',()=>{
  const d=example(),s=fresh();
  s.catalog.machines.push({code:'MC01',name:'設備01'});
  s.catalog.items=Object.fromEntries(d.items.map(i=>[i.code,i]));
  s.masters[d.code]=[{},{}];
  s.catalog.routes[d.route]=[{}];
  d.existing='MC01';d.items=[];
  const c=build(d,s).catalog;
  assert.deepEqual([c.masters[0].machine,c.masters[0].revision,c.routes[0].revision,c.routes[0].steps[0].revision],['MC01',3,2,3]);
  assert.ok(!c.items&&!c.machines);
  assert.equal(s.masters[d.code].length,2);
  delete s.catalog.items.PIN;
  assert.throws(()=>build(d,s),{field:'gsinputs1item'});
});
test('working times use a production day from 08:00 to next 08:00, never infer overlap',()=>{
  const d={...example(),calendar:true};
  assert.deepEqual(build(d).calendars[0].shifts,[[0,240],[300,540]]);
  Object.assign(d,{start:'22:00',end:'06:00',from:'00:00',to:'00:45'});
  assert.deepEqual(build(d).calendars[0].shifts,[[840,960],[1005,1320]]);
  d.end='08:00';d.pause=false;
  assert.deepEqual(build(d).calendars[0].shifts,[[840,1440]]);
  d.end='18:00';assert.throws(()=>build(d),/翌08/);
  d.start='08:00';d.pause=true;assert.throws(()=>build(d),/休憩/);
});
test('process quantities distinguish wire gathering, separation, cutting and dicing',()=>{
  const wire=example('gather');
  assert.equal(recipe(wire).outputs[0].qty,1000);
  wire.inputs[1].qty='999';assert.throws(()=>build(wire),/等長/);
  wire.inputs[1].qty='1000';
  [wire.inputs,wire.outputs]=[wire.outputs,wire.inputs];
  wire.kind='separate';assert.throws(()=>build(wire),/集合工程/);
  wire.route='';assert.equal(recipe(wire).outputs.length,2);
  wire.kind='split';assert.throws(()=>build(wire),/合計/);
  wire.outputs.forEach(p=>p.qty='500');assert.equal(recipe(wire).outputs[1].qty,500);
  const d=example('dice');
  assert.equal(recipe(d).outputs[0].qty,120);
  d.items[0].unit='個';assert.throws(()=>build(d),/枚/);
});
test('invalid codes, duplicate names, missing items and invalid quantities are actionable',()=>{
  const d=example(),s=fresh();
  for(const v of ['a','-A','A/'.repeat(2),'Ａ','A'.repeat(33)])assert.throws(()=>build({...d,code:v}),{field:'gscode'});
  for(const minutes of ['0','4.2','721','1e2',''])assert.throws(()=>build({...d,minutes}),{field:'gsminutes'});
  assert.equal(recipe({...d,minutes:'720'}).minutes,720);
  s.catalog.machines.push({code:d.machine,name:'設備01'});
  assert.throws(()=>build(d,s),/登録済み/);
  d.inputs[0].qty='1000000001';assert.throws(()=>build(d),{field:'gsinputs0qty'});
  d.items[1].name=d.items[0].name;assert.throws(()=>build(d),{field:'gsitems1name'});
});
test('fictional consultation is independent of private changes and the supplied form',()=>{
  for(const k of Object.keys(G.sampleNames)){
    const before=G.consultation(k),user=G.sample(k);
    user.items[0].name='CUSTOMER-PRIVATE';user.reason='real order';
    assert.equal(G.consultation(k,user),before);
    assert.match(before,/10回分/);
    assert.doesNotMatch(before,/CUSTOMER|real order/);
  }
  assert.match(G.consultation('dice'),/CHIP\*120/);
});
test('regular Excel conversion identifies the physical column after mapping, including AA',()=>{
  const cells=Array(27).fill('');
  cells[0]='LOT';cells[1]='A';cells[26]='2.5';
  const sheet={name:'資材',kind:'材料',cols:[0,1,26],header:6,rows:[{line:6,cells:[]},{line:19,cells}]};
  assert.throws(()=>X.convert([sheet]),/資材 19行.*AA19.*数量.*整数/);
  cells[26]='12';
  assert.equal(X.convert([sheet]).batch.receipts[0].qty,12);
});
test('sheet-specific errors identify the source address for basic and extended master rows',()=>{
  const rows=(a,v)=>[{line:1,cells:a},{line:7,cells:v}];
  const invalid=[{name:'工程',rows:rows(X.fields.工程,['AAA','1','仮工程','組立','M1','3.5','A*1','B*1'])}];
  assert.throws(()=>MasterBulk.convert(invalid),/工程 7行.*F7.*標準分/);
  assert.throws(()=>MasterBulk.convert([{name:'設備勤務',rows:rows(['勤務帯','設備コード'],['朝','MC01'])}]),/設備勤務 7行.*A7.*勤務帯/);
  assert.throws(()=>MasterBulk.convert([{name:'設計BOM',rows:rows(
    ['製品','設計版','完成数','投入順','部品','正味数','子設計版','歩留まり','代替品'],
    ['FIN','1','1','1','PART','3.5','','',''])}]),/設計BOM 7行.*F7.*正味数/);
});
test('correction panel escapes workbook text and gives a specific repair',()=>{
  const e=v=>v.replaceAll('<','&lt;');
  const html=X.corrections(Error('工程 8行　F8　標準分　整数 <img>\n品目 2行　A2 数式・エラーセル'),e);
  assert.ok(!html.includes('<img>'));
  assert.match(html,/1～720/);
  assert.match(html,/値だけ/);
});
