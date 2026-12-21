'use strict';
// Material planning is computed by the same kernel for saved and trial inputs.
function createMrpUI({$,e,btn,input,select,tbl,empty,time,fmt,timeInput,parseTime,num,text,jumpLot,
  get,save,canPlan,canAct,render,announce,simulate,order}){
  let tab='report',selected='',draft=null,form=null,dirty=false,seq=0;
  const state=()=>get().state;
  const reg=()=>state().mrp;
  const mat=code=>state().catalog.items[code];
  const report=()=>draft?.result||(tab==='finite'&&get().delivery.capacity)||get().mrp;
  const button=(op,...rest)=>btn('mrp-'+op,...rest);
  const flag=(name,style)=>`<span class="swTag ${style}">${e(name)}</span>`;
  const label=code=>e(mat(code).name)+' <small>'+e(code)+'</small>';
  const quantity=(x,code)=>fmt(x)+' '+e(mat(code).unit);
  const date=v=>v<0?'始業の'+fmt(-v)+'分前':time(v);
  const supplyList=()=>Object.values(reg().supplies).sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id));
  const open=s=>s.remaining>0&&!s.cancelled;
  const late=s=>open(s)&&s.at<state().clock;
  // A late or cancelled supply still owns its reservations, but contributes
  // no material until it is rescheduled or received. Never pool split lots.
  function inbound(key){
    if(!key.startsWith('@'))return null;
    const s=reg().supplies[key.slice(1)];
    if(!s)return null;
    const reserved=state().lots[key]?.reserved||0;
    const net=(open(s)&&!late(s)?s.remaining:0)-reserved;
    const status=s.cancelled?'残取消':!s.remaining?'受入済':late(s)?'入荷遅れ':s.receipts.length?'一部受入':'入荷待ち';
    return {reserved,net,status,open:open(s)};
  }
  const itemOptions=()=>Object.values(state().catalog.items).map(i=>[i.code,`${i.code}　${i.name}（${i.unit}）`]);
  const routes=()=>Object.values(state().catalog.routes).flat().map(({route:r})=>
    [r.code+'|'+r.revision,`${r.code} 第${r.revision}版　${r.name}`]);
  function reset(){tab='report';selected='';draft=null;form=null;dirty=false;seq=0;}
  function leave(){
    return !dirty||confirm('未保存の入力と試算を破棄して移動しますか？');
  }
  function pending(items){
    const hits=supplyList().filter(s=>open(s)&&items.includes(s.item));
    if(!hits.length)return '';
    return '入荷予定が残っています（'+hits.map(s=>s.id+' '+mat(s.item).name+' '+fmt(s.remaining)+' '+mat(s.item).unit).join('、')+'）。通常受入やExcel取込では予定残が減りません。予定分は「材料所要量」→「入荷管理」で受け入れてください。';
  }
  function show(next,editor=null){
    tab=next;form=editor;draft=null;dirty=false;seq=0;selected='';render();
    $('mrpPage').scrollIntoView({block:'nearest'});
  }
  function inputChanged(el){
    if(el.closest('#mrpForm'))dirty=true;
    if(!el.closest('#mrpEdit'))return;
    dirty=true;draft=null;
    $('mrpTrial').innerHTML='';
    $('mrpSave').disabled=true;
    $('mrpDirty').textContent='未試算';
  }
  function suggestions(){
    return Object.values(report().items).flatMap(m=>m.rows.filter(r=>r.suggested).map(r=>({m,r})))
      .sort((a,b)=>a.r.release-b.r.release||a.r.need-b.r.need||a.m.item.localeCompare(b.m.item));
  }
  function source(n){
    return e(n.demand)+(n.step?' / '+e(n.step)+' @'+e(n.slot):'（直接）');
  }
  function detail(){
    const m=report().items[selected];
    if(!m)return '';
    const rows=m.rows.map(r=>{
      const parts=r.needs.map(n=>source(n)+'　'+fmt(n.qty)+(n.need<r.at?'（'+date(n.need)+'）':''))
        .concat(r.receipts.map(s=>(s.kind==='work'?'完成見込 ':'入荷予定 ')+e(s.id)+'　+'+fmt(s.qty)));
      return `<tr><td>${time(r.at)}</td><td>${parts.join('<br>')||'安全在庫の確認'}</td>
        <td>${fmt(r.incoming)}</td><td>${fmt(r.gross)}</td><td class="${r.balance<0?'bad':''}">${fmt(r.balance)}</td>
        <td>${fmt(r.net)}</td><td><b>${fmt(r.suggested)}</b></td><td>${fmt(r.projected)}</td></tr>`;
    }).join('');
    const risks=m.rows.flatMap(r=>r.needs.filter(n=>n.single_lot_risk)
      .map(n=>source(n)+' 計'+quantity(n.slot_qty,m.item)));
    return `<div class="swBetween swPad"><h2>所要量の内訳　${label(m.item)}　<small>単位　${e(mat(m.item).unit)}</small></h2>
      <span>引当可能 ${fmt(m.free)}　予約残 ${fmt(m.reserved)}　保留 ${fmt(m.held)}　安全在庫 ${fmt(m.safety)}</span></div>
      ${rows?tbl(['時刻','需要番号・工程・材料欄 ／ 供給元','供給','総所要','提案前残','正味所要','手配案','提案後残'],rows):empty('この品目の需要・入荷予定はありません。')}
      <div class="swPad"><p>提案前残は未手配のままの累計です。正味所要と提案後残には前回までの手配案を繰り越します。</p>
      ${risks.length?`<p class="mrpWarn">単一ロットの確認が必要です。${risks.join('、')}。同じ材料欄には全セット分をまとめて割り当てます。早い需要から順に仮配分しています。入荷ロットの大きさや指示の分割を確認してください。</p>`:''}</div>`;
  }
  function handoff(){
    const lines=reg().plan.demands.filter(d=>d.kind==='route');
    if(!lines.length||draft)return '';
    return `<section class="card swBlock"><div class="swPad"><h2>製造予定から指示へ</h2>
      <p>経路・数量・期限を引き継ぎます。投入ロットを選び、日程を試算してから製造指示を登録できます。</p></div>
      ${tbl(['需要番号','経路・版','セット数','完成期限','操作'],lines.map(d=>`<tr><td>${e(d.id)}</td><td>${e(d.route)} 第${d.revision}版${d.context?'<br>'+e(d.context.product+' / '+d.context.site+' / '+d.context.date):''}</td>
        <td>${d.sets}</td><td>${time(d.due)}</td><td>${button('order','製造指示を作成',d.id,'swLink',!canPlan())}</td></tr>`).join(''))}</section>`;
  }
  function results(){
    const all=Object.values(report().items),needs=suggestions(),clock=state().clock;
    if(!all.length)return empty('「需要・調達条件」で製造予定または品目の直接需要を追加してください。');
    if(!report().items[selected])selected=needs[0]?.m.item||all[0].item;
    const counters=[['対象品目',all.length,'品目'],['手配が必要',all.filter(m=>m.suggested).length,'品目'],['手配案',needs.length,'件'],
      ['手配期限超過',needs.filter(({r})=>r.release<clock).length,'件','bad'],['入荷遅れ',supplyList().filter(late).length,'件','bad']];
    const missing=all.flatMap(m=>Object.entries(m.shortages).map(([lot,q])=>jumpLot(lot)+' '+quantity(q,m.item)));
    const offers=needs.map(({m,r})=>{
      const status=r.release<clock?flag('期限超過','blocked'):r.release===clock?flag('今すぐ','running'):flag('期限内','done');
      return `<tr><td>${status}　<b>${date(r.release)}</b></td>
        <td>${button('detail',mat(m.item).name,m.item,'swLink')} <small>${e(m.item)}</small></td>
        <td>${date(r.need)}</td><td>${fmt(r.gross)}</td><td>${quantity(r.net,m.item)}</td>
        <td><strong>${quantity(r.suggested,m.item)}</strong></td>
        <td>${e([...new Set(r.needs.map(n=>n.demand))].join('、'))||'安全在庫'}</td>
        <td>${draft?'試算中':button('propose','入荷予定に登録',m.item+'|'+r.at,'swLink',!canPlan())}</td></tr>`;
    }).join('');
    return `<div class="swStats">${counters.map(([title,value,unit,css])=>`<div><label>${title}</label><strong class="${value&&css||''}">${fmt(value)}</strong> <small>${unit}</small></div>`).join('')}</div>
      ${missing.length?`<div class="swAlert">製造指示の予約に対し、良品または入荷予定が不足しています。${missing.join('、')}。入荷時刻・判定・投入元を見直してください。手配案には加えていません。</div>`:''}
      ${supplyList().some(late)?'<div class="swAlert">入荷遅れは供給から除外しています。再手配の前に「入荷管理」で受入または予定変更を行ってください。</div>':''}
      <section class="card"><div class="swBetween swPad"><h2>${draft?'試算結果　未保存':'手配提案'}　<small>手配期限の早い順</small></h2>
        ${button('csv','提案をCSV保存','','',!needs.length)}</div>
      ${offers?tbl(['手配期限','品目','必要時刻','総所要','正味所要','手配案','需要番号','操作'],offers):empty('追加の手配提案はありません。')}
      </section>
      <section class="card swBlock"><div class="swBetween swPad"><h2>品目別の過不足</h2><p>品目名を選ぶと時刻別の内訳を表示します。</p></div>
        ${tbl(['品目','単位','引当可能','安全在庫','総所要','入荷・完成見込','手配案計','確認事項'],all.map(m=>`<tr class="${m.item===selected?'mrpOn':''}">
          <td>${button('detail',mat(m.item).name,m.item,'swLink')} <small>${e(m.item)}</small></td><td>${e(mat(m.item).unit)}</td>
          <td>${fmt(m.free)}</td><td>${fmt(m.safety)}</td><td>${fmt(m.gross)}</td><td>${fmt(m.rows.reduce((v,r)=>v+r.incoming,0))}</td><td><b>${fmt(m.suggested)}</b></td>
          <td>${[m.rows.some(r=>r.single_lot_risk)?flag('単一ロット要確認','running'):'',m.overdue?flag('入荷遅れ','blocked'):'',m.rows.some(r=>r.need<clock)?flag('必要時刻超過','blocked'):''].join(' ')}</td></tr>`).join(''))}
      </section><section id="mrpDetail" class="card swBlock">${detail()}</section>${handoff()}
      <p class="swBlock">必要時刻は1セットの標準時間で逆算した目安です。セット間の順番・設備の空き・段取りは「生産計画」で、線材の連続長と切断ロスは「取り合わせ」で確認してください。</p>`;
  }
  function editRow(kind,v={}){
    const key='mr'+(++seq),isRoute=kind==='route',isPolicy=kind==='policy';
    const value=(field,title,x,min=1)=>input(key+field,title,x,'number','min="'+min+'" step="1"');
    const pick=(field,title,opts,current)=>select(key+field,title,[['','選択してください'],...opts],current??'');
    return `<div class="mrpRow swLine" data-key="${key}" data-kind="${kind}">
      ${isPolicy?'':input(key+'Id','需要番号',v.id||'','text','maxlength="12"')}
      ${isRoute?pick('Code','製造経路・版',routes(),v.route?v.route+'|'+v.revision:''):pick('Code','品目・単位',itemOptions(),v.item)}
      ${isPolicy?value('Lead','調達時間（分）',v.lead??0,0)+value('Safety','安全在庫',v.safety??0,0)+value('Min','最小手配数',v.min??1)+value('Multiple','手配単位',v.multiple??1):
        value('Qty',isRoute?'セット数':'必要数量',v.sets??v.qty??1)+timeInput(key+'Due',isRoute?'完成期限':'必要時刻',v.due??Math.min(44640,state().clock+240))}
      ${isRoute?' <div id="'+key+'Context">'+MasterDates.form(key,state(),state().catalog.routes[v.route]?.[v.revision-1]?.route,false,v.context)+'</div>':''}
      ${button('remove','行削除',key,'swDanger')}</div>`;
  }
  function edit(){
    const p=reg().plan;
    return `<div class="card swPad" id="mrpEdit">
      <div class="swBetween"><h2>未指示の需要</h2><div class="swLine">${button('add','＋ 製造予定','route','',!routes().length)+button('add','＋ 直接需要','item')}</div></div>
      <p>製造予定は完成期限から工程時間を逆算します。直接需要は試作・補修などの品目単位の必要数です。翌日は +1 08:30 と入力します。</p>
      <div id="mrpDemands">${p.demands.map(d=>editRow(d.kind,d)).join('')}</div>
      <p class="swBlock">同じ番号・経路版・セット数・完成期限で製造指示を登録すると、製造予定は予約に引き継がれます。番号を変えると別の需要として集計されます。</p>
      <div class="swBetween swBlock"><h2>品目別の調達条件</h2>${button('add','＋ 調達条件','policy')}</div>
      <p>条件未設定の品目は調達時間・安全在庫が 0、最小手配数・手配単位が 1 です。</p>
      <div id="mrpPolicies">${p.policies.map(v=>editRow('policy',v)).join('')}</div>
      <div class="swLine swBlock">${button('trial','所要量を試算','','primary')}
        <button type="button" data-op="mrp-save" id="mrpSave" disabled>需要・調達条件を保存</button>
        ${button('discard','元に戻す')}<span id="mrpDirty">${canPlan()?'保存した内容を表示中':'試算のみ可能です'}</span></div>
      </div><div id="mrpTrial" class="swBlock"></div>`;
  }
  function readPlan(){
    const plan={demands:[],policies:[]};
    document.querySelectorAll('#mrpEdit .mrpRow').forEach(row=>{
      const {kind,key}=row.dataset,code=text(key+'Code');
      if(!code)throw Error('経路または品目を選んでください。');
      const n=k=>num($(key+k));
      if(kind==='policy'){
        plan.policies.push({item:code,lead:n('Lead'),safety:n('Safety'),min:n('Min'),multiple:n('Multiple')});
      }else{
        const id=text(key+'Id'),due=parseTime(key+'Due'),qty=n('Qty');
        const [route,revision]=code.split('|');
        plan.demands.push(kind==='route'?{kind,id,route,...MasterDates.read(key),revision:Number(revision),sets:qty,due}:{kind,id,item:code,qty,due});
      }
    });
    return plan;
  }
  function editor(){
    const {mode,id,item,qty,at}=form,s=reg().supplies[id],isNew=mode==='new',receive=mode==='receive';
    const name=receive?'受入実績を登録':isNew?'入荷予定を登録':'予定時刻を変更';
    return `<section id="mrpForm" class="card swPad swBlock"><h2>${name}　${isNew?'':e(id)+'　'+label(s.item)+'　残 '+quantity(s.remaining,s.item)}</h2>
      <div class="swLine swBlock">${isNew?input('mrpId','入荷番号',id,'text','maxlength="32"')+select('mrpCode','品目・単位',[['','選択してください'],...itemOptions()],item):''}
        ${receive?input('mrpLot','新規ロット番号','','text','maxlength="32"'):''}
        ${isNew||receive?input('mrpQty',receive?'受入数':'入荷予定数',qty,'number','min="1" step="1"'):''}
        ${timeInput('mrpAt',receive?'受入時刻':'入荷予定時刻',at)}
        ${button('post',name,'','primary')+button('close','閉じる')}</div>
      <p>${receive?'良品として新しい材料ロットを作成し、現在時刻を受入時刻まで進めます。分納は受入分だけを入力してください。':'入荷予定は社内の記録です。仕入先への送信は行いません。翌日は +1 08:30 と入力します。'}</p>
      ${form.note?`<p class="mrpWarn">${e(form.note)}</p>`:''}</section>`;
  }
  function supplies(){
    const rows=supplyList().map(s=>{
      const {reserved,net,status}=inbound('@'+s.id);
      const badge=flag(status,late(s)?'blocked':!s.remaining?'done':s.receipts.length&&!s.cancelled?'running':'pending');
      return `<tr><td>${badge}${net<0?'<br>'+flag('予約不足 '+quantity(-net,s.item),'blocked'):''}</td><td>${e(s.id)}</td><td>${label(s.item)}</td><td>${time(s.at)}</td><td>${quantity(s.qty,s.item)}</td>
        <td>${s.cancelled?'0（取消 '+fmt(s.remaining)+'）':fmt(s.remaining)}</td>
        <td>${fmt(reserved)} / ${fmt(Math.max(0,net))}</td>
        <td>${s.receipts.map(v=>jumpLot(v.lot)+' '+fmt(v.qty)+' / '+time(v.at)).join('<br>')||'—'}</td>
        <td>${open(s)&&!form?btn('dl-open','納期試算',s.id,'swLink')+button('receive','受入',s.id,'swLink',!canAct())+button('reschedule','時刻変更',s.id,'swLink',!canPlan())+button('cancel','残取消',s.id,'swLink',!canPlan()):''}</td></tr>`;
    }).join('');
    return `<section class="card"><div class="swBetween swPad"><div><h2>入荷予定と受入履歴</h2>
      <p>入荷遅れは供給に含めません。予定分の受入はここから登録してください。</p></div>${button('new','＋ 入荷予定','','primary',!canPlan()||!!form)}</div>
      ${rows?tbl(['状態','入荷番号','品目','予定時刻','予定数','未入荷残','予約 / 空き','受入ロット・数量・時刻','操作'],rows):empty('登録した入荷予定はありません。')}</section>`;
  }
  function view(){
    const tabs=[['report','所要量・手配提案'],['edit','需要・調達条件'],['supply','入荷管理']];
    if(get().delivery?.capacity)tabs.splice(1,0,['finite','設備基準の所要量']);
    const ready=itemOptions().length>0;
    return `<div id="mrpPage">
      <div class="swHeading"><div><h1>材料所要量計画 <small>MRP</small></h1>
        <p>現在 ${time(state().clock)}　未指示の需要 ${reg().plan.demands.length} 件　入荷待ち ${supplyList().filter(open).length} 件</p></div>
      ${ready?`<div class="seg">${tabs.map(([k,title])=>button('tab',title,k,tab===k?'on':'')).join('')}</div>`:''}</div>
      ${ready&&tab!=='edit'&&!form?`<div class="swBetween swHint dlBanner"><span>${tab==='finite'?'指示済み枠を確保し、材料があれば設備に割り付く最早時刻から所要量を計算します。':tab==='supply'?'有効な未入荷残から予約分を差し引きます。入荷遅れ・残取消の空きは0です。':'製造期限から所要量を逆算します。入荷の遅れと設備待ちは納期影響で確認できます。'}</span>${btn('tab','納期影響を開く','delivery')}</div>`:''}
      ${ready?(tab==='edit'?edit():tab==='supply'?(form?editor():'')+supplies():`<div id="mrpResult">${results()}</div>`):
        `<section class="card swPad"><h2>計算に使う品目を登録してください</h2>
        <p>品目を登録すると、直接需要と調達条件を設定できます。製造予定には経路・BOMが必要です。上部の「材料所要量サンプル」で計算例を確認できます。</p>
        <div class="swLine swBlock">${btn('tab','品目・設備を開く','catalog','primary')+btn('tab','Excel取込','excel')}</div></section>`}
    </div>`;
  }
  function exportCsv(){
    const rows=[['状態','品目コード','品目名','単位','手配期限','必要時刻','総所要','正味所要','手配案','需要番号','単一ロット要確認']];
    for(const {m,r} of suggestions()){
      const i=mat(m.item);
      rows.push([draft?'試算':'保存済条件',m.item,i.name,i.unit,date(r.release),date(r.need),r.gross,r.net,r.suggested,
        [...new Set(r.needs.map(n=>n.demand))].join(' / ')||'安全在庫',r.single_lot_risk?'要確認':'']);
    }
    const cell=x=>'"'+(/^\s*[=+@\-＝＋＠－]/.test(x)?"'":'')+String(x).replaceAll('"','""')+'"';
    const csv=rows.map(row=>row.map(cell).join(',')).join('\r\n');
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob(['\uFEFF',csv],{type:'text/csv;charset=utf-8'}));
    a.download=`MRP-${get().seed}-r${get().revision}${draft?'-trial':''}.csv`;
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
  }
  function nextId(){
    let n=1;
    while(reg().supplies['IN-'+String(n).padStart(3,'0')])n++;
    return 'IN-'+String(n).padStart(3,'0');
  }
  function post(){
    const {id,mode}=form,at=parseTime('mrpAt');
    let cmd,msg;
    if(mode==='receive'){
      const lot=text('mrpLot'),qty=num($('mrpQty')),s=reg().supplies[id];
      if(!confirm(`${id} の ${mat(s.item).name} を ${time(at)} に ${fmt(qty)} ${mat(s.item).unit} 受け入れますか？\nロット ${lot} に良品を登録します。受入実績は取り消せません。`))return;
      cmd={type:'mrp_receive',id,at,lot,qty};msg='受入実績と未入荷残を更新しました。';
    }else if(mode==='reschedule'){
      cmd={type:'mrp_reschedule',id,at};msg='入荷予定を変更しました。';
    }else{
      cmd={type:'mrp_supply',id:text('mrpId'),item:text('mrpCode'),qty:num($('mrpQty')),at};msg='入荷予定を登録し、所要量を再計算しました。';
    }
    return save(cmd,msg,()=>{tab='supply';});
  }
  function action(op,id){
    switch(op){
      case 'tab':if(leave())show(id);return;
      case 'discard':if(leave())show('edit');return;
      case 'add':{
        const dest=id==='policy'?$('mrpPolicies'):$('mrpDemands');
        if(dest.childElementCount>=(id==='policy'?128:64))throw Error('行数が上限に達しています。');
        dest.insertAdjacentHTML('beforeend',editRow(id));
        inputChanged(dest);dest.lastElementChild.scrollIntoView({block:'nearest'});return;
      }
      case 'remove':$(id+'Code').closest('.mrpRow').remove();inputChanged($('mrpEdit'));return;
      case 'trial':{
        const plan=readPlan(),result=simulate(plan);
        selected='';draft={plan,result};
        $('mrpTrial').innerHTML=results();
        const keys=['demands','policies','context','site','product','date','kind','id','route','revision','sets','due','item','qty','lead','safety','min','multiple'];
        const identical=JSON.stringify(plan,keys)===JSON.stringify(reg().plan,keys);
        $('mrpDirty').textContent=identical?'保存内容と同じ条件':'試算中・未保存';
        $('mrpSave').disabled=!canPlan()||identical;
        $('mrpSave').scrollIntoView({block:'start'});return;
      }
      case 'save':{
        if(!canPlan()||!draft||JSON.stringify(readPlan())!==JSON.stringify(draft.plan))throw Error('試算をやり直してください。');
        if(!confirm('需要 '+draft.plan.demands.length+' 件、調達条件 '+draft.plan.policies.length+' 件で保存しますか？'))return;
        return save({type:'mrp_plan',plan:draft.plan},'所要量計画を保存しました。製造指示と在庫は変更していません。');
      }
      case 'detail':
        selected=id;$(draft?'mrpTrial':'mrpResult').innerHTML=results();
        $('mrpDetail').scrollIntoView({block:'nearest'});return;
      case 'order':return order(reg().plan.demands.find(d=>d.id===id));
      case 'csv':return exportCsv();
      case 'new':return show('supply',{mode:'new',item:'',id:nextId(),qty:1,at:state().clock});
      case 'propose':{
        const [item,at]=id.split('|'),row=report().items[item].rows.find(r=>r.at===Number(at));
        const notes=[];
        if(row.release<state().clock)notes.push('手配期限を過ぎています。入荷可能な時刻に修正してください。');
        if(row.single_lot_risk)notes.push('単一ロットの不足に注意してください。');
        if(row.suggested>1e9)notes.push('1件の上限は10億です。分割登録してください。');
        return show('supply',{mode:'new',item,id:nextId(),qty:Math.min(row.suggested,1e9),at:row.at,note:notes.join(' ')});
      }
      case 'close':if(leave())show('supply');return;
      case 'receive':case 'reschedule':{
        const s=reg().supplies[id];
        return show('supply',{mode:op,id,qty:s.remaining,at:op==='receive'?state().clock:Math.max(state().clock,s.at)});
      }
      case 'post':return post();
      case 'cancel':
        if(confirm(id+' の未入荷残 '+quantity(reg().supplies[id].remaining,reg().supplies[id].item)+' を取り消しますか？ 受入済みの在庫は残ります。'))
          return save({type:'mrp_cancel',id},'未入荷残を取り消しました。',()=>{tab='supply';});
    }
  }
  return {view,action,reset,inputChanged,leave,pending,inbound,awaiting:()=>supplyList().some(open)};
}
