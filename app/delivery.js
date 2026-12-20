'use strict';
// Preview the exact same single event that will be appended by save().
function createDeliveryUI({$,e,btn,input,select,tbl,empty,time,span,fmt,timeInput,parseTime,num,text,workLink,capacity,
  get,save,canPlan,render,openPage,announce,simulate}){
  let current='',target='',trial=null,dirty=false;
  const state=()=>get().state;
  const arrivals=()=>Object.values(state().mrp.supplies).filter(s=>s.remaining&&!s.cancelled).sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id));
  const item=s=>state().catalog.items[s.item];
  const free=s=>Math.max(0,s.remaining-(state().lots['@'+s.id]?.reserved||0));
  const button=(op,...args)=>btn('dl-'+op,...args);
  const badge=(v,k)=>`<span class="swTag ${k}">${e(v)}</span>`;
  const signed=n=>n==null?'—':(n>0?'+':'')+fmt(n)+' 分';
  const status=o=>o.eta==null?badge('見込未定','blocked'):o.margin<0?badge(fmt(-o.margin)+' 分遅れ','blocked'):
    o.margin===0?badge('余裕なし','running'):badge('余裕 '+fmt(o.margin)+' 分','done');
  const ranked=v=>Object.values(v.orders).sort((a,b)=>(a.margin??-Infinity)-(b.margin??-Infinity)||a.due-b.due||a.id.localeCompare(b.id));
  const counters=v=>{
    const rows=ranked(v);
    return [rows.length,rows.filter(o=>o.delta>0).length,rows.filter(o=>o.margin<0).length,
      rows.filter(o=>o.eta==null).length,v.operations.filter(o=>o.changed).length];
  };
  function options(p,qty,old){
    const choices=arrivals().filter(s=>item(s).name===p.item&&item(s).unit===p.unit&&s.at>=state().clock&&free(s)>=qty)
      .map(s=>['@'+s.id,`@${s.id}　入荷 ${time(s.at)}　空き ${fmt(free(s))}${p.unit}`]);
    if(old?.startsWith('@')&&!choices.some(([k])=>k===old))choices.unshift([old,old+'　現在の引当']);
    return choices;
  }
  function reset(){current='';target='';trial=null;dirty=false;}
  function leave(){return !dirty||confirm('未保存の入荷時刻と試算を破棄して移動しますか？');}
  function banner(){
    const v=get().delivery;
    if(!v||(!arrivals().length&&!v.event&&!Object.keys(state().mrp.deliveries).length))return '';
    const [n,,late,unknown]=counters(v);
    return `<div class="swBetween swHint dlBanner"><span>納入見込み　${n} 件のうち　<b class="${late?'bad':''}">納期超過 ${late} 件</b>　未定 ${unknown} 件　<small>未指示を含む</small></span>${btn('tab','納期影響を開く','delivery')}</div>`;
  }
  function panel(s){
    if(!s)return `<div class="swHint dlBanner">変更できる入荷予定がありません。${btn('inbound','入荷管理を開く')}</div>`;
    return `<section class="card swPad dlPanel"><div class="swLine">
      ${select('dlSupply','入荷番号・品目',arrivals().map(a=>[a.id,a.id+'　'+item(a).name]),current)}
      <div><small>登録時刻</small><b class="${s.at<state().clock?'bad':''}">${time(s.at)}${s.at<state().clock?'　未着':''}</b></div>
      ${timeInput('dlAt','変更後の入荷時刻',trial?.command.at??Math.max(state().clock,s.at))}
      ${button('plus','＋2時間で試算')+button('trial','影響を試算','','primary')}
      ${button('reset','試算をクリア')+button('save','変更を登録','','',!trial||!canPlan())}
    </div><p>未入荷 ${fmt(s.remaining)} ${e(item(s).unit)}　指示引当 ${fmt(state().lots['@'+s.id]?.reserved||0)} ${e(item(s).unit)}　／　翌日は +1 08:30 と入力。入荷予定を変更しても、受入実績の登録まで着手は保留されます。</p></section>`;
  }
  function shipments(v){
    const rows=ranked(v);
    if(!rows.length)return empty('製造指示を登録するか、材料所要量に経路を使う製造予定を追加してください。');
    return `<section class="card"><div class="swBetween swPad"><h2>顧客別の納入見込み</h2>
      <small>未定・余裕の少ない順　／　納入見込み ＝ 全作業の完了・良品判定 ＋ 出荷・輸送</small></div>
      ${tbl(['納期判定','製番・需要','得意先','出荷可能時刻','出荷・輸送','変更前の納入','納入見込み','変動','顧客納期','関連入荷'],
      rows.map(o=>`<tr><td>${status(o)}</td><td><b>${e(o.id)}</b>　${o.forecast?badge('未指示','pending'):e(o.ticket)}</td>
        <td>${e(o.customer||'未設定')}</td><td>${time(o.finish)}</td><td>${fmt(o.shipping)} 分</td>
        <td>${time(o.before)}</td><td><b>${time(o.eta)}</b></td>
        <td class="${o.delta>0?'bad':o.delta<0?'ok':''}">${signed(o.delta)}</td><td>${time(o.due)}</td><td>${e(o.supplies.join('、')||'—')}</td></tr>`).join(''))}
      <p class="swPad">納入条件を登録した製番は最終出力を出荷用に確保します。未設定の場合は製造期限を納期とし、輸送は 0 分です。未指示分は指示済みの設備枠を確保した上での試算です。</p></section>`;
  }
  function operations(v){
    if(!v.operations.length)return '';
    let min=Infinity,max=0;
    for(const p of v.operations){min=Math.min(min,p.a??Infinity,p.before_a??Infinity);max=Math.max(max,p.b||0,p.before_b||0);}
    const left=Number.isFinite(min)?Math.floor(min/30)*30:0,right=Math.max(left+60,Math.ceil(max/30)*30);
    const bar=(a,b,cls)=>a==null?'':`<i class="${cls}" style="left:${100*(a-left)/(right-left)}%;width:${100*(b-a)/(right-left)}%"></i>`;
    const path={direct:'材料投入',successor:'後工程',other:'その他の変動'};
    const lane=i=>e(get().lanes[i]||'—');
    const lines=v.operations.map(p=>`<tr>
      <td><b>${e(p.group)}</b>　${e(p.title)}<br>${p.forecast?'<small>未指示　'+e(p.id.slice(1))+'</small>':workLink(p.id)}</td>
      <td>${p.path?badge(path[p.path],p.path==='direct'?'running':p.path==='successor'?'done':'pending'):'—'}</td>
      <td>${p.before_a!=null&&p.before_lane!==p.lane?lane(p.before_lane)+' → ':''}${p.a==null?'—':lane(p.lane)}</td>
      <td>${span(p.before_a,p.before_b)}</td>
      <td><div class="dlRail" aria-hidden="true">${bar(p.before_a,p.before_b,'dlOld')}${bar(p.a,p.b,p.changed?'dlNew shifted':'dlNew')}</div></td>
      <td>${p.reason?'<span class="bad">'+e(p.reason)+'</span>':'<b>'+span(p.a,p.b)+'</b>'}</td>
      <td>${p.material.map(m=>e(m.lot||m.item+' 不足')+(m.at!=null?'　'+time(m.at):'')).join('<br>')||'—'}</td></tr>`).join('');
    return `<section class="card swBlock"><div class="swBetween swPad"><h2>工程ごとの影響</h2>
      <small>上段　変更前　／　下段　現在・試算　　その他の変動には設備待ちや割付順の変化を含みます。</small></div>
      ${tbl(['製番・工程','入荷との関係','設備','変更前',`<div class="dlAxis"><span>${time(left)}</span><span>${time(right)}</span></div>`,'割付・保留理由','材料と供給時刻'],lines)}</section>`;
  }
  function results(){
    const v=trial?.delivery||get().delivery;
    const labels=['対象製番・需要','納入の後ろ倒し','納期超過','見込未定','変更工程'];
    const note=v.reference==null?'入荷を変更すると前後の差を表示します。':e(v.event)+' 直前の版 '+v.reference+' と比較　以降の実績・条件変更を含む';
    return `<div class="swLine dlCompare">${trial?badge('試算中・未登録','running'):badge('登録済み','done')}<span>${note}</span></div>
      ${v.notice?'<div class="swHold">'+e(v.notice)+'</div>':''}
      ${!((trial?.valid??get().valid_forecasts))?'<div class="swHold">作業見込みに非稼働時間との重複または計画範囲外があります。納期は参考値です。</div>':''}
      <div class="swStats">${counters(v).map((n,i)=>`<div><label>${labels[i]}</label><strong class="${n&&(i===2||i===3)?'bad':''}">${n}</strong> <small>件</small></div>`).join('')}</div>
      ${shipments(v)}${operations(v)}`;
  }
  function settings(){
    const v=get().delivery,groups=new Map();
    const orders=ranked(v).filter(o=>o.editable);
    if(!orders.some(o=>o.id===target))target=orders[0]?.id||'';
    const o=v.orders[target];
    for(const p of v.operations.filter(p=>!p.forecast)){
      for(const m of p.material.filter(m=>m.lot?.startsWith('@'))){
        const key=(v.orders[p.group].editable?p.group:p.id)+'|'+m.lot;
        if(!groups.has(key))groups.set(key,{job:p.id,group:p.group,lot:m.lot,qty:0});
        groups.get(key).qty+=m.qty;
      }
    }
    const rebind=Array.from(groups.values()).map(({job,lot,qty,group},i)=>{
      const p=state().lots[lot].material;
      const lots=Object.values(state().lots).filter(l=>l.counts&&l.material.item===p.item&&l.material.unit===p.unit&&capacity(l)>=qty);
      const choices=[...lots.map(l=>[l.id,l.id+'　残 '+fmt(capacity(l))+p.unit]),...options(p,qty).filter(([k])=>k!==lot)];
      return `<div class="swLine"><span>${e(group)}　${e(lot)}　${fmt(qty)} ${e(p.unit)}</span>
        ${select('dlLot'+i,'変更先',[['',choices.length?'引当先を選択':'空きなし'],...choices],'')}
        ${button('rebind','引当を変更',job+'|'+lot.slice(1)+'|'+i,'',!canPlan()||!choices.length)}</div>`;
    }).join('');
    return `<div id="dlSettings" ${trial?'hidden':''}>
      ${o?`<section class="card swBlock swPad"><h2>納入条件</h2><div class="swLine">
        ${select('dlOrder','製番・需要',orders.map(a=>[a.id,a.id+'　'+a.customer]),target)}
        ${input('dlCustomer','得意先',o.customer,'text','maxlength="48"')}
        ${timeInput('dlDue','顧客納期',o.due)}${input('dlShip','出荷・輸送（分）',o.shipping,'number','min="0"')}
        ${button('terms','条件を保存','','',!canPlan())}</div></section>`:''}
      ${rebind?`<section class="card swBlock swPad"><h2>入荷引当の変更</h2><p>指示内の同じ入荷番号の予約を、同一品目の単一ロットか別の入荷予定にまとめて移します。</p>${rebind}</section>`:''}
      ${arrivals().length?`<section class="card swBlock swPad"><h2>未着の確認</h2><div class="swLine">${timeInput('dlClock','確認時刻',state().clock)}
        ${button('time','実績時点を進める','','',!canPlan())}</div><p>確認時刻より前の未着分は供給から除外します。実績時点は戻せません。</p></section>`:''}
    </div>`;
  }
  function view(){
    const list=arrivals(),v=get().delivery;
    const s=list.find(s=>s.id===current)||list.find(s=>s.id===v.focus)||list[0];
    current=s?.id||'';
    return `<div id="dlPage"><div class="swHeading"><div><h1>入荷と納期への影響</h1>
      <p>実績時点 ${time(state().clock)}　／　入荷から設備割付、出荷可能時刻、顧客への納入までを再計算</p></div>
      <div class="swLine">${btn('inbound','入荷管理')+btn('tab','生産計画','board')}</div></div>
      ${panel(s)}<div id="dlResult" aria-live="polite">${results()}</div>${settings()}</div>`;
  }
  function inputChanged(el){
    if(el.id!=='dlAt')return;
    dirty=true;trial=null;
    $('dlPage').querySelector('[data-op="dl-save"]').disabled=true;
    $('dlSettings').hidden=true;
    $('dlResult').innerHTML='<div class="swHint">時刻の変更は未試算です。「影響を試算」を押してください。</div>';
  }
  function change(el){
    if(el.id==='dlOrder'){target=el.value;render();return;}
    if(!leave()){el.value=current;return;}
    current=el.value;trial=null;dirty=false;render();
  }
  function action(op,id){
    switch(op){
      case 'open':reset();current=id;return openPage('delivery');
      case 'reset':trial=null;dirty=false;return render();
      case 'plus':case 'trial':{
        const s=state().mrp.supplies[current];
        if(op==='plus'){
          $('dlAt').value=time(Math.max(state().clock,s.at)+120).replace('日 ',' ');
          inputChanged($('dlAt'));
        }
        const command={type:'mrp_reschedule',id:current,at:parseTime('dlAt')};
        const preview=simulate(command);
        trial={command,delivery:preview.delivery,valid:preview.valid_forecasts};
        dirty=true;render();return;
      }
      case 'save':{
        if(!canPlan()||!trial||trial.command.id!==current||trial.command.at!==parseTime('dlAt'))throw Error('入荷予定を再試算してください。');
        if(confirm(current+' の入荷を '+time(trial.command.at)+' に変更しますか？ 基準計画は維持します。')){
          return save(trial.command,'入荷時刻を更新し、材料・工程・納期を再計算しました。',()=>{current=get().delivery.focus;});
        }
        return;
      }
      case 'terms':{
        const cmd={type:'mrp_delivery',id:target,customer:text('dlCustomer'),due:parseTime('dlDue'),shipping:num($('dlShip'))};
        return save(cmd,'納入条件を更新しました。',()=>{target=cmd.id;});
      }
      case 'rebind':{
        const [job,supply,i]=id.split('|'),lot=text('dlLot'+i);
        if(!lot)throw Error('変更先を選択してください。');
        if(confirm(job+' と同じ指示の @'+supply+' を '+lot+' に変更しますか？'))
          return save({type:'mrp_rebind',job,supply,lot},'引当先を変更し、納期を再計算しました。');
        return;
      }
      case 'time':{
        const at=parseTime('dlClock');
        if(confirm(time(at)+' に実績時点を進めます。時点は戻せません。実績の登録漏れはありませんか？'))
          return save({type:'mrp_time',at},'実績時点を更新し、未着の影響を反映しました。');
      }
    }
  }
  return {view,action,reset,leave,change,inputChanged,banner,options};
}
