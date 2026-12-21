'use strict';
// A physical cycle has one timeline but a separate input, output and grade
// for every position. Keep the preview local until the planner commits it.
function createRunsUI({$,e,btn,input,select,tbl,empty,time,span,delta,timeInput,parseTime,num,text,workLink,jumpLot,tag,
  get,save,canPlan,canAct,render,openPage,byId,rowFor,simulate}){
  const state=()=>get().state;
  const runs=()=>Object.values(state().runs);
  const profiles=()=>Object.entries(state().recipes).flatMap(([code,versions])=>versions.map((spec,i)=>({...spec,revision:i+1,key:code+'/'+(i+1)})));
  const profile=run=>state().recipes[run.recipe][run.revision-1];
  const button=(op,label,id='',cls='',disabled=false)=>btn('fr-'+op,label,id,cls,disabled);
  const title=run=>run.recipe+'　v'+run.revision;
  const role=s=>s.purpose==='monitor'?'監視用':'製品';
  const lead=run=>rowFor(run.slots[0].work);
  const lane=m=>get().lanes[m];
  const lot=s=>state().lots[byId(s.work).outputs[0]];
  const status=s=>{
    const c=lot(s).counts;
    return c?(c.hold?'保留':c.scrap?'不良':'良品'):'未判定';
  };
  const family=w=>w.run?state().runs[w.run]:null;
  const part=(run,w)=>run.slots.find(s=>s.work===w.id);
  const eligible=()=>Object.values(state().masters).flatMap(versions=>versions.map((spec,i)=>({...spec,revision:i+1})))
    .filter(m=>m.kind==='process'&&m.inputs[0].unit==='枚'&&m.inputs[0].qty===1);
  let page='',chosen='',key='',editing='',preview=null;
  const invalidate=()=>{preview=null;if($('frPreview'))$('frPreview').replaceChildren();};
  function reset(){page='';chosen='';key='';editing='';invalidate();}
  const go=(target,run='')=>{page=target;chosen=run;openPage('runs');};
  const memberLink=(run,s)=>button('open',run.id+' ・ #'+s.position+' ・ '+s.wafer,run.id,'swLink');
  function badge(w){
    const run=family(w);
    return run?`<div class="frNote">${memberLink(run,part(run,w))}　${role(part(run,w))} ／ 同時処理 ${run.slots.length} 枚</div>`:'';
  }
  function inline(w){const run=family(w);return run?'<br>'+memberLink(run,part(run,w)):'';}
  function records(){return runs().flatMap(run=>run.slots.map(s=>({run,s,w:byId(s.work)})));}
  function isMonitor(lot){
    if(!lot.producer)return false;
    const w=byId(lot.producer),run=family(w);
    return !!run&&part(run,w).purpose==='monitor';
  }
  function lotLinks(id){
    const touched=records().filter(({w})=>w.inputs.includes(id)||w.outputs.includes(id));
    return touched.length?'<div class="frNote">搭載履歴　'+touched.map(({run,s})=>memberLink(run,s)+'　'+role(s)).join('　')+'</div>':'';
  }
  function view(){
    if(!page)page=runs().length?'queue':canPlan()?profiles().length?'new':'recipe':'queue';
    const tabs={queue:'運転管理',...(canPlan()?{new:'ラン編成'}:{}),recipe:'レシピ',search:'ウェハ照会'};
    if(!tabs[page])page='queue';
    return `<div class="swHeading"><div><h1>炉ラン管理</h1>
      <p>1ランで炉を1回占有します。ウェハごとに投入元、搭載位置、出力先、品質判定を記録します。</p></div>
      <div class="swLine">${btn('tab','生産計画へ','board')}${btn('tab','日別負荷','loads')}</div></div>
      <div class="swLine capTabs frTabs">${Object.entries(tabs).map(([k,v])=>button('tab',v,k,k===page?'picked':'')).join('')}</div>
      ${({recipe:recipeView,new:loadView,queue,search})[page]()}`;
  }
  function allowed(master,selected){
    const allowed=new Set(selected||[master.lane]);
    return state().catalog.machines.map((m,i)=>`<label><input type="checkbox" value="${i}" ${i===master.lane?'checked disabled':allowed.has(i)?'checked':''}> ${e(m.name)} ${i===master.lane?'（標準）':''}</label>`).join('');
  }
  function recipeView(){
    const list=profiles(),masters=eligible();
    const latest=editing&&state().recipes[editing]?.at(-1);
    const current=masters.find(m=>m.code===latest?.process&&m.revision===latest?.master_revision)||masters[0];
    const key=m=>m.code+'/'+m.revision;
    const table=list.length?`<section class="card swBlock"><h2 class="swPad">レシピの版履歴</h2>${tbl(['レシピ','版','工程','許可設備・室','搭載上限','監視用の下限',''],list.map(p=>`<tr>
      <td><strong>${p.code}</strong>　${e(p.name)}</td><td>v${p.revision}</td><td>${p.process} v${p.master_revision}</td>
      <td>${p.lanes.map(i=>e(lane(i))).join('、')}</td><td>${p.capacity}枚</td><td>${p.monitor_min}枚</td>
      <td>${canPlan()?button('use','ランを編成',p.key,'swLink')+(p.revision===state().recipes[p.code].length?button('edit','改訂',p.code,'swLink'):''):''}</td></tr>`).join(''))}</section>`:'';
    if(!canPlan())return table||empty('登録されたレシピはありません。');
    if(!current)return empty('工程マスタに、ウェハ1枚を投入して1枚を出力する「加工」工程を登録してください。')+table;
    const demo=get().seed==='ready'&&!list.length;
    return `<section class="card swPad"><div class="swBetween"><h2>${latest?'レシピの改訂':'運転レシピを登録'}</h2>
      <small>工程マスタの標準時間を1ランの処理時間に使います。</small></div>
      ${demo?'<div class="swHint">試行例　このまま「レシピを登録」を押すと、E1 と E2 を同じ炉で処理する例に進めます。</div>':''}
      <div class="swFields">${input('frCode','レシピコード',latest?.code||(demo?'RCP01':''),'text','maxlength="32" '+(latest?'readonly':''))}
      ${input('frName','名称',latest?.name||(demo?'エピ成長 標準':''),'text','maxlength="48"')}
      ${select('frMaster','対象工程と版',masters.map(m=>[key(m),m.code+'　'+m.name+' v'+m.revision+' ・ '+m.minutes+'分']),key(current))}
      ${input('frLimit','搭載上限（枚）',latest?.capacity||6,'number','min="1" max="64"')}
      ${input('frMinimum','監視用の必要数（枚）',latest?.monitor_min??0,'number','min="0" max="63"')}</div>
      <h3>使用を許可する設備・室</h3><div id="frAllowed" class="swLine">${allowed(current,latest?.lanes)}</div>
      <p>独立して処理できる室は「品目・設備」で1台ずつ登録します。代替設備は「計画条件」でも許可されたものだけが候補になります。</p>
      <div class="swLine swBlock">${button('saveRecipe',latest?'新版を登録':'レシピを登録','','primary')}${latest?button('edit','改訂をやめる'):''}</div>
      </section>${table}`;
  }
  function loadView(){
    const list=profiles();
    if(!list.length)return empty('「レシピ」で対象工程と、搭載できる枚数を登録してください。');
    const p=list.find(r=>r.key===key)||list.at(-1);
    key=p.key;
    const candidates=state().work.filter(w=>w.spec.code===p.process&&w.revision===p.master_revision&&
      w.start===null&&!w.run&&!rowFor(w.id).locked).sort((a,b)=>a.due-b.due);
    const demo=get().seed==='ready'&&!runs().length&&p.code==='RCP01'&&p.process==='EPI'&&!state().retired_runs.includes('RUN01');
    const table=candidates.length?tbl(['選択','作業・製番','投入ロット','期限','搭載位置','ウェハID','用途'],candidates.map((w,i)=>{
      const source=records().find(({w:prev})=>prev.outputs[0]===w.inputs[0]);
      const wafer=source?.s.wafer||(demo?'WF-'+String(i+1).padStart(3,'0'):'');
      return `<tr data-work="${w.id}"><td><input class="frPick" aria-label="${w.id}を搭載" type="checkbox" ${demo&&i<p.capacity?'checked':''}></td>
        <td><b>${w.id}</b>　${w.ticket}</td><td>${e(w.inputs[0])}</td><td>${time(w.due)}</td>
        <td><input class="frPos" type="number" min="1" max="${p.capacity}" aria-label="${w.id}の位置" value="${i<p.capacity?i+1:''}"></td>
        <td><input class="frWafer" aria-label="${w.id}のウェハID" maxlength="32" value="${e(wafer)}" ${source?'readonly':''}></td>
        <td><select class="frRole" aria-label="${w.id}の用途"><option value="product">製品</option><option value="monitor">監視用</option></select></td></tr>`;
    }).join('')):empty('この工程版に合う未着手・未固定の作業がありません。製造指示と工程版を確認してください。デモには「着手前サンプル」をお使いください。');
    return `<section class="card" id="frForm"><div class="swPad">
      <div class="swBetween"><h2>搭載するウェハを選択</h2><div class="swLine">
        ${select('frRecipe','レシピ',list.map(v=>[v.key,v.code+' v'+v.revision+'　'+v.name]),key)}
        ${input('frId','ランID',demo?'RUN01':'','text','maxlength="32"')}</div></div>
      <p>${p.process} v${p.master_revision}　／　上限 ${p.capacity} 枚　／　監視用 ${p.monitor_min} 枚以上　／　1ラン ${state().masters[p.process][p.master_revision-1].minutes} 分</p>
      <p>ウェハIDは個体を識別する英大文字・数字・ハイフン・下線で入力します。監視用には製品の後工程がない作業を指定します。</p></div>
      ${table}
      <div class="swPad swBetween"><span id="frCount">${demo?Math.min(candidates.length,p.capacity):0} 枚を選択</span>${button('preview','割付を試算','','primary',!candidates.length)}</div>
      </section><div id="frPreview" aria-live="polite"></div>`;
  }
  function loadCommand(){
    const p=profiles().find(v=>v.key===key);
    const slots=[...$('frForm').querySelectorAll('tr[data-work]')].filter(tr=>tr.querySelector('.frPick').checked)
      .map(tr=>({work:tr.dataset.work,position:num(tr.querySelector('.frPos')),wafer:tr.querySelector('.frWafer').value.trim(),purpose:tr.querySelector('.frRole').value}));
    return {type:'load_run',run:{id:text('frId'),recipe:p.code,revision:p.revision,slots}};
  }
  function stage(){
    invalidate();
    const cmd=loadCommand(),after=simulate(cmd),run=cmd.run;
    const r=after.schedule.find(r=>r.id===run.slots[0].work);
    const before=run.slots.reduce((sum,s)=>{const v=rowFor(s.work);return sum+(v.b-v.a);},0);
    const blocked=after.schedule.filter(v=>v.status==='blocked');
    const changed=after.schedule.filter(v=>rowFor(v.id).b!==v.b);
    const changes=changed.length?tbl(['作業','工程','編成前の完了','編成後の完了','完了差','作業期限','期限超過・未割付理由'],changed.map(v=>{
      const w=byId(v.id),old=rowFor(v.id);
      const late=v.b==null?e(v.reason):v.b>w.due?'+'+(v.b-w.due)+' 分':'—';
      return `<tr><td>${v.id}</td><td>${e(w.spec.name)}</td><td>${time(old.b)}</td><td>${time(v.b)}</td>
        <td>${delta(old.b==null||v.b==null?null:v.b-old.b)}</td><td>${time(w.due)}</td><td class="${late==='—'?'':'bad'}">${late}</td></tr>`;
    }).join('')):'';
    const comparison=run.slots.some(s=>rowFor(s.work).b===null)||r.b===null?'—':before+' → '+(r.b-r.a)+' 分';
    $('frPreview').innerHTML=`<section class="card swBlock swPad capPreview">
      <h2>${e(run.id)}　編成前後の比較</h2><div class="catTotals">
      <span>搭載　<b>${run.slots.length} 枚</b></span><span>設備　<b>${r.b===null?'未割付':e(after.lanes[r.lane])}</b></span>
      <span>選択分の設備負荷　<b>${comparison}</b></span><span>完了変更　<b>${changed.length} 件</b></span></div>
      <p>${e(r.reason)||span(r.a,r.b)}　／　未割付 ${blocked.length} 件　／　着手時に開始下限と設備条件を照合します。基準計画は別途確定してください。</p>
      ${changes?'<div class="frDiff">'+changes+'</div>':''}
      ${button('commit','このランを登録','','primary')}</section>`;
    preview=cmd;
    $('frPreview').scrollIntoView({block:'nearest'});
  }
  function grid(run){
    return `<div class="frGrid">${Array.from({length:profile(run).capacity},(_,n)=>{
      const s=run.slots.find(s=>s.position===n+1);
      const grade=s?status(s):'';
      return `<div class="frSlot ${s?s.purpose:'free'}"><span>${String(n+1).padStart(2,'0')}　${s?role(s):'空き'}</span>
        <strong>${s?e(s.wafer):'—'}</strong>${s?'<small class="'+(grade==='良品'?'ok':grade==='未判定'?'':'bad')+'">'+e(s.work)+' ・ '+grade+'</small>':''}</div>`;
    }).join('')}</div>`;
  }
  function operation(run){
    const r=lead(run);
    if(r.status==='done'){
      const count=grade=>run.slots.filter(s=>status(s)===grade).length;
      return `<div class="frNote">全搭載分　良品 ${count('良品')} 枚　／　保留 ${count('保留')} 枚　／　不良 ${count('不良')} 枚　　保留の判定は各出力ロットの製造履歴で行います。</div>`;
    }
    if(r.status==='running'){
      return `<div class="swDivider swBetween"><div class="swLine">${timeInput('frEta','完了見込',r.b)}${button('eta','見込を更新','','',!canAct())}</div>
        <div class="swLine">${timeInput('frEnd','実績終了',r.b)}${button('finish','全枚の判定と完了を登録','','primary',!canAct())}</div></div>`;
    }
    const waiting=run.slots.filter(s=>!state().lots[byId(s.work).inputs[0]].counts);
    return `<div class="swDivider swBetween"><div class="swLine">${timeInput('frAt','実績開始',r.a??state().clock)}
       ${button('start','ランの着手を登録','','primary',!canAct()||waiting.length>0||r.status==='blocked'||get().capacity?.free_events<2)}</div>
       ${button('unload','編成を解除','','swDanger',!canPlan()||r.locked)}</div>
       <p>${r.reason?e(r.reason):waiting.length?'前工程の完了待ち　'+waiting.map(s=>s.work).join('、'):'着手すると全枚の材料を消費します。着手後は編成を変更できません。'}</p>`;
  }
  function queue(){
    const list=runs();
    if(!list.length)return empty('登録済みのランはありません。「レシピ」と「ラン編成」から登録します。');
    const run=state().runs[chosen]||list.at(-1);
    chosen=run.id;
    const r=lead(run),p=profile(run),monitor=run.slots.filter(s=>s.purpose==='monitor').length;
    const grades=[['','判定を選択'],['good','良品'],['hold','保留'],['scrap','不良']];
    return `<div class="swWorkspace"><section class="card swList"><h2>運転ラン　${list.length} 件</h2>
      ${list.map(v=>`<button data-op="fr-open" data-id="${v.id}" class="${v===run?'sel':''}"><div class="swBetween">${v.id} ${tag(lead(v).status)}</div>
         <small>${e(lane(lead(v).lane))} ／ ${v.slots.length}枚</small><small>${span(lead(v).a,lead(v).b)}</small></button>`).join('')}</section>
      <section class="card swPad frRun"><div class="swBetween"><h2>${run.id}　${e(p.name)}　${tag(r.status)}</h2>
      <span>${title(run)}　／　${p.process} v${p.master_revision} ${r.locked?'／ 固定':''}</span></div>
      <div class="catTotals"><span>設備・室<br><b>${r.status==='blocked'?'未割付':e(lane(r.lane))}</b></span>
        <span>実績・見込<br><b>${span(r.a,r.b)}</b></span><span>設備負荷<br><b>${r.b==null?'—':r.b-r.a+' 分'}</b></span>
        <span>搭載枚数<br><b>${run.slots.length} / ${p.capacity} 枚</b></span></div>
      <div class="swBetween"><h2>搭載位置</h2><span>製品 ${run.slots.length-monitor} 枚　／　監視用 ${monitor} 枚</span></div>
      ${grid(run)}
      <p>段取り ${r.setup} 分　／　担当 ${e(Gantt.label(r)||'—')}　／　治工具 ${e(r.tool||'—')}　／　空き ${p.capacity-run.slots.length} 枚</p>
      ${tbl(['位置','ウェハID','用途','作業','製番','投入元','出力先','判定'],run.slots.map(s=>{
        const w=byId(s.work);
        return `<tr><td>${s.position}</td><td><b>${s.wafer}</b></td><td>${role(s)}</td><td>${workLink(s.work)}</td><td>${w.ticket}</td>
          <td>${jumpLot(w.inputs[0])}</td><td>${jumpLot(w.outputs[0])}</td>
          <td>${r.status==='running'&&canAct()?select('frGrade'+s.position,'',grades,'').replace('<select ','<select aria-label="'+s.wafer+'の判定" '):status(s)}</td></tr>`;
      }).join(''))}
      ${operation(run)}</section></div>`;
  }
  function matches(query){
    const q=query.trim().toUpperCase();
    const found=records().filter(({run,s,w})=>[run.id,s.wafer,w.ticket,w.id,run.recipe,...w.inputs,...w.outputs].some(k=>k.includes(q)));
    return found.length?tbl(['ウェハID','ラン・位置','用途','レシピ','製番','設備・室','実績・見込','投入元','出力先','判定'],found.map(({run,s,w})=>{
      const r=rowFor(w.id);
      return `<tr><td><b>${s.wafer}</b></td><td>${button('open',run.id+'　#'+s.position,run.id,'swLink')}</td>
        <td>${role(s)}</td><td>${title(run)}</td><td>${w.ticket}</td><td>${r.b===null?'未割付':e(lane(r.lane))}</td><td>${span(r.a,r.b)}</td>
        <td>${jumpLot(w.inputs[0])}</td><td>${jumpLot(w.outputs[0])}</td><td>${status(s)}</td></tr>`;
    }).join('')):empty('該当するウェハはありません。');
  }
  function search(){
    return `<section class="card"><div class="swPad swBetween"><div><h2>ウェハの搭載履歴</h2><p>投入元と出力先を押すと製造履歴をたどれます。</p></div>
       ${input('frQuery','ウェハID・ラン・製番・ロット','','search','placeholder="WF-001"')}</div><div id="frMatches">${matches('')}</div></section>`;
  }
  function inputChanged(el){
    if(el.id==='frQuery')$('frMatches').innerHTML=matches(el.value);
    if(el.closest('#frForm')){
      invalidate();
      $('frCount').textContent=$('frForm').querySelectorAll('.frPick:checked').length+' 枚を選択';
    }
  }
  function change(el){
    if(el.id==='frMaster'){
      const master=eligible().find(m=>m.code+'/'+m.revision===el.value);
      $('frAllowed').innerHTML=allowed(master);
    }
    if(el.id==='frRecipe'){key=el.value;render();}
  }
  async function action(op,id){
    if(op==='tab'){editing='';return go(id);}
    if(op==='open')return go('queue',id);
    if(op==='edit'){editing=id;return go('recipe');}
    if(op==='use'){key=id;return go('new');}
    if(op==='saveRecipe'){
      const [process,rev]=text('frMaster').split('/'),code=text('frCode');
      if(!editing&&state().recipes[code])throw Error('既存のレシピを変更する場合は「改訂」を使ってください。');
      const lanes=[...$('frAllowed').querySelectorAll('input:checked')].map(el=>+el.value);
      const spec={code,name:text('frName'),process,master_revision:+rev,lanes,capacity:num($('frLimit')),monitor_min:num($('frMinimum'))};
      const previous=state().recipes[code]?.length||0;
      return save({type:'furnace_recipe',previous,spec},code+' 第'+(previous+1)+'版を登録しました。',()=>{page='new';key=code+'/'+(previous+1);});
    }
    if(op==='preview')return stage();
    if(op==='commit'){
      if(!preview||JSON.stringify(preview)!==JSON.stringify(loadCommand()))throw Error('内容が変わりました。再度試算してください。');
      const cmd=preview;
      return save(cmd,cmd.run.id+' を編成しました。',()=>{chosen=cmd.run.id;page='queue';});
    }
    const run=state().runs[chosen],r=lead(run),back=()=>{chosen=run.id;page='queue';};
    if(op==='start'){
      const at=parseTime('frAt'),{lane,setup,family,worker,tool,team}=r;
      if(confirm(run.id+' の '+run.slots.length+' 枚を '+time(at)+' に一括着手しますか？')){
        return save({type:'start_run',id:run.id,at,method:get().method,assigned:{lane,setup,family,worker,tool,team}},run.id+' の全枚に着手しました。',back);
      }
    }
    if(op==='eta')return save({type:'forecast_run',id:run.id,eta:parseTime('frEta')},'後工程を再計算しました。',back);
    if(op==='finish'){
      const at=parseTime('frEnd'),results=run.slots.map(s=>({wafer:s.wafer,grade:text('frGrade'+s.position)}));
      if(results.some(s=>!s.grade))throw Error('すべてのウェハを判定してください。');
      const count=k=>results.filter(r=>r.grade===k).length;
      if(confirm(`${run.id} を ${time(at)} に完了しますか？　良品 ${count('good')} ／ 保留 ${count('hold')} ／ 不良 ${count('scrap')} 枚。完了実績は訂正できません。`)){
        return save({type:'finish_run',id:run.id,at,results},run.id+' の完了とウェハ判定を保存しました。',back);
      }
    }
    if(op==='unload'&&confirm(run.id+' を解除して個別作業に戻しますか？　材料予約は残ります。ランIDは再使用できません。')){
      return save({type:'unload_run',id:run.id},'編成を解除しました。',()=>{page='new';});
    }
  }
  return {view,reset,invalidate,inputChanged,change,action,badge,inline,lotLinks,isMonitor};
}
