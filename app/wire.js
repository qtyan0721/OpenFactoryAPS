'use strict';
// Preview dispatches the actual command against a copy of the event log.
// Length calculations in the order form are descriptive only.
function createWireUI({$,e,button,input,select,tbl,empty,time,span,fmt,timeInput,parseTime,num,text,
  get,save,render,canPlan,openWork,simulate,jumpLot,links}){
  const sample=/*wire-example*/[];
  const state=()=>get().state;
  const stock=()=>MaterialTrace.stock(state());
  const left=l=>l.material.qty-l.consumed;
  const strands=l=>state().tracking.lengths[l.id];
  const available=l=>strands(l).map(s=>MaterialTrace.spanOf(s,l.consumed,left(l)));
  const jobNames={cut:'区間切出し・中抜き',reverse:'逆巻き',scale:'長さ補正'};
  const number=(id,label,v,min=0)=>input(id,label,v,'number','min="'+min+'" max="1000000000"');
  const pct=(n,d)=>((n/d-1)*100).toLocaleString('ja-JP',{maximumFractionDigits:4,signDisplay:'exceptZero'})+' %';
  const type=l=>l.material.item+'　'+strands(l).length+' 芯';
  let mode='',draft=null,preview=null;
  function reset(){mode='';draft=null;preview=null;}
  function nextExample(){
    if(get().seed!=='line')return;
    const next=sample.filter(v=>v.type==='wire_order').map(v=>v.order).find(o=>!state().work.some(w=>w.id===o.id));
    if(next&&stock().some(l=>l.id===next.lot)&&!state().retired.includes(next.id))return next;
  }
  const trigger=(op,label,id='',cls='',disabled=false)=>button('fab-'+op,label,id,cls,disabled);
  const close=()=>trigger('close','元巻の照会に戻る');
  function toolbar(){
    if(!stock().length)return '';
    const next=nextExample();
    return trigger('find','残材を探す')+(canPlan()?trigger('new','線材加工を指示','','primary')+
      (next?trigger('demo','例を入力　'+jobNames[next.job.kind]):''):'');
  }
  function finder(){
    const items=[...new Set(stock().map(type))].sort();
    return `<section class="card swPad wfBox" id="wfFind"><div class="swBetween"><h2>残材を探す</h2>${close()}</div>
      <p>同じ品目・芯数の良品から、必要な長さを連続して取れるロットを探します。未着手の引当があるロットは除外します。</p>
      <div class="swFields">${select('wfItem','品目と芯数',items.map(k=>[k,k]),items[0])}
      ${number('wfNeed','必要長（mm）',500,1)}${number('wfBlade','刃幅（mm）',5)}</div>
      ${trigger('rank','候補を比較','','primary')}<div id="wfList" role="status"></div></section>`;
  }
  function rank(){
    const ref=stock().find(l=>type(l)===$('wfItem').value),n=num($('wfNeed')),kerf=num($('wfBlade'));
    if(!ref||n<1||n>1e9||kerf>1e9)throw Error('品目、必要長と刃幅を確認してください。');
    const results=MaterialTrace.rank(state(),ref.material.item,n,kerf,strands(ref).length);
    $('wfList').innerHTML=results.length?`<h3 class="swBlock">${results.length} 件の候補</h3>
      <p>切断不要のもの、切出し後の残りが短いものの順です。同じ長さなら使用中の巻材・残材を優先します。元巻と芯の構成も確認してください。</p>`+
      tbl(['候補','使用可能長','端からの切断ロス','残り','元巻・方向',''],results.map(({id,left,loss,rest,exact})=>
        `<tr><td>${jumpLot(id)}</td><td>${fmt(left)} mm</td><td>${fmt(loss)} mm</td><td>${fmt(rest)} mm</td>
         <td>${links(available(state().lots[id]))}</td><td>${exact?'そのまま使用可':canPlan()?trigger('pick','端から切出し',id):''}</td></tr>`).join(''))
      :empty('条件を満たす連続材がありません。必要長、刃幅、引当状況を確認してください。');
  }
  function form(){
    const o=draft,j=o.job,keys=stock().map(l=>[l.id,l.id+'　'+type(l)+'　'+fmt(left(l))+' mm']);
    keys.unshift(['','加工するロットを選択']);
    return `<section class="card swPad wfBox" id="wfJob">
      <div class="swBetween"><h2>線材加工を指示</h2>${close()}</div>
      <div class="swFields">${select('wfLot','加工する線材',keys,o.lot)}
      ${select('wfKind','加工方法',Object.entries(jobNames),j.kind)}</div>
      <div id="wfSource"></div>
      <div class="swFields" id="wfSizes">
      <div id="wfStart">${number('wfBegin','残りの先頭からの距離（mm）',j.begin??0)}</div>
      <div id="wfLength">${number('wfQty','切出長（mm）',j.length??'',1)}</div>
      <div id="wfGap">${number('wfKerf','切断1回の刃幅（mm）',j.kerf??0)}</div></div>
      <p id="wfNote"></p>
      <h3>作業と設備</h3>
      <div class="swFields">${input('wfId','作業ID',o.id,'text','maxlength="28" placeholder="例　WR1"')}
      ${input('wfTicket','製番',o.ticket,'text','maxlength="32"')}
      ${input('wfCode','工程コード',o.code,'text','maxlength="32" placeholder="空欄なら W-作業ID"')}
      ${select('wfLane','設備',get().lanes.map((name,i)=>[i,name]),o.lane)}
      ${number('wfMin','標準時間（分）',o.minutes,1)}${timeInput('wfDue','作業期限',o.due)}</div>
      ${input('wfReason','加工の目的',o.reason,'text','maxlength="48" placeholder="例　中央の検査片を採取"')}
      <p>登録すると未使用分を全長予約します。新しい条件は工程マスタに保存し、同じコードの同一条件は再使用します。</p>
      ${trigger('preview','切出位置と日程を試算','','primary')}
      <div id="wfPreview" aria-live="polite"></div></section>`;
  }
  function redraw(){
    const l=state().lots[text('wfLot')],kind=text('wfKind');
    if(!l){
      $('wfSource').innerHTML='<p>加工するロットを選ぶと、未消費の長さと元巻ごとの座標を表示します。</p>';
    }else{
      const n=left(l);
    $('wfSource').innerHTML=`<div class="wfStock"><b>残り ${fmt(n)} mm</b><span>ロット内 ${fmt(l.consumed)} – ${fmt(l.material.qty)} mm</span>
      <div>${links(available(l))}</div></div>`;
    }
    $('wfStart').hidden=$('wfGap').hidden=kind!=='cut';
    $('wfLength').hidden=kind==='reverse';
    $('wfQty').parentElement.firstChild.nodeValue=kind==='scale'?'補正後の長さ（mm）':'切出長（mm）';
    $('wfNote').textContent=kind==='cut'?'送り方向の先頭を0とします。刃幅は指定区間の外側に取り、端から切るときは1回、中抜きは2回切断します。':
      kind==='scale'?'加工後の現物長を入力します。元巻の範囲は変えず、以後の切断位置を元巻に換算します。':
      '残りを全長巻き直します。新しいロットでは末尾側から使用し、芯の順序は保ちます。';
  }
  function read(){
    const id=text('wfId'),lot=text('wfLot'),kind=text('wfKind'),job={kind};
    if(!lot)throw Error('加工するロットを選択してください。');
    if(kind!=='reverse')job.length=num($('wfQty'));
    if(kind==='cut'){job.begin=num($('wfBegin'));job.kerf=num($('wfKerf'));}
    return {type:'wire_order',order:{id,lot,offset:state().lots[lot].consumed,job,reason:text('wfReason'),
      ticket:text('wfTicket'),code:text('wfCode')||'W-'+id,due:parseTime('wfDue'),minutes:num($('wfMin')),lane:num($('wfLane'))}};
  }
  function plan(w,v){
    const p=v.tracking.wire_plans?.[w.id];
    if(!p)return '';
    const spec=w.spec,n=spec.inputs[0].qty,m=spec.outputs[0].qty;
    const parts=[],bar=[];
    const band=(cls,label,q)=>`<span class="wfBand ${cls}" style="width:${q*100/n}%" title="${label}　${fmt(q)} mm">${q/n>=.15?label+' '+fmt(q):''}</span>`;
    const row=(label,key,q,ss)=>`<tr><td>${label}</td><td>${key}</td><td>${fmt(q)} mm</td><td>${links(ss)}</td></tr>`;
    p.outputs.forEach((ss,i)=>{
      if(i&&spec.kerf){
        bar.push(band('gap','ロス',spec.kerf));
        parts.push(row('切断ロス','—',spec.kerf,p.losses[i-1].strands));
      }
      const k=w.outputs[i],part=v.cutting?.outputs[k];
      const target=part?part.kind==='order':i+1===p.target,q=spec.outputs[i].qty;
      const label=outputLabel(v,k)||(target?(spec.kind==='split'?'切出材':'加工材'):'残材');
      parts.push(row(label,w.outputs[i],q,ss));
      if(spec.kind==='split')bar.push(band(target?'goal':'offcut',label,q));
    });
    const title=spec.wire==='reverse'?'巻き方向を反転':spec.wire==='scale'?'現物長 '+fmt(n)+' → '+fmt(m)+' mm（'+pct(m,n)+'）':
      '切断 '+(p.outputs.length-1)+' 回　刃幅計 '+fmt((spec.kerf||0)*(p.outputs.length-1))+' mm'+(v.cutting?.jobs[w.id]?'　端面・短尺廃材込み '+fmt((spec.kerf||0)*(p.outputs.length-1)+w.outputs.reduce((n,id)=>{const x=v.cutting.outputs[id];return n+(['trim','short'].includes(x.kind)?x.length:0);},0))+' mm':'');
    return `<div class="wfPlan"><div class="swBetween"><b>${title}</b><span>${e(p.reason)}</span></div>
      ${bar.length?'<p>送り方向　先頭から末尾へ →</p><div class="wfStrip" aria-hidden="true">'+bar.join('')+'</div>':''}
      ${tbl(['区分','出力ロット','現物長','芯別の元巻座標（mm）'],parts.join(''))}</div>`;
  }
  function invalidate(el){
    if(el.closest('#wfJob')){preview=null;$('wfPreview').innerHTML='';}
    if(el.closest('#wfFind'))$('wfList').innerHTML='';
  }
  function change(el){
    invalidate(el);
    if(el.id==='wfLot'||el.id==='wfKind')redraw();
  }
  async function action(op,id){
    if(op==='close'){reset();return render();}
    if(op==='find'){reset();mode='find';return render();}
    if(op==='rank')return rank();
    if(!canPlan())throw Error('計画担当の権限が必要です。');
    if(['demo','new','pick'].includes(op)){
      if((id||op==='pick')&&!stock().some(x=>x.id===id))throw Error('ロットの予約状況を再確認してください。');
      draft=op==='demo'?nextExample():{lot:id,job:{kind:'cut',begin:0,length:op==='pick'?num($('wfNeed')):'',kerf:op==='pick'?num($('wfBlade')):0},
        id:'',ticket:'',code:'',reason:'',minutes:15,lane:Math.min(2,get().lanes.length-1),due:Math.min(44640,state().clock+480)};
      if(!draft)throw Error('入力例の対象を確認してください。');
      preview=null;mode='job';render();redraw();$('wfJob').scrollIntoView({block:'start'});return;
    }
    if(op==='preview'){
      preview=null;$('wfPreview').innerHTML='';
      const cmd=read(),o=cmd.order,v=simulate(cmd),r=v.schedule.find(t=>t.id===o.id),w=v.state.work.find(t=>t.id===o.id);
      const master=state().masters[o.code]?'既存版を使用':'工程を新規登録';
      $('wfPreview').innerHTML=`<div class="swHint"><div class="swBetween"><b>${w.id}　${e(w.spec.name)}　${o.lot}（${fmt(w.spec.inputs[0].qty)} mm）　${span(r.a,r.b)}　${e(v.lanes[r.lane])}</b>
       <span>${master}　${w.spec.code} 第${w.revision}版</span></div>
       ${r.reason?'<p class="bad">'+e(r.reason)+'</p>':''}${r.b>w.due?'<p class="bad">期限 '+time(w.due)+' より '+fmt(r.b-w.due)+' 分超過</p>':''}
       ${plan(w,v.state)}${trigger('save','この内容で指示を登録','','primary',r.status==='blocked')}</div>`;
      preview=cmd;$('wfPreview').scrollIntoView({block:'nearest'});return;
    }
    if(op==='save'){
      if(!preview||JSON.stringify(preview)!==JSON.stringify(read()))throw Error('入力が変わりました。もう一度試算してください。');
      const cmd=preview;
      return save(cmd,'線材加工 '+cmd.order.id+' を登録しました。投入区間を確認して着手してください。',()=>openWork(cmd.order.id));
    }
  }
  return {reset,toolbar,plan,invalidate,change,action,active:()=>!!mode,view:()=>mode==='find'?finder():form()};
}
