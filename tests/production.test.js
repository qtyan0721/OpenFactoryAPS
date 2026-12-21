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
function run(seed,events=[],method='base',cut_preview,mrp_preview){
  api??=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(wasm))).exports;
  const input=Buffer.from(JSON.stringify({schema:'aps.workshop.v1',seed,events,method,cut_preview,mrp_preview}));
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

const {position,spanOf,rank}=require('../app/tracking.js');
const wireEvents=JSON.parse(fs.readFileSync(join(__dirname,'..','examples','wire.json'),'utf8')).events;
test('four solvers preserve the physical length and the original interval in both builds',{skip},()=>{
  for(const method of ['base','ga','sa','mix']){
    const {state}=run('line',wireEvents,method);
    const seq=segments(state,'RED-01');
    assert.deepEqual(seq.map(s=>s.from),[10000,10800,10805,11300,11305,11553,11555,11805,11810,12000]);
    assert.equal(seq.find(s=>s.id==='END1-1').local,245);
    assert.equal(materialHistory(state,'RED-01',11555).at(-1).offset,244);
    assert.equal(materialHistory(state,'RED-01',11804).at(-1).offset,0);
    assert.equal(materialHistory(state,'BLUE-01',21805).at(-1).loss.to,195);
  }
});
test('both reels remain a partition through every planning and execution event',{skip},()=>{
  for(let i=0;i<=wireEvents.length;i++){
    const {state}=run('line',wireEvents.slice(0,i));
    for(const [root,origin] of [['RED-01',10000],['BLUE-01',20000]]){
      let edge=origin;
      for(const s of segments(state,root)){
        assert.equal(s.from,edge);
        assert(s.to>s.from);
        edge=s.to;
      }
      assert.equal(edge,origin+3000);
    }
  }
});
test('rank individual remnants by exact fit, shortest feasible length, then whole roll use',{skip},()=>{
  const {state}=run('line',wireEvents);
  const list=(n,k)=>rank(state,'2芯束線',n,k,2);
  assert.deepEqual(list(190,5).map(v=>v.left),[190,243,245,495]);
  assert.equal(list(190,5)[0].exact,true);
  assert.deepEqual(list(241,4).map(v=>v.left),[495]);
  assert.equal(list(496,0).length,0);
  assert.equal(rank(state,'2芯束線',100,5,1).length,0);
  const held=state.lots['MID1-1'];
  held.reserved+=10;
  assert.equal(list(190,5)[0].left,243);
  held.reserved-=10;
  held.counts.hold=190;held.counts.good=0;
  assert.equal(list(190,5)[0].left,243);
});
test('scaled reversed remnants lose material from the high coordinate and retain grid phase',{skip},()=>{
  const cut={code:'SM',name:'端部検査',kind:'inspect',lane:6,minutes:5,
    inputs:[{item:'2芯束線',unit:'mm',qty:100}],outputs:[{item:'2芯束線',unit:'mm',qty:100}]};
  const events=wireEvents.slice(0,9).concat([
    {type:'master',previous:0,spec:cut},
    {type:'plan',id:'SM1',code:'SM',ticket:'WO-1',revision:1,due:180,inputs:['LEN1-1']},
    {type:'start',id:'SM1',at:110,offsets:{'LEN1-1':0}}]);
  const {state}=run('line',events);
  const residual=segments(state,'RED-01').find(s=>s.id==='LEN1-1');
  assert.deepEqual([residual.from,residual.to,residual.local,residual.free],[11305,11703,390,390]);
  assert.equal(materialHistory(state,'RED-01',11703).at(-1).offset,99);
  assert.equal(materialHistory(state,'RED-01',11702).at(-1).output,'LEN1-1');
});
test('rounding and inverse coordinates at the maximum accepted reel length',()=>{
  const s={root:'L',from:1000000000,to:1999999999,reverse:true,grid:{stock:999999999,length:1000000000,start:0,size:1000000000}};
  assert.equal(spanOf(s,0,500000000).from,1500000000);
  assert.equal(position(s,1999999998),0);
  assert.equal(position(s,1000000000),999999999);
  const f={...s,reverse:false};
  assert.equal(position(f,1000000000),0);
  assert.equal(spanOf(f,500000000,1).from,1500000000);
});

const Assembly=require('../app/assembly.js');
const repair=JSON.parse(fs.readFileSync(join(__dirname,'..','examples','repair.json'),'utf8')).events;
test('serial lookup crosses subassembly and intermediate wire lots but not sibling channels',{skip},()=>{
  const {state}=run('service'),data=Assembly.index(state);
  assert.deepEqual(data.expand('P1').map(x=>x.position),['1','1.1','1.2','1.3','2','3']);
  for(const key of ['PIN-A#1','C1-1','G1-1','S1-1','RED-01']){
    assert.deepEqual(data.impact(key).filter(v=>v.active).map(v=>v.sn).sort(),['SN-1001','SYS-1001']);
  }
  assert.deepEqual(data.impact('RED-01').find(v=>v.sn==='SYS-1001').places,['1.1']);
  assert.equal(data.impact('PCB-074').length,0);
  assert.equal(data.impact('pcb-0742')[0].status,'組付済');
  assert.equal(data.impact('PCB-0912')[0].status,'計画引当');
});
test('detached, retained, in-progress and proposed parts remain distinct across two repairs',{skip},()=>{
  const partial=Assembly.index(run('service',repair.slice(0,3)).state);
  for(const id of ['D1-1','D1-3','SN-1001'])assert.equal(partial.impact(id)[0].status,'取付維持');
  assert.equal(partial.impact('PCB-0742')[0].status,'取外済');
  const planned=Assembly.index(run('service',repair.slice(0,4)).state);
  assert.equal(planned.impact('PCB-0801')[0].status,'計画引当');
  const events=[...repair,{type:'unit_order',order:{...repair[0].order,id:'D2',remove:[3]}},{type:'start',id:'D2',at:135}];
  const second=Assembly.index(run('service',events).state);
  assert.equal(second.impact('PCB-0742')[0].status,'取外済');
  assert.equal(second.impact('PCB-0801')[0].status,'取付維持');
  assert.equal(second.impact('CASE-01#1')[0].status,'分解中');
});
test('shortage excludes retained parts, pending receipts and cleared holds',{skip},()=>{
  const rows=Assembly.forecast(run('service',repair.slice(0,4)));
  assert.equal(rows[0].id,'Q9-1');
  assert.equal(rows[0].held,1);
  assert.equal(rows[0].shortage,1);
  assert.equal(rows.find(r=>r.id==='A9-1').status,'前工程待ち');
  assert(!rows.some(r=>r.id.startsWith('D1-')));
  const cleared=run('service',[{type:'disposition',lot:'Q9-1',at:105,good:1,scrap:0,reason:'再検査'}]);
  assert.equal(Assembly.forecast(cleared).find(r=>r.id==='Q9-1').status,'引当済');
});
test('dispatch modes agree between native and WebAssembly during board replacement',{skip},()=>{
  for(const method of ['base','ga','sa','mix']){
    const v=run('service',repair,method);
    const data=Assembly.index(v.state);
    assert.equal(data.impact('PCB-0801')[0].active,true);
    assert.equal(data.impact('PCB-0742')[0].active,false);
    assert.equal(data.expand('B1').find(p=>p.position==='1.3').p.identity,'PIN-A#1');
    assert.equal(v.state.tracking.parts.B1[2].use_no,1);
  }
});

const cutExample=JSON.parse(fs.readFileSync(join(__dirname,'..','examples','cutting.json'),'utf8')).cut_preview;
test('cut assignments and cost are reproducible between native and WebAssembly for every scheduler',{skip},()=>{
  for(const method of ['base','ga','sa','mix']){
    const preview=run('cutting',[],method,cutExample);
    assert.equal(preview.state.lots['R-04'].reserved,0);
    assert.equal(preview.revision,0);
    for(const t of preview.cutting.choices){
      const events=[{type:'cut_plan',plan:t.plan}];
      const r=run('cutting',events,method);
      assert.equal(r.revision,1);
      assert.deepEqual(r.schedule.map(s=>[s.a,s.b,s.lane]),t.plan.slots);
      assert.equal(t.cost.loss+t.cost.product+t.cost.remnant,t.cost.input);
      assert.equal(t.cost.score,t.cost.loss+cutExample.mm_per_minute*(t.cost.delay+t.cost.extra_delay));
    }
  }
});
test('the same millimetre belongs to only one bucket after a cut',{skip},()=>{
  const t=run('cutting',[],'base',cutExample).cutting.choices[0];
  const events=[{type:'cut_plan',plan:t.plan},{type:'start',id:'NEST1-01',at:0,offsets:{'R-04':0}},
    {type:'finish',id:'NEST1-01',at:16,counts:[{good:0,hold:0,scrap:20},{good:600,hold:0,scrap:0},{good:330,hold:0,scrap:0}]}];
  const s=run('cutting',events).state,rows=segments(s,'R-04');
  assert.deepEqual(rows.map(v=>[v.from,v.to,v.type]),[[40000,40020,'scrap'],[40020,40025,'loss'],[40025,40625,'piece'],[40625,40630,'loss'],[40630,40960,'piece']]);
  const lots=stockOf(s);
  function stockOf(state){return require('../app/tracking.js').stock(state).map(l=>l.id);}
  assert(!lots.includes('NEST1-01-2'));
  assert(lots.includes('NEST1-01-3'));
});

const priced=require('../examples/cutting-cost.json').cut_preview;
test('priced multi-machine cuts agree between CLI and browser and survive replay',{skip},()=>{
  for(const method of ['base','ga','sa','mix']){
    const result=run('cutcost',[],method,priced);
    const picked=result.cutting.choices[0],p=picked.plan;
    assert.equal(p.estimate.total,6390250);
    assert.deepEqual(p.slots,[[0,26,2],[0,14,8]]);
    const log=[{type:'cut_plan',plan:p}];
    const saved=run('cutcost',log,method);
    assert.deepEqual(saved.schedule.map(r=>[r.a,r.b,r.lane]),p.slots);
    assert.deepEqual(saved.state.cutting.batches.COST1,p);
    const release=run('cutcost',log.concat({type:'cancel_cuts',id:'COST1'}),method);
    assert.equal(release.state.lots['R-03'].reserved,0);
    assert.equal(release.state.lots['R-04'].reserved,0);
  }
});
test('on-time filter excludes a late baseline even with zero delay charge',{skip},()=>{
  const q=structuredClone(priced);
  Object.assign(q.costing,{on_time_only:true,order_rates:{},late_per_min:0});
  const result=run('cutcost',[],'base',q);
  assert.ok(result.cutting.late_rejected>0);
  assert.ok(result.cutting.choices.some(t=>t.goals.includes('primary')));
  for(const choice of result.cutting.choices){
    assert.equal(choice.cost.delay+choice.cost.extra_delay,0);
    assert.equal(choice.plan.estimate.delay,0);
    if(choice.goals.includes('primary')){
      assert.equal(choice.cost.reels,3);
      assert.equal(choice.plan.estimate.total,6767500);
    }
  }
});

test('MRP trial, supply, partial receipt and cancellation agree across native and WebAssembly',{skip},()=>{
  for(const method of ['base','ga','sa','mix']){
    const base=run('mrp',[],method);
    const plan=base.state.mrp.plan;
    plan.demands[0].sets=5;
    const trial=run('mrp',[],method,undefined,plan);
    assert.equal(trial.mrp.trial,true);
    assert.equal(trial.state.mrp.plan.demands[0].sets,4);
    assert.equal(trial.mrp.items.RED.suggested,3000);
    const log=[{type:'mrp_plan',plan},{type:'mrp_supply',id:'N',item:'RED',qty:3000,at:180},
      {type:'mrp_receive',id:'N',lot:'NEW',qty:1500,at:60}];
    const received=run('mrp',log,method);
    assert.equal(received.mrp.items.RED.suggested,0);
    assert.equal(received.mrp.items.RED.free,4500);
    assert.equal(received.mrp.items.RED.rows[1].single_lot_risk,true);
    const cancelled=run('mrp',[...log,{type:'mrp_cancel',id:'N'}],method);
    assert.equal(cancelled.mrp.items.RED.suggested,2000);
    assert.equal(cancelled.state.lots.NEW.counts.good,1500);
  }
});

test('receipt delays and constrained tentative operations agree across native and WebAssembly',{skip},()=>{
  for(const method of ['base','ga','sa','mix']){
    const log=[{type:'mrp_reschedule',id:'IN-101',at:150}];
    const v=run('delivery',log,method);
    const impact=v.delivery;
    assert.equal(impact.operations.length,9);
    assert.equal(impact.operations[0].path,'direct');
    assert.equal(impact.operations[1].path,'successor');
    assert.equal(impact.orders.H103.forecast,true);
    assert.equal(impact.capacity.items.RED.gross,1000);
    if(method==='base')assert.deepEqual(Object.values(impact.orders).map(o=>o.margin),[-90,-35,0]);
    const overdue=run('delivery',[...log,{type:'mrp_time',at:151}],method);
    assert.equal(overdue.delivery.orders.H101.eta,null);
    assert.equal(overdue.delivery.orders.H103.eta,null);
    assert.equal(overdue.mrp.items.RED.shortages['@IN-101'],1000);
    const actual=run('delivery',[...log,{type:'mrp_receive',id:'IN-101',lot:'RED-X',qty:2000,at:155}],method);
    assert.equal(actual.state.work[0].inputs[0],'RED-X');
    assert.ok(actual.delivery.operations[0].a>=155);
  }
});

test('dispatch recovery uses available material once and agrees in native and WebAssembly',{skip},()=>{
  const P=require('../app/planning.js');
  const v=run('dispatch');
  const list=free=>P.candidates(v,'H104',l=>l.id==='R-01'?free:0);
  assert(!list(999).some(x=>x.cmd.type==='mrp_rebind'));
  const choices=list(1000);
  assert(choices.length<=12&&choices.some(x=>x.cmd.type==='rules'));
  const cmd=choices.find(x=>x.cmd.type==='mrp_rebind').cmd;
  assert.deepEqual(cmd,{type:'mrp_rebind',job:'H104-1-G',supply:'IN-04',lot:'R-01'});
  const next=run('dispatch',[cmd]);
  assert.equal(P.score(v).minutes,80);
  assert.deepEqual(P.score(next,v),{unknown:0,blocked:0,late:0,minutes:0,changed:25,setup:30});
  assert.equal(P.differences(v,next).changed.length,5);
  const assign=P.condition(v,[{id:'H104-1-A',lane:9}]);
  for(const method of ['base','ga','sa','mix']){
    const out=run('dispatch',[assign],method);
    assert.equal(out.schedule.find(r=>r.id==='H104-1-A').lane,9);
  }
});

test('people, waits and batch edits agree in Rust and the offline build',{skip},()=>{
  const G=require('../app/gantt.js'),P=require('../app/planning.js');
  const v=run('staff'),model=P.index(v),by=id=>model.by.get(id);
  const visible=new Set([by('H104-1-A')]);
  const {rows,notAssigned}=G.people(v,model,new Set(model.tasks));
  assert.deepEqual(rows.map(r=>r.person),['P01','P02','P03','P04','P05','P06']);
  assert.equal(notAssigned.record.length,5);
  assert.equal(notAssigned.blocked.length+notAssigned.automatic.length,0);
  assert.equal(rows.flatMap(r=>r.bars).length,35);
  const p=G.people(v,model,visible).rows[0];
  assert.equal(p.bars.length,0);
  assert.deepEqual(G.utilization(p,0,1440),{used:420,available:615,setup:0,pct:68,conflict:false});
  const open=G.openings(p,0,1440,v.state.clock);
  assert.equal(open.reduce((sum,[a,b])=>sum+b-a,0),120);
  assert.deepEqual(G.openings(p,0,30,80),[]);
  assert.deepEqual(G.openings({hasShift:true,closed:[[0,5],[40,60],[80,200]],all:[{r:{a:35,b:42}}]},0,100,20),[[20,35],[60,80]]);
  assert.deepEqual(G.qualified(v,by('H104-1-A')),['P01','P02']);
  const links=G.waits(model.tasks);
  assert.equal(links.length,32);
  assert.equal(links.find(l=>l.t===by('H104-1-A')).minutes,65);
  assert.equal(links.find(l=>l.pred===by('H104-1-A')).minutes,20);
  const ids=['H104-1-A','H104-1-I'];
  for(const invalid of [[],[...ids,ids[0]],['H101-1-A'],['?']])assert.throws(()=>G.batch(v,model,invalid,30));
  for(const n of [NaN,0,1.5,-330,44640])assert.throws(()=>G.batch(v,model,ids,n));
  for(const resource of [{lane:9},{worker:'P01'}])assert.throws(()=>G.batch(v,model,ids,0,resource));
  const edit=P.condition(v,G.batch(v,model,ids,30));
  assert.equal(edit.rules.overrides.length,v.state.rules.overrides.length+2);
  const after=run('staff',[edit]);
  for(const id of ids)assert.ok(P.index(after).by.get(id).r.a>=by(id).r.a+30);
  const undo={type:'undo_plan',target:1},redo={type:'redo_plan',target:1};
  assert.deepEqual(run('staff',[edit,undo]).schedule,v.schedule);
  assert.deepEqual(run('staff',[edit,undo,redo]).schedule,after.schedule);
  const swap=P.condition(v,G.batch(v,model,[ids[0]],0,{worker:'P01'}));
  for(const method of ['base','ga','sa','mix']){
    const changed=run('staff',[swap],method);
    const a=P.index(changed).by.get(ids[0]);
    assert.equal(a.r.worker,'P01');assert.equal(a.changed,true);
    assert.equal(a.w.baseline_assignment.worker,'P02');
  }
});

test('phase crews, shared attention, cost search and start agree in native and WebAssembly',{skip},()=>{
  const G=require('../app/gantt.js'),P=require('../app/planning.js');
  const v=run('workforce'),m=P.index(v);
  const {rows}=G.people(v,m,new Set(m.tasks)),row=id=>rows.find(w=>w.person===id);
  assert.equal(P.pack(row('P03').bars).length,2);
  assert.equal(G.utilization(row('P03'),0,360).used,30);
  assert.equal(G.utilization(row('P02'),0,360).used,70);
  assert.equal(v.workforce.total,41124);
  for(const method of ['ga','sa','mix']){
    const result=run('workforce',[],method);
    assert.ok(result.workforce.total<=v.workforce.total);
    assert.equal(result.workforce.blocked,0);
  }
  const {lane,tool,family,worker,setup,team}=v.schedule.find(r=>r.id==='E1');
  const started=run('workforce',[{type:'start',at:0,id:'E1',method:'base',assigned:{lane,tool,family,worker,setup,team}}]);
  assert.equal(started.state.work.find(w=>w.id==='E1').start,0);
  assert.deepEqual(started.schedule.find(w=>w.id==='E1').team,team);
});

test('mixed production replay agrees on the BOM, order history and assignments',{skip},()=>{
  const conditions=run('revisions').state.rules;
  conditions.processes.find(p=>p.revision===2).tool='J3';
  for(const method of ['base','ga','sa','mix']){
    const result=run('revisions',[{type:'rules',rules:conditions}],method);
    assert.deepEqual(result.schedule.filter(r=>r.id.endsWith('-A')).map(r=>r.tool).sort(),['J1','J3']);
    const c=result.state.catalog;
    assert.equal(c.issued_conditions.NEW.A.requirement.tool,'J2');
    assert.equal(c.routes.HAR[1].inputs.length,4);
  }
});

test('revised and cancelled work changes live usage without rewriting the order at issue',{skip},()=>{
  const m=require('../app/masters.js');
  const commands=[
    {type:'import',batch:{receipts:[{lot:'T02',item:'TERM',qty:20}]}},
    {type:'revise',id:'NEW-1-A',revision:1,inputs:['W01','T02'],due:90}
  ];
  const v=run('revisions',commands);
  const c=v.state.catalog;
  assert.equal(c.orders.NEW.lots.T,'T01');
  assert.equal(c.orders.NEW.revision,2);
  assert.equal(v.state.lots.T01.reserved,2);
  assert.equal(v.state.lots.T02.reserved,2);
  assert.equal(m.usage(v.state,'FIT',2).pending.length,0);
  assert.deepEqual(m.usage(v.state,'FIT',1).pending.map(w=>w.id),['NEW-1-A']);
  assert.deepEqual(m.materialUsage(v.state,'圧着端子').reserved.map(x=>x.ref),['T01','T02']);
  for(const id of ['NEW-1-I','NEW-1-A','OLD-1-I','OLD-1-A'])commands.push({type:'cancel',id});
  const cancelled=run('revisions',commands);
  assert.equal(cancelled.state.work.length,0);
  assert.equal(m.materialUsage(cancelled.state,'圧着端子').reserved.length,0);
  assert.deepEqual(cancelled.state.catalog.orders,c.orders);
  assert.deepEqual(cancelled.state.catalog.issued_conditions,c.issued_conditions);
});

test('approved engineering changes, dated three-level BOM and machine calendar agree across kernels',{skip},()=>{
  const actions=[
    {type:'master_review',id:'R002',approve:true,reason:'試作確認'},
    {type:'master_draft',id:'CAL',reason:'勤務見直し',package:{calendars:[{machine:'MC06',shifts:[[60,540]]}],shorten:[{id:'HAR2',to:'2027-12-31'}]}},
    {type:'master_submit',id:'CAL'},
    {type:'master_review',id:'CAL',approve:true,reason:'確認'},
    {type:'mrp_plan',plan:{policies:[],demands:[{kind:'route',id:'JOB',route:'HAR',revision:2,sets:10,due:500,context:{site:'JP1',product:'FIN',date:'2027-01-01'}}]}}
  ];
  const v=run('lifecycle',actions);
  assert.equal(v.state.control.windows.HAR2.to,'2027-12-31');
  assert.equal(v.state.rules.shifts.find(s=>s.lane===5).start,60);
  assert.deepEqual(['TERM','SEAL'].map(id=>v.mrp.items[id].gross),[40,10]);
  assert.equal(v.state.lots.TERM01.reserved,0);
});
