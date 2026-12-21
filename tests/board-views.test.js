'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {standard,board,clean,builtins,nameFor,decode,read,write,startup}=require('../app/board-views.js');

const view=standard({mode:'order',sort:'margin',split:true,zoom:3},'large',{height:120,width:92},{chain:true,map:true});
const text=(items=[{name:'週次',view}],start='週次')=>JSON.stringify({items,start});
function storage(t,initial){
  const saved=new Map([['OpenFactoryAPS.board.views.v1',initial],['OpenFactoryAPS.v25.staff','[1]']]);
  global.localStorage={
    getItem:k=>saved.has(k)?saved.get(k):null,
    setItem:(k,v)=>saved.set(k,v),
    removeItem:k=>saved.delete(k)
  };
  t.after(()=>{delete global.localStorage;});
  return saved;
}
test('each built-in layout is a valid complete view with a distinct purpose',()=>{
  assert.deepEqual(builtins.map(b=>[b.name,b.view.board.mode,b.view.board.color,b.view.board.split]),
    [['現場','machine','status',false],['生産計画','machine','order',true],['納期管理','order','due',false]]);
  for(const {view} of builtins)assert.deepEqual(clean(view),view);
  assert.equal(builtins[0].view.density,'large');
  assert.equal(builtins[2].view.board.sort,'margin');
  assert.equal(builtins[1].view.tools.map,true);
});
test('allowlisted display fields survive round trip without a role, clock, filters, personal data or fullscreen',()=>{
  const raw={...view,token:'x',filter:'urgent',role:'publisher',actor:'name',workId:'z',clock:9,
    board:{...view.board,role:'planner',query:'w',draft:true,selection:[1],method:'ga'},
    tools:{...view.tools,full:true},size:{...view.size,lanes:{1:120}}};
  assert.deepEqual(clean(raw),view);
  assert.deepEqual(decode(text([{view:raw,name:'週次',data:{}}])),{start:'週次',items:[{name:'週次',view}]});
  assert.deepEqual(clean(JSON.parse(JSON.stringify(view))),view);
});
test('untrusted view cannot inject enum properties, non-boolean flags or unbounded sizes',()=>{
  for(const invalid of [{mode:'__proto__'},{other:'constructor'},{label:['auto']},{color:'toString'},{zoom:5},{zoom:-1},
    {ratio:76},{ratio:24},{ratio:30.5},{split:1},{daily:null},{sort:'__proto__'}]){
    assert.equal(clean({...view,board:{...view.board,...invalid}}),null);
  }
  for(const size of [null,[],{width:361},{width:91},{height:43},{height:121},{height:'44'}])assert.equal(clean({...view,size}),null);
  assert.equal(clean({...view,tools:{...view.tools,chain:'true'}}),null);
  assert.equal(clean({...view,density:'small'}),null);
  assert.deepEqual(board({mode:'person',zoom:4,color:'unknown'},true),{...standard().board,mode:'person',zoom:4});
  assert.deepEqual(board(null,true),standard().board);
});
test('reject ambiguous names and renamed duplicates including case, spaces and full-width variants',()=>{
  const items=[{name:'Ａ班'},{name:'保全'}];
  for(const s of [null,'  ',' 現場 ','a班','保全','あ'.repeat(33),'\u202Eabc','a\nb','\u200b'])
    assert.throws(()=>nameFor(s,items));
  assert.equal(nameFor('  a班 ',items,0),'a班');
  assert.equal(nameFor('生'.repeat(32),[]).length,32);
});
test('damaged lists never become a partly restored set or a dangling startup selection',()=>{
  for(const raw of ['{}','[]','{','null',text([{name:'週次',view:null}]),text([{name:'現場',view}]),
    text([{name:'週次',view},{name:'週次',view}]),text(Array.from({length:13},(_,i)=>({view,name:String(i)})))])
    assert.throws(()=>decode(raw));
  assert.equal(decode(text([])).start,'');
  assert.equal(decode(text([],'納期管理')).start,'納期管理');
});
test('startup and reset touch the view namespace only, even with a stale tab',t=>{
  const saved=storage(t,text()),seen=read();
  assert.deepEqual(startup(),view);
  const newer=write(seen,{items:[],start:'現場'});
  assert.deepEqual(startup(),builtins[0].view);
  assert.throws(()=>write(seen,seen.state),/別の画面/);
  assert.throws(()=>write(seen,null),/別の画面/);
  assert.equal(read().state.start,'現場');
  write(newer,null);
  assert.equal(startup(),undefined);
  assert.deepEqual([...saved],[['OpenFactoryAPS.v25.staff','[1]']]);
});
test('failed access, damaged JSON and failed writes never silently discard a saved view',t=>{
  const saved=storage(t,'{');
  assert.match(read().error,/読み取れ/);
  assert.equal(startup(),undefined);
  write(read(),null);
  const snap=write(read(),decode(text()));
  global.localStorage.setItem=()=>{throw Error('quota');};
  assert.throws(()=>write(snap,{items:[],start:''}),/保存できません/);
  assert.deepEqual(read(),snap);
  global.localStorage.getItem=()=>{throw Error('unavailable');};
  assert.equal(startup(),undefined);
  assert.match(read().error,/標準ビュー/);
  assert.throws(()=>write(snap,null),/アクセス/);
  assert.equal(saved.size,2);
});
