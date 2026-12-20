'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const excel=require('../app/excel.js');
const sample=require('../examples/import.json');
const root=path.join(__dirname,'..');
function table(name,rows){
  return {name,rows:rows.map((cells,i)=>({line:i+1,cells}))};
}
test('header order, leading text and integral quantities survive mapping',()=>{
  const sheet=table('材料',[['説明'],['数量','ロット番号','品目コード'],['2000','0001','RED']]);
  const mapped=excel.autoMap([sheet]);
  assert.equal(mapped[0].header,2);
  assert.deepEqual(excel.convert(mapped).batch,{receipts:[{lot:'0001',item:'RED',qty:2000}]});
  const custom=excel.mapSheet(table('入力例',[['品番','ロット','入庫'],['RED','A','1']]),'材料',1);
  custom.cols=[1,0,2];
  assert.equal(excel.convert([custom]).batch.receipts[0].lot,'A');
});
test('ambiguous, missing and duplicated fields do not silently register',()=>{
  for(const rows of [
    [['品目コード','品目名','単位','品目名'],['X','A','枚','B']],
    [['品目コード','品目名','単位'],['X','','枚']],
    [['品目コード','品目名','単位'],['X','A','枚'],['X','B','枚']],
  ])assert.throws(()=>excel.convert(excel.autoMap([table('品目',rows)])),/重複|未入力/);
  for(const n of ['0','-1','1.2','1e3','9007199254740993']){
    assert.throws(()=>excel.convert(excel.autoMap([table('材料',[excel.fields.材料,['A','B',n]])])),/材料 2行/);
  }
  const bad=table('製造指示',[excel.fields.製造指示,['A','T','X','1','1','0','90','A=R,A=B']]);
  assert.throws(()=>excel.convert(excel.autoMap([bad])),/重複/);
});
test('route step pins, sources and item quantities agree with the Rust fixture',()=>{
  const r=table('経路',[excel.fields.経路,
    ['MOD-A','1','センサー組立','G','GAT','1','@R,@B'],
    ['MOD-A','1','センサー組立','S','SEP','1','G.1']]);
  const m=table('工程',[excel.fields.工程,['GAT','1','線材の集合','集合','MC01','30','RED*1000,BLUE*1000','PAIR*1000']]);
  const actual=excel.convert(excel.autoMap([r,m])).batch;
  const expected=sample.events[0].batch;
  assert.deepEqual(actual.routes[0].steps,expected.routes[0].steps.slice(0,2));
  assert.deepEqual(actual.masters[0],expected.masters[0]);
});
test('bundled workbook is a readable ZIP, damaged or oversized input is refused',async()=>{
  const zip=fs.readFileSync(path.join(root,'examples/import.xlsx'));
  const book=await excel.unzip(zip);
  assert(book.has('xl/workbook.xml'));
  for(let i=1;i<=6;i++)assert(book.has('xl/worksheets/sheet'+i+'.xml'));
  await assert.rejects(excel.unzip(zip.subarray(0,125)));
  await assert.rejects(excel.unzip(new Uint8Array(3*1024*1024+1)));
});
const cli=path.join(root,'target','release','schedule-core'+(process.platform==='win32'?'.exe':''));
const wasm=path.join(root,'target','wasm32-unknown-unknown','web','schedule_browser.wasm');
const skip=process.env.APS_REQUIRE_COMPARISON!=='true'&&(!fs.existsSync(cli)||!fs.existsSync(wasm));
test('preview, commit and old-issue replay agree between native and WebAssembly',{skip},()=>{
  const api=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(wasm))).exports;
  for(const method of ['base','ga','sa','mix']){
    const events=[...sample.events,{type:'issue',method},{type:'start',id:'OF100-1-G',at:3}];
    for(const trial of [{events:[],preview:sample.events[0].batch},{events:sample.events},{events}]){
      const input=Buffer.from(JSON.stringify({...sample,method,...trial}));
      const rust=spawnSync(cli,[],{input,encoding:'utf8'});
      assert.equal(rust.status,0,rust.stderr);
      const addr=api.reserve_input(input.length);
      new Uint8Array(api.memory.buffer,addr,input.length).set(input);
      const size=api.execute();
      const result=JSON.parse(Buffer.from(api.memory.buffer,api.read_output(),size).toString());
      assert.deepEqual(result,JSON.parse(rust.stdout));
      assert.equal(result.revision,trial.events.length);
      assert.equal(result.state.lots['ST-RED'].consumed,trial.events.length===3?1000:0);
      assert.equal(result.schedule.length,14);
    }
  }
});

test('order sheet supports planned arrivals alongside received lot IDs',()=>{
  const convert=lots=>excel.convert(excel.autoMap([table('製造指示',[
    excel.fields.製造指示,['H101','SO-101','HNS','1','1','0','150',lots]
  ])])).batch.orders[0].lots;
  assert.deepEqual(convert('R=@IN-101,B=B-01,T=T-01,C=C-01'),{R:'@IN-101',B:'B-01',T:'T-01',C:'C-01'});
  for(const bad of ['R=@','R=@@IN-101','R=@IN-101,R=R-01'])assert.throws(()=>convert(bad),/材料ロット/);
});

test('QA03 mapped Excel booleans are rejected with the source cell, unrelated columns are ignored',()=>{
  for(const flag of ['TRUE','FALSE']){
    const sheet=table('材料',[['備考','数量','ロット番号','品目コード'],[flag,'1','L','RED'],['',flag,'M','RED']]);
    sheet.rows[1].logical={0:'A2'};
    sheet.rows[2].logical={1:'B3'};
    assert.throws(()=>excel.convert(excel.autoMap([sheet])),/材料 3行.*B3.*数量.*論理値/);
    sheet.rows.pop();
    assert.deepEqual(excel.convert(excel.autoMap([sheet])).batch.receipts,[{lot:'L',item:'RED',qty:1}]);
  }
});
