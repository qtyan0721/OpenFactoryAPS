'use strict';
// A half-open interval on one original reel is accounted for exactly once.
// A cut of a bundle removes the same width from each constituent, not the sum.
const MaterialTrace=(()=>{
  const has=(s,root,at)=>s.root===root&&s.from<=at&&at<s.to;
  // Rust uses integer half-up rounding on one persistent grid per strand.
  // BigInt is necessary near the 10^9 mm limit, even for short cuts.
  function edge(s,n){
    const g=s.grid;
    if(!g)return s.reverse?s.to-n:s.from+n;
    const q=x=>Number((BigInt(x)*BigInt(g.stock)+BigInt(Math.floor(g.length/2)))/BigInt(g.length));
    return s.from+q(g.start+(s.reverse?g.size-n:n))-q(g.start);
  }
  function spanOf(s,offset,count){
    const a=edge(s,offset),b=edge(s,offset+count);
    return {root:s.root,from:Math.min(a,b),to:Math.max(a,b),reverse:!!s.reverse,local:count};
  }
  function position(s,at){
    if(!s.grid)return s.reverse?s.to-1-at:at-s.from;
    let lo=0,hi=s.grid.size;
    while(lo<hi){
      const mid=Math.floor((lo+hi)/2);
      const b=edge(s,mid+1);
      if(s.reverse?b>at:b<=at)lo=mid+1;
      else hi=mid;
    }
    return lo;
  }
  function stock(state){
    return Object.keys(state.tracking.lengths).map(k=>state.lots[k]).filter(l=>
      state.cutting?.outputs[l.id]?.kind!=='order'&&!state.tracking.kept[l.id]&&l.counts?.good===l.material.qty&&l.reserved===l.consumed&&l.consumed<l.material.qty);
  }
  // One requested length from one continuous piece. Preserve whole rolls
  // on ties, without treating two separated remnants as a single input.
  function rank(state,item,n,kerf,cores){
    const t=state.tracking;
    if(!Number.isSafeInteger(n)||!Number.isSafeInteger(kerf)||n<1||kerf<0)return [];
    return stock(state).flatMap(l=>{
      const left=l.material.qty-l.consumed,ss=t.lengths[l.id];
      if(l.material.item!==item||ss.length!==cores||left<n)return [];
      const exact=left===n,loss=exact?0:kerf,rest=left-n-loss;
      if(!exact&&rest<=0)return [];
      const points=exact?[0,n]:kerf?[0,n,n+kerf,left]:[0,n,left];
      if(ss.some(s=>points.slice(1).some((x,i)=>edge(s,l.consumed+x)===edge(s,l.consumed+points[i]))))return [];
      return [{id:l.id,left,rest,loss,exact,whole:l.producer===null&&l.consumed===0}];
    }).sort((a,b)=>a.left-b.left||Number(a.whole)-Number(b.whole)||a.id.localeCompare(b.id));
  }
  // Follow 1:1 operations and parent assemblies to the current lot.
  function follow(state,job){
    let id=job.outputs[0];
    const path=[],ports=[];
    for(const w of state.work){
      if(w.start===null||state.lots[id].material.qty!==1)continue;
      const i=w.inputs.indexOf(id);if(i<0)continue;
      const kind=w.spec.kind;
      let next=w.outputs[0];
      if(kind==='dismantle'){
        if(!ports.length)return {returned:true,path};
        next=w.outputs[ports.pop()];
      }else if(kind==='assemble')ports.push(i);
      else if(!['process','inspect'].includes(kind))break;
      path.push({w,input:id,offset:null,output:next});id=next;
    }
    return {id,path};
  }
  function segments(state,root){
    const t=state.tracking,rows=[],work=new Map(state.work.map(w=>[w.id,w]));

    for(const [id,ss] of Object.entries(t.lengths)){
      const l=state.lots[id];
      for(const s of ss)if(s.root===root&&l.consumed<l.material.qty){
        const type=t.kept[id]?'retained':!l.counts?'active':l.counts.hold?'hold':l.counts.scrap?'scrap':id===root?'stock':'piece';
        rows.push({...spanOf(s,l.consumed,l.material.qty-l.consumed),id,work:l.producer,type,free:l.counts&&!t.kept[id]?Math.max(0,l.counts.good-l.reserved):0});
      }
    }
    for(const [id,draws] of Object.entries(t.draws)){
      const w=work.get(id);
      if(w.spec.kind!=='assemble')continue;
      const last=follow(state,w);if(last.returned)continue;
      const l=state.lots[last.id];
      for(const d of draws)for(const s of d.strands)if(s.root===root){
        const type=!l.counts?'active':Object.values(l.counts).filter(n=>n>0).length>1?'mixed':l.counts.hold?'hold':l.counts?.scrap?'scrap':'built';
        rows.push({...s,local:d.to-d.from,id:l.id,work:id,type,free:0});
      }
    }
    for(const [id,ds] of Object.entries(t.losses))for(const d of ds)for(const s of d.strands){
      if(s.root===root)rows.push({...s,local:d.to-d.from,id:d.lot,work:id,type:'loss',free:0});
    }
    return rows.sort((a,b)=>a.from-b.from);
  }
  function history(state,root,at){
    const t=state.tracking;
    return state.work.flatMap(w=>{
      const draws=t.draws[w.id]||[];
      const src=draws.find(d=>d.strands.some(s=>has(s,root,at)));
      const out=w.outputs.find(k=>t.lengths[k]?.some(s=>has(s,root,at)));
      const loss=t.losses[w.id]?.find(d=>d.strands.some(s=>has(s,root,at)));
      if(!src&&!out)return [];
      const s=src?.strands.find(s=>has(s,root,at));
      return [{w,input:src?.lot||w.inputs[0],offset:s?src.from+position(s,at):null,output:loss?null:out||w.outputs[0],loss},...(w.spec.kind==='assemble'?follow(state,w).path:[])];
    });
  }
  return {segments,history,spanOf,position,stock,rank};
})();
if(typeof module!=='undefined')module.exports=MaterialTrace;

function createTrackingUI({$,e,btn,input,select,tbl,empty,time,span,fmt,timeInput,parseTime,num,text,workLink,jumpLot,tag,
  get,save,canPlan,render,openPage,byId,rowFor,capacity,openWork,simulate}){
  const state=()=>get().state,t=()=>state().tracking,lot=id=>state().lots[id];
  const rule=(code,rev)=>t().rules[code+'/'+rev];
  const button=(op,label,id='',cls='',disabled=false)=>btn('tr-'+op,label,id,cls,disabled);
  const substitutes=w=>w.inputs.flatMap((k,i)=>lot(k).material.item===w.spec.inputs[i].item?[]:
    ['位置 '+(i+1)+'　'+e(w.spec.inputs[i].item)+' → '+e(lot(k).material.item)+'（'+k+'）']);
  const labels={retained:'取付維持',mixed:'判定混在・位置未確定',built:'組付済',stock:'元巻残',piece:'残材',loss:'切断ロス',active:'作業中',hold:'保留',scrap:'不良'};
  const actions={build:'初回組立',disassemble:'分解',rebuild:'再組立'};
  const serial=id=>Object.keys(t().units).find(sn=>t().units[sn].some(ev=>ev.work===id));
  const roots=()=>Object.keys(t().lengths).filter(k=>lot(k).producer===null).sort();
  const range=s=>fmt(s.from)+' – '+fmt(s.to)+(s.reverse?'　← 逆向き':'');
  const pill=(type,label)=>`<span class="mtPill ${type}">${e(label??labels[type])}</span>`;
  const openUnit=sn=>button('unit',sn,sn,'swLink');
  const link=s=>button('position',s.root+'　'+range(s)+' mm',s.root+':'+s.from,'swLink');
  const links=ss=>(ss||[]).map(link).join('<br>');
  const service=createServiceUI({$,e,button,tbl,empty,fmt,input,links,openUnit,workLink,jumpLot,time,get,canPlan});
  const wireUI=createWireUI({$,e,button,input,select,tbl,empty,time,span,fmt,timeInput,parseTime,num,text,
    get,save,render,canPlan,openWork,simulate,jumpLot,links});
  const hint='画面右上の「線材・組立サンプル」で、2芯の切断と端子交換を試せます。';
  let reel='',point=null,current='',form='',policyKey='',preview=null,activeSeed='';
  function reset(){
    form='';preview=null;wireUI.reset();
  }
  function sync(){
    if(activeSeed!==get().seed){activeSeed=get().seed;reel='';point=null;current='';policyKey='';reset();}
  }
  function focusWire(s){
    sync();reset();reel=s.root;point=s.from;
  }
  function focusUnit(sn){
    sync();reset();current=sn;
  }
  function lotLinks(id){
    const l=lot(id),sn=t().carriers[id]||serial(l.producer);
    const material=t().lengths[id],parts=t().parts[l.producer];
    const lineages=material?links(material):'';
    const origin=t().recovered[id]||(t().external[id]?'EXT:'+t().external[id]:'');
    if(t().kept[id])return '<div class="swHint">取付維持　'+openUnit(t().kept[id])+'　再組立専用　'+e(origin)+' '+lineages+'</div>';
    const cut=outputLabel(state(),id);
    return !lineages&&!sn&&!origin&&!cut?'':`<div class="swHint">${e(cut)}　${lineages?'元巻座標　'+lineages:''}
     ${origin?'　識別番号　'+e(origin)+'　'+button('partLookup','影響先',origin,'swLink'):''}${sn?'　個体履歴　'+openUnit(sn):''}${parts?'　構成部品 '+parts.length+' 点':''}</div>`;
  }
  function workLinks(w){
    const sn=serial(w.id),ds=t().draws[w.id]||[],loss=t().losses[w.id]||[];
    const wire=wireUI.plan(w,state());
    if(wire)return wire;
    if(w.spec.kind==='dismantle')return '<div class="swHint">個体　'+openUnit(sn)+service.summary(w,state())+'</div>';
    if(!sn&&!ds.length&&!w.spec.kerf&&!w.spec.wire)return '';
    const item=sn?t().units[sn].find(v=>v.work===w.id):null;
    return `<div class="swHint">${sn?'個体　'+openUnit(sn)+'　'+actions[item.action]+'　'+e(item.reason):''}
      ${w.spec.wire==='reverse'?'逆巻き　出力は逆の方向から使用します。':w.spec.wire==='scale'?'長さ補正　投入 '+w.spec.inputs.map(p=>fmt(p.qty)).join(' ／ ')+' mm → 出力 '+fmt(w.spec.outputs[0].qty)+' mm':''}
      ${w.spec.kerf?' 刃幅 '+fmt(w.spec.kerf)+' mm × '+(w.outputs.length-1)+' 回':''}
      ${ds.map(d=>'<div>投入　'+links(d.strands)+'</div>').join('')}
      ${loss.map(d=>'<div>切断ロス　'+links(d.strands)+'</div>').join('')}</div>`;
  }
  function startFields(w){
    const r=rule(w.spec.code,w.revision);
    const first=r&&w.spec.kind==='assemble'&&!serial(w.id);
    const alt=w.inputs.some((k,i)=>lot(k).material.item!==w.spec.inputs[i].item);
    const rows=w.inputs.flatMap((k,i)=>{
      const ss=t().lengths[k];
      if(!ss)return [];
      const from=lot(k).consumed,q=w.spec.inputs[i].qty;
      return [`<tr><td>${jumpLot(k)}</td><td>${fmt(from)} – ${fmt(from+q)}</td><td>${ss.map(s=>s.root+'　'+range(MaterialTrace.spanOf(s,from,q))).join('<br>')}</td></tr>`];
    });
    const identities=w.inputs.flatMap((k,i)=>{
      const ext=t().external[k],a=AssemblyInfo.alternatives(state(),w.spec.code,w.revision,i,lot(k));
      if(!ext&&!a&&!t().kept[k])return [];
      return ['位置 '+(i+1)+'　'+(t().kept[k]?'取付維持　':'')+e(lot(k).material.item)+'　'+e(ext||'')+'　'+(t().kept[k]?'':service.windowOf(a))];
    });
    const changes=alt?'<div class="swHint">代替　'+substitutes(w).join(' ／ ')+'</div>':'';
    return changes+(identities.length?'<div class="swHint">'+identities.join('<br>')+'</div>':'')+(rows.length?'<h3>今回の使用区間（mm）</h3>'+tbl(['線材','ロット内','元巻の位置'],rows.join('')):'')+
      (first?`<div class="swFields">${input('trSerial','完成品の個体番号','','text','maxlength="32" placeholder="SN-1001"')}
       ${alt?input('trReason','代替使用の理由','','text','maxlength="48"'):''}</div>`:'');
  }
  function start(cmd,w){
    const offsets=Object.fromEntries(w.inputs.filter(id=>t().lengths[id]).map(id=>[id,lot(id).consumed]));
    if(Object.keys(offsets).length)cmd.offsets=offsets;
    if($('trSerial'))cmd.serial=text('trSerial');
    if($('trReason'))cmd.reason=text('trReason');
  }
  function eligible(code,rev,i,item){
    return rule(code,rev)?.substitutes.some(s=>s.port===i+1&&s.item===item&&s.valid_until>state().clock);
  }
  function registerCoil(){
    const available=Object.values(state().lots).filter(l=>l.material.unit==='mm'&&!l.producer&&!l.consumed&&!t().lengths[l.id]);
    if(!canPlan())return '';
    if(!available.length)return empty('未登録の線材がありません。「作業・実績」で単位 mm の材料を受け入れてください。')+btn('tab','作業・実績へ','work');
    return `<section class="card swPad"><h2>元巻の登録</h2>
      <p>受け入れた線材の先頭座標を指定します。着手時に先頭から順に引き出します。登録後は起点を変更できません。</p>
      <div class="swFields">${select('trCoil','未消費の受入線材',available.map(l=>[l.id,l.id+'　'+l.material.item+'　'+fmt(l.material.qty)+' mm']))}
      ${input('trOrigin','先頭の座標（mm）',0,'number','min="0" max="1000000000"')}</div>
      ${button('register','この元巻を登録','','primary')}</section>`;
  }
  function wires(){
    sync();
    if(wireUI.active())return wireUI.view();
    const ids=roots();
    if(!ids.includes(reel)){reel=ids[0]||'';point=null;}
    const head=`<div class="swHeading"><div><h1>線材管理</h1><p>元巻の位置から切断後の行き先を確認します。座標は開始位置を含み、終了位置を含みません。</p></div>
      <div class="swLine">${btn('tab','個体組立','units')}${btn('tab','複数注文の取り合わせ','cutting')}${wireUI.toolbar()}${canPlan()&&ids.length?button('coil',form==='coil'?'元巻に戻る':'＋ 元巻登録','','primary'):''}</div></div>`;
    if(!ids.length||form==='coil')return head+registerCoil()+empty(hint);
    const ss=MaterialTrace.segments(state(),reel),whole=t().lengths[reel][0],m=lot(reel).material;
    const size=s=>s.to-s.from;
    const sum=k=>ss.filter(s=>s.type===k).reduce((n,s)=>n+size(s),0);
    const hits=ss.find(s=>s.from<=point&&point<s.to);
    const hit=point==null||!hits?ss[0]:hits;
    if(point==null||!hits)point=hit.from;
    const timeline=MaterialTrace.history(state(),reel,point);
    const metrics=[['受入長',m.qty],['元巻残長',sum('stock')],['加工残材（元巻換算）',sum('piece')],['切断ロス（元巻換算）',sum('loss')]];
    const used=ss.map(s=>size(s)/m.qty<.025?
      `<span class="mtBar ${s.type}" title="${labels[s.type]}　${range(s)} mm" style="width:${100*size(s)/m.qty}%"></span>`:
      `<button class="mtBar ${s.type} ${hit===s?'picked':''}" data-op="tr-spot" data-id="${s.from}" style="width:${100*size(s)/m.qty}%" aria-label="${labels[s.type]} ${range(s)} mm" title="${labels[s.type]}　${range(s)} mm">${size(s)/m.qty>.12?labels[s.type]+'　'+fmt(size(s)):''}</button>`).join('');
    return head+`<div class="mtMain"><aside class="card swList"><h2>元巻　${ids.length} 本</h2>
      ${ids.map(k=>`<button class="${k===reel?'sel':''}" data-op="tr-root" data-id="${k}"><b>${k}</b>　${e(lot(k).material.item)}
        <small>巻残り　${fmt(lot(k).material.qty-lot(k).consumed)} mm</small></button>`).join('')}</aside>
      <div class="mtBody"><section class="card swPad"><div class="swBetween"><h2>${reel}　${e(m.item)}</h2>
        <div class="swLine">${input('trPoint','元巻座標（mm）',point,'number',`min="${whole.from}" max="${whole.to-1}"`)}${button('search','位置を検索','','primary')}</div></div>
        <p class="mtRange">入力範囲　${fmt(whole.from)} 〜 ${fmt(whole.to-1)} mm</p>
        <div class="mtMetrics">${metrics.map(([label,v])=>`<div><span>${label}</span><strong>${fmt(v)} <small>mm</small></strong>
          ${label==='元巻残長'?'<small>予約可能 '+fmt(Math.max(0,capacity(lot(reel))))+' mm</small>':''}</div>`).join('')}</div>
        <div class="mtAxis"><span>${fmt(whole.from)} mm</span><b style="left:${100*(point-whole.from)/m.qty}%"></b><span>${fmt(whole.to)} mm</span></div>
        <div class="mtStrip">${used}</div>
        ${ss.some(v=>v.type==='loss')?'<div class="mtCuts">'+ss.filter(v=>v.type==='loss').map(v=>button('spot','切断ロス '+fmt(size(v))+' mm　'+range(v),v.from)).join('')+'</div>':''}
        <div class="swBlock">${tbl(['区分','元巻座標（mm）','元巻換算','現物長','ロット・個体','予約可能',''],ss.map(s=>{
          const sn=serial(s.work),l=lot(s.id);
          const make=canPlan()&&['stock','piece'].includes(s.type)&&s.free>0&&l.reserved===l.consumed;
          return `<tr class="${s===hit?'sel':''}"><td>${pill(s.type)}</td><td>${range(s)}</td><td>${fmt(size(s))}</td><td>${fmt(s.local)}</td>
            <td>${s.type==='loss'?workLink(s.work):jumpLot(s.id)} ${sn?openUnit(sn):''}</td><td>${fmt(s.free)}</td><td>${button('spot','区間を確認',s.from,'swLink')} ${make?button('fab-new','この材を加工',s.id,'swLink'):''}</td></tr>`;
        }).join(''))}</div>
        <p>単位は mm。上の帯と元巻換算は受入時の長さです。現物長と予約可能は加工後の長さです。切断ロスは各芯線に表示し、束のロスを芯数倍しません。</p></section>
        <section class="card swPad swBlock" id="trPath"><div class="swBetween"><h2>${reel}　${fmt(point)} mm の履歴</h2>${pill(hit.type)}</div>
        ${timeline.length?tbl(['作業','工程','投入元','投入元内の位置','行き先','実績・見込'],timeline.map(({w,input,offset,output,loss})=>{
          const r=rowFor(w.id),sn=serial(w.id);
          return `<tr><td>${workLink(w.id)}</td><td>${e(w.spec.name)}</td><td>${jumpLot(input)}</td><td>${offset===null?'—':fmt(offset)+' mm'}</td>
           <td>${loss?pill('loss',fmt(loss.to-loss.from)+' mm の切断ロス'):jumpLot(output)} ${sn?openUnit(sn):''}</td><td>${span(r.a,r.b)}　${tag(r.status)}</td></tr>`;
        }).join('')):empty('この位置は元巻に残っています。')}</section></div></div>`;
  }
  function policyView(){
    const masters=Object.values(state().masters).flatMap(vs=>vs.map((m,i)=>({...m,revision:i+1,key:m.code+'/'+(i+1)})))
      .filter(m=>m.kind==='assemble'&&m.outputs[0].qty===1&&m.outputs[0].unit!=='mm'&&m.inputs.every(p=>p.unit==='mm'||p.qty===1));
    const available=masters.filter(m=>!t().rules[m.key]);
    const prior=Object.values(t().rules);
    const table=prior.length?`<section class="card swPad swBlock"><h2>設定済みの工程版</h2>${tbl(['工程','版','分解時間','代替を許可する位置と品目'],
      prior.map(v=>`<tr><td>${v.code}</td><td>${v.revision}</td><td>${v.minutes} 分</td><td>${v.substitutes.map(s=>s.port+'　'+e(s.item)+'　'+service.windowOf(s)).join(' ／ ')||'なし'}</td></tr>`).join(''))}</section>`:'';
    if(!canPlan())return table||empty('個体管理を設定した工程がありません。');
    if(!available.length)return table+empty('新しい設定には、投入欄ごとに部品1点または指定長の線材を使い、完成品1点を出力する組立工程の版が必要です。')+btn('tab','工程マスタへ','master');
    const spec=available.find(v=>v.key===policyKey)||available[0];policyKey=spec.key;
    return `<section class="card swPad"><h2>工程版ごとの個体管理</h2><p>次の着手から個体番号を必須とします。登録後に条件を変える場合は、工程マスタを改訂します。</p>
      <div class="swFields">${select('trRule','組立工程と版',available.map(m=>[m.key,m.code+' v'+m.revision+'　'+m.name]),policyKey)}
      ${input('trMinutes','分解の標準時間（分）',spec.minutes,'number','min="1" max="720"')}</div>
      <h3>代替を許可する部品</h3><p>登録済みのロットから同じ単位の品目を表示します。許可するものだけを選び、優先順（小さい順）と使用期間を指定します。終了時刻は含みません。終了が空欄なら計画期間末までです。</p>
      ${tbl(['取付位置','標準品','許可する代替品'],spec.inputs.map((p,i)=>{
        const names=[...new Set(Object.values(state().lots).filter(l=>l.material.unit===p.unit&&l.material.item!==p.item).map(l=>l.material.item))];
        return `<tr><td>${i+1}</td><td>${e(p.item)}　${fmt(p.qty)} ${p.unit}</td><td><div class="swLine">${names.map((n,k)=>`<div class="auAlt"><label><input class="trAlt" type="checkbox" data-port="${i+1}" value="${e(n)}"> ${e(n)}</label><div hidden class="auDates">
          ${input('auP'+i+'_'+k,'優先順',k+1,'number','min="1" max="999"')}${timeInput('auA'+i+'_'+k,'開始',0)}
          ${input('auB'+i+'_'+k,'終了','','text','placeholder="期間末"')}</div></div>`).join('')||'候補なし'}</div></td></tr>`;
      }).join(''))}
      ${button('saveRule','個体管理を有効にする','','primary swBlock')}</section>${table}`;
  }
  function orderForm(log){
    const last=log.at(-1),w=byId(last.work),prior=byId(log[0].work),rebuild=last.action==='disassemble';
    const title=rebuild?'再組立':form==='partial'?'部分分解':'全分解',spec=prior.spec;
    const fields=!rebuild?'':spec.inputs.map((p,i)=>{
      const own=w.outputs[i];
      if(t().kept[own])return `<div class="auFixed">位置 ${i+1}　取付維持<b>${e(lot(own).material.item)}</b>${e(t().recovered[own])}<input id="trInput${i}" type="hidden" value="${own}"></div>`;
      const options=Object.values(state().lots).filter(l=>l.counts&&l.material.unit===p.unit&&capacity(l)>=p.qty&&
        (l.material.item===p.item||eligible(spec.code,prior.revision,i,l.material.item))&&(p.unit!=='mm'||!!t().lengths[l.id]));
      service.sortLots(spec,prior.revision,i,options);
      return select('trInput'+i,(i+1)+'　'+p.item+'　'+fmt(p.qty)+p.unit,[['','良品のロットを選択'],...options.map(l=>[l.id,
        service.option(l,spec,prior.revision,i)+(own===l.id?' （取外し品）':'')])],own);
    }).join('');
    return `<section class="card swPad mtOrder" id="trOrder"><div class="swBetween"><h2>${current}　${title}指示</h2>${button('close','閉じる')}</div>
      <p>${rebuild?'回収した良品または許可された在庫を指定します。代替を使う場合は理由に記録してください。':'個体の出力ロットを予約します。取り外した部品は分解完了時に位置ごとに判定します。'}</p>
      <div class="swFields">${input('trId','作業ID','','text','maxlength="28" placeholder="'+(rebuild?'A2':'R1')+'"')}${timeInput('trDue','作業期限',Math.min(state().clock+240,44640))}
      ${input('trReason',title+'の理由','','text','maxlength="48" placeholder="端子の交換"')}</div>
      ${form==='partial'?service.removal(w):''}
      ${fields?'<div class="swFields">'+fields+'</div>':''}
      ${button('preview','割付を試算','','primary')}
      <div id="trPreview" aria-live="polite"></div></section>`;
  }
  function command(){
    const log=t().units[current],rebuild=log.at(-1).action==='disassemble';
    const inputs=rebuild?byId(log[0].work).inputs.map((_,i)=>text('trInput'+i)):[];
    if(inputs.includes(''))throw Error('各取付位置の使用ロットを指定してください。');
    const remove=form==='partial'?[...document.querySelectorAll('#trOrder .auRemove:checked')].map(b=>+b.value):undefined;
    if(remove&&!remove.length)throw Error('取り外す位置を選択してください。');
    if(remove?.length===byId(log[0].work).inputs.length)throw Error('全て取り外す場合は「全分解を指示」を使ってください。');
    return {type:'unit_order',order:{remove,serial:current,action:rebuild?'rebuild':'disassemble',id:text('trId'),due:parseTime('trDue'),inputs,reason:text('trReason')}};
  }
  function partsView(w){
    const parts=t().parts[w.id];
    if(!parts)return '';
    return tbl(['位置','標準品','実際の部品','投入ロット','部品ID・元巻座標'],parts.map((part,i)=>{
      const lines=t().draws[w.id]?.find(d=>d.lot===part.lot)?.strands;
      const actual=lot(part.lot);
      return `<tr><td>${i+1}</td><td>${e(w.spec.inputs[i].item)}</td><td>${e(actual.material.item)} ${part.substitute?pill('hold','代替品'):pill('built','標準品')} ${part.kept?'取付維持':part.use_no>1?'再使用 '+(part.use_no-1)+' 回':''}</td>
       <td>${jumpLot(part.lot)}</td><td>${lines?links(lines):part.identity.startsWith('SN:')?openUnit(part.identity.slice(3)):e(part.identity)}</td>
       </tr>`;
    }).join(''));
  }
  function removedView(w){
    return tbl(['位置','取り外した品目','回収ロット','元の部品ID・座標','良品','保留','不良','予約可能'],w.outputs.map((k,i)=>{
      const l=lot(k),c=l.counts;
      if(t().kept[k])return `<tr><td>${i+1}</td><td>${e(l.material.item)}</td><td>取付維持</td><td>${e(t().recovered[k]||'—')}</td><td colspan="4">同一個体に固定</td></tr>`;
      return `<tr><td>${i+1}</td><td>${e(l.material.item)}</td><td>${jumpLot(k)}</td>
       <td>${links(t().lengths[k])||e(t().recovered[k]||'—')}</td><td>${fmt(c?.good)}</td><td>${fmt(c?.hold)}</td><td>${fmt(c?.scrap)}</td>
       <td>${c?fmt(Math.max(0,capacity(l)))+' '+l.material.unit:'未判定'}</td></tr>`;
    }).join(''));
  }
  function assemblies(){
    sync();
    const serials=Object.keys(t().units);
    if(!serials.includes(current))current=get().seed==='service'&&serials.includes('SYS-1001')?'SYS-1001':serials[0]||'';
    const head=`<div class="swHeading"><div><h1>個体組立</h1><p>個体番号から、取付位置ごとの使用部品と分解・再組立の履歴を確認します。</p></div>
      <div class="swLine">${service.toolbar()}${btn('tab','線材管理','wires')}${button('policy',form==='policy'?'個体一覧に戻る':'個体管理の設定')}</div></div>`;
    if(form==='impact')return head+service.impact();
    if(form==='needs')return head+service.shortage();
    if(form==='policy')return head+policyView();
    if(!current)return head+`<section class="card swPad"><h2>個体を登録するには</h2><p>「個体管理の設定」で工程版と代替品を指定し、組立作業の着手時に個体番号を入力します。</p><p>${hint}</p>
       <div class="swLine swBlock">${btn('tab','組立作業を開く','work')}</div></section>`;
    const log=t().units[current],last=log.at(-1),w=byId(last.work),finished=w.end!==null;
    const prior=byId(log[0].work),removed=last.action==='disassemble',out=lot(t().live[current]||w.outputs[0]);
    const canContinue=removed||!t().kept[out.id]&&out.counts?.good===1&&out.reserved===0;
    const next=finished?(canPlan()&&canContinue?(removed?button('order','再組立を指示','','primary'):button('partial','部分分解を指示','','primary')+button('order','全分解を指示')):''):btn('work','作業・実績を開く',w.id,'primary');
    const status=!finished?actions[last.action]+'・'+(w.start===null?'未着手':'進行中'):removed?(w.outputs.some(k=>t().kept[k])?'部分分解済':'分解済'):t().kept[out.id]?'上位個体に取付維持':!out.counts?'後工程で作業中':out.counts.hold?'保留':out.counts.scrap?'不良':out.consumed?'後工程で使用済':out.reserved?'後工程で予約済':'組立済';
    return head+`<div class="mtMain"><section class="card swList"><h2>個体　${serials.length} 件</h2>
      <div class="mtFind">${input('trFind','個体・製番・直接使用した部品ID','','search','placeholder="SN-1001"')}</div>
      ${serials.map(sn=>{const part=byId(t().units[sn][0].work);return `<button data-op="tr-unit" data-id="${sn}" class="${sn===current?'sel':''}"><b>${sn}</b><small>${part.ticket}　${e(part.spec.name)}</small></button>`;}).join('')}
      <p id="trNone" class="swPad" hidden>該当する個体はありません。</p></section>
      <div id="trChoose" class="card swPad" hidden>検索結果から対象の個体を選択してください。</div>
      <div class="mtBody" id="trDetail"><section class="card swPad"><div class="swBetween"><div><h2>${current}　${e(prior.spec.outputs[0].item)}　${pill(!finished?'active':removed?'piece':!out.counts?'active':out.counts.hold?'hold':out.counts.scrap?'scrap':'built',status)}</h2>
      <p>製番 ${prior.ticket}　／　${prior.spec.code} 第${prior.revision}版　／　記録 ${log.length} 件 ${!removed&&out.id!==w.outputs[0]?'　現行ロット '+jumpLot(out.id):''}</p></div>${['order','partial'].includes(form)?'':'<div class="swLine">'+next+'</div>'}</div>
      ${!removed&&!canContinue&&finished?'<p>未引当の良品だけを分解できます。対象ロット　'+jumpLot(out.id)+'</p>':''}</section>
      ${['order','partial'].includes(form)?orderForm(log):service.tree(current)}
      <h2 class="swBlock">構成履歴　<small>新しい順</small></h2>
      ${[...log].reverse().map((ev,i)=>{
        const job=byId(ev.work),r=rowFor(ev.work),undo=ev.action==='disassemble';
        return `<section class="card swPad mtEvent ${i?'':'current'}"><div class="swBetween"><h2>${log.length-i}　${undo&&job.outputs.some(k=>t().kept[k])?'部分分解':actions[ev.action]}　${workLink(job.id)}　${tag(r.status)}</h2>
          <span>${span(r.a,r.b)}　${e(get().lanes[r.lane])}</span></div>
          <div class="swBetween"><p>${ev.reason?'理由　'+e(ev.reason):'製番　'+job.ticket}</p>
          <p>${undo?'分解対象　'+jumpLot(job.inputs[0]):'出力　'+jumpLot(job.outputs[0])}</p></div>
          ${undo?removedView(job):t().parts[job.id]?partsView(job):'<p>投入予定　'+job.inputs.map(jumpLot).join('　')+'</p>'}</section>`;
      }).join('')}</div></div>`;
  }

  function inputChanged(el){
    wireUI.invalidate(el);
    if(el.classList.contains('trAlt'))el.closest('.auAlt').querySelector('.auDates').hidden=!el.checked;
    if(el.id==='trImpact')$('trResults').innerHTML='';
    if(el.closest('#trOrder')){preview=null;$('trPreview').innerHTML='';}
    if(el.id==='trFind'){
      const q=el.value.trim().toUpperCase();
      let n=0;
      for(const b of el.closest('section').querySelectorAll('button[data-id]')){
        const log=t().units[b.dataset.id];
        const match=log.some(v=>{
          const w=byId(v.work);
          return [b.dataset.id,w.ticket,w.id,...w.inputs,...w.outputs,...(t().parts[w.id]||[]).map(p=>p.identity)].some(k=>k.toUpperCase().includes(q));
        });
        b.hidden=!match;if(match)n++;
      }
      $('trNone').hidden=n>0;
      // Explicit selection is required again even if only one serial matches.
      reset();$('trOrder')?.remove();
      $('trDetail').hidden=true;$('trChoose').hidden=false;
      for(const b of el.closest('section').querySelectorAll('button[data-id]'))b.classList.remove('sel');
    }
  }
  function change(el){if(el.id.startsWith('wf'))return wireUI.change(el);
    if(el.id==='trRule'){policyKey=el.value;render();}}
  async function action(op,id){
    if(op.startsWith('fab-')){
      form='';preview=null;
      return wireUI.action(op.slice(4),id);
    }
    if(['impact','needs','backUnit'].includes(op)){reset();form=op==='backUnit'?'':op;return render();}
    if(op==='partLookup'){reset();form='impact';openPage('units');form='impact';render();$('trImpact').value=id;return service.lookup();}
    if(op==='exampleImpact')$('trImpact').value='PCB-0742';
    if(op==='lookup'||op==='exampleImpact')return service.lookup();
    if(['partial','order','preview','apply'].includes(op)&&(!$('trDetail')||$('trDetail').hidden))throw Error('対象の個体を選択してください。');
    if(op==='position'||op==='root'){
      const [k,n]=id.split(':');sync();reset();reel=k;point=n===undefined?null:+n;return openPage('wires');
    }
    if(op==='search'||op==='spot'){
      const whole=t().lengths[reel][0];
      if(op==='search'&&!/^\d+$/.test($('trPoint').value))throw Error('元巻座標には整数を入力してください。');
      const n=op==='spot'?+id:num($('trPoint'));
      if(n<whole.from||n>=whole.to)throw Error('元巻座標は '+fmt(whole.from)+' 以上 '+fmt(whole.to)+' 未満の整数です。');
      point=n;render();$('trPath').scrollIntoView({block:'nearest'});return;
    }
    if(op==='unit'){focusUnit(id);return openPage('units');}
    if(op==='close'){reset();return render();}
    if(['coil','policy','partial','order'].includes(op)){
      form=op===form?'':op;preview=null;render();
      if(op==='order'||op==='partial')$('trOrder')?.scrollIntoView({block:'nearest'});return;
    }
    if(op==='register'){
      const lot=text('trCoil'),origin=num($('trOrigin'));
      return save({type:'register_coil',lot,origin},'元巻 '+lot+' の先頭を '+fmt(origin)+' mm で登録しました。',()=>{reel=lot;point=origin;});
    }
    if(op==='saveRule'){
      const [code,v]=text('trRule').split('/');
      const substitutes=[...document.querySelectorAll('#workshop .trAlt:checked')].map(b=>{
        const [rank,from,to]=b.closest('.auAlt').querySelectorAll('.auDates input');
        return {port:+b.dataset.port,item:b.value,priority:num(rank),valid_from:parseTime(from.id),valid_until:to.value.trim()?parseTime(to.id):44640};
      });
      const rule={code,revision:+v,substitutes,minutes:num($('trMinutes'))};
      if(confirm(code+' 第'+v+'版の個体管理を有効にしますか？　代替候補 '+substitutes.length+' 件。変更には工程改訂が必要です。'))
        return save({type:'unit_rule',rule},'個体管理を有効にしました。対象の組立作業は着手時に個体番号を入力します。');
      return;
    }
    if(op==='preview'){
      preview=null;$('trPreview').innerHTML='';
      const cmd=command(),view=simulate(cmd),r=view.schedule.find(r=>r.id===cmd.order.id);
      const w=view.state.work.find(w=>w.id===cmd.order.id);
      $('trPreview').innerHTML=`<div class="swHint"><b>${w.id}　${e(w.spec.name)}　${span(r.a,r.b)}　${e(view.lanes[r.lane])}</b>
        ${r.b>w.due?`<p class="bad">期限 ${time(w.due)} より ${r.b-w.due} 分超過</p>`:''}
        ${service.summary(w,view.state)}<p>${e(r.reason)}</p><p>指示を登録すると材料を予約します。実績は「作業・実績」で登録します。</p>
        ${button('apply','指示を登録','','primary',r.status==='blocked')}</div>`;
      preview=cmd;$('trPreview').scrollIntoView({block:'nearest'});return;
    }
    if(op==='apply'){
      if(!preview||JSON.stringify(preview)!==JSON.stringify(command()))throw Error('内容が変わりました。試算をやり直してください。');
      const cmd=preview;
      return save(cmd,actions[cmd.order.action]+'指示 '+cmd.order.id+' を登録しました。',()=>openWork(cmd.order.id));
    }
  }
  return {wires,assemblies,action,change,inputChanged,lotLinks,workLinks,startFields,start,eligible,serial,reset,focusUnit,focusWire,sortLots:service.sortLots,option:service.option};
}
