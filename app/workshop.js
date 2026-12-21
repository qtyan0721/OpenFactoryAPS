(()=>{
'use strict';
if(!EngineBridge.ready){
  const warning=document.createElement('div');
  warning.id='swBootError';warning.setAttribute('role','alert');warning.className='swAlert';
  warning.textContent='製造管理を起動できません。計算用のWebAssemblyを読み込めなかったため、下の画面は日程比較専用です。配布版のHTMLを最新版のEdgeまたはChromeで開き直してください。開発時は web プロファイルで再ビルドしてください。';
  document.body.prepend(warning);
  return;
}
const $=id=>document.getElementById(id),root=$('workshop');
const {kinds,walk}=Genealogy;
const stateNames={pending:'未着手',running:'着手中',done:'完了',blocked:'未割付'};
const roles={operator:'現場',viewer:'閲覧',planner:'計画担当',publisher:'管理・確定'};
const eventNames={master_draft:'改訂下書き',master_submit:'改訂申請',master_review:'改訂判定',master_retire:'適用廃止',undo_plan:'計画を元に戻す',redo_plan:'計画をやり直す',mrp_delivery:'納入条件',mrp_rebind:'入荷引当変更',mrp_time:'入荷状況確認',mrp_plan:'所要量計画',mrp_supply:'入荷予定',mrp_cancel:'入荷残取消',mrp_receive:'予定分の受入',mrp_reschedule:'入荷予定変更',cut_plan:'取り合わせ登録',cancel_cuts:'取り合わせ取消',wire_order:'線材加工指示',register_coil:'元巻登録',unit_rule:'個体管理の設定',unit_order:'分解・再組立指示',furnace_recipe:'炉レシピ改訂',load_run:'ラン編成',unload_run:'ラン解除',start_run:'ラン着手',forecast_run:'ラン見込',finish_run:'ラン完了',rules:'計画条件',import:'一括登録',disposition:'保留品判定',master:'工程改訂',plan:'作業追加',start:'着手',finish:'完了',forecast:'見込変更',revise:'作業変更',receive:'材料受入',cancel:'作業取消',issue:'計画確定'};
const nav={board:'生産計画',mrp:'材料所要量',delivery:'納期影響',capacity:'計画条件',wires:'線材管理',cutting:'取り合わせ',units:'個体組立',runs:'炉ラン',loads:'日別負荷',engineering:'マスタ改訂',catalog:'品目・設備',master:'工程マスタ',routes:'経路・BOM',orders:'製造指示',work:'作業・実績',trace:'製造履歴',excel:'Excel取込',log:'更新履歴'};
const engines={base:'登録順',ga:'遺伝的アルゴリズム',sa:'焼きなまし法',mix:'GA → SA'};
const e=v=>String(v??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const options=(pairs,sel)=>pairs.map(([k,v])=>`<option value="${e(k)}" ${String(k)===String(sel)?'selected':''}>${e(v)}</option>`).join('');
const btn=(action,text,id='',cls='',disabled=false)=>`<button type="button" class="${cls}" data-op="${action}" data-id="${e(id)}" ${disabled?'disabled':''}>${e(text)}</button>`;
const input=(id,title,value='',type='text',attrs='')=>`<label>${e(title)}<input id="${id}" type="${type}" value="${e(value)}" ${attrs}></label>`;
const select=(id,title,pairs,value)=>`<label>${e(title)}<select id="${id}">${options(pairs,value)}</select></label>`;
const tag=status=>`<span class="swTag ${status}">${stateNames[status]}</span>`;
const fmt=v=>v?.toLocaleString('ja-JP')??'—';
const time=m=>m==null?'—':(m>=960?'+'+Math.floor((m+480)/1440)+'日 ':'')+String(Math.floor((m+480)/60)%24).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
const timeInput=(id,title,m)=>input(id,title,time(m).replace(/日 /g,' '),'text','placeholder="08:00" maxlength="10"');
function parseTime(id){
  const found=/^(?:\+([1-9]\d?)\s+)?(\d{1,2}):(\d{2})$/.exec($(id).value.trim());
  if(!found||+found[2]>=24||+found[3]>=60)throw Error('時刻は 08:30 の形式で入力してください。翌日は +1 08:30 です。');
  const v=1440*Number(found[1]||0)+Number(found[2])*60+Number(found[3])-480;
  if(v<0)throw Error('始業 08:00 以降を指定してください。');
  return v;
}
const amount=p=>fmt(p.qty)+' '+e(p.unit);
const portName=p=>e(p.item)+'　'+amount(p);
const jumpLot=k=>k.startsWith('@')?btn('dl-open',k,k.slice(1),'swLink'):btn('lot',k,k,'swLink');
const workLink=id=>btn('work',id,id,'swLink');
const span=(a,b)=>a==null?'—':time(a)+' – '+time(b);
const diff=(w,r)=>!w.baseline||r.b==null?null:r.b-w.baseline[1];
const delta=n=>n==null?'—':`<span class="${n>0?'bad':n<0?'ok':''}">${n>0?'+':''}${n} 分</span>`;
const tbl=(head,body)=>`<div class="swScroll"><table><thead><tr>${head.map(h=>'<th>'+h+'</th>').join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
const empty=text=>`<div class="swEmpty">${e(text)}</div>`;
let page='board',seed='dispatch',method='base',state,rows,lanes,data,journal,token='';
const pendingLocal=new Map();
let workId='E2',lotId='A1-1',masterCode='GAT',version=0,includePlan=false,mode='edit',busy=false;
const shared=location.protocol==='https:'||(location.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(location.hostname));
const role=()=>token?data.role:journal?.readOnly?'viewer':'publisher';
const canPlan=()=>['publisher','planner'].includes(role());
const canAct=()=>['publisher','operator'].includes(role());
const masterList=()=>Object.keys(state.masters);
const byId=id=>state.work.find(w=>w.id===id);
const rowFor=id=>rows.find(w=>w.id===id);
const num=f=>{const x=f.value.trim();if(!/^\d+$/.test(x)||!Number.isSafeInteger(+x))throw Error('数量と分数には整数を指定してください。');return +x;};
function announce(text,bad=false){
  $('swMessage').textContent=text;
  $('swMessage').className=bad?'swAlert':'swNote';
  $('swMessage').hidden=!text;
}
// Only a stored prefix is historical. Every new or simulated command goes
// through the same stricter validation as a shared write.
function replayLog(log,command,extra={}){
  const events=log.map(r=>r.command);
  if(command)events.push(...(Array.isArray(command)?command:[command]));
  return EngineBridge.dispatch({schema:'aps.workshop.v1',seed,method,events,recorded:log.length,...extra});
}
const simulateCommand=cmd=>replayLog(getLog(),cmd);
function readLocal(){
  const unsaved=pendingLocal.get(seed);
  const entry=unsaved||WorkshopJournal.open(seed,log=>replayLog(log));
  if(entry.error){
    journal=entry;
    recovery(entry.error);
    return false;
  }
  const value=unsaved?replayLog(entry.log):entry.value;
  journal=entry;
  delete journal.value;
  load(value);
  return true;
}
function persist(log){
  const stored=WorkshopJournal.store(journal,log);
  if(stored){
    journal={seed,log,raw:JSON.stringify(log)};
    pendingLocal.delete(seed);
  }else{
    journal.log=log;
    pendingLocal.set(seed,journal);
  }
  return stored;
}
function protectLocal(){
  if(token||!pendingLocal.has(seed))return true;
  if(!confirm('端末に未保存の記録があります。JSON を退避して続けますか？ キャンセルすると、このまま作業を続けられます。'))return false;
  backup();
  return true;
}
window.addEventListener('beforeunload',ev=>{
  if(pendingLocal.size){ev.preventDefault();ev.returnValue=true;}
});
async function remote(command){
  const request=command?{method:'POST',body:JSON.stringify({revision:data.revision,request_id:crypto.randomUUID(),method,command})}:{};
  const r=await fetch('/api/v1/workshops/'+seed+(command?'/commands':'?method='+method),
    {...request,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},redirect:'error',cache:'no-store'});
  const value=await r.json();
  if(!r.ok)throw Error(typeof value.detail==='string'?value.detail:'更新できません。入力と最新版を確認してください。');
  return value;
}
function load(value){
  engineering.reset(seed,value);
  planningUI.reset(seed);deliveryUI.reset();mrpUI.reset();cutUI.reset();catalogUI.reset();capacityUI.reset();runUI.reset();trackingUI.reset();
  if(!token&&!journal.unavailable){
    try{ localStorage.setItem(WorkshopJournal.key('selected'),seed); }catch{/* Optional preference. */}
  }
  if(data&&data.seed!==seed){workId=seed==='workforce'?'E1':'E2';lotId='A1-1';masterCode='GAT';}
  data=value;state=value.state;rows=value.schedule;lanes=value.lanes;
  if(!byId(workId))workId=seed==='staff'&&byId('H104-1-A')?'H104-1-A':seed==='dispatch'&&byId('H104-1-G')?'H104-1-G':state.work[0]?.id||'';
  if(!state.lots[lotId])lotId=Object.keys(state.lots)[0]||'';
  if(!state.masters[masterCode])masterCode=masterList()[0]||'';
}
async function reload(){
  if(token)load(await remote());
  else if(!readLocal())return false;
  version=0;render();return true;
}
async function save(command,msg,after=()=>{}){
  let value;
  if(token)value=await remote(command);
  else{
    value=replayLog(journal.log,command);
    const record={actor:'端末',revision:value.revision,recorded_at:new Date().toISOString(),command};
    if(command.type==='issue')record.calculation=value.calculation;
    persist([...journal.log,record]);
  }
  load(value);after();render();
  announce(msg+(!token&&pendingLocal.has(seed)?'　未保存です。保存・接続から記録を退避してください。':''),!token&&pendingLocal.has(seed));
}
const seeds={lifecycle:'改訂承認・多階層BOMサンプル',dispatch:'納期回復・8製番サンプル',staff:'人員配置・勤務帯サンプル',workforce:'人員最適化・交替勤務サンプル',revisions:'新旧製品の併産・BOM改訂サンプル',demo:'実績入りサンプル',ready:'着手前サンプル',line:'線材・組立サンプル',service:'組立・修理サンプル',cutting:'取り合わせサンプル',cutcost:'費用・複数切断機サンプル',mrp:'材料所要量サンプル',delivery:'入荷遅れ・納期サンプル',blank:'新規データ'};
const datasetSelector=()=>`<select id="swSeed" aria-label="対象データ">${options(Object.entries(seeds),seed)}</select>`;
const importField='<label class="swFile">記録を読込<input id="swImport" type="file" accept=".json" multiple hidden></label>';
let parts=[];
function recovery(reason){
  parts=[];
  $('jhWarning').hidden=true;
  page='board';
  $('swNav').innerHTML='';
  $('swTools').innerHTML=datasetSelector();
  $('swSettings').hidden=true;
  $('swSettings').innerHTML='';
  $('swContent').innerHTML=`<section class="card swPad"><h1>端末記録の復旧　${e(seeds[seed])}</h1>
    <p>元の記録は変更していません。「元の記録を退避」でそのまま保存できます。別の対象を選ぶか、同じ対象の正常なバックアップを読み込んでください。</p>
    <div class="swLine">${btn('export','元の記録を退避')}${importField}${btn('reload','再読込')}</div></section>`;
  announce('記録を読み込めません。'+reason,true);
}
function top(){
  parts=[];
  const usage=WorkshopHistory.usage(data);
  $('jhWarning').innerHTML=usage?.banner||'';
  $('jhWarning').hidden=!usage?.banner;
  const last=token?'共有 '+e(data.actor)+' ・ '+roles[data.role]:journal.readOnly?'旧版の記録を読取専用で表示中　記録を保存してください':
    pendingLocal.has(seed)||journal.unavailable?'一時保存のみ':'この端末に保存';
  $('swNav').innerHTML=Object.entries(nav).map(([k,t])=>btn('tab',t,k,page===k?'picked':'')).join('')+
    btn('legacy','最適化の比較 ↗','','swOther');
  $('swTools').innerHTML=`${datasetSelector()}
    <span>${last}　更新 ${data.revision}${pendingLocal.size?'　未保存 '+[...pendingLocal.keys()].map(k=>e(seeds[k])).join('、'):''}</span>${btn('settings','保存・接続')}`;
  $('swSettings').innerHTML=`<div class="swLine">${btn('reload','最新版を取得')}${btn('export','記録を保存')}
    ${usage?btn('split','分割保存の準備'):''}
    ${!token?importField:''}
    ${!token&&pendingLocal.has(seed)?btn('retry-save','端末保存を再試行'):''}
    ${shared?(token?btn('logout','共有版から切断'):input('swPassword','接続キー','','password','autocomplete="off"')+btn('login','共有版を開く','','primary')):''}
    ${!token?btn('reset','このデータを初期状態に戻す','','swDanger'):''}</div>
    <div id="jhFiles" aria-live="polite"></div>
    <p>${token?'操作は共有版に保存されます。競合時は最新版を取得してください。':'端末版はブラウザの保存領域を使います。定期的に記録を保存してください。'}</p>
    ${usage?.detail||''}`;
}
function render(){
  planningUI.beforeRender();top();
  announce('');
  catalogUI.invalidate();runUI.invalidate();
  $('swContent').innerHTML=({ ...catalogUI.views,engineering:engineering.view,board,mrp:mrpUI.view,delivery:deliveryUI.view,wires:trackingUI.wires,cutting:cutUI.view,units:trackingUI.assemblies,runs:runUI.view,capacity:capacityUI.view,loads:loadView,master:masterView,work:workView,trace:traceView,log:logView})[page]();
  $('catNames').innerHTML=Object.values(state.catalog.items).map(i=>`<option value="${e(i.name)}">${e(i.code)}　${e(i.unit)}</option>`).join('');
  catalogUI.updateReferences();capacityUI.afterRender();planningUI.afterRender();
}
function summary(w,r){
  const times=[['設備',e(lanes[r.lane])],['基準計画',w.baseline?(w.baseline_lane===r.lane?'':e(lanes[w.baseline_lane])+'　')+span(...w.baseline):'未確定'],['実績・見込',span(r.a,r.b)],['完了差（基準比）',delta(diff(w,r))],['作業期限',time(w.due)]];
  if(state.rules||r.setup){
    if(r.lane!==w.spec.lane)times.push(['標準設備',e(lanes[w.spec.lane])]);
    times.push(['品種 ／ 段取り',e(r.family)+' ／ '+r.setup+' 分'],['担当 ／ 治工具',e(Gantt.label(r)||'—')+' ／ '+e(r.tool||'—')]);
    if(r.locked)times.push(['固定','基準計画を維持']);
  }
  return `<div class="swBetween"><strong>${w.id}　${e(w.spec.name)}</strong>${tag(r.status)}</div>
   <p>製番 ${w.ticket}　／　${w.spec.code} 第 ${w.revision} 版</p>
   ${runUI.badge(w)}<dl>${times.map(([t,v])=>'<dt>'+t+'</dt><dd>'+v+'</dd>').join('')}</dl>
   ${Workforce.detail(r,e,span)}
   ${r.reason?'<p class="bad">'+e(r.reason)+'</p>':''}
   <div class="swMaterial"><b>投入</b>${w.inputs.map(jumpLot).join(' ')}</div>
   <div class="swMaterial"><b>出力</b>${w.outputs.map(jumpLot).join(' ')}</div>`;
}
async function issueBaseline(){
  const context=planningUI.issueContext();
  const scope=PlanDisplay.scope(rows,context.matched);
  if(!await PlanDisplay.confirmIssue(scope,context,data,engines[method],e,span))return;
  const slots=scope.pending.map(({id,a,b,lane,family,setup,worker,tool,team})=>[id,a,b,{lane,family,setup,worker,tool,team}]);
  return save({type:'issue',method,snapshot:{version:Object.keys(state.runs).length?'workshop-12':'workshop-11',slots}},'未着手の全'+slots.length+'件を基準計画として確定しました。');
}
function board(){
  const blockers=rows.filter(s=>s.reason);
  const overdue=state.work.filter(v=>v.start!==null&&v.end===null&&(v.eta??v.start+(v.actual?.team?.duration??(v.spec.minutes+(v.actual?.setup||0))))<=state.clock);
  return `<div class="swHeading plTop"><div><h1>生産計画</h1><span>実績時点 <b>${time(state.clock)}</b>　基準計画 <b>第 ${state.issues} 版</b></span></div>
  <div class="swLine">${PlanDisplay.density(root,select)}
  ${select('swMethod','未着手の計算方式',Object.entries(engines),method)}
  ${capacityUI.compareButton()}${btn('pl-solve','納期回復案','','plSolve',!rows.length)}${btn('issue','基準計画を全件確定','','primary',role()!=='publisher'||!rows.some(r=>r.status==='pending')||!!blockers.length||!data.valid_forecasts)}</div></div>
  ${Workforce.band(data,btn)}
  ${capacityUI.comparison()}
  ${Object.entries(data.missing_workers||{}).map(([id,worker])=>'<div class="swHold">'+workLink(id)+' の担当者 '+e(worker.join('、'))+' が名簿にありません。再登録または完了実績の登録が必要です。</div>').join('')}
  ${!data.valid_forecasts&&!Object.keys(data.missing_workers||{}).length?'<div class="swHold">着手中の見込が設備停止・担当者の勤務外に重なるか、作業予定が計画期間の範囲外です。確定前に見込と勤務予定を確認してください。</div>':''}
  ${overdue.length?'<div class="swHold">見込超過　'+overdue.map(v=>workLink(v.id)).join('　')+'　実績時点の1分後に仮置きしています。見込または完了を登録してください。</div>':''}
  ${blockers.length?'<div class="swHold swBlockers">未割付　'+blockers.map(r=>workLink(r.id)+' '+e(r.reason)).join('　')+'</div>':''}
  ${planningUI.view()}`;
}
function loadView(){
  const cells=Genealogy.daily(state,rows);
  const maximum=Math.max(1,...cells.map(c=>Math.max(c.baseline,c.actual+c.remaining)));
  const blocked=rows.filter(r=>r.status==='blocked');
  const stale=state.work.filter(w=>w.start!==null&&w.end===null&&(w.eta??w.start+(w.actual?.team?.duration??(w.spec.minutes+(w.actual?.setup||0))))<=state.clock);
  let html=`<div class="swHeading"><div><h1>設備別の日負荷</h1>
    <p>08:00 から翌 08:00 までを1日として、設備を占有する分数を集計します。上段は基準計画、下段は実績時点までの経過と残作業です。</p></div>
    <div class="swLegend"><span>基準計画</span><span>経過</span><span>残作業</span></div></div>`;
  if(blocked.length)html+='<div class="swHold">未割付のため現在の負荷から除外　'+blocked.map(r=>workLink(r.id)).join('　')+'</div>';
  if(stale.length)html+='<div class="swHold">完了見込を過ぎた着手中作業があります。見込を更新してください。　'+stale.map(w=>workLink(w.id)).join('　')+'</div>';
  if(!cells.length)return html+empty('負荷を表示する作業がありません。');
  const lines=cells.map(c=>{
    const now=c.actual+c.remaining,width=v=>(v/maximum*100)+'%';
    const start=c.day*1440;
    const available=1440-(data.closed[c.lane]||[]).reduce((total,[a,b])=>total+Math.max(0,Math.min(b,start+1440)-Math.max(a,start)),0);
    return `<tr><td>${c.day?'＋'+c.day+'日':'当日'}</td><td>${e(lanes[c.lane])}</td>
      <td><div class="swLoadTrack"><span style="width:${width(c.baseline)}"></span>
      <div><i style="width:${width(c.actual)}"></i><b style="width:${width(c.remaining)}"></b></div></div></td>
      <td>${fmt(c.baseline)}</td><td>${fmt(c.actual)}</td><td>${fmt(c.remaining)}</td><td><strong>${fmt(now)}</strong></td><td>${delta(now-c.baseline)}</td><td>${available}</td><td class="${now>available?'bad':''}">${available?(100*now/available).toFixed(1)+'%':now?'操業外':'—'}</td></tr>`;
  }).join('');
  return html+'<section class="card">'+tbl(['生産日','設備','負荷の比較','基準（分）','経過（分）','残り（分）','合計（分）','基準との差','稼働可能（分）','負荷率'],lines)+
    `<p class="swPad">棒の最大幅は表示内の最大値 ${fmt(maximum)} 分です。負荷率は経過と残りの合計を、休憩・休日・設備停止を除いた稼働可能時間で割った値です。</p></section>`;
}

const units=['mm','個','枚','本','台','組'].map(u=>[u,u]);
const rules={
  gather:'線材2本以上を束ねます。等長が標準です。撚り補正では芯線別の投入長と束の仕上長を指定します。',
  separate:'切断後も元の集合と同じ順序・品目で、投入した束と等長の芯線を出力します。',
  split:'1つのロットを複数に分けます。すべて同じ単位で、刃幅分を含めて投入と出力を一致させます。',
  assemble:'2種類以上の投入欄に、各部品の使用量を指定します。完成品の出力は1つです。',
  process:'1品目を加工します。通常は入出力を等量とし、mm材の長さ補正では加工前後の長さを指定します。',
  inspect:'1品目を検査します。良品・保留・不良の内訳は完了時に入力します。',
  dice:'投入するウエハの枚数と、出力予定のチップ個数を指定します。'
};
const codeHelp='IDは半角英大文字・数字で始め、英大文字・数字・ハイフン・下線で入力します。';
const timeHelp='当日 08:00 が起点です。翌日の時刻は「+1 02:00」のように入力します。';
function portRow(p={item:'',qty:1,unit:'個'}){
  return `<div class="swPort"><input aria-label="品目" list="catNames" value="${e(p.item)}" placeholder="品目" maxlength="48">
    <input aria-label="数量" type="number" min="1" max="1000000000" value="${p.qty}">
    <select aria-label="単位">${options(units,p.unit)}</select>${btn('removePort','削除')}</div>`;
}
function portEditor(id,title,list){
  return `<div class="swPortGroup"><div class="swBetween"><h2>${title}</h2>${btn('addPort','＋ 行追加',id)}</div>
    <div id="${id}">${list.map(p=>portRow(p)).join('')}</div></div>`;
}
function readPorts(id){
  return [...$(id).children].map(el=>{
    const [name,q,u]=el.querySelectorAll('input,select');
    return {item:name.value.trim(),qty:num(q),unit:u.value};
  });
}
function wireField(kind,value){
  if(!['process','gather'].includes(kind))return '';
  const options=[['','標準（等長・順送り）'],['scale',kind==='gather'?'撚り補正・芯線別投入長':'伸縮補正・入出力長を指定']];
  if(kind==='process')options.push(['reverse','逆巻き・出力方向を反転']);
  return select('swWire','線材の扱い',options,value??'')+'<p>補正・逆巻きは元巻登録した mm 材で使用できます。</p>';
}
function masterUsage(code,n){
  const p=Planning.requirement(state.rules,code,n),used=MasterData.usage(state,code,n);
  const links=used.routes.map(r=>btn('master-route',r.code+' v'+r.revision+'　'+r.name,r.code+'/'+r.revision,'swLink')).join('');
  return `<div class="swHint masterInfo">
    <div class="swBetween"><b>${e(code)} v${n}　${MasterData.scope(p)}${p&&!p.revision?'を継承中':''}</b>
      ${canPlan()?btn('master-resources','この版の条件を編集',code+'/'+n):''}</div>
    <p>${e(MasterData.describe(p,lanes))}</p>
    <div class="swLine">未着手 ${used.pending.length} 件　発行時条件を固定 ${used.frozen.length} 件　参照する経路・BOM　${links||'なし'}</div></div>`;
}
function masterView(){
  const list=masterList(),versions=state.masters[masterCode]||[];
  const fresh=mode==='new'||mode==='clone'||!versions.length;
  const n=version||versions.length;
  const spec=mode==='new'||!versions.length?{code:'',name:'',kind:'process',lane:7,minutes:30,inputs:[undefined],outputs:[undefined]}:versions[n-1];
  return `<div class="swHeading"><div><h1>工程マスタ</h1><p>改訂後も既存の作業と経路は元の版で進みます。新製品に使うときは経路・BOMでも新版を指定します。</p></div>
    ${btn('newMaster','＋ 工程登録','','primary',!canPlan())}</div>
    <div class="swWorkspace"><section class="card swList"><h2>登録工程　${list.length}</h2>
    ${list.map(code=>{const vs=state.masters[code],m=vs.at(-1);
      return `<button data-op="master" data-id="${code}" class="${!fresh&&code===masterCode?'sel':''}">${e(m.name)}<small>${code}　v${vs.length}　／　${kinds[m.kind]}　${m.minutes}分</small></button>`;}).join('')}</section>
    <section class="card swPad"><div class="swBetween"><h2>${fresh?'新しい工程':e(spec.name)}</h2>
    ${fresh?'':`<div class="swLine">${select('swVersion','参照する版',versions.map((m,i)=>[i+1,'第 '+(i+1)+' 版']),n)}${btn('clone','複製','','',!canPlan())}</div>`}</div>
    ${fresh?'':masterUsage(masterCode,n)}
    <fieldset ${canPlan()?'':'disabled'}>
    <div class="swFields">${input('swCode','工程コード',fresh?'':spec.code,'text',fresh?'maxlength="32"':'readonly')}
    ${input('swName','工程名',spec.name,'text','maxlength="48"')}${select('swKind','工程種別',Object.entries(kinds),spec.kind)}
    ${select('swLane','使用設備',lanes.map((v,i)=>[i,v]),spec.lane)}${input('swDuration','標準時間（分）',spec.minutes,'number','min="1" max="720"')}</div>
    <div id="swWireBox">${wireField(spec.kind,spec.wire)}</div>
    <div id="swSaw" ${spec.kind==='split'?'':'hidden'}>${input('swKerf','切断1回の刃幅（mm）',spec.kerf||0,'number','min="0"')}<p>投入長 ＝ 出力の合計 ＋ 刃幅 ×（出力数 − 1）。残材も出力に含めます。刃幅がある場合は座標管理を有効にします。</p></div>
    <p id="swRule" class="swHint">${rules[spec.kind]}</p>
    <div class="swPorts">${portEditor('swIn','投入品目',spec.inputs)}${portEditor('swOut','出力品目',spec.outputs)}</div>
    <p>${codeHelp}　数量は正の整数です。標準時間は1作業当たりの分数です。</p>
    ${fresh?'':`<label class="revCopy"><input type="checkbox" id="swCopyConditions" ${Planning.requirement(state.rules,masterCode,n)?'checked':''}> 第 ${n} 版の条件を新版にコピーする</label>
      <p>資格・治工具・代替設備・区分別人員だけを変える場合も選択できます。${state.rules?'オフの場合、新版には共通設定を使います。':'計画条件は未登録です。登録後に新版の条件を設定できます。'}</p>`}
    <div class="swLine swBlock">${btn('saveMaster','第 '+(fresh?1:versions.length+1)+' 版を登録','','primary')}
    ${fresh?'':btn('useMaster','この版で作業を追加',spec.code)}</div></fieldset></section></div>`;
}
let selectedCode='',selectedRev=0;
const capacity=l=>l.id.startsWith('@')||data.delivery.shipment_lots.includes(l.id)||runUI.isMonitor(l)||state.tracking.kept[l.id]||cutUI.waste(l.id)?0:(l.counts?.good??l.material.qty)-l.reserved;
function jobForm(w){
  if(!masterList().length)return empty('先に工程マスタを登録してください。');
  const code=w?.spec.code||selectedCode||masterCode;
  const versions=state.masters[code];
  const rev=selectedRev||w?.revision||versions.length;
  return `<h2>${w?'未着手作業を変更　'+w.id:'作業を追加'}</h2><div class="swFields">
    ${w?'':input('swWorkId','作業ID','','text','maxlength="28"')+input('swTicket','製番','','text','maxlength="32"')}
    ${w?input('swProc','工程コード',code,'text','readonly'):select('swProc','工程',masterList().map(c=>[c,c+'　'+state.masters[c].at(-1).name]),code)}
    <div id="swRevs">${revisionField(code,rev)}</div>${timeInput('swEarliest','計画の開始下限',w?.not_before??0)+timeInput('swDue','作業期限',w?.due??Math.min(44640,state.clock+540))}</div>
    <div id="swContext">${w?'':MasterDates.form('sw',state,{code,revision:rev},true)}</div>
    <div id="swNeeds">${needs(w,code,rev)}</div>
    <p>出力ロットは「作業ID-連番」で発番します。${timeHelp}</p><p>${codeHelp}</p>
    <div class="swLine swBlock">${btn('saveJob',w?'変更を反映':'作業を登録','','primary')+btn('back','戻る')}</div>`;
}
function revisionField(code,rev){
  const all=state.masters[code];
  return select('swRev','適用する版',all.map((m,i)=>[i+1,'第 '+(i+1)+' 版'+(i===all.length-1?'（最新）':'')]),rev);
}
function needs(w,code,rev){
  const s=state.masters[code][rev-1];
  const idx=w?state.work.indexOf(w):Infinity;
  const choices=s.inputs.map((p,i)=>{
    const list=Object.values(state.lots).filter(l=>{
      if(l.id.startsWith('@'))return false;
      if((l.material.item!==p.item&&!trackingUI.eligible(code,rev,i,l.material.item))||l.material.unit!==p.unit)return false;
      if(l.producer&&state.work.indexOf(byId(l.producer))>=idx)return false;
      const old=w?.inputs.indexOf(l.id)??-1;
      return capacity(l)+(old===-1?0:w.spec.inputs[old].qty)>=p.qty;
    });
    trackingUI.sortLots(s,rev,i,list);
    const arrivals=deliveryUI.options(p,p.qty,w?.inputs[i]);
    return select('swNeed'+i,'投入 '+(i+1)+'　'+p.item+' '+fmt(p.qty)+p.unit,
      [['',list.length||arrivals.length?'ロットを選択':'残量のある候補がありません'],...list.map(l=>[l.id,trackingUI.option(l,s,rev,i)+(l.counts?'　入庫済':'　予定')]),...arrivals],w?.inputs[i]||'');
  }).join('');
  return `<div class="swHint">${e(s.name)}　／　${e(lanes[s.lane])}　／　${s.minutes} 分</div>
    <div class="swFields">${choices}</div><p>出力予定　${s.outputs.map(portName).join('　／　')}</p>`;
}
function receiptForm(){
  const notice=mrpUI.awaiting()?`<div class="swHint">未入荷の予定があります。予定分は入荷管理から受け入れてください。通常受入では入荷残が減りません。${btn('inbound','入荷管理を開く')}</div>`:'';
  return `<h2>材料の受入</h2>${notice}<div class="swFields">${input('swLot','ロットID','','text','maxlength="32"')}
    ${input('swItem','品目','','text','list="catNames" maxlength="48"')+input('swQty','数量',1,'number','min="1"')+select('swUnit','単位',units,'個')+input('swExternal','外部シリアル（任意・1点受入）','','text','maxlength="64" placeholder="例　PCB-0801"')}</div>
    <p>${codeHelp}　品目と単位は工程マスタの投入品目に合わせてください。</p>
    <div class="swLine swBlock">${btn('receive','受入を登録','','primary')+btn('back','戻る')}</div>`;
}
function countTable(w,edit){
  const wp=state.tracking.wire_plans?.[w.id];
  if(edit&&wp){
    return '<p>切出材と残材の判定を個別に選んでください。各ロットは全長を同一判定とします。</p>'+
      tbl(['区分','ロット','品目・長さ','判定'],w.outputs.map((k,i)=>`<tr><td>${cutUI.label(k)||(i+1===wp.target?'対象材':'残材')}</td><td>${jumpLot(k)}</td><td>${portName(w.spec.outputs[i])}</td>
        <td>${cutUI.waste(k)?'廃棄（固定）<input type="hidden" id="trGrade'+i+'" value="scrap">':select('trGrade'+i,k,[['','判定を選択'],['good','良品'],['hold','保留'],['scrap','不良']],'')}</td></tr>`).join(''));
  }
  if(edit&&w.spec.kind==='dismantle'){
    return '<p>各位置の回収品を判定してください。線材は全長で判定します。判定待ちの部品は保留にします。</p>'+
      '<div class="auGrade">'+tbl(['位置','回収ロット','回収品','判定'],w.outputs.map((k,i)=>state.tracking.kept[k]?
      `<tr><td>${i+1}</td><td>取付維持</td><td>${portName(w.spec.outputs[i])}</td><td>個体に固定</td></tr>`:
      `<tr><td>${i+1}</td><td>${jumpLot(k)}</td><td>${portName(w.spec.outputs[i])}</td>
        <td>${select('trGrade'+i,'位置 '+(i+1),[['','判定を選択'],['good','良品'],['hold','保留'],['scrap','不良']],'')}</td></tr>`).join(''))+'</div>';
  }
  return tbl(['ロット','品目','予定数','良品','保留','不良'],w.outputs.map((id,i)=>{
    const l=state.lots[id],m=l.material;
    const cells=['good','hold','scrap'].map((key,j)=>edit?`<td><input type="number" id="sw${key}${i}" value="${j?0:m.qty}" aria-label="${id} ${['良品','保留','不良'][j]}" min="0" max="${m.qty}"></td>`:`<td>${fmt(l.counts[key])}</td>`).join('');
    return `<tr><td>${jumpLot(id)}</td><td>${e(m.item)}</td><td>${amount(m)}</td>${cells}</tr>`;
  }).join(''));
}
function actuals(w,r){
  if(!w)return empty('工程と材料を登録し、ここから作業を追加できます。');
  let form='';
  if(w.run)return `<div class="swSummary">${summary(w,r)}</div><div class="swDivider"><h2>ラン単位の実績登録</h2>
    <p>搭載したウェハの開始・終了を一括で記録し、良品・保留・不良は1枚ごとに指定します。</p>${btn('fr-open','炉ランで確認',w.run,'primary')}</div>`;
  if(r.status==='running'){
    const expected=Math.max(w.start+1,r.b);
    form=`<h2>完了見込を変更</h2><div class="swLine swBlock">${timeInput('swEta','完了見込',expected)}${btn('forecast','再計算','','',!canAct())}</div>
    <h2 class="swBlock">完了実績</h2><p>各行で良品・保留・不良の合計を予定数に合わせます。良品だけを後工程へ渡します。</p>
    ${countTable(w,true)}<div class="swLine swBlock">${timeInput('swEnd','実績終了',expected)+btn('finish','完了を登録','','primary',!canAct())}</div><p>${timeHelp}</p>`;
  }else if(r.status==='done'){
    form='<h2>完了実績</h2>'+countTable(w,false);
  }else{
    const waiting=w.inputs.filter(key=>!state.lots[key].counts);
    form=`<h2>作業を開始</h2>
    ${waiting.length?'<p>'+ (waiting.some(k=>k.startsWith('@'))?'入荷・前工程待ち':'前工程の完了待ち')+'　'+waiting.map(jumpLot).join(' ')+'</p>':''}
    <div class="swLine swBlock">${trackingUI.startFields(w)}</div><div class='swLine swBlock'>${timeInput('swAt','実績開始',r.a??state.clock)}${btn('start','着手を登録','','primary',!canAct()||!!waiting.length||r.status==='blocked'||data.capacity?.free_events<2)}</div>
    <p>${timeHelp}　着手時に材料を消費し、使用する工程版を固定します。
      ${state.rules?'開始下限、設備・担当・治工具と段取りを照合します。':'旧版互換のため開始下限は計画だけに使います。計画条件を保存すると着手時にも適用します。'}</p>
    <div class="swLine swBlock">${btn('revise','版・投入元・時刻を変更','','',!canPlan()||r.locked||!!state.tracking.wire_plans?.[w.id]||!!trackingUI.serial(w.id))}
    ${state.cutting.jobs[w.id]?btn('tab','取り合わせを確認','cutting'):btn('cancel','作業取消','','swDanger',!canPlan()||r.locked||w.outputs.some(id=>state.lots[id].reserved))}</div>`;
  }
  return `<div class="swSummary">${summary(w,r)}</div><div class="swDivider">${trackingUI.workLinks(w)}${form}</div>`;
}
function workView(){
  const w=byId(workId);
  return `<div class="swHeading"><div><h1>作業・実績</h1><p>着手・見込変更・完了を登録すると、残りの作業を再計算します。</p></div>
    <div class="swLine">${btn('newLot','＋ 材料受入','','',!canAct())+btn('addWork','＋ 作業追加','','primary',!canPlan()||!masterList().length)}</div></div>
    <div class="swWorkspace"><section class="card swList"><h2>作業　${state.work.length}</h2>
    ${state.work.map(v=>`<button data-op="work" data-id="${v.id}" class="${w===v&&mode==='edit'?'sel':''}"><div class="swBetween">${v.id}　${e(v.spec.name)}${tag(rowFor(v.id).status)}</div><small>${v.ticket}　／　${span(rowFor(v.id).a,rowFor(v.id).b)}</small></button>`).join('')}</section>
    <section class="card swPad">${mode==='receive'?receiptForm():mode==='addWork'?jobForm():mode==='revise'?jobForm(w):actuals(w,rowFor(workId))}</section></div>`;
}

function historyTable(forward){
  const edges=walk(state,lotId,forward,includePlan);
  if(!edges.length)return empty(forward?'該当する後工程はありません。':'該当する前工程はありません。');
  return tbl(['段','投入ロット','投入品目・数量','作業','工程と版','出力ロット','出力予定数','良品数','状態','実績・見込'],edges.map(({from,to,w,input,output,depth})=>{
    const r=rowFor(w.id),lot=state.lots[to];
    return `<tr><td>${depth}</td><td>${jumpLot(from)}</td><td>${portName({...w.spec.inputs[input],item:state.lots[from].material.item})}${state.lots[from].material.item===w.spec.inputs[input].item?'':'<br><small>代替 ／ 標準 '+e(w.spec.inputs[input].item)+'</small>'}</td>
      <td>${workLink(w.id)}${runUI.inline(w)}</td><td>${e(w.spec.name)} v${w.revision}</td><td>${jumpLot(to)}</td><td>${amount(w.spec.outputs[output])}</td>
      <td>${fmt(lot.counts?.good)}</td><td>${tag(r.status)}</td><td>${span(r.a,r.b)}</td></tr>`;
  }).join(''));
}
function decisionForm(lot){
  if(!lot.counts?.hold)return '';
  if(role()!=='publisher')return '<p>保留品の判定は管理・確定権限を持つ担当者が登録できます。</p>';
  return `<div class="swDivider"><h2>保留品を判定</h2>
    <p>現在の保留数 ${fmt(lot.counts.hold)} ${lot.material.unit} のうち、判定を終えた数量を入力します。未判定分は保留を継続します。</p>
    <div class="swFields">${timeInput('swJudgeAt','判定時刻',state.clock)}
    ${input('swPass','良品へ',0,'number','min="0"')+input('swFail','不良へ',0,'number','min="0"')+input('swWhy','判定理由','','text','maxlength="48"')}</div>
    ${btn('disposition','判定を登録して再計算',lot.id,'primary')}</div>`;
}

function traceView(){
  const lot=state.lots[lotId];
  const list=Object.values(state.lots);
  const head=`<div class="swHeading"><div><h1>製造履歴</h1><p>選択したロットから前工程と後工程をたどります。線材は集合時の芯線の順序で照合します。</p></div>
    <div class="swLine"><label><input id="swInclude" type="checkbox" ${includePlan?'checked':''}> 着手中・予定も表示</label>
    ${select('swLotPick','対象ロット',list.map(v=>[v.id,v.id+'　'+v.material.item]),lotId)}</div></div>`;
  if(!lot)return head+empty('材料と作業を登録するとロットが表示されます。');
  const counts=lot.counts;
  const info=[['良品',counts?.good],['保留',counts?.hold],['不良',counts?.scrap],['消費済',lot.consumed],['未消費の予約',lot.reserved-lot.consumed],['予約可能',Math.max(0,capacity(lot))]];
  return head+`<section class="card swPad"><div class="swBetween"><h2>${lot.id}　${portName(lot.material)}</h2>
    <span>${lot.producer?'出力元　'+workLink(lot.producer):'受入材料'}　${state.tracking.kept[lot.id]?'取付維持・一般在庫対象外':runUI.isMonitor(lot)?'監視用・予約対象外':!counts?'未完成':capacity(lot)<0?'良品不足':'入庫済'}</span></div>
    ${trackingUI.lotLinks(lot.id)}${runUI.lotLinks(lot.id)}<div class="swLine swBlock">${info.map(([k,v])=>`<span>${k}　<b>${fmt(v)} ${lot.material.unit}</b></span>`).join('　')}</div>
    <p>未完成分は予定数で予約します。複数の経路で同じ出力ロットを表示する場合、数量は重複して集計しないでください。</p>${decisionForm(lot)}</section>
    <section class="card swBlock"><h2 class="swPad">前工程　｜　どこから作ったか</h2>${historyTable(false)}</section>
    <section class="card swBlock"><h2 class="swPad">後工程　｜　どこで使ったか</h2>${historyTable(true)}</section>
    <section class="card swBlock"><h2 class="swPad">全ロットの残量</h2>${tbl(['ロット','品目','予定・受入数','良品','保留','不良','消費','未消費の予約','予約可能','不足'],list.map(l=>`<tr class="${lot.id===l.id?'sel':''}"><td>${jumpLot(l.id)}</td><td>${e(l.material.item)}</td><td>${amount(l.material)}</td>
      <td>${fmt(l.counts?.good)}</td><td>${fmt(l.counts?.hold)}</td><td>${fmt(l.counts?.scrap)}</td><td>${fmt(l.consumed)}</td><td>${fmt(l.reserved-l.consumed)}</td><td>${fmt(Math.max(capacity(l),0))}</td>
      <td class="${capacity(l)<0?'bad':''}">${fmt(Math.max(-capacity(l),0))}</td></tr>`).join(''))}</section>`;
}
const getLog=()=>token?data.journal:journal.log;
function basisLabel(v){
  if(v.command.type!=='issue')return '';
  const c=v.calculation;
  if(!c)return '<br><small>計算版の記録なし</small>';
  const label={'labor-v1':'人員費用を含む評価','lateness-v1':'納期遅れ優先'}[c.evaluation];
  return '<br><small>計算核 '+e(c.kernel)+' ／ '+e(engines[c.method]||c.method)+'<br>'+
    e(label||c.evaluation)+'（'+e(c.evaluation)+'）</small>';
}
function logView(){
  const list=[...getLog()].reverse();
  const title=`<div class="swHeading"><div><h1>更新履歴</h1><p>初期データを読み込んだ後の更新を新しい順に表示します。登録日時はこの端末の時刻帯です。</p></div>${btn('export','記録を保存')}</div>`;
  if(!list.length)return title+empty('初期データからの変更はありません。');
  return title+'<div class="card">'+tbl(['更新','登録日時','担当','操作','対象','内容'],list.map(v=>{
    const c=v.command;
    return `<tr><td>${e(v.revision)}</td><td>${e(new Date(v.recorded_at).toLocaleString('ja-JP'))}</td><td>${e(v.actor)}</td>
      <td>${e(eventNames[c.type])}${basisLabel(v)}</td><td>${e(c.id??c.target??c.plan?.query?.id??(c.plan?.demands?c.plan.demands.length+" 件":null)??c.lot??c.order?.serial??c.order?.id??c.rule?.code??c.run?.id??c.spec?.code??(c.batch?Object.values(c.batch).reduce((n,rows)=>n+rows.length,0)+' 件':engines[c.method]))}</td>
      <td><details><summary>登録内容</summary><pre>${e(JSON.stringify(v.calculation?{calculation:v.calculation,command:c}:c,null,2))}</pre></details></td></tr>`;
  }).join(''))+'</div>';
}
function openPage(p){
  if(page==='mrp')mrpUI.reset();
  if(page==='delivery'&&p!==page)deliveryUI.reset();
  if(page!==p||p==='wires')trackingUI.reset();
  page=p;mode='edit';version=0;selectedRev=0;selectedCode='';render();window.scrollTo(0,0);
}
function backup(){
  const damaged=!token&&journal.error;
  const raw=damaged?journal.raw:JSON.stringify({schema:'aps.workshop.backup.v1',seed,log:getLog()});
  downloadRecord(raw,damaged?'-recovery.txt':'-r'+data.revision+'.json');
}
function downloadRecord(raw,suffix){
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([raw],{type:'application/json'}));
  a.download='OpenFactoryAPS-'+seed+suffix;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
async function prepareSplit(){
  parts=await WorkshopHistory.split(data,getLog());
  $('jhFiles').innerHTML='<strong>更新 '+data.revision+'　全 '+parts.length+' ファイル</strong>'+
    '<p>下のボタンを順に押して、すべて同じフォルダーに保存してください。復元時は端末版の「記録を読込」で全ファイルを同時に選択します。履歴は削除されません。</p>'+
    '<div class="swLine">'+parts.map((part,i)=>btn('download-part',(i+1)+' / '+parts.length+
      (part.log.length?'　更新 '+part.log[0].revision+'〜'+part.log.at(-1).revision:'　初期状態'),i)).join('')+'</div>';
}
async function readBackup(files){
  if(token)throw Error('共有版は上書きできません。');
  if(!files.length)return;
  if(files.length>10||files.reduce((sum,f)=>sum+f.size,0)>16*1024*1024)throw Error('記録は合計16 MiB、10ファイル以内で選択してください。');
  const records=await Promise.all(files.map(async f=>JSON.parse(await f.text())));
  const v=records[0];
  if(v?.schema==='aps.workshop.backup.v1'){
    if(records.length!==1||seed!==v.seed)throw Error('記録の形式または対象データが異なります。');
    return replaceLocal(v.log);
  }
  const restored=await WorkshopHistory.restore(records,seed,WorkshopJournal.validate,
    (log,m)=>replayLog(log,null,{method:m}));
  return replaceLocal(restored.log,restored.value);
}
function replaceLocal(log,verified){
  if(token)throw Error('共有版は上書きできません。');
  WorkshopJournal.validate(log);
  const value=verified||replayLog(log);
  const notice=(verified?'分割記録と再計算結果が一致しました。':'')+
    seeds[seed]+'　更新 '+log.length+'（'+engines[value.method]+'）で現在選択中の端末データを置き換えます。続行しますか？';
  if(!protectLocal()||!confirm(notice))return;
  if(!WorkshopJournal.store(journal,log))throw Error('端末に書き込めません。現在の記録を保持しています。保存容量を確認してください。');
  journal={seed,log,raw:JSON.stringify(log)};
  pendingLocal.delete(seed);
  method=value.method;load(value);openPage('board');
  announce('端末データを更新しました。');
}
function text(id){return $(id).value.trim();}
async function action(b,ev){
  const {op,id}=b.dataset;
  // A failed first load has no workshop state. Recovery must not dereference it.
  if(!token&&journal?.error){
    if(op==='export')return backup();
    if(op==='reload')return reload();
    return;
  }
  if(op==='login'&&!protectLocal())return;
  if(page==='delivery'&&['tab','legacy','reload','logout','login','reset','lot','work','inbound'].includes(op)&&!deliveryUI.leave())return;
  if(op.startsWith('dl-')){
    if(page==='mrp'&&!mrpUI.leave())return;
    announce('');return deliveryUI.action(op.slice(3),id);
  }
  if(op.startsWith('mrp-')){announce('');return mrpUI.action(op.slice(4),id);}
  if(page==='mrp'&&['tab','legacy','reload','logout','login','reset','lot','work'].includes(op)&&!mrpUI.leave())return;
  if(op.startsWith('nest-')){announce('');return cutUI.action(op.slice(5),id);}
  if(op.startsWith('pl-'))return planningUI.action(op.slice(3),id,b);
  if(op==='labor'){capacityUI.showLabor(id);return openPage('capacity');}
  if(op.startsWith('cap-'))return capacityUI.action(op.slice(4),id);
  if(capacityUI.staged()&&['tab','legacy','reload','logout','login','reset'].includes(op)){
    if(!confirm('未保存の計画条件を破棄して移動しますか？'))return;
    capacityUI.reset();render();
  }
  if(op.startsWith('tr-'))announce('');
  if(op.startsWith('tr-'))return trackingUI.action(op.slice(3),id);
  if(op.startsWith('fr-'))return runUI.action(op.slice(3),id);
  if(op.startsWith('ec-'))return engineering.action(op.slice(3),id);
  if(op.startsWith('cat-'))return catalogUI.action(op.slice(4),id,b);
  const w=byId(workId);
  switch(op){
    case 'focus':return planningUI.focus(id,ev,b);
    case 'work':workId=id;return openPage('work');
    case 'lot':lotId=id;return openPage('trace');
    case 'tab':return openPage(id);
    case 'legacy':root.hidden=true;$('legacy').hidden=false;window.scrollTo(0,0);return;
    case 'settings':$('swSettings').hidden=!$('swSettings').hidden;return;
    case 'login':{
      token=text('swPassword');$('swPassword').value='';
      if(!token)throw Error('接続キーを入力してください。');
      try{load(await remote());}catch(err){token='';throw err;}
      $('swSettings').hidden=true;openPage('board');return announce('共有版に接続しました。');
    }
    case 'logout':token='';if(readLocal())openPage('board');return;
    case 'retry-save':{
      const stored=persist(journal.log);
      render();return announce(stored?'端末に保存しました。':'一時保存のみです。記録を退避してください。',!stored);
    }
    case 'reload':
      if(!protectLocal())return;
      if(!token&&pendingLocal.has(seed)){
        if(!confirm('退避ファイルの保存を確認しましたか？ 未保存の変更を破棄して端末の記録を読み直します。'))return;
        pendingLocal.delete(seed);
      }
      mode='edit';if(await reload())announce('最新版を取得しました。');return;
    case 'export':return backup();
    case 'split':return prepareSplit();
    case 'download-part':{
      const part=parts[Number(id)];
      if(!part||part.revision!==data.revision||part.seed!==seed)throw Error('分割保存を準備し直してください。');
      downloadRecord(JSON.stringify(part),'-r'+part.revision+'-'+part.group.slice(0,10)+'-'+part.part+'of'+part.total+'.json');
      return;
    }
    case 'reset':return replaceLocal([]);
    case 'issue':
      await issueBaseline();
      return;
    case 'master-resources':{
      const [code,n]=id.split('/');capacityUI.showProcess(code,+n);openPage('capacity');
      return $('cProcess')?.scrollIntoView({block:'center'});
    }
    case 'master-route':{
      const [code,n]=id.split('/');catalogUI.choose(code,+n);return openPage('routes');
    }
    case 'master':masterCode=id;version=0;mode='edit';return render();
    case 'newMaster':mode='new';return render();
    case 'clone':mode='clone';return render();
    case 'addPort':
      if($(id).children.length>=16)throw Error('品目欄は16行までです。');
      return $(id).insertAdjacentHTML('beforeend',portRow());
    case 'removePort':return b.parentElement.remove();
    case 'saveMaster':{
      const code=text('swCode'),previous=state.masters[code]?.length||0;
      if(previous&&(mode!=='edit'||masterCode!==code))throw Error('同じ工程コードが登録済みです。');
      const spec={code,name:text('swName'),kind:text('swKind'),lane:num($('swLane')),minutes:num($('swDuration')),inputs:readPorts('swIn'),outputs:readPorts('swOut')};
      if($('swWire')?.value)spec.wire=text('swWire');
      if(spec.kind==='split'&&num($('swKerf')))spec.kerf=num($('swKerf'));
      return save({type:'master',previous,spec,...($('swCopyConditions')?.checked?{copy_conditions_from:num($('swVersion'))}:{})},code+' の第 '+(previous+1)+' 版を登録しました。既存作業の版はそのままです。',()=>{masterCode=code;mode='edit';version=0;});
    }
    case 'back':mode='edit';return render();
    case 'useMaster':case 'addWork':
      selectedCode=id||masterCode;selectedRev=id?version:0;
      page='work';mode='addWork';return render();
    case 'inbound':page='mrp';mode='edit';mrpUI.reset();return mrpUI.action('tab','supply');
    case 'newLot':mode='receive';return render();
    case 'receive':{
      const lot=text('swLot'),material={item:text('swItem'),qty:num($('swQty')),unit:text('swUnit')};
      const alert=mrpUI.pending(Object.values(state.catalog.items).filter(i=>i.name===material.item).map(i=>i.code));
      if(alert&&!confirm(alert+'\n予定外の別の受入として登録しますか？'))return;
      return save({type:'receive',lot,material,external:text('swExternal')||undefined},'材料 '+lot+' を登録しました。',()=>{lotId=lot;mode='edit';});
    }
    case 'revise':selectedRev=0;mode='revise';return render();
    case 'saveJob':{
      const code=text('swProc'),revision=num($('swRev')),due=parseTime('swDue'),not_before=parseTime('swEarliest');
      const inputs=state.masters[code][revision-1].inputs.map((_,i)=>text('swNeed'+i));
      if(inputs.includes(''))throw Error('すべての投入品目についてロットを選択してください。');
      const task=mode==='revise'?{type:'revise',id:w.id,revision,inputs,due,not_before}:
        {type:'plan',...MasterDates.read('sw'),id:text('swWorkId'),ticket:text('swTicket'),code,revision,inputs,due,not_before};
      return save(task,'作業 '+task.id+' を登録し、日程を再計算しました。',()=>{workId=task.id;mode='edit';});
    }
    case 'disposition':{
      const command={type:'disposition',lot:id,at:parseTime('swJudgeAt'),good:num($('swPass')),scrap:num($('swFail')),reason:text('swWhy')};
      if(confirm(id+' の保留品の判定を登録しますか？'))return save(command,'保留品の判定を記録し、日程を再計算しました。',()=>{page='board';});
      return;
    }
    case 'cancel':
      if(confirm(w.id+' を取り消し、材料の予約を解除しますか？ 作業IDは再使用できません。'))return save({type:'cancel',id:w.id},'作業を取り消しました。');
      return;
    case 'start':{
      const {lane,worker,tool,setup,family,team}=rowFor(w.id);
      const cmd={type:'start',id:w.id,at:parseTime('swAt')};
      trackingUI.start(cmd,w);
      if(state.rules){cmd.assigned={lane,worker,tool,setup,family,team};cmd.method=method;}
      return save(cmd,w.id+' に着手し、投入ロットを消費しました。');
    }
    case 'forecast':return save({type:'forecast',id:w.id,eta:parseTime('swEta')},'完了見込を更新し、残りの作業を再計算しました。',()=>{page='board';});
    case 'finish':{
      const wire=state.tracking.wire_plans?.[w.id];
      if(w.spec.kind==='dismantle'||wire){
        const names={good:'良品',hold:'保留',scrap:'不良'};
        const selected=w.outputs.map((k,i)=>i).filter(i=>!state.tracking.kept[w.outputs[i]]);
        const grades=selected.map(i=>text('trGrade'+i));
        if(grades.some(g=>!g))throw Error(wire?'加工後のロットをすべて判定してください。':'取り外した部品を位置ごとに判定してください。');
        const counts=grades.map((g,i)=>({good:0,hold:0,scrap:0,[g]:w.spec.outputs[selected[i]].qty}));
        const at=parseTime('swEnd');
        const details=w.spec.outputs.map((p,i)=>(wire?w.outputs[i]:'位置 '+(i+1))+'　'+p.item+' '+fmt(p.qty)+p.unit+'　'+(state.tracking.kept[w.outputs[i]]?'取付維持':names[grades[selected.indexOf(i)]])).join('\n');
        if(wire){
          if(confirm(w.id+' の線材加工を '+time(at)+' に完了しますか？\n'+details+'\n完了実績は訂正できません。'))
            return save({type:'finish',id:w.id,at,counts},'線材加工の判定を保存しました。',()=>{
              if(state.cutting.jobs[w.id])page='cutting';else{trackingUI.focusWire(wire.outputs[wire.target-1][0]);page='wires';}
            });
          return;
        }
        if(confirm(trackingUI.serial(w.id)+' の分解 '+w.id+' を '+time(at)+' に完了しますか？\n'+details+'\n完了実績は訂正できません。'))
          return save({type:'finish',id:w.id,at,counts},'回収した部品の判定を保存しました。',()=>{trackingUI.focusUnit(trackingUI.serial(w.id));page='units';});
        return;
      }
      const counts=w.outputs.map((_,i)=>({good:num($('swgood'+i)),hold:num($('swhold'+i)),scrap:num($('swscrap'+i))}));
      const at=parseTime('swEnd');
      const sn=trackingUI.serial(w.id);
      const note=sn?'個体 '+sn+'　'+w.id+'　'+time(at)+'\n'+counts.map(c=>'良品 '+c.good+' ／ 保留 '+c.hold+' ／ 不良 '+c.scrap).join('\n')+'\n完了を登録しますか？':w.id+' の完了を '+time(at)+' で登録しますか？';
      if(confirm(note+' 登録した実績の修正はできません。'))return save({type:'finish',id:w.id,at,counts},w.id+' の完了実績を反映しました。',()=>{const sn=trackingUI.serial(w.id);if(sn)trackingUI.focusUnit(sn);page='board';});
      return;
    }
  }
}
async function change(el){
  if(el.id.startsWith('ec'))return engineering.change(el);
  if(/^mr\d+Code$/.test(el.id))engineering.routeChange(el);
  if(el.id==='dlSupply'||el.id==='dlOrder')return deliveryUI.change(el);
  if(page==='delivery'&&['swSeed','swImport'].includes(el.id)&&!deliveryUI.leave()){el.value=el.id==='swSeed'?seed:'';return;}
  if(page==='mrp'&&['swSeed','swImport'].includes(el.id)&&!mrpUI.leave()){el.value=el.id==='swSeed'?seed:'';return;}
  if(el.id.startsWith("nx"))return cutUI.change(el);
  if(el.id.startsWith('tr')||el.id.startsWith('wf'))return trackingUI.change(el);
  if(el.id.startsWith('fr'))return runUI.change(el);
  if(el.id.startsWith('cat'))return catalogUI.change(el);
  if(el.id.startsWith('pl'))return planningUI.change(el);
  if(el.id.startsWith('c'))return capacityUI.change(el);
  if(el.id==='swSeed'&&capacityUI.staged()&&!confirm('試算を破棄してデータを切り替えますか？')){el.value=seed;return;}
  const w=mode==='revise'?byId(workId):undefined;
  switch(el.id){
    case 'swVersion':version=num(el);return render();
    case 'swKind':$('swWireBox').innerHTML=wireField(el.value);$('swSaw').hidden=el.value!=='split';$('swRule').textContent=rules[el.value];return;
    case 'swProc':{
      const code=el.value,rev=state.masters[code].length;
      if(!w)$('swContext').innerHTML=MasterDates.form('sw',state,{code,revision:rev},true);
      $('swRevs').innerHTML=revisionField(code,rev);$('swNeeds').innerHTML=needs(w,code,rev);return;
    }
    case 'swRev':$('swNeeds').innerHTML=needs(w,text('swProc'),num(el));return;
    case 'swInclude':includePlan=el.checked;return render();
    case 'swLotPick':lotId=el.value;return render();
    case 'swSeed':case 'swMethod':{
      if(el.id==='swSeed'&&!protectLocal()){el.value=seed;return;}
      const old={seed,method,journal};
      if(el.id==='swSeed')seed=el.value;else method=el.value;
      let value;
      try{
        if(token)value=await remote();
        else if(el.id==='swSeed'){if(!readLocal())return;}
        else value=replayLog(journal.log);
      }catch(err){
        ({seed,method,journal}=old);
        el.value=el.id==='swSeed'?seed:method;throw err;
      }
      if(value)load(value);return openPage(seed==='lifecycle'&&el.id==='swSeed'?'engineering':['mrp','delivery'].includes(seed)&&el.id==='swSeed'?seed:['cutting','cutcost'].includes(seed)&&el.id==='swSeed'?'cutting':seed==='service'&&el.id==='swSeed'?'units':seed==='line'&&el.id==='swSeed'?'wires':'board');
    }
    case 'swImport':{
      const files=Array.from(el.files);el.value='';
      return readBackup(files);
    }
  }
}
async function run(fn){
  if(busy)return;
  busy=true;
  root.inert=true;
  try{await fn();}
  catch(err){announce(err.message,true);$('swMessage').scrollIntoView({block:'nearest'});}
  finally{busy=false;root.inert=false;}
}
const deliveryUI=createDeliveryUI({$,e,btn,input,select,tbl,empty,time,span,fmt,timeInput,parseTime,num,text,workLink,capacity,
  get:()=>data,save,canPlan,render,openPage,announce,
  simulate:simulateCommand
});
const mrpUI=createMrpUI({$,e,btn,input,select,tbl,empty,time,fmt,timeInput,parseTime,num,text,jumpLot,
  get:()=>data,save,canPlan,canAct,render,announce,
  order:d=>catalogUI.fromDemand(d),
  simulate:mrp_preview=>replayLog(getLog(),null,{mrp_preview}).mrp
});
const cutUI=createCutUI({$,e,btn,input,select,tbl,empty,time,span,fmt,timeInput,parseTime,num,text,workLink,jumpLot,tag,
  get:()=>data,save,canPlan,render,openPage,byId,rowFor,announce,
  simulate:cut_preview=>replayLog(getLog(),null,{cut_preview}).cutting
});
const trackingUI=createTrackingUI({$,e,btn,input,select,tbl,empty,time,span,fmt,timeInput,parseTime,num,text,workLink,jumpLot,tag,
  get:()=>data,save,canPlan,render,openPage,byId,rowFor,capacity,
  openWork:id=>{workId=id;mode='edit';page='work';},
  simulate:simulateCommand
});
const runUI=createRunsUI({$,e,btn,input,select,tbl,empty,time,span,delta,timeInput,parseTime,num,text,workLink,jumpLot,tag,
  get:()=>data,save,canPlan,canAct,render,openPage,byId,rowFor,
  simulate:simulateCommand
});
const planningUI=createPlanningUI({$,root,e,btn,run,getLog,role,select,tbl,empty,time,span,timeInput,parseTime,workLink,jumpLot,capacity,
  get:()=>data,selected:()=>workId,selectWork:id=>{workId=id;},save,canPlan,render,announce,summary,tag,delta,stateNames,
  simulate:simulateCommand
});
const capacityUI=createCapacityUI({$,root,e,btn,input,select,tbl,empty,num,time,span,text,timeInput,parseTime,
  get:()=>data,render,save,canPlan,run,announce,engines,
  choose:value=>change({id:'swMethod',value}),
  simulate:(proposal,cmd)=>replayLog(getLog(),cmd,{method:proposal})
});
const catalogUI=createCatalogUI({$,e,btn,input,select,tbl,empty,num,fmt,time,span,portName,text,units,role,
  arrivalOptions:deliveryUI.options,pendingSupply:mrpUI.pending,get:()=>({...data,page}),save,render,openPage,timeInput,parseTime,announce,workLink,capacity,
  simulate:preview=>replayLog(getLog(),null,{preview})
});
const engineering=createEngineering({$,e,btn,input,select,tbl,text,num,role,canPlan,capacity,render,save,simulate:simulateCommand,
  get:()=>data,getLog,openPage,choose:catalogUI.choose,announce,shared:()=>!!token});
root.addEventListener('keydown',ev=>{
  if(ev.target.id==='trImpact'&&ev.key==='Enter'&&!ev.isComposing){
    ev.preventDefault();announce('');run(()=>trackingUI.action('lookup',''));return;
  }
  if(ev.target.id==='trPoint'&&ev.key==='Enter'&&!ev.isComposing){
    ev.preventDefault();run(()=>trackingUI.action('search',''));
  }
});
root.addEventListener('input',ev=>{
  const el=ev.target;
  if(el.id==='guiDensity')return;
  if(el.id==='plSearch')return planningUI.search(el);
  engineering.inputChanged(el);deliveryUI.inputChanged(el);mrpUI.inputChanged(el);cutUI.invalidate(el);catalogUI.inputChanged(el);runUI.inputChanged(el);trackingUI.inputChanged(el);
  if(el.getAttribute('list')==='catNames'){
    const item=Object.values(state.catalog.items).find(x=>x.name===el.value);
    const unit=el.closest('.swPort')?.querySelector('select')||$('swUnit');
    if(item&&unit)unit.value=item.unit;
  }
});
root.addEventListener('click',event=>{
  const b=event.target.closest('button[data-op]');
  if(!b||b.disabled)return;
  const done=run(()=>action(b,event));
  if(b.dataset.op==='issue')done.then(()=>{if(b.isConnected)b.focus({preventScroll:true});});
});
PlanDisplay.init(root);
root.addEventListener('change',ev=>{
  if(ev.target.id==='guiDensity')return PlanDisplay.resize(root,ev.target);
  if(ev.target.tagName==='SELECT'||['swInclude','swImport','catFile','ecFile'].includes(ev.target.id))run(()=>change(ev.target));
});
root.innerHTML=`<div class="swTop"><div class="brand">${document.querySelector('.brand svg').outerHTML} OpenFactoryAPS <small>0.25.4</small></div><div id="swTools"></div></div>
  <nav id="swNav"></nav><datalist id="catNames"></datalist><div class="swMain"><section id="swSettings" class="card swPad" hidden></section>
  <div id="jhWarning" class="swHold" role="status" hidden></div><div id="swMessage" role="status" hidden></div><div id="swContent"></div></div>`;
$('legacy').hidden=true;root.hidden=false;$('returnShop').hidden=false;
$('returnShop').onclick=()=>{root.hidden=false;$('legacy').hidden=true;window.scrollTo(0,0);};
try{
  const previous=WorkshopJournal.lookup('selected').raw;
  if(Object.hasOwn(seeds,previous))seed=previous;
  if(['cutting','cutcost'].includes(seed))page='cutting';
  if(['mrp','delivery'].includes(seed))page=seed;
}catch{/* Preference unavailable. */}
run(reload);
})();
