'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const P=require('../app/engine.js');
const {spawnSync}=require('node:child_process'),fs=require('node:fs');
const {join}=require('node:path');
const cli=join(__dirname,'..','target','release','schedule-core'+(process.platform==='win32'?'.exe':''));
const modulePath=join(__dirname,'..','target','wasm32-unknown-unknown','web','schedule_browser.wasm');

test('independent tiny oracle checks all 24 permutations with the first job pinned',()=>{
  function enumerate(s){
    if(!s.length)return [''];
    return Array.from(s).flatMap(c=>enumerate(s.replace(c,'')).map(end=>c+end));
  }
  const ds={A:[20,25,'X'],B:[15,85,'Y'],C:[25,90,'X'],D:[20,120,'Y'],E:[15,155,'X']};
  const guesses=enumerate('BCDE').map(s=>'A'+s);
  assert.equal(new Set(guesses).size,24);
  const ok=guesses.filter(s=>{
    let t=0,g='X';
    for(const c of s){const [dur,due,kind]=ds[c];t+=dur+(kind===g?0:(g==='X'?20:10));g=kind;if(t>due)return false;}
    return true;
  });
  assert.deepEqual(ok,['ACBDE']);
  const d=P.model('tiny'),base=P.decode(d,d.start);
  for(const m of ['ga','sa','mix','exact'])assert.equal(P.optimize(d,base,base,m).x.order.join(''),ok[0]);
});

const validate=require('../scripts/validate.cjs');
test('fixture matches UI, feasibility and evaluation budget hold under each seed',()=>{
  for(const k of ['factory','tiny']){
    const d=P.model(k),base=P.decode(d,d.start),{by,...model}=d;
    assert.deepEqual(require('../examples/'+k+'.json').model,model);
    for(let seed=0;seed<10;seed++)for(const mode of ['ga','sa','mix']){
      const p=P.optimize(d,base,base,mode,seed,300);
      validate(d,p);assert(P.cmp(p,base)<=0);assert.equal(p.count,300);
    }
  }
});
test('JS checks malformed schedules',()=>{
  const d=P.model(),x=P.copy(d.start);
  x.choice.A32=2;assert.throws(()=>P.decode(d,x),/不適合/);
  x.choice.A32=6;x.delays['E11.0']=1;assert.throws(()=>P.decode(d,x),/固定/);
  x.delays={};d.by.E11.pred=['M08'];assert.throws(()=>P.decode(d,x),/循環/);
});
test('Rust native, Rust WebAssembly and JS agree on 104 runs',{skip:process.env.APS_REQUIRE_COMPARISON!=='true'&&(!fs.existsSync(cli)||!fs.existsSync(modulePath))},()=>{
  const api=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(modulePath))).exports;
  let runs=0;
  for(const [k,manual] of [['factory',false],['factory',true],['tiny',false],['factory','stop']]){
    const d=P.model(k);
    if(manual==='stop')d.stops=[{m:0,start:30,end:90},{m:0,start:80,end:105},{m:7,start:180,end:195}];
    const base=P.decode(d,d.start),{by,...model}=d;
    const x=P.copy(d.start);if(manual===true){x.delays['W21.0']=75;x.choice.A31=6;}
    const init=P.decode(d,x,base);
    for(const protect of [false,true])for(const seed of [0,1,42,4294967295])for(const m of ['ga','sa','mix',...(k==='tiny'?['exact']:[])]){
      const budget=seed===42?1200:300;
      const arg=Buffer.from(JSON.stringify({...require('../examples/'+k+'.json'),model,seed,budget,mode:m,manual:x,protect_lateness:protect}));
      const res=spawnSync(cli,[],{input:arg,encoding:'utf8'});
      assert.equal(res.status,0,res.stderr);
      const rust=JSON.parse(res.stdout);
      const ptr=api.reserve_input(arg.length);new Uint8Array(api.memory.buffer,ptr,arg.length).set(arg);
      const size=api.execute();const wasm=JSON.parse(Buffer.from(api.memory.buffer,api.read_output(),size).toString());
      assert.deepEqual(rust,wasm);validate(d,rust);
      const js=P.optimize(d,init,base,m,seed,budget,protect);
      if(protect)assert(rust.score[1]<=init.score[1]);validate(d,js);
      assert.deepEqual(rust.score,js.score);assert.deepEqual(rust.x,js.x);
      assert.equal(rust.count,js.count);assert.equal(rust.winning,js.winning);
      for(const {key,m,a,s,b} of rust.rows){
        const op=js.ops[key];assert.deepEqual([m,a,s,b],[op.m,op.a,op.s,op.b]);
      }
      runs++;
    }
  }
  assert.equal(runs,104);
});
