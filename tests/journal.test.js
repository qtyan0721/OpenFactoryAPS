'use strict';
const {test,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const journal=require('../app/journal.js');
const key=journal.key('ready');
const older=key.replace(/v(\d+)\./,(_,v)=>'v'+(Number(v)-1)+'.');
const row={revision:1,actor:'test',recorded_at:'2026-12-21T00:00:00Z',command:{type:'start',id:'G1',at:0}};
const raw=JSON.stringify([row]);
let saved,deny;
beforeEach(()=>{
  saved=new Map();
  deny=()=>false;
  global.localStorage={
    getItem:k=>saved.get(k)??null,
    setItem(k,v){if(deny(k))throw Error('QuotaExceededError');saved.set(k,v);}
  };
});
test('QA04 failed first and subsequent writes can retry without losing the persisted baseline',()=>{
  for(const old of [null,'[]']){
    if(old===null)saved.clear();else saved.set(key,old);
    const entry=journal.open('ready',x=>x);
    deny=()=>true;
    assert.equal(journal.store(entry,[row]),false);
    assert.equal(localStorage.getItem(key),old);
    deny=()=>false;
    assert.equal(journal.store(entry,[row]),true);
    assert.equal(saved.get(key),raw);
    assert.throws(()=>journal.store(entry,[]),/別画面/);
    assert.equal(saved.get(key),raw);
  }
});
test('QA04 an unreadable baseline cannot be replaced by an assumed empty history',()=>{
  saved.set(key,raw);
  localStorage.getItem=()=>{throw Error('denied');};
  const entry=journal.open('ready',x=>x);
  assert.ok(entry.unavailable);
  assert.equal(journal.store(entry,[]),false);
  assert.equal(saved.get(key),raw);
});
test('QA05 malformed, discontinuous or unreplayable history is kept verbatim, even if older data exists',()=>{
  for(const bad of ['', '{', '{}','[null]', JSON.stringify([{...row,revision:2}]),raw]){
    saved=new Map([[older,'[]'],[key,bad]]);
    const entry=journal.open('ready',()=>{throw Error('invalid command');});
    assert.ok(entry.error);
    assert.equal(entry.raw,bad);
    deny=()=>true;
    assert.equal(journal.store(entry,[]),false);
    assert.equal(saved.get(key),bad);
    deny=k=>k===key;
    assert.equal(journal.store(entry,[]),false);
    assert.equal(saved.get(entry.archive),bad);
    assert.equal(saved.get(key),bad);
    deny=()=>false;
    assert.equal(journal.store(entry,[]),true);
    assert.equal(saved.get(key),'[]');
    assert.equal(saved.get(older),'[]');
    assert.equal(saved.get(entry.archive),bad);
    assert.equal(saved.size,3);
  }
});
test('QA05 migration validates before copying and never modifies the previous version',()=>{
  saved.set(older,raw);
  assert.ok(journal.open('ready',()=>{throw Error('invalid');}).error);
  assert.ok(!saved.has(key));
  deny=k=>k===key;
  const entry=journal.open('ready',x=>x);
  assert.ok(entry.readOnly);
  assert.throws(()=>journal.store(entry,[]),/読取専用/);
  assert.deepEqual(entry.value,[row]);
  deny=()=>false;
  assert.deepEqual(journal.open('ready',x=>x).value,[row]);
  assert.equal(saved.get(key),raw);
  assert.equal(saved.get(older),raw);
});
