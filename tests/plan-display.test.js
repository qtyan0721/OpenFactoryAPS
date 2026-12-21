'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const display=require('../app/plan-display.js');

test('issuing a baseline includes every pending ID in schedule order, even outside a filter',()=>{
  const a={id:'A',status:'pending'},b={id:'B',status:'pending'};
  const rows=Object.freeze([{id:'C',status:'done'},a,{id:'D',status:'running'},b]);
  // One match, even if this task has two staffing segments and two panes.
  const shown=new Set(['C','D','B','B']);
  const s=display.scope(rows,shown);
  assert.deepEqual(s,{pending:[a,b],inside:[b],outside:[a]});
  assert.equal(s.pending[0],a);
  assert.equal(s.pending[1],b);
  assert.deepEqual(display.scope(rows,new Set()),{pending:[a,b],inside:[],outside:[a,b]});
  assert.deepEqual(display.scope(rows,new Set(['A','B'])),{pending:[a,b],inside:[a,b],outside:[]});
});

test('nothing can be confirmed if there are no pending operations',async()=>{
  const empty=display.scope([{id:'C',status:'done'}],new Set(['C']));
  assert.deepEqual(empty,{pending:[],inside:[],outside:[]});
  assert.equal(await display.confirmIssue(empty,{},{}),false);
});

test('display size uses an independent setting and survives unavailable or invalid storage',t=>{
  const root={dataset:{}},status={textContent:''},saved=new Map();
  t.after(()=>{delete global.localStorage;delete global.document;});
  global.document={getElementById:id=>{assert.equal(id,'guiScaleStatus');return status;}};
  global.localStorage={getItem:k=>saved.get(k),setItem:(k,v)=>saved.set(k,v)};
  display.init(root);
  assert.equal(root.dataset.density,'standard');
  for(const value of ['compact','large','standard']){
    display.resize(root,{value});
    display.init(root);
    assert.equal(root.dataset.density,value);
  }
  assert.deepEqual([...saved],[['OpenFactoryAPS.board.density','standard']]);
  display.resize(root,{value:'constructor'});
  assert.equal(root.dataset.density,'standard');
  saved.set('OpenFactoryAPS.board.density','constructor');
  display.init(root);
  assert.equal(root.dataset.density,'standard');
  global.localStorage={getItem(){throw Error('blocked');},setItem(){throw Error('blocked');}};
  display.init(root);
  display.resize(root,{value:'large'});
  assert.equal(root.dataset.density,'large');
  assert.match(status.textContent,/保存できません/);
});
