'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const excel=require('../app/excel.js');

function receipts(...data){
  const rows=[{line:1,cells:['選択','数量','ロット番号','品目コード','備考']}];
  for(const [cells,logical] of data)rows.push({line:rows.length+1,cells,logical});
  return excel.convert(excel.autoMap([{name:'材料',rows}]));
}

test('QA06 ignores only unmapped checkbox-only rows and preserves source row numbers',()=>{
  const {batch,refs}=receipts(
    [['TRUE','3','QA1','QA'],{0:'A2'}],
    [['FALSE'],{0:'A3'}],
    [['TRUE','','','','FALSE'],{0:'A4',4:'E4'}],
    [['FALSE','5','QA2','QA'],{0:'A5'}]
  );
  assert.deepEqual(batch.receipts,[{lot:'QA1',item:'QA',qty:3},{lot:'QA2',item:'QA',qty:5}]);
  assert.equal(refs.get('材料 QA2'),'材料 5行');
});

test('QA06 keeps required fields, mapped boolean errors and the empty import guard',()=>{
  assert.throws(()=>receipts([['FALSE'],{0:'A2'}]),/対象シート/);
  assert.throws(()=>receipts([['TRUE','FALSE'],{0:'A2',1:'B2'}]),/B2.*論理値/);
  assert.throws(()=>receipts([['FALSE','','L','QA'],{0:'A2'}]),/未入力.*数量/);
  assert.throws(()=>receipts([['TRUE','','','','要確認'],{0:'A2'}]),/未入力/);
  assert.throws(()=>receipts([['FALSE'],{}]),/未入力/);
  assert.throws(()=>receipts([['FALSE','0','L','QA'],{0:'A2'}]),/整数/);
});
