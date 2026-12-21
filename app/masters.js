'use strict';
// Read-only projections of versioned Rust data. Never infer purchasing
// demand from intermediate lots, or merge two slots for the same part.
const MasterData=(()=>{
  const engine=typeof module!=='undefined'&&module.exports?require('./planning.js'):Planning;
  const scope=p=>p?.revision?'版専用':p?'共通':'未設定';
  const options=specs=>specs.map((m,i)=>[i+1,'第 '+(i+1)+' 版　'+m.name]).reverse().concat([[0,'共通（専用設定のない版）']]);
  function describe(p,lanes){
    if(!p)return '追加条件なし';
    const parts=['資格 '+(p.skill||'なし'),'治工具 '+(p.tool||'なし'),'代替 '+(p.alternatives?.map(k=>lanes[k]).join('・')||'なし')];
    const c=p.crew;
    if(c){
      parts.push(c.counts.map((n,k)=>{
        const min=c.min_efficiency?.[k];
        return ['段取','加工','取出'][k]+' '+(n?n+'人 '+(c.skills[k]||p.skill)+(min?' ≥'+min+'%':''):'無人')+(k===1?'':' '+(k===0?c.load:c.unload)+'分');
      }).join(' ／ '));
      if(c.fixed_time)parts.push('時間固定');
      if(c.monitor)parts.push('多台監視');
      if(c.handover)parts.push('交替可');
    }
    return parts.join('　');
  }
  function usage(state,code,rev){
    const applies=s=>s.code===code&&s.revision===rev;
    const routes=Object.values(state.catalog.routes).flat().map(d=>d.route).filter(r=>r.steps.some(applies));
    const pending=state.work.filter(w=>w.start===null&&w.spec.code===code&&w.revision===rev);
    return {routes,pending:pending.filter(w=>!w.frozen_condition),frozen:pending.filter(w=>w.frozen_condition)};
  }
  function impacts(state,next){
    return Object.entries(state.masters).flatMap(([code,specs])=>specs.flatMap((_,i)=>{
      const rev=i+1,before=engine.requirement(state.rules,code,rev),after=engine.requirement(next,code,rev);
      return JSON.stringify(before)===JSON.stringify(after)?[]:[{code,rev,before,after,...usage(state,code,rev)}];
    }));
  }
  // Older recipes can reference a material by name before it has a code.
  // The selected name and the usage table must always refer to the same item.
  function materialOptions(catalog){
    const choices=new Map(Object.values(catalog.items).map(i=>[i.name,i.code+'　'+i.name]));
    for(const d of Object.values(catalog.routes).flat()){
      for(const {material:{item}} of d.inputs){
        if(!choices.has(item))choices.set(item,'品目コード未登録　'+item);
      }
    }
    return [...choices];
  }
  function whereUsed(catalog,item){
    const orders=Object.values(catalog.orders);
    return Object.values(catalog.routes).flat().flatMap(d=>{
      const r=d.route;
      const linked=orders.filter(o=>o.route===r.code&&o.revision===r.revision);
      return d.inputs.filter(x=>x.material.item===item).map(x=>({...x,route:r,orders:linked}));
    });
  }
  // Registration history is never counted as consumption. A cancellation or
  // changed input is reflected by the active work, including manual work.
  function materialUsage(state,item){
    const forecast=[],reserved=[],consumed=[];
    for(const d of state.mrp?.plan?.demands||[]){
      if(d.kind==='route'){
        const def=state.catalog.routes[d.route][d.revision-1];
        for(const x of def.inputs.filter(x=>x.material.item===item)){
          forecast.push({id:d.id,ref:d.route+' v'+d.revision+' ／ '+x.step+' '+x.source,qty:x.material.qty*d.sets,unit:x.material.unit});
        }
      }else{
        const part=state.catalog.items[d.item];
        if(part?.name===item)forecast.push({id:d.id,ref:'品目需要',qty:d.qty,unit:part.unit});
      }
    }
    for(const w of state.work){
      w.spec.inputs.forEach((p,i)=>{
        if(p.item===item)(w.start===null?reserved:consumed).push({
          id:w.id,ref:w.inputs[i],qty:p.qty,unit:p.unit
        });
      });
    }
    return {forecast,reserved,consumed};
  }
  function delta(left,right,sets=1){
    if(!left)return [];
    const rows=[];
    function compare(title,a,b,format){
      for(const key of new Set([...Object.keys(a),...Object.keys(b)])){
        const x=a[key]&&format(a[key]),y=b[key]&&format(b[key]);
        if(x!==y)rows.push([!x?'追加':!y?'削除':'変更',title+key,x||'—',y||'—']);
      }
    }
    const port=p=>p.item+'　'+(p.qty*sets).toLocaleString('ja-JP')+p.unit;
    const steps=d=>Object.fromEntries(d.route.steps.map(s=>[s.key,s]));
    const inputs=d=>Object.fromEntries(d.inputs.map(x=>[x.step+' #'+x.input,x]));
    compare('材料 @',left.bom,right.bom,port);
    compare('工程 ',steps(left),steps(right),s=>s.code+' v'+s.revision);
    compare('投入 ',inputs(left),inputs(right),x=>x.source+' → '+port(x.material));
    return rows;
  }
  return {scope,options,describe,usage,impacts,materialOptions,whereUsed,materialUsage,delta};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=MasterData;
