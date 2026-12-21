'use strict';
// Effective dates are explicit business dates. Wall-clock time, shifts and
// the planning horizon never change the selected revision during replay.
const MasterDates=(()=>{
  const windows=s=>Object.values(s.control?.windows||{});
  const applicable=(w,c)=>!w.retired&&w.product===c.product&&w.site===c.site&&w.from<=c.date&&c.date<=w.to;
  function find(state,c){
    const rows=windows(state),routes=rows.filter(w=>w.kind==='route'&&applicable(w,c));
    if(routes.length!==1)return null;
    const w=routes[0],r=state.catalog.routes[w.code][w.revision-1].route;
    for(const step of r.steps){
      const rules=rows.filter(x=>x.kind==='process'&&x.code===step.code);
      if(rules.length&&!rules.some(x=>applicable(x,c)&&x.revision===step.revision))return null;
    }
    return w;
  }
  function form(key,s,r,process=false,c){
    if(!r)return '';
    const scope=windows(s).filter(w=>w.kind==='process'?(process?w.code===r.code:r.steps.some(x=>x.code===w.code)):!process&&r.code===w.code);
    if(!scope.length&&!c)return '';
    const codes=[...new Set(scope.map(w=>w.product).concat(c?[c.product]:[]))];
    // Escaped by construction: codes and dates originate from the validated kernel.
    const options=codes.map(k=>'<option '+(k===c?.product?'selected':'')+'>'+k+'</option>').join('');
    return `<div class="swLine ecContext"><label>適用製品<select id="${key}Product"><option value="">選択</option>${options}</select></label>
      <label>拠点<input id="${key}Site" value="${c?.site||''}" maxlength="32"></label><label>生産日<input id="${key}Date" type="date" value="${c?.date||''}"></label></div>`;
  }
  function fill(key,c){
    if(!c)return;
    for(const k of ['Product','Site','Date']){
      const el=document.getElementById(key+k);if(el)el.value=c[k.toLowerCase()];
    }
  }
  function read(key){
    const val=k=>document.getElementById(key+k)?.value.trim();
    if(!document.getElementById(key+'Product'))return {};
    const product=val('Product'),site=val('Site'),date=val('Date');
    if(!product||!site||!date)throw Error('適用製品、拠点、生産日を指定してください。マスタ改訂から承認済みの版を検索できます。');
    return {context:{product,site,date}};
  }
  return {form,fill,read,windows,find};
})();

const MasterBulk=(()=>{
  const example=/*start*/null,template=/*bulk*/'';
  const fields={
    '作業者':['作業者','資格','勤務帯','不在帯','人件費毎時','同時台数','能率'],
    '版別資源':['工程コード','工程版','必要資格','代替設備番号','治工具','区分別人員JSON'],
    '設計BOM':['製品','設計版','完成数','投入順','部品','正味数','子設計版','歩留まり','代替品'],
    '製造BOM':['製造コード','製造版','名称','製品','設計版','工程','工程版','子製造版'],
    '適用期間':['適用番号','種類','コード','版','製品','拠点','開始日','終了日']
  };
  function number(x,min=1){
    if(!/^[0-9]+$/.test(x)||+x<min||!Number.isSafeInteger(+x))throw Error('整数 '+min+' 以上を入力してください。入力値 '+x);
    return +x;
  }
  const split=x=>x?x.split(',').map(s=>s.trim()):[];
  function parse(x,regex,hint){
    const m=regex.exec(x);if(!m)throw Error('記入例 '+hint);
    return m.slice(1);
  }
  const hours=x=>split(x).map(z=>parse(z,/^(\d+)-(\d+)$/,'0-240,300-540').map(n=>number(n,0)));
  function convert(sheets){
    const pack={},designs=new Map(),refs=new Map();
    const basic=sheets.filter(s=>['品目','設備','工程','経路'].includes(s.name));
    if(basic.length){
      const parsed=ExcelImport.convert(ExcelImport.autoMap(basic));
      pack.catalog=parsed.batch;parsed.refs.forEach((v,k)=>refs.set(k,v));
    }
    for(const sheet of sheets){
      if(basic.includes(sheet))continue;
      const {name,rows}=sheet,labels=fields[name];
      if(!Object.hasOwn(fields,name))throw Error('対象外のシートです　'+name+'。マスタ専用のひな形を使用してください。');
      const header=rows[0].cells,cols=labels.map(k=>header.indexOf(k)===header.lastIndexOf(k)?header.indexOf(k):-1);
      if(cols.includes(-1))throw Error(name+' 見出しがないか重複しています　'+labels[cols.indexOf(-1)]);
      for(const {line,cells,logical={},dates={}} of rows.slice(1)){
        const loc=name+' '+line+'行';
        try{
          const bad=cols.find(i=>Object.hasOwn(logical,i)||Object.hasOwn(dates,i));
          if(bad!==undefined)throw Error((logical[bad]||dates[bad])+' は論理値または日付のセルです。日付は YYYY-MM-DD の文字列にしてください。');
          const row=cols.map(i=>cells[i]||'');
          if(!row.some(Boolean)&&cells.every((v,i)=>!v||Object.hasOwn(logical,i)))continue;
          const [a,b,c,d,e,f,g,h,j]=row;
          if(!a)throw Error(labels[0]+' が未入力です。');
          let key;
          if(name==='作業者'){
            const w={id:a,skills:split(b),shifts:hours(c),absences:hours(d)};
            if(e||f||g){
              const efficiency=Object.create(null);
              for(const z of split(g)){
                const [k,v]=parse(z,/^([A-Z0-9_-]+)=(\d+)$/,'SK1=110');
                if(Object.hasOwn(efficiency,k))throw Error('能率の資格が重複しています');
                efficiency[k]=number(v);
              }
              w.profile={wage:number(e||'0',0),parallel:number(f||'1'),efficiency};
            }
            (pack.workers??=[]).push(w);key='作業者 '+a;
          }else if(name==='版別資源'){
            const p={code:a,revision:number(b),skill:c||null,alternatives:split(d).map(n=>number(n)-1),tool:e||null};
            if(f)p.crew=JSON.parse(f);
            (pack.processes??=[]).push(p);key='資源 '+a+' / 第'+p.revision+'版';
          }else if(name==='設計BOM'){
            key='設計BOM '+a+' 第'+number(b)+'版';
            const design=designs.get(key)||{item:a,revision:number(b),qty:number(c),parts:[]};
            if(design.qty!==number(c)||number(d)!==design.parts.length+1||!e)throw Error('完成数を統一し、部品と投入順を1から連番で指定してください。');
            const part={item:e,qty:number(f),yield_bps:number(h||'10000'),alternatives:split(j).map(z=>{
              const [item,n,r]=parse(z,/^([A-Z0-9_-]+)=(\d+)\/(\d+)$/,'B=2/3,C=1/1');
              return {item,numerator:number(n),denominator:number(r)};
            })};
            if(g)part.child=number(g);
            design.parts.push(part);designs.set(key,design);
            key+=' 投入'+d;
          }else if(name==='製造BOM'){
            (pack.builds??=[]).push({code:a,revision:number(b),name:c,product:d,design:number(e),process:f,process_revision:number(g),
              children:split(h).map(z=>{
                const [i,code,r]=parse(z,/^(\d+)=([A-Z0-9_-]+)@(\d+)$/,'1=BSUB@1');
                return {input:number(i),code,revision:number(r)};
              })});
            key='製造BOM '+a+' 第'+number(b)+'版';
          }else{
            if(b!=='工程'&&b!=='経路')throw Error('種類は工程または経路を指定します。');
            (pack.windows??=[]).push({id:a,kind:b==='工程'?'process':'route',code:c,revision:number(d),product:e,site:f,from:g,to:h});
            key='適用 '+a;
          }
          if(refs.has(key))throw Error(key+' は '+refs.get(key)+' と重複しています');
          refs.set(key,loc);
        }catch(err){throw Error(loc+'　'+err.message)}
      }
    }
    if(designs.size)pack.designs=[...designs.values()];
    if(!refs.size)throw Error('対象のマスタ行がありません。');
    return {pack,refs};
  }
  return {example,template,convert};
})();

// Use the compiled route as the source of actual purchased parts. Aggregate
// repeated occurrences before subtracting usable stock, exactly once per item.
function masterTotals(s,def,sets,capacity){
  const totals=new Map();
  for(const v of Object.values(def.bom)){
    const item=Object.values(s.catalog.items).find(t=>t.name===v.item&&t.unit===v.unit);
    const row=totals.get(item.code)||{...item,need:0,free:0};
    row.need+=v.qty*sets;totals.set(item.code,row);
  }
  for(const lot of Object.values(s.lots)){
    const row=[...totals.values()].find(t=>t.name===lot.material.item&&t.unit===lot.material.unit);
    if(row&&lot.producer==null)row.free+=Math.max(0,capacity(lot));
  }
  return totals;
}


function createEngineering({$,e,btn,input,select,tbl,text,num,role,canPlan,capacity,render,save,simulate,get,getLog,openPage,choose,announce,shared}){
  const tabs={requests:'改訂の申請・承認',dates:'製品・適用日',tree:'多階層BOM',bulk:'一括登録'};
  const phases={draft:'下書き',submitted:'承認待ち',approved:'承認済み',returned:'差し戻し'};
  const s=()=>get().state,control=()=>s().control||{requests:{},windows:{},builds:{},designs:{}};
  const button=(op,label,id='',cls='',off=false)=>btn('ec-'+op,label,id,cls,off);
  const code=(k,n)=>e(k)+' 第'+n+'版';
  const card=(title,body)=>`<section class="card swPad ecCard"><h2>${title}</h2>${body}</section>`;
  const html=x=>'<pre>'+e(JSON.stringify(x,null,2))+'</pre>';
  const download=(name,value)=>{
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([value]));a.download=name;a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),4000);
  };
  let tab='requests',selected='',bom='',sets=10,refs=new Map(),preview,found,dataset,generation=0,buffer='';
  function reset(seed,data){
    preview=null;found=null;generation++;
    if(dataset!==seed||!get()||get().actor!==data.actor){
      dataset=seed;tab='requests';selected='';bom='';sets=10;buffer='';refs.clear();
    }
  }
  function status(r){return '<span class="ecPhase '+r.status+'">'+phases[r.status]+'</span>'}
  function approvals(){
    const ids=Object.keys(control().requests).reverse(),pend=ids.filter(k=>control().requests[k].status==='submitted');
    if(!ids.length)return card('最初の改訂を作成','<p>Excel・JSONの一括登録、または登録済みの経路・工程への適用期間の設定から始めます。</p>'+button('tab','一括登録を開く','bulk','primary')+' '+button('tab','適用期間を設定','dates'));
    if(!ids.includes(selected))selected=pend[0]||ids[0];
    const req=control().requests[selected],pack=req.package,windows=pack.windows||[];
    const history=getLog().filter(r=>r.command.id===selected&&['master_draft','master_submit','master_review'].includes(r.command.type));
    const self=shared()&&history.some(r=>r.actor===get().actor),decide=role()==='publisher';
    let actions='';
    if(req.status==='draft')actions=button('submit','承認を申請',selected,'primary',!canPlan());
    if(req.status==='submitted'){
      actions=decide?`<div class="swLine">${input('ecDecision','判定理由','','text','maxlength="48" placeholder="検査結果や差し戻しの理由"')}
        ${button('approve','承認して反映',selected,'primary',self)} ${button('return','差し戻す',selected)}</div>
        <p>${self?'作成者・申請者以外の管理担当者に承認を依頼してください。':shared()?'承認すると共有マスタに反映されます。':'端末版では一人で承認まで試せます。共有版では別の管理担当者が承認します。'}</p>`:
        '<p>管理・確定担当者による判定を待っています。</p>';
    }
    if(req.decision)actions='<p>判定理由　'+e(req.decision)+'</p>';
    const list=ids.map(k=>{
      const r=control().requests[k];
      return `<button type="button" data-op="ec-request" data-id="${e(k)}" aria-pressed="${selected===k}"><span>${e(k)}　${status(r)}</span>${e(r.reason)}</button>`;
    }).join('');
    const audit=history.map(({actor,recorded_at,command:c})=>e(({master_draft:'作成',master_submit:'申請',master_review:'判定'})[c.type]+'　'+actor+'　'+new Date(recorded_at).toLocaleString('ja-JP'))).join('<br>');
    let check='';
    if(req.status==='submitted'){
      try{const result=simulate({type:'master_review',id:selected,approve:true,reason:'試算'});check=impact(result,pack)}
      catch(err){check='<p class="swAlert">現在は承認できません。'+e(err.message)+'</p>'}
    }
    return `<div class="ecSplit">${card('承認待ち '+pend.length+' 件','<div class="ecList">'+list+'</div>')}
      ${card(e(selected)+'　'+status(req),`<h3>${e(req.reason)}</h3>
      ${summary(req.changes)}${windows.length?windowTable(windows):''}${check}
      ${actions}<div class="swLine">${button('copy','複製して修正',selected,'',!canPlan())}
      ${button('export','設定JSONを保存',selected)}${button('tab','適用日を調べる','dates')}</div>
      <details><summary>承認記録と設定内容</summary><p>${audit||'サンプルの初期データ'}</p>${html(pack)}</details>`)}
      </div>`;
  }
  function summary(delta){
    const n=Object.keys(delta.replaced).length;
    return `<div class="ecSummary"><span>追加 <b>${delta.added.length}</b></span><span>更新 <b>${n}</b></span><span>同一 <b>${delta.skipped.length}</b></span></div>
      <details><summary>対象と変更前の値</summary><p>${delta.added.map(e).join('、')}</p>
      ${delta.skipped.length?'<p>同一　'+delta.skipped.map(e).join('、')+'</p>':''}${n?html(delta.replaced):''}</details>`;
  }
  function impact(after,p){
    const old=get(),next=after.state,ids=old.schedule.filter(a=>{
      const b=after.schedule.find(x=>x.id===a.id);
      return !b||['a','b','lane','worker','tool','setup','team'].some(k=>JSON.stringify(a[k])!==JSON.stringify(b[k]));
    }).map(a=>a.id);
    const orders=Object.values(s().catalog.orders).filter(o=>p.windows?.some(w=>w.kind==='route'&&o.route===w.code)||
      s().work.some(w=>w.order===o.id&&ids.includes(w.id))).map(o=>o.id);
    const changes=(p.builds||[]).map(b=>{
      const list=next.catalog.routes[b.code],cur=list[b.revision-1],prev=list[b.revision-2];
      const amounts=d=>d?masterTotals(next,d,1,()=>0):new Map();
      const a=amounts(prev),z=amounts(cur);
      const diff=[...new Set([...a.keys(),...z.keys()])].filter(k=>a.get(k)?.need!==z.get(k)?.need);
      return '<p><b>'+code(b.code,b.revision)+'</b>　'+(diff.map(k=>e((z.get(k)||a.get(k)).name)+' '+(a.get(k)?.need||0)+' → '+(z.get(k)?.need||0)).join('、')||'購入量の変更なし')+'</p>';
    }).join('');
    const edits=[];
    for(const [field,label,key] of [['workers','作業者',w=>w.id],['processes','資源',r=>r.code+' / '+(r.revision?'第'+r.revision+'版':'共通')]]){
      for(const row of p[field]||[]){
        const before=old.state.rules?.[field]?.find(x=>key(x)===key(row));
        const updated=next.rules[field].find(x=>key(x)===key(row));
        if(JSON.stringify(before)!==JSON.stringify(updated))edits.push('<tr><td>'+label+' '+e(key(row))+'</td><td>'+(before?html(before):'新規')+'</td><td>'+html(updated)+'</td></tr>');
      }
    }
    return `<div class="ecImpact"><strong>承認後の見込み</strong>${changes}
      <p>関連する既発行指示　${orders.map(e).join('、')||'なし'}　／　日程・担当の変更　${ids.map(e).join('、')||'なし'}</p>
      <p>既発行の経路版と材料予約を保持します。勤務・資格や追従設定の変更は再計算の対象です。</p>
      ${edits.length?'<details><summary>人員・資源の変更前と変更後</summary>'+tbl(['対象','変更前','変更後'],edits.join(''))+'</details>':''}</div>`;
  }
  function windowTable(rows,active=false){
    return tbl(['製品 / 拠点','適用先','適用期間（両端を含む）','適用番号・状態'],rows.map(w=>`<tr>
      <td>${e(w.product)} / ${e(w.site)}</td><td>${w.kind==='route'?'経路':'工程'}　${code(w.code,w.revision)}</td>
      <td>${e(w.from)} 〜 ${e(w.to)}</td><td>${e(w.id)} ${w.retired?'廃止　'+e(w.retired):active&&role()==='publisher'?button('retire','廃止',w.id):''}</td></tr>`).join(''));
  }
  function dates(){
    const rows=MasterDates.windows(s()).sort((a,b)=>a.from.localeCompare(b.from));
    const products=Object.values(s().catalog.items).map(t=>[t.code,t.code+'　'+t.name]);
    const first=rows.find(r=>r.kind==='route'&&!r.retired)||rows[0];
    const targets=[...Object.values(s().catalog.routes).flat().map(({route:r})=>['route/'+r.code+'/'+r.revision,'経路 '+r.code+' 第'+r.revision+'版']),
      ...Object.entries(s().masters).flatMap(([k,a])=>a.map((_,i)=>['process/'+k+'/'+(i+1),'工程 '+k+' 第'+(i+1)+'版']))];
    return card('生産日に使える経路を探す',`<div class="swLine">${select('ecProduct','製品',products,first?.product)}${input('ecSite','製造拠点',first?.site||'')}
      ${input('ecDate','生産日','','date')}${button('find','適用版を表示','','primary',!products.length)}</div>
      <div id="ecFound" aria-live="polite"></div><p>生産日は指示ごとに指定します。計画上の時刻を動かしても版は変わりません。</p>`)
      +card('承認済みの期間と廃止履歴',rows.length?windowTable(rows,true):'承認済みの適用期間はありません。')
      +(canPlan()&&products.length&&targets.length?card('登録済みの版に適用期間を追加',`<p>初回の承認後は、同じコードの全版で適用条件が必要です。既存製品の期間もまとめて設定してください。</p>
      <div class="swFields">${select('ecTarget','対象の版',targets)}${input('ecWindow','適用番号')}${select('ecToProduct','製品',products,first?.product)}${input('ecToSite','製造拠点',first?.site)}
      ${input('ecFrom','開始日','','date')}${input('ecTo','終了日','','date')}</div>
      ${button('window','一括登録で内容を確認') }`):'');
  }
  function find(){
    const context={product:text('ecProduct'),site:text('ecSite'),date:text('ecDate')};
    if(!context.date||!context.site)throw Error('製造拠点と生産日を指定してください。');
    const w=MasterDates.find(s(),context);
    found=w?{context,w}:null;
    $('ecFound').innerHTML=w?`<div class="ecImpact swLine"><b>${code(w.code,w.revision)}</b>${e(s().catalog.routes[w.code][w.revision-1].route.name)} ${button('order','製造指示に転記','','primary',!canPlan())}${button('route','経路を確認',w.code+'/'+w.revision)}</div>`:
      '<p class="swAlert">適用できる経路がありません。未承認・期間の空白・工程版と経路版の組み合わせを確認してください。</p>';
  }

  function tree(){
    const all=Object.values(control().builds).flat();
    if(!all.length)return card('製造BOMを登録してください','<p>製品・工程版・子BOMのつながりを一括登録できます。</p>'+button('tab','一括登録へ','bulk'));
    const key=b=>b.code+'/'+b.revision;
    const first=MasterDates.windows(s()).find(w=>w.kind==='route'&&!w.retired&&control().builds[w.code]);
    const selected=all.find(b=>key(b)===bom)||all.find(b=>key(b)===first?.code+'/'+first?.revision)||all[0];
    bom=key(selected);
    const def=s().catalog.routes[selected.code][selected.revision-1];
    const totals=masterTotals(s(),def,sets,capacity);
    const prev=s().catalog.routes[selected.code][selected.revision-2];
    const base=prev?masterTotals(s(),prev,sets,capacity):null;
    const keys=[...new Set([...totals.keys(),...(base?.keys()||[])])];
    const shortage=keys.filter(k=>totals.get(k)?.need>totals.get(k)?.free).length;
    function node(b){
      const d=control().designs[b.product][b.design-1],spec=s().masters[b.process][b.process_revision-1];
      const lines=d.parts.map((p,i)=>{
        const link=b.children.find(c=>c.input===i+1),m=spec.inputs[i];
        if(link)return node(control().builds[link.code][link.revision-1]);
        const sub=p.alternatives.findIndex(a=>s().catalog.items[a.item].name===m.item);
        const note=sub<0?'':('　代替順位 '+(sub+1)+'（'+p.item+' → '+p.alternatives[sub].item+'、換算 '+p.alternatives[sub].numerator+'/'+p.alternatives[sub].denominator+'）');
        return `<li><div class="ecLeaf"><span>${e(m.item)} <small>正味 ${p.qty}　歩留まり ${p.yield_bps/100}%${e(note)}</small></span><b>${m.qty*sets} ${e(m.unit)}</b></div></li>`;
      }).join('');
      return `<li><details open><summary>${e(s().catalog.items[b.product].name)}　${d.qty*sets} ${e(s().catalog.items[b.product].unit)}
        <small>製造 ${code(b.code,b.revision)}　設計 ${code(b.product,b.design)}　工程 ${code(b.process,b.process_revision)}</small></summary><ul>${lines}</ul></details></li>`;
    }
    const table=tbl(['部品',...(base?['前版比']:[]),'必要数','受入在庫','不足数'],keys.map(k=>{
      const v=totals.get(k),t=v||base.get(k),need=v?.need||0,prevNeed=base?.get(k)?.need||0,diff=need-prevNeed;
      return `<tr><td>${e(t.name)} <small>${e(k)} / ${e(t.unit)}</small></td>${base?'<td>'+(diff>0?'+':'')+diff+'</td>':''}<td>${need}</td><td>${t.free}</td>
        <td class="${need>t.free?'ecShort':''}">${Math.max(0,need-t.free)}</td></tr>`;
    }).join(''));
    return `<div class="swLine ecPicker">${select('ecBom','製造BOMと版',all.map(b=>[key(b),b.name+'　'+b.code+' 第'+b.revision+'版']),bom)}
      ${input('ecSets','セット数',sets,'number','min="1" max="160"')}${button('total','必要数を再計算','','primary')}${button('route','投入工程と経路',bom)}</div>
      <div class="ecPair">${card('製品構成　'+sets+'セット','<ul class="ecTree">'+node(selected)+'</ul>')}
      ${card('購入部品　不足 '+shortage+' 品目',table+`<p>受入済みの良品から予約を除き、同一部品の在庫を一度だけ差し引きます。入荷予定・仕掛・必要時刻は材料所要量で確認してください。</p>
        <div class="swLine">${button('tab','生産日から版を選ぶ','dates')}${btn('tab','材料所要量へ','mrp')}</div>`)}</div>`;
  }
  function bulk(){
    if(!canPlan())return card('マスタの一括登録','計画担当または管理・確定担当が登録できます。');
    return card('1　マスタを読み込む',`<p>品目・設備・工程・経路・作業者・版別資源・設計BOM・製造BOM・適用期間を一緒に検査できます。材料受入と製造指示は別に登録します。</p>
      <div class="swLine">${button('template','Excelひな形を保存')}${button('example','初期設定例を読み込む')}
      <label>ExcelまたはJSON<input type="file" id="ecFile" accept=".xlsx,.json"></label></div>
      <details id="ecSource" ${buffer?'open':''}><summary>設定JSONを表示・編集</summary>
      <textarea id="ecJson" aria-label="設定JSON" spellcheck="false" placeholder="設定JSONを貼り付けるか、ひな形を選んでください">${e(buffer)}</textarea></details>
      <p id="ecOrigin">${refs.size?refs.size+' 行を読み込みました。':''}</p>`)
      +card('2　改訂の内容を確認',`<div class="swLine">${input('ecId','改訂番号','','text','placeholder="例 R003" maxlength="32"')}
        ${input('ecReason','変更理由','','text','placeholder="変更内容と目的" maxlength="48"')}
        ${button('check','変更内容を検査','','primary')}</div><p>検査だけでは保存されません。承認まで稼働中のマスタを保持します。</p>
        <div id="ecPreview" aria-live="polite"></div>`);
  }
  function command(){
    let p;
    try{p=JSON.parse(text('ecJson'))}catch(err){throw Error('設定JSONを確認してください。'+err.message)}
    return {type:'master_draft',id:text('ecId'),reason:text('ecReason'),package:p};
  }
  function check(){
    preview=null;$('ecPreview').innerHTML='';
    const cmd=command();
    try{
      const staged=simulate(cmd),delta=staged.state.control.requests[cmd.id].changes;
      const result=simulate([cmd,{type:'master_submit',id:cmd.id},{type:'master_review',id:cmd.id,approve:true,reason:'試算'}]);
      $('ecPreview').innerHTML=summary(delta)+impact(result,cmd.package)+
        (refs.size?'<details><summary>元のシートと行番号</summary>'+[...refs.entries()].map(([k,v])=>e(v+'　'+k)).join('<br>')+'</details>':'')+
        button('draft','下書きを保存','','primary');
      preview={cmd,revision:get().revision};
    }catch(err){
      const match=[...refs].filter(([key])=>err.message.includes(key.split(' 投入')[0])).map(([,v])=>v);
      throw Error(match.join('、')+(match.length?'　':'')+err.message);
    }
  }
  function fill(pack,source=''){
    preview=null;buffer=JSON.stringify(pack,null,2);refs.clear();tab='bulk';render();
    $('ecSource').open=false;$('ecOrigin').textContent=source;
  }
  function inputChanged(el){
    if(!el.id.startsWith('ec'))return;
    if(el.id==='ecJson'){buffer=el.value;refs.clear();$('ecOrigin').textContent='JSONを編集中';}
    if($('ecPreview')){preview=null;$('ecPreview').innerHTML=''}
    if($('ecFound')){found=null;$('ecFound').innerHTML=''}
  }
  function recalc(){
    const n=num($('ecSets'));
    if(n<1||n>160)throw Error('セット数は1～160の整数です。');
    sets=n;bom=text('ecBom');render();
  }
  async function change(el){
    if(el.id==='ecBom')return recalc();
    if(el.id!=='ecFile')return;
    const file=el.files[0],seq=++generation;
    if(!file)return;
    el.value='';buffer='';$('ecJson').value='';refs.clear();$('ecOrigin').textContent='';preview=null;$('ecPreview').innerHTML='';
    if(file.size>3*1024*1024||!/\.(json|xlsx)$/i.test(file.name))throw Error('3 MiB以内の .xlsx または .json を選んでください。');
    const result=/\.json$/i.test(file.name)?{pack:JSON.parse(await file.text()),refs:new Map()}:
      MasterBulk.convert(await ExcelImport.workbook(new Uint8Array(await file.arrayBuffer())));
    if(seq!==generation||!el.isConnected)return;
    refs=result.refs;buffer=JSON.stringify(result.pack,null,2);
    $('ecJson').value=buffer;$('ecOrigin').textContent=file.name+'　'+(refs.size?refs.size+' 行':'JSON')+' を読み込みました。改訂番号と変更理由を入力してください。';
  }
  function action(op,id){
    switch(op){
      case 'tab':tab=id;preview=null;found=null;return render();
      case 'request':selected=id;return render();
      case 'submit':return save({type:'master_submit',id},'承認を申請しました。稼働中のマスタは変わりません。');
      case 'approve':case 'return':{
        const approve=op==='approve',reason=text('ecDecision');
        if(!reason)throw Error('判定理由を入力してください。');
        if(!confirm(id+(approve?' を承認し、全変更を一括で反映しますか？':' を差し戻しますか？')))return;
        return save({type:'master_review',id,approve,reason},approve?'承認しました。製品・適用日から版を確認できます。':'差し戻しました。複製して修正できます。');
      }
      case 'copy':return fill(control().requests[id].package,id+' の複製です。設定JSONを編集し、新しい改訂番号で検査してください。');
      case 'export':return download(id+'.json',JSON.stringify(control().requests[id].package,null,2));
      case 'find':return find();
      case 'retire':{
        const reason=prompt(id+' を廃止すると新しい指示には使えません。廃止理由を入力してください。');
        if(!reason?.trim())return;
        return save({type:'master_retire',id,reason:reason.trim()},'適用期間を廃止しました。発行済み指示は保持します。');
      }
      case 'window':{
        const [kind,code,rev]=text('ecTarget').split('/');
        return fill({windows:[{id:text('ecWindow'),kind,code,revision:+rev,product:text('ecToProduct'),site:text('ecToSite'),from:text('ecFrom'),to:text('ecTo')}]},'適用期間を1件入力しました。');
      }
      case 'order':{
        const {context,w}=found;
        if(MasterDates.find(s(),context)?.id!==w.id)throw Error('版を検索し直してください。');
        choose(w.code,w.revision);openPage('orders');return MasterDates.fill('cat',context);
      }
      case 'route':{const [c,v]=id.split('/');choose(c,+v);return openPage('routes')}
      case 'total':return recalc();
      case 'example':return fill(MasterBulk.example,'初期設定例を読み込みました。空のデータで試せます。');
      case 'template':return download('master-start.xlsx',Uint8Array.from(atob(MasterBulk.template),c=>c.charCodeAt(0)));
      case 'check':return check();
      case 'draft':{
        const cmd=command();
        if(!preview||get().revision!==preview.revision||JSON.stringify(cmd)!==JSON.stringify(preview.cmd))throw Error('入力または元データが変わりました。再検査してください。');
        return save(cmd,'下書きを保存しました。内容を確認して承認を申請してください。',()=>{selected=cmd.id;tab='requests';buffer='';refs.clear()});
      }
    }
  }
  function view(){
    return `<div class="ecPage"><div class="swHeading"><div><h1>マスタ改訂</h1><p>旧製品の指示を保ちながら、新しい工程と部品構成を確認します。</p></div>
      ${btn('tab','経路・BOMを開く','routes')}</div>
      <div class="swLine ecTabs">${Object.entries(tabs).map(([key,label])=>button('tab',label,key,tab===key?'primary':'')).join('')}</div>
      ${({requests:approvals,dates,tree,bulk})[tab]()}</div>`;
  }
  function routeChange(el){
    const k=el.id.slice(0,-4),[c,v]=el.value.split('|');
    if($(k+'Context'))$(k+'Context').innerHTML=MasterDates.form(k,s(),s().catalog.routes[c]?.[v-1]?.route);
  }
  return {view,action,reset,change,inputChanged,routeChange};
}
