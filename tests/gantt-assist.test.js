'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {trace,hits,line}=require('../app/gantt-assist.js');

function snapshot(){
  const order={id:'O1',finish:160,eta:185,due:150,margin:-35,shipping:25};
  const v={state:{clock:0,rules:{overrides:[]}},delivery:{orders:{O1:order},operations:[]},
    worker_closed:{P:[[90,110]]},closed:{0:[[80,95]]}};
  const model={runs:new Map(),tasks:[],groups:new Map([['O1',[]]])};
  function add(id,a,b,lane,inputs=[],key='O1'){
    const t={key,w:{id},r:{a,b,lane,status:'pending'},inputs:new Set(inputs)};
    model.tasks.push(t);
    model.groups.get(key)?.push(t);
    return t;
  }
  const early=add('A',10,60,1),late=add('B',0,80,2);
  const end=add('C',120,160,0,[early,late]);end.r.worker='P';
  const other=add('D',95,120,0,[],'O2');other.r.worker='P';
  return {order,early,late,end,other,add,v,model,report:()=>trace(v,model,'O1')};
}
test('合流では最後の投入元を追い、別製番の同じ区間を二重に数えない',()=>{
  const {report,v}=snapshot(),before=JSON.stringify(v),a=report(),s=a.peak[0];
  assert.deepEqual([...a.path].sort(),['B','C']);
  assert.deepEqual([...a.blocks],['D']);
  assert.equal(s.task.w.id,'C');
  assert.equal(s.wait,40);
  assert.deepEqual(s.evidence.map(e=>e.minutes),[15,20,25]);
  assert.match(s.evidence.at(-1).label,/同じ設備・担当 P/);
  assert.equal(JSON.stringify(v),before);
});
test('開始下限・入荷と実績時点のうち最も遅い時刻より前を設備待ちに含めない',()=>{
  const {v,report}=snapshot();
  v.state.clock=89;
  v.delivery.operations.push({id:'C',material:[{lot:'@1',at:104}]});
  v.state.rules.overrides.push({id:'C',earliest:115});
  const s=report().steps.find(s=>s.task.w.id==='C');
  assert.equal(s.ready,115);assert.equal(s.wait,5);
  assert.equal(s.evidence[0].label,'開始下限');
  assert.equal(s.evidence.find(x=>x.id==='D').minutes,5);
  v.state.rules.overrides=[];
  assert.equal(report().steps.at(-1).ready,104);
});
test('同時完了・同一炉の全投入を追う。分岐先に逆流せず重複しない',()=>{
  const {model,report,add,late,early,end}=snapshot();
  const peer=add('E',120,160,0,[early],'O2');
  end.w.run=peer.w.run='F';model.runs.set('F',[end,peer]);early.r.b=80;
  add('F',90,105,4,[late],'O3');
  add('G',0,160,3);
  const a=report();
  assert.deepEqual([...a.path].sort(),['A','B','C','E','G']);
  assert.equal(a.steps.length,4);
});
test('輸送のみ・良品判定待ち・納入未定・納期内を製造の遅れと混同しない',()=>{
  const {order,report}=snapshot();
  for(const [changes,expected] of [[{due:160,margin:-25},'shipping'],[{due:165,finish:170,eta:195,margin:-30},'release'],
    [{margin:0,due:195},'ok'],[{eta:null,finish:null,margin:null},'unknown']]){
    Object.assign(order,changes);
    const r=report();assert.equal(r.kind,expected);assert.equal(r.peak.length,0);
  }
});
test('工程間の待ちがないときは最も長い作業の同率候補を保持する',()=>{
  const {early,late,end,report}=snapshot();
  early.r.b=10;late.r.b=80;end.r.a=80;
  const r=report();assert.equal(r.peak.length,2);assert.equal(r.peak[0].span,80);
});
test('同時監視の重なりのみを専有とは扱わない',()=>{
  const {other,report}=snapshot();
  other.r.lane=3;
  other.r.team={duties:[{a:98,b:119,worker:'P',shared:true}]};
  assert.equal(report().blocks.size,0);
});
test('矩形に少しでも重なる区間を抽出。複数担当の同一作業は1件。境界だけの接触は除く',()=>{
  const bar=(id,left,top)=>({id,left,top,right:left+8,bottom:top+10});
  const bars=[bar('A',12,20),bar('B',20,20),bar('B',20,34),bar('C',39,24),bar('D',32,40)];
  assert.deepEqual(hits(bars,{left:20,top:10,right:40,bottom:40}),['B','C']);
  assert.deepEqual(hits(bars,{left:24,top:1,right:24,bottom:40}),[]);
});
test('設備ごとの行の中心に工程線を接続する',()=>{
  assert.equal(line(20,30,27,27,10),'M20 27H28');
  assert.match(line(20,50,35,104,37),/^M20 35.*V104H49$/);
});
