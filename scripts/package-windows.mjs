// Create the tested, offline Windows payload. Never package an entire target/ directory.
import {spawnSync} from 'node:child_process';
import {mkdirSync,copyFileSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';

const windows=process.platform==='win32';
const revision=process.env.GITHUB_SHA;
assert.match(revision??'',/^[0-9a-f]{40}$/);
if(windows)assert.equal(process.arch,'x64');
const binary='schedule-core'+(windows?'.exe':'');
const dir=resolve(windows?'dist/windows':'dist/test-package');
assert(!existsSync(dir),'Use a fresh build directory.');
const files={
  [binary]:'target/release/'+binary,
  'OpenFactoryAPS.html':'dist/board.html',
  'gantt.md':'docs/gantt.md',
  'master-lifecycle.md':'docs/master-lifecycle.md',
  'design-review-v0.25.3.md':'docs/design-review-v0.25.3.md',
  'open-spec.md':'docs/open-spec.md',
  'gui-planning.md':'docs/gui-planning.md',
  'gui-gantt.md':'docs/gui-gantt.md',
  'gui-gantt-explore.md':'docs/gui-gantt-explore.md',
  'gui-benchmarks.md':'docs/gui-benchmarks.md',
  'gui-review.md':'docs/gui-review.md',
  'gui-roadmap.md':'docs/gui-roadmap.md',
  'journal-consistency.md':'docs/journal-consistency.md',
  'review-v025-foundation.md':'docs/review-v025-foundation.md',
  'examples/master-start.xlsx':'examples/master-start.xlsx',
  'examples/master-start.json':'examples/master-start.json',
  'examples/master-change.json':'examples/master-change.json',
  'examples/master-switch.json':'examples/master-switch.json',
  'examples/master-package.schema.json':'examples/master-package.schema.json',
  'examples/lifecycle.json':'examples/lifecycle.json',
  'examples/revisions.json':'examples/revisions.json',
  'optimizer.md':'docs/optimizer.md',
  'examples/optimizer.json':'examples/optimizer.json',
  'revisions.md':'docs/revisions.md',
  'design-review-v0.25.md':'docs/design-review-v0.25.md',
  'revisions-bom.png':'docs/revisions-bom.png',
  'revisions-impact.png':'docs/revisions-impact.png',
  'examples/workforce.json':'examples/workforce.json',
  'roadmap.md':'docs/roadmap.md',
  'CHANGELOG.md':'CHANGELOG.md',
  'design-review-hotfix.md':'docs/design-review-hotfix.md',
  'validation.md':'docs/validation.md',
  'workforce24.png':'docs/workforce24.png',
  'matrix24.png':'docs/matrix24.png',
  'comparison24.png':'docs/comparison24.png',
  'workforce.md':'docs/workforce.md',
  'design-review-v0.24.md':'docs/design-review-v0.24.md',
  'examples/staff.json':'examples/staff.json',
  'examples/dispatch.json':'examples/dispatch.json',
  'planning.md':'docs/planning.md',
  'examples/delivery.json':'examples/delivery.json',
  'examples/delivery-delay.json':'examples/delivery-delay.json',
  'delivery.md':'docs/delivery.md',
  'design-review-v0.21.md':'docs/design-review-v0.21.md',
  'examples/mrp.json':'examples/mrp.json',
  'mrp.md':'docs/mrp.md',
  'design-review-v0.20.md':'docs/design-review-v0.20.md',
  'examples/import.json':'examples/import.json',
  'OpenFactoryAPS_v0.10_import.xlsx':'examples/import.xlsx',
  'examples/cutting-stock.json':'examples/cutting-stock.json',
  'examples/cutting.json':'examples/cutting.json',
  'examples/cutting-cost.json':'examples/cutting-cost.json',
  'cut-cost.md':'docs/cut-cost.md',
  'cutting.md':'docs/cutting.md',
  'design-review-v0.18.md':'docs/design-review-v0.18.md',
  'examples/wire.json':'examples/wire.json',
  'examples/service.json':'examples/service.json',
  'examples/repair.json':'examples/repair.json',
  'service.md':'docs/service.md',
  'design-review-v0.17.md':'docs/design-review-v0.17.md',
  'wire.md':'docs/wire.md',
  'examples/line.json':'examples/line.json',
  'tracking.md':'docs/tracking.md',
  'design-review-v0.15.md':'docs/design-review-v0.15.md',
  'examples/furnace.json':'examples/furnace.json',
  'furnace.md':'docs/furnace.md',
  'examples/shifts.json':'examples/shifts.json',
  'capacity.md':'docs/capacity.md',
  'catalog.md':'docs/catalog.md',
  'examples/replan.json':'examples/replan.json',
  'manufacturing.md':'docs/manufacturing.md',
  'examples/tiny.json':'examples/tiny.json',
  'examples/factory.json':'examples/factory.json',
  'README.md':'docs/windows.md',
  'LICENSE':'LICENSE',
  'THIRD_PARTY_NOTICES.txt':'THIRD_PARTY_NOTICES.txt'
};
mkdirSync(resolve(dir,'examples'),{recursive:true});
for(const [out,source] of Object.entries(files))copyFileSync(source,resolve(dir,out));
// Documents live beside the HTML in the portable ZIP.
for(const name of Object.keys(files).filter(k=>k.endsWith('.md'))){
  const path=resolve(dir,name);
  writeFileSync(path,readFileSync(path,'utf8').replaceAll('](../examples/','](examples/').replaceAll('](docs/','](')
    .replaceAll('](../CHANGELOG.md','](CHANGELOG.md').replaceAll('](windows.md','](README.md')
    .replace(/\]\((?:\.\.\/)?(AGENTS|CONTRIBUTING)\.md/g,'](https://github.com/qtyan0721/OpenFactoryAPS/blob/'+revision+'/$1.md'));
}
for(const name of ['README.md','CHANGELOG.md','roadmap.md','open-spec.md','master-lifecycle.md',
    'gui-roadmap.md','gui-gantt-explore.md','gui-benchmarks.md','design-review-v0.25.3.md']){
  const doc=readFileSync(resolve(dir,name),'utf8');
  for(const [,target] of doc.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)){
    if(!/^https?:/.test(target))assert(Object.hasOwn(files,target),name+' links to missing file '+target);
  }
}
const packaged=readFileSync(resolve(dir,'OpenFactoryAPS.html'),'utf8');
assert.match(packaged,/OpenFactoryAPS <small>0[.]25[.]3<[/]small>/);
assert(!packaged.includes('<script src=')&&!packaged.includes('<link rel="stylesheet"'));
const draft=(id,name)=>[
  {type:'master_draft',id,reason:'試作',package:JSON.parse(readFileSync(resolve(dir,'examples/'+name+'.json'),'utf8'))},
  {type:'master_submit',id},
  {type:'master_review',id,approve:true,reason:'確認済み'}
];
const verify=events=>{
  const r=spawnSync(resolve(dir,binary),[],{cwd:dir,encoding:'utf8',
    input:JSON.stringify({schema:'aps.workshop.v1',seed:'blank',method:'base',events})});
  assert.equal(r.status,0,r.stderr);
  return JSON.parse(r.stdout);
};
const lifecycle=JSON.parse(readFileSync(resolve(dir,'examples/lifecycle.json'),'utf8'));
const stock=lifecycle.events.find(e=>e.type==='import'&&e.batch.receipts);
assert(stock);
const demand={type:'mrp_plan',plan:{policies:[],demands:[{id:'J2',kind:'route',route:'HAR',
  revision:2,sets:10,due:540,context:{product:'FIN',site:'JP1',date:'2026-07-01'}}]}};
const revisionPlan=verify([...draft('R1','master-start'),stock,...draft('R2','master-switch'),demand]);
assert.equal(revisionPlan.state.control.windows.HAR1.to,'2026-06-30');
assert.equal(revisionPlan.state.control.windows.FIT2.from,'2026-07-01');
assert.equal(revisionPlan.state.rules.shifts.length,2);
assert.deepEqual(['TERM','SEAL'].map(k=>revisionPlan.mrp.items[k].suggested),[5,2]);
assert.equal(revisionPlan.state.lots.TERM01.reserved,0);
assert.equal(revisionPlan.state.lots.TERM01.consumed,0);
const nextYear=verify([...draft('R1','master-start'),...draft('R2','master-change')]);
assert.equal(nextYear.state.control.windows.HAR2.from,'2027-01-01');
for(const [name,score] of [['factory',[0,0,35,9,410]],['tiny',[0,0,30,4,125]]]){
  const result=spawnSync(resolve(dir,binary),['examples/'+name+'.json'],{cwd:dir,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).score,score);
}
for(const [name,expected] of [['delivery',[60,105,130]],['delivery-delay',[-90,-35,0]]]){
  const result=spawnSync(resolve(dir,binary),['examples/'+name+'.json'],{cwd:dir,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const impact=JSON.parse(result.stdout).delivery;
  assert.deepEqual(['H101','H102','H103'].map(id=>impact.orders[id].margin),expected);
  assert.equal(impact.operations.length,9);
}
// Check both inputs in the offline guide with the unmodified production CLI.
const comparison=JSON.parse(readFileSync(resolve(dir,'examples/optimizer.json'),'utf8'));
assert.equal(verify(comparison.events).delivery.orders.J0.eta,70);
comparison.events[2].rules.overrides.push({id:'J0-1-S0',lane:1});
assert.equal(verify(comparison.events).delivery.orders.J0.eta,45);
const mixed=spawnSync(resolve(dir,binary),['examples/revisions.json'],{cwd:dir,encoding:'utf8'});
assert.equal(mixed.status,0,mixed.stderr);
const revisions=JSON.parse(mixed.stdout);
for(const [id,worker,tool] of [['OLD-1-A','A','J1'],['NEW-1-A','B','J2']]){
  const op=revisions.schedule.find(r=>r.id===id);
  assert.deepEqual([op.worker,op.tool],[worker,tool]);
}
assert.deepEqual(revisions.state.catalog.routes.HAR.map(d=>d.bom.T.qty),[2,3]);
assert.equal(revisions.state.catalog.issued_conditions.NEW.A.requirement.revision,2);
const workforce=spawnSync(resolve(dir,binary),['examples/workforce.json'],{cwd:dir,encoding:'utf8'});
assert.equal(workforce.status,0,workforce.stderr);
const crew=JSON.parse(workforce.stdout);
assert.equal(crew.workforce.minutes,366);
assert.equal(crew.workforce.total,41124);
assert.equal(crew.schedule.find(r=>r.id==='E1').team.duration,75);
const personnel=spawnSync(resolve(dir,binary),['examples/staff.json'],{cwd:dir,encoding:'utf8'});
assert.equal(personnel.status,0,personnel.stderr);
const staff=JSON.parse(personnel.stdout);
assert.equal(Object.keys(staff.worker_closed).length,6);
assert.equal(staff.schedule.length,40);
assert.equal(staff.schedule.filter(r=>r.worker).length,35);
assert.equal(staff.schedule.find(r=>r.id==='H104-1-A').a-staff.schedule.find(r=>r.id==='H104-1-C').b,65);
const dispatch=spawnSync(resolve(dir,binary),['examples/dispatch.json'],{cwd:dir,encoding:'utf8'});
assert.equal(dispatch.status,0,dispatch.stderr);
const board=JSON.parse(dispatch.stdout);
assert.equal(board.schedule.length,40);
assert.deepEqual(Object.values(board.delivery.orders).map(o=>o.margin).filter(m=>m<0),[-25,-45,-10]);
assert.deepEqual(board.route_lanes['H104-1-A'],[5,9]);
const recovery=spawnSync(resolve(dir,binary),[],{cwd:dir,encoding:'utf8',
  input:JSON.stringify({schema:'aps.workshop.v1',seed:'dispatch',method:'base',
    events:[{type:'mrp_rebind',job:'H104-1-G',supply:'IN-04',lot:'R-01'}]})});
assert.equal(recovery.status,0,recovery.stderr);
assert.deepEqual(Object.values(JSON.parse(recovery.stdout).delivery.orders).map(o=>o.margin),[15,20,20,5,10,25,55,65]);
const material=spawnSync(resolve(dir,binary),['examples/mrp.json'],{cwd:dir,encoding:'utf8'});
assert.equal(material.status,0,material.stderr);
const report=JSON.parse(material.stdout).mrp.items;
assert.deepEqual([report.RED.rows[1].net,report.RED.suggested,report.TERM.suggested],[1500,2000,20]);
const result=spawnSync(resolve(dir,binary),['examples/import.json'],{cwd:dir,encoding:'utf8'});
assert.equal(result.status,0,result.stderr);
const expanded=JSON.parse(result.stdout);
assert.equal(expanded.schedule.length,14);
assert.equal(expanded.state.lots['ST-RED'].reserved,2000);
assert.equal(expanded.schedule.at(-1).b,190);
const replan=spawnSync(resolve(dir,binary),['examples/replan.json'],{cwd:dir,encoding:'utf8'});
assert.equal(replan.status,0,replan.stderr);
const schedule=JSON.parse(replan.stdout).schedule;
assert.equal(schedule.find(r=>r.id==='E2').b,210);
assert.equal(schedule.find(r=>r.id==='Q2').b,280);
const shifts=spawnSync(resolve(dir,binary),['examples/shifts.json'],{cwd:dir,encoding:'utf8'});
assert.equal(shifts.status,0,shifts.stderr);
const tasks=JSON.parse(shifts.stdout).schedule;
assert.equal(tasks.find(r=>r.id==='E2').lane,7);
assert.equal(tasks.find(r=>r.id==='E1').setup,15);
assert.equal(tasks.find(r=>r.id==='Q2').b,275);
const line=spawnSync(resolve(dir,binary),['examples/line.json'],{cwd:dir,encoding:'utf8'});
assert.equal(line.status,0,line.stderr);
const tracking=JSON.parse(line.stdout).state.tracking;
assert.equal(tracking.lengths['C1-2'][0].from,10805);
assert.equal(tracking.units['SN-1001'][0].work,'A1');
assert.equal(tracking.parts.A1[2].identity,'PIN-A#1');
assert.equal(tracking.losses.C1[0].to,805);
const rolls=spawnSync(resolve(dir,binary),['examples/cutting-stock.json'],{cwd:dir,encoding:'utf8'});
assert.equal(rolls.status,0,rolls.stderr);
assert.equal(Object.keys(JSON.parse(rolls.stdout).state.tracking.lengths).length,4);
const preview=spawnSync(resolve(dir,binary),['examples/cutting.json'],{cwd:dir,encoding:'utf8'});
assert.equal(preview.status,0,preview.stderr);
const {choices}=JSON.parse(preview.stdout).cutting;
assert.deepEqual(choices.map(c=>[c.cost.loss,c.cost.delay]),[[70,2],[40,10],[95,0]]);
const register=spawnSync(resolve(dir,binary),[],{cwd:dir,encoding:'utf8',
  input:JSON.stringify({schema:'aps.workshop.v1',seed:'cutting',method:'base',
    events:[{type:'cut_plan',plan:choices[0].plan}]})});
assert.equal(register.status,0,register.stderr);
const planned=JSON.parse(register.stdout).state;
assert.equal(planned.lots['R-04'].reserved,960);
assert.equal(planned.lots['R-04'].consumed,0);
assert.equal(planned.cutting.outputs['NEST1-01-2'].ticket,'A-101');
const costs=spawnSync(resolve(dir,binary),['examples/cutting-cost.json'],{cwd:dir,encoding:'utf8'});
assert.equal(costs.status,0,costs.stderr);
const priced=JSON.parse(costs.stdout).cutting.choices;
assert.deepEqual(priced.map(t=>t.plan.estimate.total),[6390250,6904000,6601750,6490250]);
assert.deepEqual(priced[0].plan.slots,[[0,26,2],[0,14,8]]);
const confirmed=spawnSync(resolve(dir,binary),[],{cwd:dir,encoding:'utf8',
  input:JSON.stringify({schema:'aps.workshop.v1',seed:'cutcost',method:'base',
    events:[{type:'cut_plan',plan:priced[0].plan}]})});
assert.equal(confirmed.status,0,confirmed.stderr);
const parallel=JSON.parse(confirmed.stdout);
assert.deepEqual(parallel.schedule.map(r=>[r.a,r.b,r.lane]),priced[0].plan.slots);
assert.deepEqual(parallel.state.cutting.batches.COST1.estimate,priced[0].plan.estimate);
const wire=spawnSync(resolve(dir,binary),['examples/wire.json'],{cwd:dir,encoding:'utf8'});
assert.equal(wire.status,0,wire.stderr);
const cut=JSON.parse(wire.stdout).state.tracking;
assert.deepEqual(cut.lengths['MID1-2'].map(s=>[s.root,s.from,s.to,s.reverse]),[
  ['RED-01',11305,11805,true],['BLUE-01',21305,21805,true]]);
assert.equal(cut.losses.MID1.length,2);
assert.equal(cut.lengths['END1-1'][0].from,11555);
assert.equal(cut.lengths['END1-1'][0].grid.size,245);
for(const name of ['service','repair']){
  const res=spawnSync(resolve(dir,binary),['examples/'+name+'.json'],{cwd:dir,encoding:'utf8'});
  assert.equal(res.status,0,res.stderr);
  const {state,schedule}=JSON.parse(res.stdout),t=state.tracking;
  assert.equal(t.parts.P1[1].identity,'EXT:PCB-0742');
  assert.equal(t.parts.P1[0].child_work,'A1');
  assert.equal(schedule.find(r=>r.id==='P9').status,'blocked');
  if(name==='repair'){
    assert.equal(t.kept['D1-3'],'SYS-1001');
    assert.equal(state.lots['D1-2'].counts.hold,1);
    assert.equal(t.parts.B1[1].identity,'EXT:PCB-0801');
    assert.equal(t.parts.B1[2].use_no,1);
  }
}
const furnace=spawnSync(resolve(dir,binary),['examples/furnace.json'],{cwd:dir,encoding:'utf8'});
assert.equal(furnace.status,0,furnace.stderr);
const batch=JSON.parse(furnace.stdout);
for(const id of ['E1','E2']){
  const r=batch.schedule.find(v=>v.id===id);
  assert.deepEqual([r.a,r.b,r.lane,r.family],[0,60,3,'RCP01']);
  assert.equal(batch.state.lots[id+'-1'].producer,id);
}
assert.equal(batch.schedule.find(r=>r.id==='Q2').b,165);
writeFileSync(resolve(dir,'BUILD.txt'),'OpenFactoryAPS\nhttps://github.com/qtyan0721/OpenFactoryAPS/commit/'+revision+'\n');
const sums=[...Object.keys(files),'BUILD.txt'].sort().map(name=>
  createHash('sha256').update(readFileSync(resolve(dir,name))).digest('hex')+'  '+name);
writeFileSync(resolve(dir,'SHA256SUMS.txt'),sums.join('\n')+'\n');
console.log('Validated bundled examples and both master cutovers on',process.platform,process.arch);
