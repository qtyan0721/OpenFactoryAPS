'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {MasterDates,MasterBulk,masterTotals}=require('../app/engineering.js');

const target={product:'FIN',site:'JP1'};
const route={...target,id:'OLD',kind:'route',revision:1,code:'HAR',from:'2028-01-01',to:'2028-02-28'};
const step={code:'FIT',revision:1};
const context=date=>({...target,date});
function sample(...rows){
  return {control:{windows:Object.fromEntries(rows.map(r=>[r.id,r]))},
    catalog:{routes:{HAR:[{route:{steps:[step]}}]}}};
}
test('date search explains gaps and never selects a mismatched or retired process',()=>{
  const next={...route,id:'NEW',from:'2028-03-01',to:'2028-12-31'};
  const s=sample(route,next);
  assert.equal(MasterDates.find(s,context('2028-02-28')).id,'OLD');
  assert.equal(MasterDates.find(s,context('2028-03-01')).id,'NEW');
  assert.equal(MasterDates.find(s,context('2028-02-29')),null);
  assert.match(MasterDates.lookup(s,context('2028-02-29')).why,/2028-02-28.*2028-03-01/);
  assert.match(MasterDates.gaps(s)[0],/2028-02-29 〜 2028-02-29/);
  const p={...route,id:'P',kind:'process',code:'FIT',revision:2};
  assert.match(MasterDates.lookup(sample(route,p),context('2028-02-20')).why,/FIT 第1版.*第2版/);
  assert.equal(MasterDates.find(sample(route,{...p,revision:1,retired:'終了'}),context('2028-02-20')),null);
  assert.equal(MasterDates.find(sample(route,{...route,id:'X'}),context('2028-02-20')),null);
});
test('a proposed cut uses the previous civil day and keeps other sites and processes separate',()=>{
  const s=sample({...route,to:'2099-12-31'});
  const w={...route,id:'NEXT',from:'2028-03-01'};
  assert.deepEqual(MasterDates.cutFor(s,w),{id:'OLD',to:'2028-02-29'});
  assert.equal(s.control.windows.OLD.to,'2099-12-31');
  assert.throws(()=>MasterDates.cutFor(s,{...w,site:'JP2'}));
  assert.throws(()=>MasterDates.cutFor(s,{...w,kind:'process'}));
  assert.throws(()=>MasterDates.cutFor(s,{...w,from:'2028-02-31'}));
});
test('machine calendars round-trip by code, flag malformed cells and ignore unmapped checkbox rows',()=>{
  const header={line:1,cells:['有効','設備コード','勤務帯']};
  const row={line:2,cells:['TRUE','MC06','0-240,300-540'],logical:{0:'A2'}};
  const parse=(...tail)=>MasterBulk.convert([{name:'設備勤務',rows:[header,...tail]}]);
  const {pack,refs}=parse(row,{line:3,cells:['FALSE'],logical:{0:'A3'}});
  assert.equal(refs.get('設備勤務 MC06'),'設備勤務 2行');
  const state={catalog:{machines:[{code:'MC06'}]},rules:{shifts:[{lane:0,start:0,end:240},{lane:0,start:300,end:540}]}};
  assert.deepEqual(pack.calendars,MasterBulk.resources(state).calendars);
  assert.throws(()=>parse(row,{...row,line:4}),/4行.*2行/);
  assert.throws(()=>parse({...row,dates:{2:'C2'}}),/2行.*C2/);
  assert.throws(()=>parse({...row,logical:{1:'B2'}}),/2行.*B2/);
  const result=MasterBulk.convert([{name:'期間短縮',rows:[{line:1,cells:['適用番号','変更後終了日']},{line:7,cells:['OLD','2028-02-29']}]}]);
  assert.deepEqual(result.pack.shorten,[{id:'OLD',to:'2028-02-29'}]);
});
test('aggregate two input slots before subtracting free receipts, never WIP',()=>{
  const t={item:'圧着端子',unit:'個',qty:1};
  const s={catalog:{items:{T:{name:t.item,unit:t.unit,code:'T'}}},
    lots:{A:{material:t,free:30},B:{material:t,free:5},C:{material:t,producer:'WIP',free:10}}};
  const a=masterTotals(s,{bom:{A:t,B:{...t,qty:3}}},10,l=>l.free);
  assert.deepEqual([a.size,a.get('T').need,a.get('T').free],[1,40,35]);
});

test('optional order headers preserve explicit pinning, business date and old default',()=>{
  const excel=require('../app/excel.js');
  const parse=(extra,row,meta={})=>{
    const rows=[{line:1,cells:[...excel.fields['製造指示'],...extra]},
      {line:2,cells:['O1','T1','HAR','2','1','0','540','A=LOT',...row],...meta}];
    return excel.convert(excel.autoMap([{name:'製造指示',rows}])).batch.orders[0];
  };
  const fields=['条件固定','生産日','製造拠点','適用製品'];
  const o=parse(fields,['固定','2027-01-01','JP1','FIN']);
  assert.deepEqual(o.context,context('2027-01-01'));
  assert.equal(o.lock_conditions,true);
  assert.equal(parse(fields,['追従']).lock_conditions,false);
  assert.equal(parse([],[]).lock_conditions,undefined);
  assert.throws(()=>parse(fields,['固定','2027-01-01']),/3列|一緒/);
  assert.throws(()=>parse(fields,['固定','45720','JP1','FIN'],{dates:{9:'J2'}}),/J2/);
  assert.throws(()=>parse(fields,['TRUE'],{logical:{8:'I2'}}),/I2/);
  assert.throws(()=>parse([...fields,'条件固定'],[]),/重複/);
  assert.throws(()=>parse(fields,['する']),/追従/);
});
