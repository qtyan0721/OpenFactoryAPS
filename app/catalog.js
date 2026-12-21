'use strict';
// Versioned master data, per-route BOM, production orders and XLSX preview.
function createCatalogUI({$,e,btn,input,select,tbl,empty,num,fmt,time,span,portName,text,units,role,
  arrivalOptions,pendingSupply,get,save,simulate,render,openPage,timeInput,parseTime,announce,workLink,capacity}){
  const button=(op,label,id='',cls='',disabled=false)=>btn('cat-'+op,label,id,cls,disabled);
  const canEdit=()=>['publisher','planner'].includes(role());
  const line=s=>'<div class="swLine">'+s+'</div>';
  const head=(title,note,tools='')=>`<div class="swHeading"><div><h1>${title}</h1><p>${note}</p></div>${tools}</div>`;
  const card=(title,content)=>`<section class="card swBlock"><h2 class="swPad">${title}</h2>${content}</section>`;
  const columns=(body)=>'<div class="swFields">'+body+'</div>';
  const slot=()=>'<div id="catPreview" aria-live="polite"></div>';
  let sheets=[],fileName='',pending=null,selected='',revision=0,editing=false;
  const catalog=()=>get().state.catalog;
  const state=()=>get().state;
  const routeKeys=()=>Object.keys(catalog().routes);
  const current=()=>catalog().routes[selected]?.[revision-1];
  function reset(){
    sheets=[];fileName='';pending=null;selected='';revision=0;editing=false;
  }
  function invalidate(){
    pending=null;
    if($('catPreview'))$('catPreview').replaceChildren();
  }
  function choose(key,n){
    selected=key;revision=n||catalog().routes[key]?.length||0;
    editing=false;
  }
  function caption(k){return k+'　'+catalog().routes[k].at(-1).route.name;}
  function dictionary(){
    const {items,machines}=catalog(),list=Object.values(items);
    const forms=canEdit()?`<div class="catSplit">
      <section class="card swPad"><h2>品目を登録</h2>
        ${columns(input('catItem','品目コード','','text','maxlength="32"')+input('catName','品目名','','text','maxlength="48"')+select('catUnit','単位',units,'個'))}
        ${button('item','品目を追加','','primary')}</section>
      <section class="card swPad"><h2>設備を登録</h2>
        ${columns(input('catMachine','設備コード','','text','maxlength="32"')+input('catMachineName','設備名','','text','maxlength="48"'))}
        ${button('machine','設備を追加','','primary')}</section></div>`:'';
    return head('品目・設備','登録後はコードと名称を固定します。既存工程の品目は、同じ名称・単位でコードを登録できます。',btn('tab','Excelから一括登録','excel'))+
      forms+`<div class="catSplit">
      ${card('品目　'+list.length+' 件',list.length?tbl(['コード','品目名','単位','予約可能数'],list.map(i=>{
        const free=Object.values(state().lots).filter(l=>l.material.item===i.name&&l.counts).reduce((n,l)=>n+Math.max(0,capacity(l)),0);
        return `<tr><td>${e(i.code)}</td><td>${e(i.name)}</td><td>${e(i.unit)}</td><td>${fmt(free)}</td></tr>`;
      }).join(''))+'<p class="swPad">予約可能数は受入済み・完成済みの良品から予約総数を引いた残量です。</p>':empty('品目はまだ登録されていません。'))}
      ${card('設備　'+machines.length+' / 64 台',tbl(['コード','設備名','標準設備としての作業数'],machines.map((m,i)=>`<tr><td>${e(m.code)}</td><td>${e(m.name)}</td><td>${state().work.filter(w=>w.spec.lane===i).length}</td></tr>`).join('')))}
      </div>`;
  }
  function bom(def,sets=1){
    const values=Object.entries(def.bom);
    return tbl(['材料欄','品目','1セット','必要数','単位'],values.map(([k,p])=>
      `<tr><td>@${e(k)}</td><td>${e(p.item)}</td><td>${fmt(p.qty)}</td><td>${fmt(p.qty*sets)}</td><td>${e(p.unit)}</td></tr>`).join(''));
  }
  function routeDelta(prev,next,sets=1){
    if(!prev)return '';
    const diff=MasterData.delta(prev,next,sets);
    return '<div class="revDelta"><h3>第 '+prev.route.revision+' 版 → 第 '+next.route.revision+' 版　構成の変更点</h3>'+
      (diff.length?tbl(['区分','比較対象','比較元','選択中'],diff.map(([action,...fields])=>
        `<tr><td><b>${action}</b></td>${fields.map(x=>'<td>'+e(x)+'</td>').join('')}</tr>`).join('')):
        '<p>材料・工程版・投入元に変更はありません。</p>')+'</div>';
  }
  function whereTable(item){
    const rows=MasterData.whereUsed(catalog(),item);
    const live=MasterData.materialUsage(state(),item);
    const statuses={forecast:'未発行の需要',reserved:'未着手・予約',consumed:'着手済み・消費'};
    const records=Object.entries(statuses).flatMap(([k,label])=>live[k].map(x=>
      `<tr><td>${label}</td><td>${k==='forecast'?e(x.id):workLink(x.id)}</td>
        <td>${e(x.ref)}</td><td>${fmt(x.qty)} ${e(x.unit)}</td></tr>`));
    const activity='<p class="swPad">現在の需要と作業　／　取消済みの作業は除外。実績は着手時点の投入量です。</p>'+
      (records.length?tbl(['区分','需要・作業','経路・投入ロット','数量'],records.join('')):empty('需要と作業はありません。'));
    if(!rows.length)return empty('この品目を投入する経路はありません。')+activity;
    return tbl(['経路・版','工程ステップ','投入元','1セット','登録時の指示番号'],rows.map(x=>{
      const r=x.route,m=x.material;
      return `<tr><td>${button('showRoute',r.code+' v'+r.revision+'　'+r.name,r.code+'/'+r.revision,'swLink')}</td>
        <td>${e(x.step)} #${x.input}</td><td>${e(x.source)}</td><td>${fmt(m.qty)} ${e(m.unit)}</td>
        <td>${e(x.orders.map(o=>o.id).join('、')||'—')}</td></tr>`;
    }).join(''))+activity;
  }
  function wherePanel(def){
    const options=MasterData.materialOptions(catalog());
    if(!options.length)return '';
    const first=def.inputs[0]?.material.item??options[0][0];
    return card('この品目を使う経路を探す（逆引き）',
      '<div class="swPad">'+select('catWhere','原材料・仕掛品',options,first)+
      '</div><div id="catUsed">'+whereTable(first)+'</div>');
  }
  function bomReport(def,n,prev){
    if(!Number.isInteger(n)||n<1||n>160)return empty('試算するセット数を1～160の整数で入力してください。');
    const parts=tbl(['工程ステップ','投入区分','供給元','品目','1セット','投入合計'],def.inputs.map(x=>{
      const p=x.material;
      return `<tr><td>${e(x.step)} #${x.input}</td><td>${x.source.startsWith('@')?'原材料':'仕掛品'}</td>
        <td>${e(x.source)}</td><td>${e(p.item)}</td><td>${fmt(p.qty)} ${e(p.unit)}</td><td>${fmt(p.qty*n)} ${e(p.unit)}</td></tr>`;
    }).join(''));
    return routeDelta(prev,def,n)+'<h3>原材料の必要数　'+n+' セット分</h3>'+bom(def,n)+
      '<details><summary>工程ごとの投入内訳　'+def.inputs.length+' 行</summary><p>仕掛品は前工程の出力を使います。原材料の必要数への追加はありません。</p>'+parts+'</details>';
  }
  function bomPanel(def){
    const defs=catalog().routes[selected];
    const prev=defs[revision-2];
    const compare=defs.filter(d=>d!==def).map(d=>[d.route.revision,'第 '+d.route.revision+' 版　'+d.route.name]);
    const controls=input('catBomSets','試算セット数',1,'number','min="1" max="160" step="1"')+
      (compare.length?select('catCompare','比較元の版',[[0,'比較しない'],...compare],prev?.route.revision||0):'');
    return card('部品表　BOM　／　'+e(selected)+' v'+revision,
      '<div class="swPad revBom">'+line(controls)+'<div id="catReport" aria-live="polite">'+bomReport(def,1,prev)+'</div></div>');
  }
  function updateReport(){
    const prev=catalog().routes[selected][Number($('catCompare')?.value)-1];
    $('catReport').innerHTML=bomReport(current(),Number($('catBomSets').value),prev);
  }
  function issuedRows(order){
    const entries=Object.entries(catalog().issued_conditions[order.id]);
    const describe=p=>e(MasterData.scope(p)+'　'+MasterData.describe(p,get().lanes));
    const rows=entries.map(([key,x])=>{
      const now=Planning.requirement(state().rules,x.code,x.revision)??null;
      const changed=JSON.stringify(now)!==JSON.stringify(x.requirement);
      return `<tr><td>${e(key)}　${e(x.code)} v${x.revision}</td><td>${describe(x.requirement)}</td>
        <td>${changed?'<b>変更あり</b>　'+describe(now):'同じ'}</td></tr>`;
    }).join('');
    return '<details class="revIssued"><summary>指示時の工程条件　'+(order.lock_conditions?'固定':'現行設定に追従')+'</summary><p>登録時の工程版と、その版に対する現在の設定を比較します。個別の作業変更・着手実績は作業画面で確認してください。</p>'+
      tbl(['ステップ・版','指示時','現在のマスタ'],rows)+'</details>';
  }
  function routeTable(route,info){
    return tbl(['ステップ','工程と版','設備','標準時間','この工程版の条件','投入元と品目','出力ロットと品目'],route.steps.map(s=>{
      const m=info.state.masters[s.code][s.revision-1];
      return `<tr><td><b>${e(s.key)}</b></td><td>${e(m.name)}<small>　${e(s.code)} v${s.revision}</small></td><td>${e(info.lanes[m.lane])}</td>
        <td>${m.minutes} 分</td><td class="revCondition">${e(MasterData.describe(Planning.requirement(info.state.rules,s.code,s.revision),info.lanes))}</td><td>${s.sources.map((x,i)=>'<b>'+e(x)+'</b>　'+portName(m.inputs[i])).join('<br>')}</td>
        <td>${m.outputs.map((p,i)=>'<b>'+e(s.key)+'.'+(i+1)+'</b>　'+portName(p)).join('<br>')}</td></tr>`;
    }).join(''));
  }
  function routes(){
    const keys=routeKeys();
    if(!selected&&!editing&&keys.length)choose(keys[0]);
    const def=current();
    const header=head('工程経路と部品表','品目をどこから入れて、どの工程の出力を使うかを設定します。経路ごとに工程の版を固定します。',
      line(btn('tab','Excel取込','excel')+button('newRoute','＋ 新しい経路','','primary',!canEdit())));
    if(editing)return header+editRoute(def?.route)+slot();
    if(!def)return header+empty('「新しい経路」で登録済みの工程を組み合わせるか、「Excel取込」でひな形を読み込んでください。');
    const {route:r}=def;
    return header+`<section class="card swPad"><div class="swBetween">
      ${line(select('catRoute','経路',keys.map(k=>[k,caption(k)]),selected)+select('catRevision','参照版',catalog().routes[selected].map((d,i)=>[i+1,'第 '+(i+1)+' 版']),revision))}
      ${line(button('editRoute','この版から改訂','','',!canEdit())+button('useRoute','製造指示を作成','','primary',!canEdit()))}</div>
      <p>${e(r.name)}　／　${r.steps.length} 工程　／　@ は原材料、ステップに続く数字は出力欄の番号です。</p></section>
      ${bomPanel(def)}${card('工程ごとの投入と出力',routeTable(r,get()))}${wherePanel(def)}`;
  }
  let counter=0;
  function stepRow(s){
    const i=++counter,all=state().masters,list=Object.keys(all);
    const code=s?.code||list[0],rev=s?.revision||all[code].length;
    const keys=new Set(Array.from(document.querySelectorAll('#catSteps .catRow'),el=>el.querySelector('input').value));
    let n=i;while(keys.has('P'+n))n++;
    return `<div class="catRow" data-n="${i}"><div class="catStepTop">
      ${input('catKey'+i,'ステップ',s?.key||'P'+n,'text','maxlength="10"')}
      ${select('catCode'+i,'工程',list.map(c=>[c,c+'　'+all[c].at(-1).name]),code)}
      <div id="catRevs${i}">${stepRevs(i,code,rev)}</div>${button('remove','削除',i,'swDanger')}</div>
      <div id="catInputs${i}">${stepInputs(i,code,rev,s?.sources)}</div></div>`;
  }
  function stepRevs(i,code,rev){
    return select('catRev'+i,'工程版',state().masters[code].map((m,k)=>[k+1,'v'+(k+1)]),rev);
  }
  function stepInputs(i,code,rev,refs=[]){
    const m=state().masters[code][rev-1];
    return `<div class="catSources">${m.inputs.map((p,k)=>input('catSrc'+i+'-'+k,p.item+'　'+fmt(p.qty)+p.unit,refs[k]||'@M'+i+'_'+(k+1),'text','list="catRefs" maxlength="33"')).join('')}</div>
      <p>出力　${m.outputs.map((p,k)=>'['+(k+1)+'] '+portName(p)).join('　／　')}</p>`;
  }
  function updateReferences(){
    if(!$('catSteps'))return;
    const opts=[];
    for(const el of $('catSteps').children){
      const i=el.dataset.n,k=text('catKey'+i),m=state().masters[text('catCode'+i)][num($('catRev'+i))-1];
      m.outputs.forEach((p,n)=>opts.push(`<option value="${e(k)}.${n+1}">${portName(p)}</option>`));
    }
    $('catRefs').innerHTML=opts.join('');
  }
  function editRoute(r){
    if(!Object.keys(state().masters).length)return empty('先に工程マスタを作成してください。')+btn('tab','工程マスタへ','master');
    counter=0;
    const next=(catalog().routes[r?.code]?.length||0)+1;
    return `<section class="card swPad"><h2>経路　第 ${next} 版</h2>
      ${columns(input('catRouteCode','経路コード',r?.code||'','text',r?'readonly':'maxlength="32"')+input('catRouteName','経路名',r?.name||'','text','maxlength="48"'))}
      <p class="swHint">材料欄は @R のように指定します。前工程の出力を使う場合は P1.1 のように「ステップID.出力番号」を指定してください。同じ材料欄の数量は部品表で合算します。</p>
      <datalist id="catRefs"></datalist><div id="catSteps">${(r?.steps||[null]).map(stepRow).join('')}</div>
      <div class="swLine swBlock">${button('add','＋ ステップ追加')+button('checkRoute','経路と部品表を確認','','primary')+button('backRoute','戻る')}</div></section>`;
  }
  function readRoute(){
    const code=text('catRouteCode');
    if(!selected&&catalog().routes[code])throw Error('同じ経路コードがあります。対象を選択して改訂してください。');
    const steps=Array.from($('catSteps').children,el=>{
      const i=el.dataset.n;
      return {key:text('catKey'+i),code:text('catCode'+i),revision:num($('catRev'+i)),sources:Array.from(el.querySelectorAll('.catSources input'),f=>f.value.trim())};
    });
    return {code,revision:(catalog().routes[code]?.length||0)+1,name:text('catRouteName'),steps};
  }
  function space(def,count){
    const steps=def.route.steps.length,free=get().capacity?.free_work??160-state().work.length;
    const max=Math.floor(free/steps),needed=count*steps;
    const text=Number.isInteger(count)&&count>0&&count<=160?'今回 '+needed+' 作業':'1〜160セットで入力してください';
    return '<p class="'+(count>max?'swHold':'swHint')+'">1セット '+steps+' 作業　／　'+text+'　／　残り '+free+
      ' 作業（完了済みを含めて計算）<br>作業数の上限から発行できるのは最大 '+max+' セットです。材料・期限・記録容量は別途確認してください。</p>';
  }
  function orderSlots(def,count){
    return Object.entries(def.bom).map(([key,p],i)=>{
      const lots=Object.values(state().lots).filter(l=>l.material.item===p.item&&l.material.unit===p.unit&&capacity(l)>0);
      const qty=p.qty*count;
      return select('catLot'+i,'@'+key+'　'+p.item+'　必要 '+fmt(qty)+p.unit,
        [['','投入元を選択'],...lots.map(l=>[l.id,l.id+'　'+(l.counts?'残':'見込')+fmt(capacity(l))+p.unit]),...arrivalOptions(p,qty)],'');
    }).join('');
  }
  function orders(){
    const options=routeKeys().flatMap(k=>catalog().routes[k].map(d=>[k+':'+d.route.revision,k+'　'+d.route.name+'　v'+d.route.revision]).reverse());
    if(!current()&&options.length)choose(routeKeys()[0]);
    const def=current(),orders=Object.values(catalog().orders);
    let html=head('製造指示','経路とセット数を指定し、必要な材料と作業予定を確認してから登録します。',btn('tab','経路と部品表を開く','routes'));
    if(def&&canEdit())html+=`<section class="card swPad"><h2>指示を作成</h2>
      ${columns(input('catId','指示番号','','text','maxlength="12"')+input('catTicket','製番','','text','maxlength="32"')+select('catUse','経路と版',options,selected+':'+revision)+input('catSets','セット数',1,'number','min="1" max="160"')+timeInput('catStart','開始下限',state().clock)+timeInput('catDue','期限',Math.min(state().clock+540,44640)))}
      <div id="catSpace" aria-live="polite">${space(def,1)}</div>
      <div id="catContext">${MasterDates.form('cat',state(),def.route)}</div>
      ${state().rules?'<label class="revCopy"><input id="catLock" type="checkbox" checked> 発行時の工程条件を固定する</label><p>資格・代替設備・治工具・区分別人員を指示に保存します。未設定も固定されます。勤務と保有資格は再確認します。オフの場合は該当工程版の変更に追従します。</p>':''}
      <h2>材料の引当</h2><div id="catLots" class="swFields">${orderSlots(def,1)}</div>
      ${line(button('checkOrder','日程を試算','','primary')+btn('tab','材料受入へ','work'))}
      <p>予定ロットを選んだ場合、完成までは着手できません。</p></section>${slot()}`;
    if(!def)html+=empty('先に工程経路を登録してください。');
    return html+card('登録時の製造指示　'+orders.length+' 件',orders.length?tbl(['指示番号','製番','経路と版','セット数','指示期限','完了 / 当初の作業数','作業を開く','条件の履歴'],orders.map(o=>{
      const route=catalog().routes[o.route][o.revision-1].route;
      const ids=new Set(Array.from({length:o.sets},(_,n)=>route.steps.map(s=>o.id+'-'+(n+1)+'-'+s.key)).flat());
      const active=state().work.filter(w=>ids.has(w.id));
      return `<tr><td>${e(o.id)}</td><td>${e(o.ticket)}</td><td>${e(o.route)} v${o.revision}${o.context?'<br>'+e(o.context.product+' / '+o.context.site+' / '+o.context.date):''}</td><td>${o.sets}</td><td>${time(o.due)}</td><td>${active.filter(w=>w.end!==null).length} / ${ids.size}${active.length<ids.size?'　取消あり':''}</td><td>${active.length?workLink(active[0].id):'—'}</td><td>${issuedRows(o)}</td></tr>`;
    }).join('')):empty('登録した製造指示はありません。'));
  }
  function fromDemand(d){
    if(!canEdit()||d?.kind!=='route')throw Error('製造予定と権限を確認してください。');
    choose(d.route,d.revision);
    openPage('orders');
    MasterDates.fill('cat',d.context);
    $('catId').value=d.id;
    $('catTicket').value=d.id;
    $('catSets').value=d.sets;
    $('catDue').value=time(d.due).replace(/日 /g,' ');
    updateSlots();
    announce('製造予定 '+d.id+' を転記しました。製番・投入ロット・開始下限を確認してください。');
  }
  function readOrder(){
    const lots=Object.fromEntries(Object.keys(current().bom).map((k,i)=>[k,text('catLot'+i)]));
    if(Object.values(lots).includes(''))throw Error('すべての材料欄で投入ロットを指定してください。');
    return {...MasterDates.read('cat'),...($('catLock')?.checked?{lock_conditions:true}:{}),id:text('catId'),ticket:text('catTicket'),route:selected,revision,sets:num($('catSets')),not_before:parseTime('catStart'),due:parseTime('catDue'),lots};
  }

  function mapping(sheet,i){
    const {kind,header,rows,cols,name}=sheet;
    const labels=rows.find(r=>r.line===header).cells;
    const candidates=Array.from(labels.entries()).filter(pair=>pair[1]).map(([k,v])=>[k,(k+1)+'列　'+v]);
    const body=kind?ExcelImport.fields[kind].map((field,j)=>select('catCol'+i+'_'+j,field,[[-1,'未指定'],...candidates],cols[j])).join(''):'';
    const missing=cols.some(v=>v<0)||new Set(cols).size!==cols.length;
    return `<details class="catMap" ${(kind&&missing)||!kind?'open':''}><summary><b>${e(name)}</b>
        <span>${kind?e(kind)+'　'+rows.filter(r=>r.line>header).length+' 行':'対象外'}</span>
        <span class="${missing?'bad':'ok'}">${kind?(missing?'要確認':cols.length+' 列を対応済み'):'読込対象を選択できます'}</span></summary>
      <div class="swLine">${select('catKind'+i,'取込先',[['','対象外'],...Object.keys(ExcelImport.fields).map(k=>[k,k])],kind)}
      ${select('catHeader'+i,'見出し行',rows.slice(0,20).map(r=>[r.line,r.line+' 行　'+r.cells.filter(Boolean)[0].slice(0,18)]),header)}</div>
      ${body?columns(body):''}</details>`;
  }
  function excel(){
    const title=head('Excel取込','選択したシートを端末内で読み取ります。内容を確認して「登録」を押すまでデータは変更されません。',
      button('template','ひな形を保存　.xlsx'));
    return title+`<div class="catImport"><section class="card swPad">
      <h2>1　ファイルを選択</h2><p>値のみの .xlsx に対応します。数式は値に変換してから取り込んでください。</p>
      <div class="swLine swBlock"><label class="swFile">ファイルを開く<input type="file" id="catFile" accept=".xlsx" hidden></label>${button('example','ひな形で試す')}</div>
      <p>${e(fileName)||'ファイルは未選択です。'}</p></section>
      <section class="card swPad"><h2>ひな形の例　センサー組立</h2><p>線材とウエハを別々に加工し、組立で合流します。製造指示は2セット分です。</p>
        <p class="swHint">${get().seed==='blank'?'新規データを選択中です。':'サンプルに追加します。分けて試す場合は画面上部で「新規データ」を選択します。'}</p></section></div>
      ${sheets.length?`<section class="card swBlock swPad"><div class="swBetween"><h2>2　シートと列の対応を確認</h2>${button('preview','登録前に確認','','primary')}</div>
        <p>シートを開くと見出し行と列を変更できます。見出しより上、空行、非表示シートと対象外のシートは読み込みません。</p>
        <p>製造指示の追加列は見出しで認識します。「適用製品」「製造拠点」「生産日」は3列一緒に文字列で指定します。「条件固定」は固定または追従で、空欄なら追従します。</p>
        <div id="catMap">${sheets.map(mapping).join('')}</div></section>`:''}${slot()}`;
  }
  async function readExcel(file){
    invalidate();sheets=[];fileName='';render();
    if(file&&(!/\.xlsx$/i.test(file.name)||file.size>3*1024*1024))throw Error('3 MiB以内の .xlsx を選択してください。');
    sheets=ExcelImport.autoMap(await ExcelImport.workbook(file?new Uint8Array(await file.arrayBuffer()):ExcelImport.bytes()));
    fileName=file?.name||'取込ひな形（架空データ）';render();
  }
  function previewDetails(batch){
    const values=new Map();
    for(const i of batch.items||[])values.set('品目 '+i.code,i.name+'　'+i.unit);
    for(const m of batch.machines||[])values.set('設備 '+m.code,m.name);
    for(const r of batch.masters||[])values.set('工程 '+r.code+' v'+r.revision,r.name+'　'+r.machine+'　'+r.minutes+' 分');
    for(const r of batch.routes||[])values.set('経路 '+r.code+' v'+r.revision,r.name+'　'+r.steps.length+' 工程');
    for(const l of batch.receipts||[])values.set('材料 '+l.lot,l.item+'　'+fmt(l.qty));
    for(const o of batch.orders||[])values.set('製造指示 '+o.id,o.ticket+'　'+o.route+' v'+o.revision+'　'+o.sets+' セット　期限 '+time(o.due)
      +(o.context?'　'+[o.context.product,o.context.site,o.context.date].join(' / '):'')
      +'　'+(o.lock_conditions?'工程条件を固定':o.lock_conditions===false?'工程条件に追従':'工程条件に追従（固定指定なし）'));
    return values;
  }
  function preview(batch,refs=new Map()){
    invalidate();announce('');
    let view;
    try{view=simulate(batch);}
    catch(err){
      const row=[...refs.entries()].find(([k])=>err.message.startsWith(k+'　'))?.[1];
      throw Error((row?row+'　':'')+err.message+'　変更は登録していません。');
    }
    const {added,skipped,jobs}=view.changes;
    const allowed=role()==='publisher'||(role()==='planner'&&!batch.receipts?.length)||
      (role()==='operator'&&Object.keys(batch).every(k=>k==='receipts'));
    const details=previewDetails(batch);
    const differences=[...added,...skipped].map((key,i)=>`<tr><td class="${i<added.length?'ok':''}">${i<added.length?'追加':'登録済み'}</td><td>${e(key)}</td><td>${e(details.get(key))}</td><td>${e(refs.get(key)??'画面入力')}</td></tr>`).join('');
    const newJobs=new Set(jobs),existing=new Map(get().schedule.map(r=>[r.id,r]));
    const changed=view.schedule.filter(r=>!newJobs.has(r.id)&&existing.has(r.id)&&(existing.get(r.id).a!==r.a||existing.get(r.id).b!==r.b));
    const oldWorkCount=state().work.length;
    const next=view.state.work.slice(oldWorkCount);
    const jobRows=next.map((w,i)=>{
      const r=view.schedule[oldWorkCount+i];
      return `<tr><td>${e(w.id)}</td><td>${e(w.spec.name)} v${w.revision}</td>
       <td>${e(view.lanes[r.lane])}</td><td class="revCondition">${w.frozen_condition?'固定　':'追従　'}${e(MasterData.describe(w.frozen_condition??Planning.requirement(view.state.rules,w.spec.code,w.revision),view.lanes))}</td><td>${e(w.inputs.join(', '))}</td><td class="${r.b>w.due||r.reason?'bad':''}">${e(r.reason)||span(r.a,r.b)}</td><td>${time(w.due)}</td></tr>`;
    }).join('');
    const changeRows=changed.map(r=>`<tr><td>${e(r.id)}</td><td>${span(existing.get(r.id).a,existing.get(r.id).b)}</td><td>${span(r.a,r.b)}</td></tr>`).join('');
    const tables=(batch.routes||[]).map(route=>{
      const def=view.state.catalog.routes[route.code][route.revision-1];
      return `<details class="catMap" ${get().page==='routes'?'open':''}><summary>${e(route.name)} v${route.revision}　部品表と経路</summary>${routeDelta(view.state.catalog.routes[route.code][route.revision-2],def)+bom(def)+routeTable(def.route,view)}</details>`;
    }).join('');
    const blocked=next.filter((_,i)=>view.schedule[oldWorkCount+i].reason).length;
    const issues=blocked?'未割付 '+blocked+' 件。材料の状態を確認してください。':!allowed?'現在の権限ではこの組合せを登録できません。取込先を絞るか管理担当者が登録してください。':
      !added.length?'すべて登録済みです。追加の作業や予約は発生しません。':'';
    const warning=pendingSupply((batch.receipts||[]).filter(r=>!state().lots[r.lot]).map(r=>r.item));
    if(allowed&&added.length)pending={batch,jobs,revision:get().revision,warning};
    $('catPreview').innerHTML=`<section class="card swBlock swPad">
      <div class="swBetween"><h2>登録前の確認　／　更新 ${get().revision}</h2>${button('commit','確認した内容を登録','','primary',!pending)}</div>
      <div class="catTotals"><span>追加　<b>${added.length}</b> 件</span><span>登録済み　<b>${skipped.length}</b> 件</span>
        <span>新しい作業　<b>${jobs.length}</b> 件</span><span>既存日程の変更　<b>${changed.length}</b> 件</span></div>
      ${warning?'<div class="swAlert">'+e(warning)+' '+btn('inbound','入荷管理を開く')+'</div>':''}
      ${issues?'<p class="swHint">'+issues+'</p>':''}
      ${batch.orders?.some(o=>o.lock_conditions==null)?'<p class="swHint">固定指定のない製造指示は、同じ工程版の現行設定に追従します。発行後も経路版と工程版は保持します。</p>':''}
      ${jobRows?tbl(['作業','工程','設備','適用条件','投入元','試算時刻','期限'],jobRows):''}
      ${changeRows?'<h2 class="swPad">既存作業への影響</h2>'+tbl(['作業','現在','試算'],changeRows):''}
      ${tables}<details class="catMap" ${jobs.length?'':'open'}><summary>追加・登録済みの内訳</summary>${tbl(['判定','対象','登録内容','入力元'],differences)}</details></section>`;
    $('catPreview').scrollIntoView({block:'start'});
  }
  async function commit(){
    if(!pending||pending.revision!==get().revision)throw Error('もう一度内容を確認してください。');
    const {batch,jobs,warning}=pending;
    if(warning&&!confirm(warning+'\n予定外の別の受入として取り込みますか？'))return;
    const msg=jobs.length?'製造指示を '+jobs.length+' 作業に展開しました。基準計画は未確定です。':'登録が完了しました。';
    await save({type:'import',batch},msg,()=>{
      if(jobs.length)openPage('board');
      else if(batch.routes?.length){const r=batch.routes.at(-1);choose(r.code,r.revision);openPage('routes');}
      else if(batch.masters?.length)openPage('master');
      else openPage('catalog');
    });
    window.scrollTo(0,0);
  }
  function updateSlots(){
    const n=Number($('catSets').value),defs=current();
    if(!defs)return;
    $('catSpace').innerHTML=space(defs,n);
    const old=Array.from($('catLots').querySelectorAll('select'),x=>x.value);
    $('catLots').innerHTML=orderSlots(defs,Number.isInteger(n)&&n>0&&n<=160?n:1);
    old.forEach((v,i)=>{if($('catLot'+i))$('catLot'+i).value=v;});
  }
  function change(el){
    if(el.id==='catWhere'){$('catUsed').innerHTML=whereTable(el.value);return;}
    if(el.id==='catCompare'||el.id==='catBomSets')return updateReport();
    if(el.id==='catFile'){
      const file=el.files[0];
      if(file)return readExcel(file);
      return;
    }
    if(el.id==='catRoute'||el.id==='catRevision'){
      if(el.id==='catRoute')choose(el.value);else choose(selected,num(el));
      return render();
    }
    if(el.id==='catUse'){
      const [code,v]=el.value.split(':');choose(code,+v);
      $('catContext').innerHTML=MasterDates.form('cat',state(),current().route);
      $('catSpace').innerHTML=space(current(),Number($('catSets').value));
      $('catLots').innerHTML=orderSlots(current(),num($('catSets')));return;
    }
    const field=/^cat(Col|Kind|Header|Code|Rev)(\d+)(?:_(\d+))?$/.exec(el.id);
    if(!field)return;
    const type=field[1],i=Number(field[2]);
    if(type==='Code'||type==='Rev'){
      const code=text('catCode'+i),v=type==='Code'?state().masters[code].length:num(el);
      if(type==='Code')$('catRevs'+i).innerHTML=stepRevs(i,code,v);
      const refs=Array.from($('catInputs'+i).querySelectorAll('input'),f=>f.value);
      $('catInputs'+i).innerHTML=stepInputs(i,code,v,refs);return updateReferences();
    }
    const s=sheets[i];
    if(type==='Col')s.cols[+field[3]]=Number(el.value);
    else sheets[i]=ExcelImport.mapSheet(s,type==='Kind'?el.value:s.kind,type==='Header'?num(el):undefined);
    const node=el.closest('details');node.outerHTML=mapping(sheets[i],i);$('catMap').children[i].open=true;
  }
  function inputChanged(el){
    if(!el.id.startsWith('cat'))return;
    announce('');
    invalidate();
    if(el.id==='catBomSets')return updateReport();
    if(el.id==='catSets')updateSlots();
    if(el.id.startsWith('catKey'))updateReferences();
  }
  function action(op,id,b){
    if(op!=='commit')invalidate();
    announce('');
    switch(op){
      case 'item':return save({type:'import',batch:{items:[{code:text('catItem'),name:text('catName'),unit:text('catUnit')}]}},'品目を登録しました。');
      case 'machine':return save({type:'import',batch:{machines:[{code:text('catMachine'),name:text('catMachineName')}]}},'設備を登録しました。');
      case 'showRoute':{
        const [key,n]=id.split('/');choose(key,+n);return openPage('routes');
      }
      case 'newRoute':choose('');editing=true;return render();
      case 'editRoute':editing=true;return render();
      case 'backRoute':editing=false;return render();
      case 'useRoute':return openPage('orders');
      case 'add':
        if($('catSteps').children.length>=64)throw Error('1経路の上限は64ステップです。');
        $('catSteps').insertAdjacentHTML('beforeend',stepRow(null));return updateReferences();
      case 'remove':b.closest('.catRow').remove();return updateReferences();
      case 'checkRoute':return preview({routes:[readRoute()]});
      case 'checkOrder':return preview({orders:[readOrder()]});
      case 'example':return readExcel();
      case 'template':{
        const a=document.createElement('a');
        a.href=URL.createObjectURL(new Blob([ExcelImport.bytes()],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
        a.download='OpenFactoryAPS_v0.10_import.xlsx';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);return;
      }
      case 'preview':{
        const {batch,refs}=ExcelImport.convert(sheets);return preview(batch,refs);
      }
      case 'commit':return commit();
    }
  }
  return {choose,reset,action,change,inputChanged,updateReferences,invalidate,fromDemand,views:{catalog:dictionary,routes,orders,excel}};
}
