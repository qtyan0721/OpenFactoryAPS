'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {join}=require('node:path');
const {existsSync,readFileSync}=require('node:fs');
const history=require('../app/history.js');
const journal=require('../app/journal.js');
const cli=join(__dirname,'../target/release/schedule-core'+(process.platform==='win32'?'.exe':''));
const skip=!existsSync(cli)&&process.env.APS_REQUIRE_COMPARISON!=='true';
function run(data,error){
  const result=spawnSync(cli,[],{input:JSON.stringify(data),encoding:'utf8',maxBuffer:8*1024*1024});
  if(error){
    assert.equal(result.status,2);
    assert.match(result.stderr,error);
    return;
  }
  assert.equal(result.status,0,result.stderr);
  return JSON.parse(result.stdout);
}
const record=(command,i)=>({revision:i+1,actor:'試験',recorded_at:'2026-12-21T00:00:00Z',command});
const events=Array.from({length:203},(_,i)=>({type:'mrp_time',at:i+1}));
const sample={seed:'blank',method:'base',calculation:{kernel:'demo'},revision:203,state:{work:[],lots:{}}};
const decode=()=>structuredClone(sample);
test('full set required before decoding, replay comparison before restoring',async()=>{
  const log=events.map(record);
  const group=await history.split(sample,log);
  assert.deepEqual(group.map(p=>p.log.length),[100,100,3]);
  const ok=await history.restore([...group].reverse(),'blank',journal.validate,decode);
  assert.deepEqual(ok.log,log);
  const other=structuredClone(group);
  other[0].log[3].actor='変更';
  const mixed=await history.split({...sample,method:'mix'},log);
  for(const input of [group.slice(0,2),[group[0],group[0],group[2]],other,[group[0],mixed[1],group[2]]]){
    await assert.rejects(history.restore(input,'blank',journal.validate,()=>assert.fail()),/分割記録/);
  }
  await assert.rejects(history.restore(group,'ready',journal.validate,decode),/分割記録/);
  await assert.rejects(history.restore(group,'blank',journal.validate,()=>({...sample,state:{work:[{}]}})),/再計算結果/);
});
test('archive compares stored decisions, running work, reservations, frozen conditions and next finish',{skip},async()=>{
  const raw=JSON.parse(readFileSync(join(__dirname,'fixtures/workshop-v024-history.json'),'utf8'));
  const {seed,method}=raw;
  const replay=(rows,mode)=>run({schema:raw.schema,seed,method:mode,events:rows.map(r=>r.command),recorded:rows.length});
  // Retain the legacy two issues. Add a newly locked order, then split
  // while a job is running, with inventory both reserved and consumed.
  const order={...raw.events[2].batch.orders[0],id:'LOCK',ticket:'FIX',lock_conditions:true};
  const cmds=[...raw.events,{type:'import',batch:{orders:[order]}},
    {type:'start',id:'JOB1-1-A',at:0,assigned:{lane:0,worker:'W2',family:'FIN',tool:'J2',setup:0}},
    ...events.slice(0,95)];
  const log=cmds.map(record);
  const original=replay(log,method);
  assert.equal(original.state.lots.B1.consumed,1);
  assert.equal(original.state.lots.B1.reserved,4);
  assert.equal(original.state.work[2].frozen_condition.skill,'B');
  const parts=await history.split(original,log);
  const restored=await history.restore(parts.reverse(),seed,journal.validate,replay);
  assert.deepEqual(restored.value,original);
  const next=rows=>run({schema:raw.schema,seed,method,recorded:rows.length,events:[...rows.map(r=>r.command),
    {type:'finish',id:'JOB1-1-A',at:100,counts:[{good:1,hold:0,scrap:0}]}]});
  assert.deepEqual(next(restored.log),next(log));
});
test('4 MiB boundary includes the reserved finish and UTF-8 bytes, without changing recorded history',{skip},()=>{
  const assigned={lane:0,family:'GAT',worker:null,tool:null,setup:0};
  const start={type:'start',id:'G1',assigned,at:0};
  const request={schema:'aps.workshop.v1',seed:'ready',method:'base',recorded:0,events:[{type:'rules',rules:{}},start]};
  const reserve=run(request).capacity.completion_bytes;
  const size=o=>Buffer.byteLength(JSON.stringify(o));
  const stops=Array.from({length:500},(_,i)=>({lane:7,start:2*i,end:2*i+1,reason:'点検'}));
  const batch=Array.from({length:100},()=>({type:'rules',rules:{stops:structuredClone(stops)}}));
  request.events=[...batch,start];
  request.recorded=100;
  const bytes=4*1024*1024-reserve;
  const padding=bytes-size(request);
  const all=batch.flatMap(c=>c.rules.stops);
  all.forEach((s,i)=>{s.reason+='x'.repeat(Math.floor(padding/all.length)+(i<padding%all.length));});
  assert.equal(size(request),bytes);
  const fit=run(request);
  assert.equal(fit.capacity.free_bytes,0);
  assert.equal(fit.capacity.replay_bytes,bytes);
  const finish={type:'finish',id:'G1',at:30,counts:[{good:1000,hold:0,scrap:0}]};
  const append=cmd=>({...request,recorded:101,events:[...request.events,cmd]});
  run(append({type:'rules',rules:{}}),/完了用/);
  assert.equal(run(append(finish)).state.lots['G1-1'].counts.good,1000);
  all[0].reason+='x';
  run(request,/完了用/);
  assert.equal(run({...request,recorded:101}).revision,101);
});

test('160 includes completed work even when one more set has enough raw stock',{skip},()=>{
  const raw=JSON.parse(readFileSync(join(__dirname,'fixtures/workshop-v024-history.json'),'utf8'));
  const [masters,,orders]=raw.events;
  masters.batch.receipts[0].qty=161;
  const template=orders.batch.orders[0];
  const batch=(id,sets)=>({type:'import',batch:{orders:[{...template,id,sets}]}});
  const commands=[masters,batch('FULL',160),{type:'start',id:'FULL-1-A',at:0},
    {type:'finish',id:'FULL-1-A',at:35,counts:[{good:1,hold:0,scrap:0}]}];
  const result=run({...raw,events:commands,recorded:3});
  assert.equal(result.capacity.free_work,0);
  assert.match(history.usage(result).banner,/作業数.*残り 0 作業/);
  assert.equal(result.state.lots.B1.consumed,1);
  assert.equal(result.state.lots.B1.reserved,160);
  run({...raw,events:[...commands,batch('NEXT',1)],recorded:4},/160/);
});
