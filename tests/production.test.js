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
