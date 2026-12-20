'use strict';
const assert=require('node:assert/strict');
function validate(d,p){
  const slots=Object.fromEntries(p.rows.map(r=>[r.key,r]));
  const lanes=d.lanes.map(()=>[]);
  assert.equal(new Set(p.rows.map(r=>r.key)).size,d.jobs.reduce((s,j)=>s+j.ops.length,0));
  assert.equal(slots[d.fixed+'.0'].a,0);
  for(const j of d.jobs){
    let ready=Math.max(j.rel,...j.pred.map(id=>slots[d.by[id].ops.at(-1).key].b));
    for(const op of j.ops){
      const r=slots[op.key];
      assert(r.a>=ready&&r.a>=(p.x.delays[op.key]??0));assert(op.resources.includes(r.m));
      assert.equal(r.b,r.a+r.s+op.min);
      lanes[r.m].push([r,j.group]);ready=r.b;
    }
  }
  for(const [m,machine] of lanes.entries()){
    let end=0,g=d.setup.initial;
    for(const [r,group] of machine.sort(([a],[b])=>a.a-b.a)){
      assert(r.a>=end);
      for(const z of d.stops||[])if(m===z.m)assert(r.b<=z.start||r.a>=z.end);
      const change=d.setup.changes.find(v=>v.m===m&&v.from===g&&v.to===group);
      assert.equal(r.s,!g||g===group?0:change?.minutes??d.setup.defaults[m]);
      end=r.b;g=group;
    }
  }
}
module.exports=validate;
