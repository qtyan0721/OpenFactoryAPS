'use strict';
function outputLabel(v,id){
  const p=v.cutting?.outputs[id];
  return !p?'':p.ticket||({short:'短尺廃材',trim:'端面除去',remnant:'保管残材'})[p.kind];
}
function createCutUI({$,e,btn,input,select,tbl,empty,time,span,fmt,timeInput,parseTime,num,text,workLink,jumpLot,tag,
                     get,save,canPlan,render,openPage,byId,rowFor,announce,simulate}){
  const example=/*cut-stock*/null;
  const state=()=>get().state;
  const button=(op,title,id='',cls='',disabled=false)=>btn('nest-'+op,title,id,cls,disabled);
  const pct=(n,d)=>(100*n/d).toFixed(2)+'%';
  const costs=createCutCost({$,e,input,select,button,num,fmt,time,span,get});
  const title={economy:'費用最小',primary:'基準機のみ',balanced:'総合',delivery:'納期優先',material:'材料優先'};
  const caption={trim:'端面除去',short:'短尺廃材',remnant:'保管残材',order:'注文材',saw:'刃幅'};
  const waste=id=>['trim','short'].includes(state().cutting.outputs[id]?.kind);
  const label=id=>outputLabel(state(),id);
  let result=null,draft=null,selected=0,serial=0;
  function reset(){result=null;draft=null;selected=0;}
  function invalidate(el){
    if(el.closest('#nxForm')){
      reset();
      $('nxOutput').innerHTML='';
    }
  }
  function materials(){
    const choices=new Map();
    for(const l of MaterialTrace.stock(state())){
      const item=l.material.item,cores=state().tracking.lengths[l.id].length;
      const key=JSON.stringify([item,cores]);
      if(!choices.has(key))choices.set(key,{item,cores,lots:[]});
      choices.get(key).lots.push(l);
    }
    return [...choices.values()];
  }
  function stock(grade){
    return grade.lots.map((l,i)=>{
      const left=l.material.qty-l.consumed;
      const rem=!!l.producer||l.consumed>0;
      return `<label class="nxStock"><input type="checkbox" data-lot="${e(l.id)}" ${i<24?'checked':''}>
        <span>${e(l.id)}<small>${rem?'残材・加工材':'元巻'} ／ 使用済 ${fmt(l.consumed)} mm</small></span>
        <strong>${fmt(left)} mm</strong></label>`;
    }).join('');
  }
  function order(o={ticket:'',length:'',qty:1,due:Math.min(44640,state().clock+120)}){
    const id=++serial;
    return `<div class="nxOrder">
      ${input('nxT'+id,'注文番号',o.ticket,'text','maxlength="32" placeholder="例 A-101"')}
      ${input('nxL'+id,'長さ mm',o.length,'number','min="1"')}
      ${input('nxQ'+id,'本数',o.qty,'number','min="1" max="36"')}
      ${timeInput('nxD'+id,'納期',o.due)}
      <div class="ncPenalty ncOnly">${input('nxPenalty'+id,'遅延 円／分',o.penalty??'','number','min="0" max="100000" placeholder="共通"')}</div>
      ${button('delete','削除',id)}</div>`;
  }
  function form(grades){
    const sample=get().seed==='cutcost'?costs.example:get().seed==='cutting'?example:null;
    const demo=sample&&!Object.keys(state().cutting.batches).length&&!state().retired.includes(sample.id+'-01');
    const d=demo?sample:{id:'',lane:2,kerf:0,trim:0,min_keep:100,setup:5,per_cut:2,mm_per_minute:5};
    const initial=Math.max(0,grades.findIndex(g=>g.item===d.item&&g.cores===d.cores));
    return `<section id="nxForm" class="card swPad${d.costing?' ncEnabled':''}">
      <div class="swBetween"><h2>切断条件と注文</h2>${demo?'<span class="nxDemo">入力例　3注文・4本</span>':''}</div>
      <div class="nxInputs">
        <div class="nxInventory">
          ${select('nxCompareMode','評価方法',[['length','長さ換算で比較'],['yen','費用で比較 ・ 複数設備']],d.costing?'yen':'length')}
          ${select('nxMaterial','品目・芯数',grades.map((g,i)=>[i,g.item+'　'+g.cores+'芯']),initial)}
          <div class="swBetween nxPick"><b>使用候補</b>${button('all','全選択')+button('none','全解除')}</div>
          <div id="nxLots">${stock(grades[initial])}</div>
          <small>未予約の座標付き良品から24巻まで。選んだ巻のうち、採用した巻だけを予約します。</small>
        </div>
        <div class="nxRight">
          <div class="nxFields">
            ${input('nxId','取り合わせ番号',d.id,'text','maxlength="20" placeholder="例 CUT01"')}
            ${select('nxLane','基準の切断機',get().lanes.map((n,i)=>[i,n]),d.lane)}
            ${input('nxSaw','刃幅 mm',d.kerf,'number','min="0"')}
            ${input('nxTrim','先頭の除去長 mm',d.trim,'number','min="0"')}
            ${input('nxMin','最小保管長 mm',d.min_keep,'number','min="1"')}
            ${input('nxSetup','巻替 分／巻',d.setup,'number','min="1" max="720"')}
            ${input('nxSpeed','切断 分／回',d.per_cut,'number','min="1" max="720"')}
            <div class="ncLegacy">${input('nxRate','遅れ1分の換算 mm',d.mm_per_minute,'number','min="1" max="10000"')}</div>
            <div class="ncOnly">${input('nxPrimary','基準機 円／分',d.costing?.primary_per_min??costs.example.costing.primary_per_min,'number','min="0" max="100000"')}</div>
          </div>
          ${costs.fields(d)}
          <div class="swBetween nxPick"><b>注文一覧</b><span>納期は初日 08:00 起点。翌日なら +1 08:30</span></div>
          <div id="nxOrders">${(d.orders||[undefined]).map(o=>order(o?{...o,penalty:d.costing?.order_rates?.[o.ticket]}:undefined)).join('')}</div>
          <div class="swBetween nxPick">${button('add','＋ 注文行')}<small>16行・計36本まで。1本を複数の巻から継ぐことはできません。</small></div>
          <details class="nxPaste"><summary>Excel から注文を貼り付ける</summary>
            <label>注文番号・長さ mm・本数・納期の4列を見出しなしでコピー<span class="ncOnly">。5列目は任意の遅延単価（円／分）</span><textarea rows="3" id="nxPaste" placeholder="A-101&#9;600&#9;1&#9;08:16"></textarea></label>
            ${button('paste','注文一覧を置き換える')}</details>
        </div>
      </div>
      <div class="nxFooter"><span>1巻ごとに巻替と切断を行い、その巻の完了時に注文材がそろいます。<br><span class="ncLegacy">総合評価は材料ロスに納期遅れの換算量を足し、最小の案を選びます。</span><span class="ncOnly">材料・廃棄・設備・遅延費の合計から保管残材の評価額を差し引きます。</span></span>
        ${button('compare','取り合わせを比較','','primary')}</div>
    </section><div id="nxOutput" aria-live="polite"></div>`;
  }
  function read(){
    const g=materials()[num($('nxMaterial'))];
    const stock=Array.from($('nxLots').querySelectorAll('input:checked'),x=>({lot:x.dataset.lot,offset:state().lots[x.dataset.lot].consumed}));
    const orders=Array.from($('nxOrders').children,row=>{
      const [id,l,q,d]=row.querySelectorAll('input');
      return {ticket:text(id.id),length:num(l),qty:num(q),due:parseTime(d.id)};
    });
    return {id:text('nxId'),item:g.item,cores:g.cores,lane:num($('nxLane')),stock,orders,kerf:num($('nxSaw')),trim:num($('nxTrim')),
      min_keep:num($('nxMin')),setup:num($('nxSetup')),per_cut:num($('nxSpeed')),mm_per_minute:$('nxCompareMode').value==='yen'?5:num($('nxRate')),
      ...($('nxCompareMode').value==='yen'?{costing:costs.read()}:{})};
  }
  function cuts(q,r){
    const bar=[],list=[];
    let cursor=q.stock.find(s=>s.lot===r.lot).offset;
    function segment(kind,len,name,key){
      if(!len)return;
      const desc=name+'　'+fmt(len)+' mm　'+fmt(cursor)+' – '+fmt(cursor+len);
      const pct=len*100/r.input;
      bar.push(`<span class="nxBand ${kind}" style="width:${pct}%" title="${e(desc)}">${pct>11?e(name):''}</span>`);
      if(kind!=='saw')list.push(`<span class="nxLegend ${kind}"><b>${e(name)}</b>　${fmt(len)} mm<small>${e(key)}　${fmt(cursor)} – ${fmt(cursor+len)}</small></span>`);
      cursor+=len;
    }
    r.pieces.forEach((p,i)=>{
      if(i)segment('saw',q.kerf,caption.saw,'');
      segment(p.kind,p.length,p.ticket||caption[p.kind],r.id+'-'+(i+1));
    });
    return `<div class="nxReel"><div class="swBetween"><b>${r.lot}　${fmt(r.input)} mm</b>
      <span>${r.id}　${e(get().lanes[r.lane])}　${span(r.start,r.end)}　切断 ${r.cuts} 回 ／ 刃幅計 ${fmt(q.kerf*r.cuts)} mm</span></div>
      <div class="nxRail" aria-label="${r.lot} の切断順">${bar.join('')}</div>
      <div class="nxLegendRow">${list.join('')}</div></div>`;
  }

  function show(){
    const t=result.choices[selected],q=t.plan.query,c=t.cost,priced=!!t.plan.estimate;
    const rows=q.orders.map((d,i)=>{
      const keys=t.instructions.flatMap(r=>r.pieces.flatMap((p,k)=>p.ticket===d.ticket?[r.id+'-'+(k+1)]:[]));
      return `<tr><td>${e(d.ticket)}</td><td>${fmt(d.length)} mm × ${d.qty}</td><td>${time(d.due)}</td><td>${time(t.ready[i])}</td>
        <td>${t.ready[i]>d.due?'<b class="bad">'+fmt(t.ready[i]-d.due)+' 分遅れ</b>':'<b class="ok">納期内</b>'}</td>${costs.penalty(t,d,i)}<td>${keys.join(' ／ ')}</td></tr>`;
    });
    $('nxOutput').innerHTML=`<section class="card swPad swBlock">
      <div class="swBetween"><h2>試算結果　<span class="nxMode">未登録</span></h2>
      <span>${result.tested} 案を日程計算 ／ 除外 ${result.excluded} 案　${({base:'登録順',ga:'遺伝的アルゴリズム',sa:'焼きなまし法',mix:'併用'})[get().method]}</span></div>
      <p>${q.costing?.on_time_only?'納期内の案のみ ・ 遅れで除外 '+result.late_rejected+' 案。':''}各案を選ぶと切断順と納期を確認できます。同じ案はまとめて表示します。探索した候補の比較で、最適性は保証しません。</p>
      <div class="nxChoices">${result.choices.map((v,i)=>{
        const b=v.cost;
        return `<button type="button" aria-pressed="${i===selected}" data-op="nest-pick" data-id="${i}">
          <span>${v.goals.map(k=>title[k]).join(' ／ ')}${i===selected?'　✓ 選択中':''}</span>
          <strong>${priced?costs.money(v.plan.estimate.total):pct(b.product,b.product+b.loss)+'<small> 実質歩留まり</small>'}</strong>
          <span>${priced?'実質歩留まり '+pct(b.product,b.product+b.loss)+'<br>':''}ロス ${fmt(b.loss)} mm　／　${b.reels} 巻</span>
          <b class="${b.late?'bad':'ok'}">${b.late?'遅れ '+b.late+' 件 ・ 計 '+fmt(b.delay)+' 分':'全注文が納期内'}</b>
          <small>既存作業の遅れ増 ${fmt(b.extra_delay)} 分　${priced?new Set(v.instructions.map(r=>r.lane)).size+' 台使用':'総合 '+fmt(b.score)+' mm相当'}</small></button>`;
      }).join('')}</div>
      ${costs.timeline(t,result.choices)}
      <div class="nxBalance"><b>投入 ${fmt(c.input)} mm</b> ＝ 注文材 ${fmt(c.product)} ＋ 保管残材 ${fmt(c.remnant)} ＋ 刃幅 ${fmt(c.kerf)} ＋ 端面 ${fmt(c.trim)} ＋ 短尺廃材 ${fmt(c.short)} mm</div>
      <p>実質歩留まりは注文材 ÷（投入長 − 保管残材）です。保管残材を含む投入長に対する注文材の割合は ${pct(c.product,c.input)} です。</p>
      <h3>注文別の完了見込</h3>
      ${tbl(['注文','必要量','納期','全数完了','判定',...(priced?['円／分','遅延費 円']:[]),'出力ロット'],rows.join(''))}
      <h3 class="swBlock">巻ごとの切断順　<span class="nxMode">左から送り方向 ・ ロット内位置 mm</span></h3>
      ${t.instructions.slice().sort((a,b)=>a.start-b.start).map(r=>cuts(q,r)).join('')}
      <p>細い赤線は刃幅、橙色は廃棄、緑色は保管残材です。1巻の各出力は完了時に一括で判定します。</p>
      <div class="nxFooter"><span>${e(q.id)}　${e(q.item)} ・ ${q.cores} 芯<br>${canPlan()?'登録時に使用する巻を予約します。計画確定は「生産計画」で行います。':'登録には計画担当の権限が必要です。'}</span>
        ${button('apply','この案を一括登録','','primary',!canPlan())}</div>
    </section>`;
  }
  function registered(p){
    const id=p.query.id;
    const works=state().work.filter(w=>state().cutting.jobs[w.id]===id);
    const pending=works.filter(w=>w.start===null);
    const locked=pending.some(w=>rowFor(w.id).locked||w.outputs.some(k=>state().lots[k].reserved));
    const orders=p.query.orders.map(d=>{
      const ids=works.flatMap(w=>w.outputs.filter(k=>state().cutting.outputs[k].ticket===d.ticket));
      const lots=ids.map(k=>state().lots[k]);
      const end=lots.map(l=>{
        const b=rowFor(l.producer).b;
        return b==null?null:Math.max(b,...l.released.filter(([,qty])=>qty>0).map(([at])=>at));
      });
      const ready=lots.length===d.qty&&end.every(v=>v!=null)?Math.max(...end):null;
      const good=lots.filter(l=>l.counts?.good===l.material.qty).length;
      const loss=lots.some(l=>l.counts&&l.counts.good!==l.material.qty);
      const note=lots.length!==d.qty?'取消分あり':loss?'要確認 ・ 保留／不良':ready==null?'未割付':ready>d.due?fmt(ready-d.due)+' 分遅れ':'納期内';
      return `<tr><td>${e(d.ticket)}</td><td>${fmt(d.length)} mm × ${d.qty}</td>
        <td>${good} ／ ${d.qty}</td><td>${time(d.due)}</td><td>${loss?'—':time(ready)}</td>
        <td>${note}</td><td>${ids.map(jumpLot).join(' ')}</td></tr>`;
    });
    return `<section class="card swPad swBlock"><div class="swBetween"><h2>登録済　${e(id)}　${e(p.query.item)}</h2>
      ${canPlan()&&pending.length?button('cancel','未着手分を一括取消',id,'swDanger',locked):''}</div>
      ${costs.details(p,true)}
      ${p.estimate&&materials().some(g=>g.item===p.query.item&&g.cores===p.query.cores)?
        button('reuse-cost','切断条件・単価を再利用',id)+
        '<p>同じ品目・芯数の入力欄に設備、切断条件、単価、納期の絞り込みを反映します。注文別単価と使用候補の選択は維持します。</p>':''}
      ${locked?'<p>取消には未着手作業の固定・後工程の予約を解除してください。</p>':''}
      <p>作業番号から着手と品質判定を行えます。全数完了は保留解除と最新日程を反映します。全数を取り消した注文は元の番号で再手配できます。一部を着手済みの注文の残数には別の注文番号を使ってください。</p>
      ${tbl(['作業','使用材料','設備','日時','状態','注文と残材'],works.map(w=>{
        const r=rowFor(w.id);
        return `<tr><td>${workLink(w.id)}</td><td>${jumpLot(w.inputs[0])}</td><td>${e(get().lanes[r.lane])}</td>
          <td>${span(r.a,r.b)}</td><td>${tag(r.status)}</td>
          <td>${w.outputs.map(k=>label(k)+' '+fmt(state().lots[k].material.qty)).join(' ／ ')} mm</td></tr>`;
      }).join(''))}
      <h3 class="swBlock">注文の進捗</h3>${tbl(['注文','必要量','良品数','納期','全数完了','判定','出力ロット'],orders.join(''))}</section>`;
  }
  function view(){
    reset();serial=0;
    const grades=materials(),plans=Object.values(state().cutting.batches);
    return `<div class="swHeading"><div><h1>線材の取り合わせ</h1><p>材料ロス・納期・費用を比較し、巻ごとに切断機を割り付けます。</p></div>
      <div class="swLine">${btn('tab','線材管理','wires')+btn('tab','生産計画','board')}</div></div>
      <div class="nx">${plans.map(registered).join('')}
      ${grades.length?form(grades):empty('使用可能な巻材がありません。座標付きの未予約良品を用意するか、右上の「取り合わせサンプル」を選んでください。')}</div>`;
  }
  function change(el){
    invalidate(el);
    if(el.id==='nxCompareMode')$('nxForm').classList.toggle('ncEnabled',el.value==='yen');
    if(el.id==='nxMaterial')$('nxLots').innerHTML=stock(materials()[num(el)]);
  }
  async function action(op,id){
    if(op==='cancel'){
      if(!canPlan())throw Error('計画担当の権限が必要です。');
      if(confirm(id+' の未着手の切断作業をすべて取り消して材料の予約を解除しますか？ 着手済みの作業は残ります。一部着手した注文の残数には別の注文番号が必要です。'))
        return save({type:'cancel_cuts',id},'未着手分の予約を解除しました。');
      return;
    }
    if(op==='pick'){selected=Number(id);return show();}
    if(op==='apply'){
      if(!result||!canPlan())throw Error('計画担当者が再度試算してください。');
      const t=result.choices[selected],q=t.plan.query;
      if(JSON.stringify(read())!==draft)throw Error('入力が変わりました。再試算してください。');
      if(confirm(q.id+'　'+q.item+'　'+t.cost.reels+' 巻を予約しますか？\n'+(t.plan.estimate?'試算合計 '+costs.money(t.plan.estimate.total)+' ／ '+Array.from(new Set(t.instructions.map(r=>get().lanes[r.lane]))).join('、')+'\n':'')+'ロス '+fmt(t.cost.loss)+' mm　納期遅れ '+t.cost.late+' 件・計 '+t.cost.delay+' 分\n既存作業の遅れ増 '+t.cost.extra_delay+' 分\n使用材料　'+t.instructions.map(r=>r.lot).join('、')))
        return save({type:'cut_plan',plan:t.plan},'切断作業を登録しました。作業番号から着手できます。',()=>window.scrollTo(0,0));
      return;
    }
    invalidate($('nxForm'));
    if(op==='reuse-cost'){
      const q=state().cutting.batches[id].query;
      const current=materials()[num($('nxMaterial'))];
      if(current.item!==q.item||current.cores!==q.cores)throw Error('下の入力欄で '+q.item+' ・ '+q.cores+' 芯を選択してください。');
      costs.reuse(q);
      return announce('切断条件と単価を反映しました。材料と注文を確認して再試算してください。');
    }
    if(op==='add-machine')return costs.add();
    if(op==='drop-machine')return $('nxAltLane'+id).closest('.ncMachine').remove();
    if(op==='all'||op==='none'){
      for(const x of $('nxLots').querySelectorAll('input'))x.checked=op==='all';
    }
    if(op==='add'){
      if($('nxOrders').children.length>=16)throw Error('16行まで追加できます。');
      $('nxOrders').insertAdjacentHTML('beforeend',order());
    }
    if(op==='delete'){
      if($('nxOrders').children.length===1)throw Error('1行以上の注文が必要です。');
      $('nxT'+id).closest('.nxOrder').remove();
    }
    if(op==='paste'){
      const lines=$('nxPaste').value.trimEnd().split(/\r?\n/);
      if(lines.length>16)throw Error('16行まで貼り付けできます。');
      const orders=lines.map((line,i)=>{
        const f=line.split('\t').map(s=>s.trim());
        const extra=$('nxCompareMode').value==='yen'&&f.length===5;
        if((f.length!==4&&!extra)||(extra&&f[4]!==''&&(!/^\d+$/.test(f[4])||Number(f[4])>100000))||!/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(f[0])||!f.slice(1,3).every(x=>/^[1-9]\d{0,9}$/.test(x))||
          !/^(?:\+[1-9]\d? )?(?:[01]?\d|2[0-3]):[0-5]\d$/.test(f[3]))throw Error('貼付 '+(i+1)+' 行目の注文番号・長さ・本数・納期・遅延単価を確認してください。');
        const html=order({ticket:f[0],length:f[1],qty:f[2],due:0,penalty:f[4]});
        return html.replace('value="08:00"','value="'+f[3]+'"');
      });
      $('nxOrders').innerHTML=orders.join('');
      $('nxPaste').value='';
    }
    if(op==='compare'){
      const q=read();
      result=simulate(q);draft=JSON.stringify(q);show();$('nxOutput').scrollIntoView({block:'start'});
    }
  }
  return {view,action,invalidate,reset,change,label,waste};
}
