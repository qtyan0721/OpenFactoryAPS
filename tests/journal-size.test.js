'use strict';
const {test,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const journal=require('../app/journal.js');
const seed='blank',key=journal.key(seed);
const limit=4*1024*1024;
let saved;
beforeEach(()=>{
  saved=new Map();
  global.localStorage={getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)};
});
const size=(log,method='base',recorded=log.length)=>Buffer.byteLength(JSON.stringify({
  schema:'aps.workshop.v1',seed,method,events:log.map(r=>r.command),recorded
}));
// Exercise the storage boundary alone. The engine checks each command separately.
function rows(bytes){
  const log=Array.from({length:100},(_,i)=>({
    revision:i+1,actor:'試験',recorded_at:'2026-12-21T00:00:00Z',
    command:{type:'rules',rules:{stops:[{lane:0,start:1,end:2,reason:'点検'}]}}
  }));
  const left=bytes-size(log);
  log.forEach((r,i)=>{r.command.rules.stops[0].reason+='a'.repeat(Math.floor(left/100)+(i<left%100));});
  assert.equal(size(log),bytes);
  return log;
}
test('an exact 4 MiB replay fits even when the journal includes actors and timestamps',()=>{
  const log=rows(limit);
  assert.ok(Buffer.byteLength(JSON.stringify(log))>limit);
  assert.equal(journal.store(journal.open(seed,x=>x),log),true);
  assert.deepEqual(journal.open(seed,x=>x).value,log);
});
test('a 99 to 100 update must still fit when reopened in registration order',()=>{
  for(const [method,over] of [['base',1],['ga',3]]){
    const log=rows(limit+over),old=JSON.stringify(log.slice(0,-1));
    assert.equal(size(log,method,99),limit);
    saved.set(key,old);
    const entry=journal.open(seed,x=>x);
    assert.throws(()=>journal.store(entry,log),/4 MiB/);
    assert.equal(saved.get(key),old);
    assert.equal(entry.log.length,99);
  }
});
test('restore and migration cannot replace a journal that only fits with a shorter method name',()=>{
  const log=rows(limit+1),raw=JSON.stringify(log);
  assert.ok(size(log,'ga')<=limit);
  saved.set(key,'{');
  assert.throws(()=>journal.store(journal.open(seed,x=>x),log),/4 MiB/);
  assert.deepEqual([...saved],[[key,'{']]);
  const older=key.replace(/v(\d+)\./,(_,v)=>'v'+(Number(v)-1)+'.');
  saved=new Map([[older,raw]]);
  const migrated=journal.open(seed,x=>x);
  assert.ok(migrated.readOnly);
  assert.deepEqual([...saved],[[older,raw]]);
});
