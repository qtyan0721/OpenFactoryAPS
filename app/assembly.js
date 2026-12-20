'use strict';
// One node points at the child build that actually supplied this assembly.
// Never expand a historical parent using the child's latest configuration.
const AssemblyInfo=(()=>{
  function index(state){
    const t=state.tracking,byId=new Map(state.work.map(w=>[w.id,w]));
    const actual=sn=>(t.units[sn]||[]).filter(ev=>byId.get(ev.work).start!==null);
    function current(sn){
      const log=actual(sn),last=log.at(-1);
      if(!last)return null;
      const removal=last.action==='disassemble',job=byId.get(last.work);
      const build=removal?log.at(-2).work:last.work;
      const ports=removal?new Set(job.outputs.flatMap((k,i)=>t.kept[k]?[i]:[])):null;
      return {build,ports,job,removal};
    }
    function expand(build,ports=null){
      const rows=[];
      function visit(id,path,seen){
        if(seen.has(id))return;
        const w=byId.get(id);
        if(!w)return;
        const next=new Set(seen).add(id);
        for(const [i,p] of (t.parts[id]||[]).entries()){
          if(!path.length&&ports&&!ports.has(i))continue;
          const position=path.concat(i+1),material=state.lots[p.lot].material;
          const strands=t.draws[id]?.find(d=>d.lot===p.lot)?.strands||[];
          const sub=p.identity.startsWith('SN:')?p.identity.slice(3):'';
          const keys=[p.identity,p.source,p.lot,sub,...strands.map(s=>s.root)];
          if(p.identity.startsWith('EXT:'))keys.push(p.identity.slice(4));
          rows.push({w,p,i,position:position.join('.'),depth:path.length,sub,strands,material,
            kept:p.kept||!!ports,keys:keys.filter(Boolean)});
          if(p.child_work)visit(p.child_work,position,next);
        }
      }
      visit(build,[],new Set());
      return rows;
    }
    // Match exactly. PCB-1 must never also match PCB-10.
    function impact(value){
      const q=value.trim().toUpperCase();
      if(!q)return [];
      // Keep the port boundary: a past teardown must not attribute the removed
      // part to its replacement or to any other branch of an assembly.
      const trace=typeof Genealogy==='undefined'?require('./trace.js'):Genealogy;
      const cache=new Map();
      function upstream(k){
        if(!k||!state.lots[k])return [];
        if(!cache.has(k))cache.set(k,trace.walk(state,k,false,true,true).map(e=>e.from));
        return cache.get(k);
      }
      const matches=x=>match(x.keys)||match(upstream(x.p.lot))||match(upstream(x.p.source));
      const out=[],match=keys=>keys.some(k=>k&&k.toUpperCase()===q);
      for(const sn of Object.keys(t.units)){
        const live=current(sn);
        if(!live)continue;
        const work=live.job,latest=expand(live.build);
        const keptLot=x=>live.removal&&!x.depth&&live.ports.has(x.i)&&match([work.outputs[x.i]]);
        const mounted=latest.filter(x=>matches(x)||keptLot(x));
        const stays=x=>!live.removal||live.ports.has(Number(x.position.split('.')[0])-1);
        const now=mounted.filter(stays);
        const removing=live.removal&&work.end===null&&mounted.some(x=>!stays(x));
        const all=actual(sn).filter(ev=>ev.action!=='disassemble').flatMap(ev=>
          (ev.work===live.build?mounted:expand(ev.work).filter(matches)).map(x=>({...x,build:ev.work})));
        if(!all.length)continue;
        const lot=state.lots[t.live[sn]];
        const status=!now.length?(removing?'分解中':'取外済'):
          live.removal?(removing?'一部取外し中':'取付維持'):!lot?.counts?'仕掛':lot.counts.hold?'保留':lot.counts.scrap?'不良':lot.consumed?'上位工程で使用':'組付済';
        out.push({sn,status,active:!!now.length,removing,work:now.length||removing?work.id:all.at(-1).build,
          ticket:work.ticket,places:[...new Set((removing?mounted:now.length?now:all).map(x=>x.position))],
          ids:[...new Set(all.map(x=>x.p.identity))],steps:[...new Set(all.map(x=>x.build))]});
      }
      for(const w of state.work){
        if(w.start!==null||w.spec.kind!=='assemble')continue;
        const places=[],ids=[];
        for(const [i,k] of w.inputs.entries()){
          const sn=t.carriers[k],live=sn?current(sn):null;
          const keys=[k,t.external[k],t.external[k]?'EXT:'+t.external[k]:'',sn,sn?'SN:'+sn:'',t.recovered[k],t.origins[k],...(t.lengths[k]||[]).map(s=>s.root)];
          if(match(keys)||match(upstream(k))||match(upstream(t.origins[k]))){places.push(String(i+1));ids.push(k);}
          if(live)for(const x of expand(live.build,live.ports))if(matches(x)){
            places.push((i+1)+'.'+x.position);ids.push(x.p.identity);
          }
        }
        if(places.length)out.push({sn:'',status:'計画引当',active:false,work:w.id,ticket:w.ticket,places,ids,steps:[w.id]});
      }
      return out.sort((a,b)=>Number(b.active)-Number(a.active)||a.work.localeCompare(b.work));
    }
    return {current,expand,impact};
  }
  function alternatives(state,code,rev,i,lot){
    return state.tracking.rules[code+'/'+rev]?.substitutes.find(a=>a.port===i+1&&a.item===lot.material.item);
  }
  function forecast(value){
    const {state,schedule}=value,slots=new Map(schedule.map(r=>[r.id,r]));
    const needs=new Map();
    for(const w of state.work){
      if(w.start!==null||w.spec.kind!=='assemble')continue;
      const r=slots.get(w.id);
      w.inputs.forEach((k,i)=>{
        if(state.tracking.kept[k])return;
        const l=state.lots[k],p=l.material,src=slots.get(l.producer);
        const d=needs.get(k)||{id:k,p,available:l.counts?Math.max(0,l.counts.good-l.consumed):0,
          waiting:!l.counts,held:l.counts?.hold||0,committed:l.reserved-l.consumed,
          demands:[],arrival:src?.b??null};
        d.demands.push({work:w.id,ticket:w.ticket,qty:w.spec.inputs[i].qty,when:r.a,due:w.due});
        needs.set(k,d);
      });
    }
    return [...needs.values()].map(d=>{
      const requested=d.demands.reduce((n,v)=>n+v.qty,0);
      const gap=Math.max(0,d.committed-d.available);
      const late=d.waiting&&(d.arrival===null||d.demands.some(v=>d.arrival>=v.due));
      const shortage=d.waiting?0:gap;
      const status=shortage?'不足':late?'入庫遅れ懸念':d.waiting?'前工程待ち':'引当済';
      return {...d,requested,shortage,late,status};
    }).sort((a,b)=>Number(b.shortage>0)-Number(a.shortage>0)||Number(b.waiting)-Number(a.waiting)||a.id.localeCompare(b.id));
  }
  return {index,forecast,alternatives};
})();
if(typeof module!=='undefined')module.exports=AssemblyInfo;


function createServiceUI({$,e,button,tbl,empty,fmt,input,links,openUnit,workLink,jumpLot,time,get,canPlan}){
  const state=()=>get().state,t=()=>state().tracking;
  const badge=(txt,c='')=>`<span class="auBadge ${c}">${e(txt)}</span>`;
  const idOf=p=>p.identity.replace(/^(EXT|SN):/,'');
  const windowOf=a=>a?'優先 '+a.priority+'　'+time(a.valid_from)+' 〜 '+(a.valid_until===44640?'期間末':time(a.valid_until)):'';
  function option(l,spec,rev,i){
    const a=AssemblyInfo.alternatives(state(),spec.code,rev,i,l);
    return (t().external[l.id]?t().external[l.id]+'　':'')+l.id+'　'+l.material.item+(a?'　代替 '+windowOf(a):'');
  }
  function sortLots(spec,rev,i,items){
    const rank=l=>AssemblyInfo.alternatives(state(),spec.code,rev,i,l)?.priority||0;
    return items.sort((a,b)=>rank(a)-rank(b)||a.id.localeCompare(b.id));
  }
  function toolbar(){
    const n=AssemblyInfo.forecast(get()).filter(v=>v.shortage||v.late).length;
    return button('impact','部品の影響先')+button('needs','部品の過不足'+(n?'　'+n+' 件':''),'',n?'auWarn':'');
  }
  function impact(){
    return `<section class="card swPad auPanel"><div class="swBetween"><h2>部品の影響先</h2>${button('backUnit','個体一覧に戻る')}</div>
      <p>ロット、部品ID、外部シリアル、下位個体番号を完全一致で照合します。上位製品、取り外した製品、未着手の引当を区別します。</p>
      <div class="swLine">${input('trImpact','照会する番号','','search','maxlength="100" placeholder="例　PCB-0742"')}
      ${button('lookup','影響先を検索','','primary')}${get().seed==='service'?button('exampleImpact','例　PCB-0742'):''}</div>
      <div id="trResults" aria-live="polite"></div></section>`;
  }
  function lookup(){
    const q=$('trImpact').value.trim(),target=$('trResults');
    target.innerHTML='';
    if(!q)throw Error('照会する番号を入力してください。');
    const rows=AssemblyInfo.index(state()).impact(q);
    const n=rows.filter(r=>r.active).length,p=rows.filter(r=>!r.sn).length,d=rows.filter(r=>r.removing&&!r.active).length;
    target.innerHTML=`<div class="auInfo"><strong>${e(q)}</strong>　現構成 ${n} 個体　／　分解中 ${d} 個体　／　過去のみ ${rows.length-n-p-d} 個体　／　計画引当 ${p} 作業</div>`+
      (rows.length?tbl(['状態','個体・製番','取付位置','該当する部品','使用した作業'],rows.map(r=>
        `<tr><td>${badge(r.status,r.removing?'wait':r.active?'on':r.sn?'':'wait')}</td>
        <td>${r.sn?openUnit(r.sn):workLink(r.work)}<br><small>${r.ticket}</small></td>
        <td>${r.places.join(' ／ ')}</td><td>${r.ids.map(e).join('<br>')}</td><td>${r.steps.map(workLink).join(' ')}</td></tr>`).join('')):
        empty('該当する個体・作業がありません。番号と選択中のデータを確認してください。'))+
      '<p>実績は個体管理を有効にした組立が対象です。位置 1.2 は位置1の下位組立にある位置2です。計画引当は投入予定のロット単位で示します。</p>';
  }
  function shortage(){
    const rows=AssemblyInfo.forecast(get()),n=rows.filter(d=>d.shortage).length,late=rows.filter(d=>d.late).length;
    return `<section class="card swPad auPanel"><div class="swBetween"><h2>未着手の組立と部品の過不足</h2>${button('backUnit','個体一覧に戻る')}</div>
      <div class="auInfo"><strong>不足　${n} ロット</strong>　／　入庫遅れ懸念　${late} ロット　／　対象　${rows.length} ロット</div>
      ${rows.length?tbl(['状況','品目・ロット','作業・製番','組立必要量','全工程の引当','未消費良品','不足・入庫見込'],rows.map(d=>{
        const qty=n=>fmt(n)+' '+e(d.p.unit);
        return `<tr><td>${badge(d.status+(d.shortage?' '+qty(d.shortage):''),d.shortage?'bad':d.waiting?'wait':'on')}${d.held?'<br>保留 '+qty(d.held):''}</td><td>${e(d.p.item)}<br>${jumpLot(d.id)}</td>
         <td>${d.demands.map(v=>workLink(v.work)+'　'+v.ticket+'　'+(v.when===null?'未割付':time(v.when))+'　期限 '+time(v.due)).join('<br>')}</td>
         <td>${qty(d.requested)}</td><td>${qty(d.committed)}</td><td>${qty(d.available)}</td>
         <td>${d.waiting?d.arrival===null?'未割付':time(d.arrival):d.shortage?'<b class="bad">'+qty(d.shortage)+'</b>'+(d.held?'　保留 '+qty(d.held):''):'—'}</td></tr>`;
      }).join('')):empty('未着手の組立はありません。')}
      <p>不足は同じロットへの全工程の未消費引当から確定した未消費良品を引いた量です。保留品と取付維持品は使用できません。前工程が未完了で入庫時刻が未定、または作業期限以降なら「入庫遅れ懸念」です。</p>
      <p>ロットから保留の内訳を確認できます。計画担当は作業から入力元を見直せます。未登録の注文は計算に含みません。</p></section>`;
  }
  function tree(sn){
    const data=AssemblyInfo.index(state()),v=data.current(sn);
    if(!v)return '';
    const inProgress=v.removal&&v.job.end===null;
    const rows=data.expand(v.build,inProgress?null:v.ports);
    const log=t().units[sn];
    const repairs=log.filter(ev=>ev.action==='rebuild'&&state().work.some(w=>w.id===ev.work&&w.end!==null)).length;
    const changes=rows.filter(x=>x.p.substitute).length;
    return `<section class="card swPad swBlock auTree"><div class="swBetween">
      <h2>${inProgress?'分解中・回収判定未登録':v.removal?'分解後の取付状態':'現在の組立構成'}</h2><small>${rows.length} 位置　／　代替 ${changes} 点　／　再組立完了 ${repairs} 回</small></div>
      ${rows.length?tbl(['位置','構成部品','識別番号・元巻座標','状態','元ロット'],rows.map(x=>{
        const {p,sub,strands,material}=x;
        const target=inProgress&&!v.ports.has(Number(x.position.split('.')[0])-1);
        return `<tr><td class="auPos">${x.position}</td><td><span class="auNode" style="--level:${Math.min(x.depth,8)}">
          ${x.depth?'<i aria-hidden="true"></i>':''}${e(material.item)} <small>${fmt(x.w.spec.inputs[x.i].qty)} ${e(material.unit)}</small></span></td>
          <td>${sub?openUnit(sub):strands.length?links(strands):button('partLookup',idOf(p),p.identity,'swLink')}</td>
          <td>${target?badge('取外し対象','wait')+' ':inProgress||x.kept?badge('取付維持','on')+' ':''}${p.substitute?badge('代替','wait')+' ':''}${p.use_no>1?badge('再使用 '+(p.use_no-1)+' 回','on'):!inProgress&&!x.kept&&!p.substitute?badge(sub?'下位組立':'標準') :''}</td>
          <td>${jumpLot(p.source)}</td></tr>`;
      }).join('')):'<p>全ての部品を取り外しました。回収した部品の状態は構成履歴で確認できます。</p>'}
    </section>`;
  }
  function removal(prev){
    const parts=t().parts[prev.id];
    return `<h3>取り外す位置を選択</h3><p>選択しない部品は個体に残します。未選択のままでは登録できません。</p>
      <div class="auPick">${parts.map((p,i)=>`<label><input type="checkbox" class="auRemove" value="${i+1}">
      <span>位置 ${i+1}　<b>${e(state().lots[p.lot].material.item)}</b><small>${e(idOf(p))}</small></span></label>`).join('')}</div>`;
  }
  function summary(w,v){
    if(w.spec.kind==='assemble'){
      const t=v.tracking;
      return '<div class="auConfirm">'+w.inputs.map((k,i)=>{
        const l=v.lots[k],alt=l.material.item!==w.spec.inputs[i].item;
        const action=t.kept[k]?(alt?'代替品を維持':'取付維持'):t.recovered[k]?'再使用':'新規投入';
        const serial=t.external[k]||t.carriers[k]||t.recovered[k];
        return `<div><strong>位置 ${i+1}</strong> ${badge(action,t.kept[k]?'':'on')}
          ${alt&&!t.kept[k]?badge('代替','wait'):''} ${alt&&!t.kept[k]?e(w.spec.inputs[i].item)+' → ':''}${e(l.material.item)}　${e(k)} ${serial?'／ <b>'+e(serial)+'</b>':''}</div>`;
      }).join('')+'</div>';
    }
    if(w.spec.kind!=='dismantle')return '';
    return '<p>'+w.outputs.map((k,i)=>badge((v.tracking.kept[k]?'維持':'取外し')+'　'+(i+1)+' '+w.spec.outputs[i].item,v.tracking.kept[k]?'':'wait')).join(' ')+'</p>';
  }
  return {toolbar,impact,lookup,shortage,tree,option,sortLots,windowOf,removal,summary};
}
