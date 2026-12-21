'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const excel=require('../app/excel.js');

function materials(){
  return excel.autoMap([{name:'材料',rows:[
    {line:1,cells:['ロット番号','品目コード','数量','入荷日']},
    {line:2,cells:['L1','QA','5','46377'],dates:{3:'D2'}},
    {line:3,cells:['L2','QA','46377','7'],dates:{2:'C3'}}
  ]}]);
}

test('QA07 a date serial cannot become stock, even after manual column mapping',()=>{
  const sheets=materials();
  assert.throws(()=>excel.convert(sheets),/材料 3行.*C3.*数量.*日付/);
  sheets[0].cols=[0,1,3];
  assert.throws(()=>excel.convert(sheets),/材料 2行.*D2.*数量.*日付/);
  sheets[0].cols=[2,1,0];
  assert.throws(()=>excel.convert(sheets),/C3.*ロット番号.*日付/);
});

test('QA07 keeps plain integers, text, and dates outside the chosen import fields',()=>{
  const sheets=materials();
  delete sheets[0].rows[2].dates;
  assert.deepEqual(excel.convert(sheets).batch.receipts,[
    {lot:'L1',item:'QA',qty:5},{lot:'L2',item:'QA',qty:46377}
  ]);
  sheets[0].kind='';
  const items={name:'品目',rows:[{line:1,cells:excel.fields.品目},{line:2,cells:['QA','2026-12-21','台']}]};
  assert.equal(excel.convert([...sheets,...excel.autoMap([items])]).batch.items[0].name,'2026-12-21');
});

test('QA07 distinguishes calendar and elapsed time formats from numeric unit labels',()=>{
  for(const id of [14,20,22,27,36,45,46,47,50,58])assert.equal(excel.isDateFormat(id),true);
  for(const id of [0,1,3,10,11,12,37,44,48,49])assert.equal(excel.isDateFormat(id),false);
  for(const fmt of ['yyyy-mm-dd','[$-411]ggge"年"m"月"d"日"','hh:mm AM/PM','[h]','[mm]:ss','[$-F800]']){
    assert.equal(excel.isDateFormat(164,fmt),true,fmt);
  }
  for(const fmt of ['General','[Red]0.0" mm"','0"days"','0\\m','0_s','0*h','[$USD-409]#,##0','0.00E+00']){
    assert.equal(excel.isDateFormat(164,fmt),false,fmt);
  }
});
