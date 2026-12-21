'use strict';
// The wizard builds the same master package as the workbook importer.
// All writes still go through a reviewed draft in engineering.js.
const SetupGuide=(()=>{
  const units=['mm','個','枚','本','台','組'];
  const hints={
    process:'1品目を加工し、同じ単位・数量で1品目を出力します。',
    inspect:'投入と出力は各1品目で同じ単位・数量です。良否は実績登録で分けます。',
    assemble:'2つ以上の投入欄に部品の必要数を指定し、完成品を1つの欄に指定します。',
    gather:'2本以上の線を1本に束ねます。投入と出力はすべて mm で等長です。',
    separate:'1本の束を2本以上に解きます。すべて mm で等長です。経路には元の集合工程が必要です。',
    split:'投入は1欄、出力は2欄以上です。単位をそろえ、出力の合計を投入量と一致させます。刃幅は0です。',
    dice:'投入はウエハ（枚）1欄、出力はチップ（個）1欄です。予定個数を入力します。'
  };
  const sampleNames={assemble:'部品の組立',gather:'線材の集合',dice:'チップ化'};
  const port=(item='',qty=1)=>({item,qty:String(qty)});
  const blank=()=>({id:'',reason:'',existing:'',machine:'',machineName:'',calendar:false,
    start:'08:00',end:'17:00',pause:true,from:'12:00',to:'13:00',
    items:[{code:'',name:'',unit:'個'},{code:'',name:'',unit:'個'}],
    code:'',name:'',minutes:'',kind:'process',inputs:[port()],outputs:[port()],route:'',labor:false});
  function sample(kind){
    const options={
      assemble:['DEMO01','組立台 A','CRIMP','端末の組立',9,[['LEAD','切断線','本',1],['PIN','端子','個',2],['UNIT','端末線','本',1]]],
      gather:['DEMO02','集合機 A','BUNDLE','2芯の集合',12,[['RED','赤線','mm',1000],['BLUE','青線','mm',1000],['PAIR','2芯線','mm',1000]]],
      dice:['DEMO03','ダイサー A','DICE','ウエハ個片化',20,[['WAFER','試作ウエハ','枚',1],['CHIP','試作チップ','個',120]]]
    };
    const [machine,machineName,code,name,minutes,rows]=options[kind];
    const parts=rows.map(([item,,,n])=>port(item,n));
    return {...blank(),machine,machineName,code,name,kind,minutes:String(minutes),
      items:rows.map(([code,name,unit])=>({code,name,unit})),inputs:parts.slice(0,-1),outputs:parts.slice(-1),
      route:'R-'+code,id:'INIT-'+code,reason:name+'の初期設定'};
  }
  const identifier=v=>/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(v);
  function requireField(ok,field,message){
    if(!ok)throw Object.assign(Error(message),{field:'gs'+field});
  }
  const code=(v,k)=>requireField(identifier(v),k,'コードは半角の英大文字・数字で始め、英大文字・数字・「-」「_」の32文字以内で入力してください。');
  const name=(v,k)=>requireField(v&&[...v].length<=48&&!/\p{Cc}/u.test(v),k,'名称や理由は1～48文字で入力してください。');
  const integer=(v,n)=>/^[0-9]+$/.test(v)&&+v>=1&&+v<=n;
  function shifts(d){
    function minute(key){
      const v=d[key];
      requireField(/^([01]\d|2[0-3]):[0-5]\d$/.test(v),key,'時刻を指定してください。');
      const n=(+v.slice(0,2)*60+ +v.slice(3)+960)%1440;
      return key==='end'&&n===0?1440:n;
    }
    const a=minute('start'),b=minute('end');
    requireField(a<b,'end','08:00から翌08:00までの範囲で、終了を開始より後にしてください。');
    if(!d.pause)return [[a,b]];
    const c=minute('from'),f=minute('to');
    requireField(a<c&&c<f&&f<b,'from','休憩の開始と終了を、稼働時間の内側に順に指定してください。');
    return [[a,c],[f,b]];
  }
  function machine(d,s){
    if(d.existing){
      requireField(s.catalog.machines.some(x=>x.code===d.existing),'existing','既存設備を選び直してください。');
    }else{
      code(d.machine,'machine');name(d.machineName,'machineName');
      requireField(!s.catalog.machines.some(x=>x.code===d.machine),'machine','登録済みのコードです。既存設備から選ぶか、別のコードにしてください。');
      requireField(!s.catalog.machines.some(x=>x.name===d.machineName),'machineName','同じ設備名があります。既存設備から選んでください。');
      requireField(s.catalog.machines.length<64,'existing','設備は64台までです。既存設備を選んでください。');
    }
    if(d.calendar)shifts(d);
  }
  function items(d,s){
    const known=new Map(Object.values(s.catalog.items).map(v=>[v.code,v]));
    const names=new Set([...known.values()].map(v=>v.name));
    d.items.forEach(({code:id,name:title,unit},i)=>{
      code(id,'items'+i+'code');name(title,'items'+i+'name');
      requireField(!known.has(id),'items'+i+'code','品目コードが重複しています。登録済みなら行を外し、工程で選んでください。');
      requireField(!names.has(title),'items'+i+'name','同じ名称の品目があります。識別できる名称にしてください。');
      requireField(units.includes(unit),'items'+i+'unit','単位を選択してください。');
      known.set(id,{code:id,name:title,unit});names.add(title);
    });
    requireField(known.size>0,'addItem','投入材料と製品を追加してください。');
    requireField(known.size<=1000,'addItem','登録済みを含めて品目は1,000件までです。');
    return known;
  }
  function build(d,s){
    machine(d,s);
    const known=items(d,s);
    code(d.code,'code');name(d.name,'name');
    requireField(integer(d.minutes,720),'minutes','標準時間は1～720分の整数で指定してください。');
    const ports=k=>d[k].map(({item,qty},i)=>{
      requireField(known.has(item),k+i+'item','登録済みか、今回追加した品目を選んでください。');
      requireField(integer(qty,1e9),k+i+'qty','数量は1～1,000,000,000の整数にしてください。');
      return {item,qty:+qty};
    });
    const inputs=ports('inputs'),outputs=ports('outputs'),a=inputs.length,b=outputs.length;
    const all=inputs.concat(outputs),unit=p=>known.get(p.item).unit;
    const same=all.every(p=>unit(p)===unit(all[0])),equal=all.every(p=>p.qty===all[0].qty);
    const pair=a===1&&b===1,line=same&&equal&&unit(all[0])==='mm';
    const ok={process:pair&&equal&&same,inspect:pair&&equal&&same,assemble:a>=2&&b===1,
      gather:line&&a>=2&&b===1,separate:line&&a===1&&b>=2,
      split:same&&a===1&&b>=2&&outputs.reduce((n,p)=>n+p.qty,0)===inputs[0].qty,
      dice:pair&&unit(inputs[0])==='枚'&&unit(outputs[0])==='個'};
    requireField(a<=16&&b<=16&&ok[d.kind]===true,'kind',hints[d.kind]||'工程種別を選択してください。');
    const mc=d.existing||d.machine,revision=(s.masters[d.code]?.length||0)+1;
    const catalog={masters:[{code:d.code,revision,name:d.name,kind:d.kind,machine:mc,minutes:+d.minutes,inputs,outputs}]};
    if(!d.existing)catalog.machines=[{code:mc,name:d.machineName}];
    if(d.items.length)catalog.items=d.items.map(({code,name,unit})=>({code,name,unit}));
    if(d.route){
      code(d.route,'route');
      requireField(d.kind!=='separate','route','解束では経路コードを空欄にし、承認後に「経路・BOM」で集合工程とつないでください。');
      catalog.routes=[{code:d.route,name:d.name,revision:(s.catalog.routes[d.route]?.length||0)+1,
        steps:[{key:'S1',code:d.code,revision,sources:inputs.map((_,i)=>'@M'+(i+1))}]}];
    }
    return d.calendar?{catalog,calendars:[{machine:mc,shifts:shifts(d)}]}:{catalog};
  }
  // This text is generated solely from the static fictional recipes above.
  // It accepts no user values or workshop objects.
  function consultation(kind){
    const d=sample(kind);
    const parts=rows=>rows.map(x=>x.item+'*'+x.qty).join(',');
    return ['OpenFactoryAPSの初期設定を、以下の架空例だけで説明してください。',
      '設備（設備コード、設備名） '+d.machine+'、'+d.machineName,
      '品目（品目コード、品目名、単位） '+d.items.map(x=>[x.code,x.name,x.unit].join('、')).join(' ／ '),
      '工程（コード、版、名称、種別、設備、標準分、投入、出力）',
      [d.code,1,d.name,{assemble:'組立',gather:'集合',dice:'チップ化'}[kind],d.machine,d.minutes,parts(d.inputs),parts(d.outputs)].join(' ｜ '),
      '制約　'+hints[kind]+' 標準時間は1～720分の整数。工程版は1から連番。設備勤務は08:00を0分として入力します。',
      '1回分の入出力と10回分の必要量を単位付きで計算し、Excelの各シートの記入例を示してください。',
      '初期設定 → 影響確認 → 下書き → 申請 → 承認の順に、確認事項と入力ミスの直し方を説明してください。稼働条件が不明な場合は仮定を明記してください。'].join('\n');
  }
  return {units,hints,sampleNames,port,blank,sample,identifier,machine,items,build,code,name,consultation};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=SetupGuide;

function createSetupWizard({$,e,btn,select,get,render,canPlan,kinds,seeds,engineering}){
  const G=SetupGuide;
  const button=(op,title,id='',cls='',off=false)=>btn('gs-'+op,title,id,cls,off);
  const state=()=>get().state;
  let step,form,mode,imported,preview,topic='assemble',error='',dirty=false;
  function reset(){
    step=0;form=G.blank();mode='';imported=null;preview=null;dirty=false;error='';
  }
  reset();
  const steps=()=>mode==='file'?['入力方法','Excelの読込','影響確認']:['入力方法','設備','製品・材料','工程','影響確認'];
  const field=(key,label,hint='',value=form[key],type='text')=>`<label>${label}<input id="gs${key}" value="${e(value)}"
    placeholder="${e(hint)}" type="${type}" ${type==='number'?'min="1" step="1"':''} autocomplete="off"></label>`;
  const check=(k,txt)=>`<label class="gsCheck"><input type="checkbox" id="gs${k}" ${form[k]?'checked':''}>${txt}</label>`;
  const option=(k,label,opts,value=form[k])=>select('gs'+k,label,opts,value);
  const itemList=()=>[...form.items,...Object.values(state().catalog.items)];
  const parts=rows=>rows.map(x=>e(x.item)+' × '+e(x.qty)).join('、');
  const card=(title,note,body)=>`<section class="card gsCard"><h2 id="gsTitle" tabindex="-1">${title}</h2><p>${note}</p>${body}</section>`;
  const icons={
    hand:'M4 20l5-1L21 7l-4-4L5 15zM14 6l4 4M4 6h5M4 10h2',
    file:'M3 4h18v16H3zM3 9h18M3 14h18M10 9v11'
  };
  function start(){
    const tile=(op,i,title,desc)=>`<button data-op="gs-${op}" class="gsTile" ${canPlan()?'':'disabled'}>
      <svg width="32" height="32" viewBox="0 0 24 24" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.6" fill="none" aria-hidden="true"><path d="${icons[i]}"/></svg>
      <b>${title}</b><span>${desc}</span></button>`;
    return card('どこから始めますか？','設備、材料、完成品と工程をつなぎ、承認後にどう変わるか確認します。',
      `${!canPlan()?'<p class="gsWarn">現在は閲覧用です。登録には計画担当または管理・確定の権限が必要です。</p>':''}
      ${mode?'<div class="gsResume">入力中の設定があります。'+button('resume','入力を続ける','','primary')+'</div>':''}
      <div class="gsChoices">${tile('manual','hand','画面から入力','1工程ずつ登録。既存の設備や品目も使えます。')}
      ${tile('file','file','Excelから読み込む','複数の工程・人員・適用期間・多階層BOMをまとめて検査。')}</div>
      <div class="gsSample"><b>架空例で練習</b><p>「新規データ」で始めると、既存のサンプルと分けて試せます。練習だけなら下書きは不要です。</p>
      <div class="swLine">${Object.entries(G.sampleNames).map(([id,title])=>button('example',title,id,'',!canPlan())).join('')}</div></div>`);
  }
  function equipment(){
    const d=form;
    return card('使う設備を決める','新しく登録するか、すでにある設備を選びます。コードと名称は登録後に固定されます。',
      `<div class="gsFields">${option('existing','使用設備',[['','＋ 新しい設備'],...state().catalog.machines.map(x=>[x.code,x.code+'　'+x.name])])}
        ${d.existing?'':field('machine','設備コード','例　LINE01')+field('machineName','設備名','例　第1組立台')}</div>
      <p>コードは半角の英大文字・数字で始め、ハイフンと下線も含めて32文字以内です。</p>
      <div class="gsSection">${check('calendar','この設備の勤務帯を指定する')}
      ${d.calendar?`<p class="gsWarn">現在の勤務帯をすべて置き換えます。08:00から翌08:00までを1日とし、08:00より前は翌朝です。</p>
        <div class="gsFields">${field('start','始業','',d.start,'time')+field('end','終業','',d.end,'time')}</div>
        ${check('pause','途中に休憩を設ける')}
        ${d.pause?'<div class="gsFields">'+field('from','休憩開始','',d.from,'time')+field('to','休憩終了','',d.to,'time')+'</div>':''}`:
        '<p>未指定なら既存の勤務帯を維持します。勤務帯のない新規設備は終日稼働です。</p>'}</div>`);
  }
  function products(){
    const existing=Object.values(state().catalog.items);
    return card('完成品と投入材料を登録する','新しく使う品目だけを1行ずつ入力します。どの品目を投入し、何を作るかは次の画面で選びます。',
      `${existing.length?`<details><summary>登録済みの品目（${existing.length}件）は入力不要です</summary>
        <p>${existing.map(i=>e(i.code+'　'+i.name+'（'+i.unit+'）')).join(' ／ ')}</p>
        ${button('existing','登録済みの品目だけを使う')}</details>`:''}
      ${form.items.map((r,i)=>`<div class="gsItem">${field('items'+i+'code','品目コード','例　PIN',r.code)+field('items'+i+'name','品目名','例　圧着端子',r.name)+
        option('items'+i+'unit','単位',G.units.map(u=>[u,u]),r.unit)+button('remove','行を外す','items/'+i,'swLink')}</div>`).join('')}
      <button data-op="gs-add" data-id="items" id="gsaddItem">＋ 品目を追加</button>
      <p>線材の長さは mm、ウエハは枚、個片化したチップは個を選びます。材料の入荷数量は承認後に別途登録します。</p>`);
  }
  function process(){
    const choices=[['','品目を選択'],...itemList().map(r=>[r.code,r.code+'　'+r.name+'（'+r.unit+'）'])];
    const ports=(k,label)=>`<div class="gsSection"><h3>${label}</h3>${form[k].map((p,i)=>`<div class="gsPort">
      ${option(k+i+'item',label+' '+(i+1),choices,p.item)+field(k+i+'qty','数量','',p.qty,'number')}
      ${button('remove','外す',k+'/'+i,'swLink',form[k].length===1)}</div>`).join('')}
      ${button('add','＋ '+label+'を追加',k,'',form[k].length>=16)}</div>`;
    return card('工程と材料の流れを決める','1回の作業で使う材料と完成時の数量を指定します。',
      `<div class="gsFields">${field('code','工程コード','例　CRIMP')+field('name','工程名','例　端末圧着')}
      ${option('kind','工程種別',Object.entries(kinds))+field('minutes','標準時間（分）','1～720',form.minutes,'number')}</div>
      <div class="gsHint" id="gsRule">${G.hints[form.kind]}</div>
      <div class="gsFlow">${ports('inputs','投入')+ports('outputs','出力')}</div>
      <div class="gsSection">${field('route','経路コード（任意）','例　R-CRIMP')}
      <p>入力すると、この工程だけを通る経路を作ります。同じ工程・経路コードは次の版になります。複数工程は承認後に「経路・BOM」でつなげます。</p></div>`);
  }
  function workbook(){
    return card('マスタのExcelファイルを選ぶ','3 MiB以内の .xlsx を端末内で読み込みます。工程ごとの一括設定には専用のひな形を使います。',
      `<div class="swLine">${button('template','Excelひな形を保存')+button('try','ひな形の内容で試す')}</div>
      <label class="gsFile">マスタ用 Excel<input type="file" id="gsFile" accept=".xlsx"></label>
      ${imported?'<p class="gsHint">'+e(imported.file)+'　'+imported.refs.size+' 行を読み込みました。</p>':''}
      <p>対象は品目・設備・工程・経路・作業者・設備勤務・版別資源・設計BOM・製造BOM・適用期間・期間短縮です。材料ロットと製造指示は「Excel取込」で登録します。</p>
      <p>数式は値に変換し、日付は YYYY-MM-DD の文字列で入力します。非表示のシートは対象外です。</p>`);
  }

  function pack(){
    return imported?imported.pack:G.build(form,state());
  }
  function review(){
    const p=pack(),cat=p.catalog||{};
    const rows=(cat.masters||[]).map(m=>{
      const old=state().masters[m.code]?.[m.revision-2];
      return `<li><b>${e(m.code)}　${e(m.name)} 第${e(m.revision)}版</b>
        <p>${old?e(state().catalog.machines[old.lane].code)+'・'+old.minutes+'分 → ':''}${e(m.machine)}・${e(m.minutes)}分</p>
        <p>${parts(m.inputs)} → ${parts(m.outputs)}</p></li>`;
    }).join('');
    const masterList=(list=[])=>list.map(x=>e(x.code+'　'+x.name+(x.unit?'（'+x.unit+'）':''))).join(' ／ ');
    const labor=!state().rules?.labor&&(p.workers?.some(w=>w.profile)||p.processes?.some(x=>x.crew));
    return card('承認後の影響を確認する','検査は試算です。下書きの保存後も、申請・承認を経てから反映されます。',
      `<div class="gsHint">${imported?e(imported.file)+'　'+imported.refs.size+' 行':'画面入力　1工程'}
      ${cat.machines?.length?'<p>追加設備　'+masterList(cat.machines)+'</p>':''}
      ${cat.items?.length?'<p>品目　'+masterList(cat.items)+'</p>':''}
      ${cat.routes?.length?'<p>経路　'+masterList(cat.routes)+'</p>':''}
      ${rows?'<ul>'+rows+'</ul>':''}</div>
      <details><summary>検査する設定の全項目</summary><pre>${e(JSON.stringify(p,null,2))}</pre></details>
      <div class="gsFields">${field('id','改訂番号','例　INIT01')+field('reason','変更理由','例　新設ラインの初期登録')}</div>
      ${labor?'<div class="gsWarn">'+check('labor','工場全体の評価を時給・納入遅れ・遊休の換算額優先に切り替える')+'</div>':''}
      <div class="swLine">${button('check','承認後を試算','','primary')}</div>
      <div id="gsPreview" aria-live="polite">${preview?.html||''}</div>`);
  }
  function consult(){
    const d=G.sample(topic),values=rows=>rows.map(p=>e(p.item)+' '+(+p.qty*10).toLocaleString('ja-JP')+' '+d.items.find(i=>i.code===p.item).unit).join('、');
    return `<details class="gsAI card" ${aiOpen?'open':''}><summary>架空例で確認・AIに相談</summary>
      <p>相談文は固定の架空例だけで作ります。入力した値やファイルは含めません。自動送信はありません。</p>
      ${option('topic','相談する例',Object.entries(G.sampleNames),topic)}
      <div class="gsHint"><b>10回分の検算</b><p>投入　${values(d.inputs)}</p><p>出力　${values(d.outputs)}</p>
        <p>正味作業時間　${+d.minutes*10}分（段取り・待ち時間を除く）</p></div>
      <textarea id="gsPrompt" aria-label="架空例の相談文" readonly>${e(G.consultation(topic))}</textarea>
      ${button('copy','相談文をコピー')}<p id="gsCopied" role="status"></p></details>`;
  }
  let aiOpen=false;
  function view(){
    const labels=steps(),last=step===labels.length-1;
    const body=step===0?start():last?review():mode==='file'?workbook():[null,equipment,products,process][step]();
    const count=Object.values(state().masters).reduce((total,rows)=>total+rows.length,0);
    return `<div class="gsPage ecPage"><div class="swHeading"><div><h1>初期設定</h1>
      <p>${e(seeds[get().seed]||get().seed)}　／　更新 ${get().revision}</p></div>
      ${mode?button('clear','入力をやり直す'):''}</div>
      <ol class="gsSteps">${labels.map((l,i)=>`<li ${i===step?'aria-current="step"':i<step?'class="gsDone"':''}>
        <span>${i<step?'✓':i+1}</span>${l}</li>`).join('')}</ol>
      <div class="gsLayout"><div>${body}<div id="gsError" aria-live="polite">${error}</div>
        ${step?`<div class="gsFoot">${button('back','前へ戻る')+(!last?button('next',labels[step+1]+'へ','','primary',mode==='file'&&!imported):'')}</div>`:''}
        </div><aside><section class="gsStats card"><h2>登録済みのマスタ</h2>
        <dl><dt>設備</dt><dd>${state().catalog.machines.length} 台</dd><dt>品目</dt><dd>${Object.keys(state().catalog.items).length} 件</dd>
        <dt>工程（全版）</dt><dd>${count} 件</dd></dl>
        <p>入力途中の値は、データの切替・更新・再読み込みで消えます。</p></section>
        ${consult()}</aside></div></div>`;
  }
  function focus(id){
    setTimeout(()=>{if($(id)?.isConnected)$(id).focus({preventScroll:true});},0);
  }
  function draw(id='gsTitle'){
    aiOpen=document.querySelector('.gsAI')?.open??aiOpen;
    render();
    $(id)?.scrollIntoView({block:'nearest'});focus(id);
  }
  function invalidate(){
    preview=null;error='';
    $('gsPreview')?.replaceChildren();$('gsError')?.replaceChildren();
    document.querySelectorAll('.gsPage [aria-invalid]').forEach(el=>{
      el.removeAttribute('aria-invalid');el.removeAttribute('aria-describedby');
    });
  }
  function fail(err,excel=false){
    invalidate();
    const el=err.field&&$(err.field);
    const node=$('gsError');
    if(!node)throw err;
    error=excel?ExcelImport.corrections(err,e):'<div class="gsErrors" role="alert">'+e(err.message)+'</div>';
    node.innerHTML=error;
    if(el){el.setAttribute('aria-invalid','true');el.setAttribute('aria-describedby','gsError');focus(el.id);}
    node.scrollIntoView({block:'nearest'});
  }
  function input(el){
    if(!el.id.startsWith('gs')||['gsPrompt','gsFile','gstopic'].includes(el.id))return;
    const key=el.id.slice(2),row=/^(items|inputs|outputs)(\d+)(code|name|unit|item|qty)$/.exec(key);
    const value=el.type==='checkbox'?el.checked:el.value.trim();
    if(row)form[row[1]][+row[2]][row[3]]=value;
    else if(Object.hasOwn(form,key))form[key]=value;
    else return;
    dirty=true;invalidate();
  }
  async function read(file){
    invalidate();imported=null;form.labor=false;dirty=true;
    try{
      if(file&&(!/\.xlsx$/i.test(file.name)||file.size>3*1024*1024))throw Error('3 MiB以内の .xlsx を選択してください。');
      const bytes=file?new Uint8Array(await file.arrayBuffer()):Uint8Array.from(atob(MasterBulk.template),c=>c.charCodeAt(0));
      const result=MasterBulk.convert(await ExcelImport.workbook(bytes));
      imported={...result,file:file?.name||'マスタ用ひな形（架空例）'};
      draw();
    }catch(err){draw();fail(err,true);}
  }
  function change(el){
    if(el.id==='gsFile'){if(el.files[0])return read(el.files[0]);return;}
    if(el.id==='gstopic'){topic=el.value;aiOpen=true;draw('gstopic');return;}
    input(el);
    if(['gsexisting','gskind','gscalendar','gspause'].includes(el.id))draw(el.id);
  }
  function command(){
    G.code(form.id,'id');G.name(form.reason,'reason');
    if(state().control?.requests?.[form.id])throw Object.assign(Error('使用済みの改訂番号です。新しい番号を入力してください。'),{field:'gsid'});
    return {type:'master_draft',id:form.id,reason:form.reason,package:{...pack(),...(form.labor?{enable_labor:true}:{})}};
  }
  function inspect(){
    invalidate();
    const cmd=command();
    const result=engineering.inspect(cmd,imported?.refs);
    preview={cmd,revision:get().revision,html:result+
      '<div class="gsConfirm"><p>保存するのは下書きです。次の画面で承認を申請します。</p>'+button('save','下書きを保存','','primary')+'</div>'};
    $('gsPreview').innerHTML=preview.html;
    $('gsPreview').scrollIntoView({block:'start'});
  }
  async function action(op,id){
    if(op==='copy'){
      const msg=$('gsCopied');
      try{await navigator.clipboard.writeText(G.consultation(topic));msg.textContent='架空例の相談文をコピーしました。';}
      catch{msg.textContent='相談文を選択しました。コピー操作で取得してください。';setTimeout(()=>$('gsPrompt')?.select(),0);}
      return;
    }
    if(!canPlan())throw Error('初期設定には計画担当または管理・確定の権限が必要です。');
    if(op==='template')return engineering.action('template');
    if(op==='try')return read();
    if(op==='save'){
      const cmd=command();
      if(!preview||get().revision!==preview.revision||JSON.stringify(cmd)!==JSON.stringify(preview.cmd))throw Error('設定が変更されました。試算をやり直してください。');
      return engineering.saveGuided(cmd);
    }
    if(op==='check'){
      try{inspect();}catch(err){fail(err,!!imported&&!err.field);}
      return;
    }
    if(['manual','file','example','clear'].includes(op)){
      if(dirty&&!confirm('この画面で入力中の設定を破棄しますか？ 登録済みの内容は変わりません。'))return;
      reset();
      if(op!=='clear'){
        mode=op==='file'?'file':'manual';step=1;
        if(op==='example'){form=G.sample(id);topic=id;}
      }
      return draw();
    }
    invalidate();
    const [key,index]=id.split('/');
    switch(op){
      case 'resume':step=1;break;
      case 'back':step--;break;
      case 'next':
        try{
          if(mode==='file'){if(!imported)throw Error('Excelを選んでください。');}
          else if(step===1)G.machine(form,state());
          else if(step===2){
            const known=G.items(form,state());
            for(const p of form.inputs.concat(form.outputs))if(!known.has(p.item))p.item='';
          }else G.build(form,state());
          step++;
        }catch(err){return fail(err);}
        break;
      case 'add':
        form[key].push(key==='items'?{code:'',name:'',unit:'個'}:G.port());
        dirty=true;return draw('gs'+key+(form[key].length-1)+(key==='items'?'code':'item'));
      case 'remove':form[key].splice(+index,1);dirty=true;break;
      case 'existing':
        if(form.items.some(x=>x.code||x.name)&&!confirm('今回入力した品目行を外しますか？'))return;
        form.items=[];dirty=true;break;
    }
    draw();
  }
  return {view,reset,action,input,change};
}
