'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {join}=require('node:path');
const fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const {walk,daily}=require('../app/trace.js');
const cli=join(__dirname,'..','target','release','schedule-core'+(process.platform==='win32'?'.exe':''));
const wasm=join(__dirname,'..','target','wasm32-unknown-unknown','web','schedule_browser.wasm');
const skip=process.env.APS_REQUIRE_COMPARISON!=='true'&&(!fs.existsSync(cli)||!fs.existsSync(wasm));
let api;
function run(seed,events=[],method='base'){
  api??=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(wasm))).exports;
  const input=Buffer.from(JSON.stringify({schema:'aps.workshop.v1',seed,events,method}));
  const rust=spawnSync(cli,[],{input,encoding:'utf8'});
  assert.equal(rust.status,0,rust.stderr);
  const start=api.reserve_input(input.length);
  new Uint8Array(api.memory.buffer,start,input.length).set(input);
  const len=api.execute();
  const reply=JSON.parse(Buffer.from(api.memory.buffer,api.read_output(),len).toString());
  assert.deepEqual(reply,JSON.parse(rust.stdout));
  return reply;
}
test('channel indices preserve the identity of gathered wires in both directions',{skip},()=>{
  const {state}=run('demo');
  const trace=(root,forward,plan=false)=>new Set(walk(state,root,forward,plan).map(edge=>forward?edge.to:edge.from));
  assert.deepEqual(trace('S1-1',false),new Set(['G1-1','RED-1']));
  assert.deepEqual(trace('S1-2',false),new Set(['G1-1','BLUE-1']));
  const red=trace('RED-1',true);
  for(const key of ['G1-1','S1-1','B1-1','B1-2','A1-1'])assert(red.has(key));
  for(const key of ['S1-2','Q1-1'])assert(!red.has(key));
  assert(trace('RED-1',true,true).has('Q1-1'));
  const parents=trace('A1-1',false);
  for(const key of ['RED-1','BLUE-1','WAF-1','TERM'])assert(parents.has(key));
  assert(!parents.has('B1-2'));
});
test('each optimizer respects actuals, inspection decisions and precedence in both builds',{skip},()=>{
  const held={type:'finish',id:'E2',at:180,counts:[{good:0,hold:1,scrap:0}]};
  const pass={type:'disposition',lot:'E2-1',at:200,good:1,scrap:0,reason:'再検査'};
  for(const method of ['base','ga','sa','mix']){
    const blocked=run('demo',[held],method);
    assert.deepEqual(blocked.schedule.filter(r=>r.status==='blocked').map(r=>r.id),['D2','A2','Q2']);
    const valid=run('demo',[held,pass,{type:'issue',method}],method);
    const entry=id=>valid.schedule.find(r=>r.id===id);
    assert.equal(entry('D2').a,200);
    assert.equal(entry('Q2').b,270);
    assert.equal(entry('E2').b,180);
    const waiting=run('ready',[{type:'issue',method}],method);
    const rows=new Map(waiting.schedule.map(r=>[r.id,r]));
    for(const w of waiting.state.work){
      for(const lot of w.inputs){
        const pred=waiting.state.lots[lot].producer;
        if(pred)assert(rows.get(pred).b<=rows.get(w.id).a);
      }
    }
  }
});
test('production days split a task at 08:00 and preserve the baseline machine',()=>{
  const state={clock:1445,work:[
    {id:'E',spec:{lane:1},baseline_lane:2,baseline:[1420,1460]},
    {id:'D',spec:{lane:1},baseline_lane:1,baseline:[1460,1475]}
  ]};
  const rows=[{id:'E',status:'running',a:1430,b:1450},{id:'D',status:'blocked',a:null,b:null}];
  assert.deepEqual(daily(state,rows),[
    {day:0,lane:1,baseline:0,actual:10,remaining:0},
    {day:0,lane:2,baseline:20,actual:0,remaining:0},
    {day:1,lane:1,baseline:15,actual:5,remaining:5},
    {day:1,lane:2,baseline:20,actual:0,remaining:0}
  ]);
});

test('resource assignments agree across Rust, Wasm, daily loads and the issued reference',{skip},()=>{
  const {events}=JSON.parse(fs.readFileSync(join(__dirname,'..','examples','shifts.json'),'utf8'));
  for(const method of ['base','ga','sa','mix']){
    const {state,schedule}=run('ready',events,method);
    const load=daily(state,schedule);
    const original=load.find(d=>d.lane===3),backup=load.find(d=>d.lane===7);
    assert.equal(original.baseline,120);
    assert.equal(original.remaining,0);
    assert.equal(backup.remaining,135);
    assert.equal(backup.baseline,0);
    const issued=run('ready',[...events,{type:'issue',method}],method);
    assert.deepEqual(daily(issued.state,issued.schedule).find(d=>d.lane===7),
      {day:0,lane:7,baseline:135,actual:0,remaining:135});
    const {id,a:at,lane,worker,tool,family,setup}=schedule.find(r=>r.id==='E2');
    const started=run('ready',[...events,{type:'start',id,at,assigned:{lane,worker,tool,family,setup}}],method);
    assert.equal(started.schedule.find(r=>r.id==='E2').lane,7);
  }
});

test('a furnace cycle consumes one resource interval but keeps distinct wafer traces',{skip},()=>{
  const {events}=JSON.parse(fs.readFileSync(join(__dirname,'..','examples','furnace.json'),'utf8'));
  const load=x=>daily(x.state,x.schedule).find(c=>c.lane===3&&c.day===0);
  const minutes=(baseline,actual,remaining)=>({day:0,lane:3,baseline,actual,remaining});
  for(const method of ['base','ga','sa','mix']){
    const view=run('ready',events,method);
    assert.deepEqual(load(view),minutes(120,0,60));
    const issued=[...events,{type:'issue',method}];
    const baseline=run('ready',issued,method);
    assert.deepEqual(load(baseline),minutes(60,0,60));
    const restored=run('ready',[...issued,{type:'unload_run',id:'RUN01'}],method);
    assert.deepEqual(load(restored),minutes(60,0,120));
    const start={type:'start_run',id:'RUN01',at:0,method,assigned:{lane:3,setup:0,family:'RCP01',worker:null,tool:null}};
    const running=[...issued,start,{type:'forecast_run',id:'RUN01',eta:90}];
    assert.deepEqual(load(run('ready',running,method)),minutes(60,0,90));
    const done=run('ready',[...running,{type:'finish_run',id:'RUN01',at:75,
      results:[{wafer:'WF-002',grade:'scrap'},{wafer:'WF-001',grade:'good'}]}],method);
    assert.deepEqual(load(done),minutes(60,75,0));
    assert.deepEqual(walk(done.state,'E2-1',false).map(e=>e.from),['WAF-2']);
    assert.deepEqual(walk(done.state,'WAF-1',true).map(e=>e.to),['E1-1']);
    assert.deepEqual(done.schedule.filter(r=>r.status==='blocked').map(r=>r.id),['D2','A2','Q2']);
  }
});

const {segments,history:materialHistory}=require('../app/tracking.js');
const removal={type:'unit_order',order:{serial:'SN-1001',action:'disassemble',id:'R1',due:300,inputs:[],reason:'定期点検'}};
const accepted=good=>({good,hold:0,scrap:0});
const replaced=[removal,{type:'start',id:'R1',at:75},
  {type:'finish',id:'R1',at:85,counts:[accepted(800),accepted(800),accepted(1)]},
  {type:'unit_order',order:{serial:'SN-1001',action:'rebuild',id:'A2',due:300,inputs:['R1-1','R1-2','PIN-B'],reason:'端子を交換'}},
  {type:'start',id:'A2',at:85,offsets:{'R1-1':0,'R1-2':0}},
  {type:'finish',id:'A2',at:105,counts:[accepted(1)]}];
test('each reel has exactly one destination per mm across reservations, recovery and rebuilding',{skip},()=>{
  for(let i=0;i<=replaced.length;i++){
    const {state}=run('line',replaced.slice(0,i));
    for(const [root,origin] of [['RED-01',10000],['BLUE-01',20000]]){
      const spans=segments(state,root);
      assert.deepEqual(spans.map(s=>s.from-origin),[0,800,805,2000]);
      assert.deepEqual(spans.map(s=>s.to-origin),[800,805,2000,3000]);
      assert.equal(spans[0].type,['built','built','active','piece','piece','active','built'][i]);
      assert.equal(spans[1].type,'loss');
      assert.equal(spans[2].free,1195);
      assert.equal(spans[3].free,1000);
      assert.equal(materialHistory(state,root,origin+804).at(-1).loss.to,805);
      assert.equal(materialHistory(state,root,origin+805).at(-1).output,'C1-2');
    }
  }
});
test('downstream and upstream traces retain the recovered port and substitution history',{skip},()=>{
  for(const method of ['base','ga','sa','mix']){
    const {state}=run('line',replaced,method);
    const trace=(id,forward)=>new Set(walk(state,id,forward).map(v=>forward?v.to:v.from));
    assert.deepEqual(trace('R1-1',false),new Set(['A1-1','S1-1','C1-1','G1-1','RED-01']));
    assert.deepEqual(trace('PIN-A',true),new Set(['A1-1','R1-3']));
    assert(!trace('A2-1',false).has('PIN-A'));
    assert(trace('A2-1',false).has('PIN-B'));
    assert(!trace('RED-01',true).has('S1-2'));
    assert(!trace('RED-01',true).has('R1-2'));
    assert.deepEqual(materialHistory(state,'RED-01',10100).map(h=>h.w.id),['G1','C1','S1','A1','R1','A2']);
  }
});
test('compact traversal on 8 cycles of ordinary split and merge gives exactly 32 edges',()=>{
  const state={work:[],lots:{ROOT:{producer:null}}};
  let prev='ROOT';
  for(let n=0;n<8;n++){
    const add=(id,kind,inputs,outputs)=>{
      state.work.push({id,inputs,outputs,spec:{kind},end:1});
      outputs.forEach((k,port)=>state.lots[k]={producer:id,port});
    };
    add('CUT'+n,'split',[prev],['L'+n,'R'+n]);
    prev='P'+n;
    add('JOIN'+n,'assemble',['L'+n,'R'+n],[prev]);
  }
  assert.equal(walk(state,'ROOT',true).length,32);
  assert.equal(walk(state,prev,false).length,32);
});
test('reel history distinguishes mixed results and follows an inspection failure',{skip},()=>{
  const {state}=run('line');
  state.lots['A1-1'].counts={good:1,hold:0,scrap:1};
  state.lots['A1-1'].material.qty=2;
  assert.equal(segments(state,'RED-01')[0].type,'mixed');
  const h={item:'ハーネス',qty:1,unit:'組'};
  const qa=run('line',[
    {type:'master',previous:0,spec:{code:'QA',kind:'inspect',name:'検査',minutes:10,lane:6,inputs:[h],outputs:[h]}},
    {type:'plan',id:'Q1',code:'QA',revision:1,inputs:['A1-1'],ticket:'WO',due:180},
    {type:'start',id:'Q1',at:75},{type:'finish',id:'Q1',at:85,counts:[{good:0,hold:0,scrap:1}]}
  ]).state;
  const s=segments(qa,'RED-01')[0];
  assert.deepEqual([s.type,s.id],['scrap','Q1-1']);
  assert.equal(materialHistory(qa,'RED-01',10300).at(-1).w.id,'Q1');
});
