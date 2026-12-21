'use strict';
// Inspect one committed snapshot. None of these operations dispatch a command.
const GanttAssist=(()=>{
  const gantt=typeof module!=='undefined'&&module.exports?require('./gantt.js'):Gantt;
  const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
  const overlap=(a,b,c,d)=>Math.max(0,Math.min(b,d)-Math.max(a,c));

  // A shipment includes release and transit. Only the latest input(s) of
  // each join are followed. These observations are not estimates of time saved.
  function trace(v,model,key){
    const order=v.delivery.orders[key],path=new Set(),blocks=new Set(),steps=[];
    const report={order,path,blocks,steps,release:0,peak:[],kind:'unknown'};
    if(!order||order.eta==null||order.finish==null||order.margin==null)return report;
    if(order.margin>=0){report.kind='ok';return report;}
    const tasks=model.groups.get(key)||[];
    if(!tasks.length){report.kind='missing';return report;}
    const last=Math.max(...tasks.map(t=>t.r.b??-1));
    if(last<0)return report;
    report.release=Math.max(0,order.finish-last);
    // Once production has finished on time, do not blame an upstream machine.
    if(order.finish<=order.due){report.kind='shipping';return report;}
    if(last<=order.due&&report.release){report.kind='release';return report;}
    report.kind='work';
    const sources=new Map((v.delivery.operations||[]).filter(x=>!x.forecast).map(x=>[x.id,x.material]));
    const rules=new Map((v.state.rules?.overrides||[]).map(r=>[r.id,r]));
    const queue=tasks.filter(t=>t.r.b===last);
    while(queue.length){
      const task=queue.pop(),{w,r}=task;
      if(path.has(w.id)||r.a==null||r.b==null)continue;
      const group=model.runs.get(w.run)||[task],parents=new Set(),gates=[];
      for(const part of group){
        path.add(part.w.id);
        for(const t of part.inputs)if(t.r.b!=null)parents.add(t);
        for(const src of sources.get(part.w.id)||[]){
          if(src.at>0)gates.push({at:src.at,label:'材料 '+src.lot});
        }
        if(part.w.not_before>0)gates.push({at:part.w.not_before,label:'着手可能時刻'});
        const earliest=rules.get(part.w.id)?.earliest;
        if(earliest>0)gates.push({at:earliest,label:'開始下限'});
      }
      const previous=Math.max(0,...[...parents].map(t=>t.r.b));
      for(const p of parents)if(p.r.b===previous)queue.push(p);
      const knownStart=parents.size||gates.length?0:r.a;
      const floor=Math.max(previous,r.status==='pending'?v.state.clock:knownStart);
      const ready=Math.max(floor,...gates.map(x=>x.at));
      const wait=Math.max(0,r.a-ready),evidence=[];
      for(const g of gates)if(g.at===ready&&g.at>floor)evidence.push({...g,minutes:g.at-floor});
      if(r.locked)evidence.push({label:'固定作業'});
      // Record intersections separately. Machine and person constraints can
      // overlap in time, and a worker on shared monitoring can serve other work.
      function observe(label,a,b,id){
        const minutes=overlap(ready,r.a,a,b);
        if(!minutes)return;
        const from=Math.max(ready,a),to=Math.min(r.a,b);
        const same=id&&evidence.find(x=>x.id===id&&x.from===from&&x.to===to);
        if(same){same.label+='・'+label;return;}
        evidence.push({label,minutes,id,from,to});
        if(id)blocks.add(id);
      }
      if(wait){
        for(const [a,b] of v.closed[r.lane]||[])observe('設備停止',a,b);
        const workers=new Set(gantt.pieces(r).filter(d=>!d.shared&&d.a===r.a).map(d=>d.worker));
        for(const worker of workers){
          for(const [a,b] of v.worker_closed[worker]||[])observe(worker+' 勤務外・不在',a,b);
        }
        for(const t of model.tasks){
          if(t.r.a==null||t.r.b<=ready||t.r.a>=r.a||group.includes(t))continue;
          if(t.w.run&&model.runs.get(t.w.run)[0]!==t)continue;
          if(r.lane===t.r.lane)observe('同じ設備',t.r.a,t.r.b,t.w.id);
          if(r.tool&&r.tool===t.r.tool)observe('治工具 '+r.tool,t.r.a,t.r.b,t.w.id);
          for(const d of gantt.pieces(t.r)){
            if(workers.has(d.worker)&&!d.shared)observe('担当 '+d.worker,d.a,d.b,t.w.id);
          }
        }
      }
      steps.push({task,group,ready,wait,span:r.b-r.a,evidence,finish:r.b===last&&task.key===key});
    }
    const maxWait=Math.max(0,...steps.map(s=>s.wait));
    const metric=maxWait?'wait':'span';
    const largest=Math.max(...steps.map(s=>s[metric]));
    report.peak=steps.filter(s=>s[metric]===largest);
    steps.sort((a,b)=>a.task.r.a-b.task.r.a||a.task.r.b-b.task.r.b);
    return report;
  }

  function hits(bars,rect){
    const ids=new Set();
    for(const {id,left,right,top,bottom} of bars){
      if(overlap(left,right,rect.left,rect.right)&&overlap(top,bottom,rect.top,rect.bottom))ids.add(id);
    }
    return [...ids];
  }

  function setup({$,root,e,get,context,canPlan,span,time,button,marked,choose}){
    const storeKey='OpenFactoryAPS.gantt.size.v1';
    const bounds={width:[92,360],height:[44,120]};
    let dims={},lanes=new Map(),pick=null,armed=false,scale=null,analysis='',selectionNote='';
    try{
      const saved=JSON.parse(localStorage.getItem(storeKey)||'{}');
      for(const [key,[min,max]] of Object.entries(bounds)){
        if(Number.isInteger(saved[key]))dims[key]=clamp(saved[key],min,max);
      }
    }catch{/* Preferences are optional. */}
    function saveSize(){try{localStorage.setItem(storeKey,JSON.stringify(dims));}catch{}}
    const height=(mode,lane)=>((mode==='machine'||mode==='load')&&lanes.get(lane))||dims.height||(mode==='load'?53:56);
    function buttons(){
      return `<div class="gaTools">
        <button type="button" data-ga="delay" aria-pressed="${!!analysis}" title="納入見込から遅れにつながる工程をたどる">遅れ分析</button>
        ${canPlan()?`<button type="button" data-ga="box" aria-pressed="${armed}" title="ドラッグで複数作業を囲む。Shift＋空白ドラッグでも選択">囲み選択</button>`:''}
      </div>`;
    }
    function settings(){
      return `<span class="gaSizes"><label>全行の高さ <input data-ga-size="height" type="range" min="44" max="120" value="${dims.height||56}"><output></output></label>
       <label>左列幅 <input data-ga-size="width" type="range" min="92" max="360" value="${dims.width||128}"><output></output></label>
       <button type="button" data-ga="reset">標準に戻す</button></span>`;
    }
    function grip(type,lane){
      const horizontal=type==='width',[min,max]=bounds[type];
      const label=horizontal?'左列の幅':'この設備の行高';
      return `<i class="gaGrip" data-ga-grip="${type}" ${horizontal?'':'data-ga-row="'+lane+'"'} tabindex="0" role="separator" aria-orientation="${horizontal?'vertical':'horizontal'}"
        aria-label="${label}" aria-valuemin="${min}" aria-valuemax="${max}" title="${label}をドラッグまたは矢印キーで調整。ダブルクリックで戻す"></i>`;
    }
    const gripValue=el=>el.dataset.gaGrip==='width'?el.parentNode.offsetWidth:el.closest('.swLane').offsetHeight;
    function refresh(){
      const value={width:dims.width||root.querySelector('.gtScroller .swMachine')?.offsetWidth||128,height:dims.height||56};
      for(const input of root.querySelectorAll('[data-ga-size]')){
        input.value=value[input.dataset.gaSize];
        input.nextElementSibling.textContent=input.value+'px';
      }
      for(const el of root.querySelectorAll('.gaGrip')){
        el.setAttribute('aria-valuenow',gripValue(el));
      }
    }
    function size(){
      for(const pane of root.querySelectorAll('.gtScroller')){
        if(dims.width)pane.style.setProperty('--names',`min(${dims.width}px,44vw)`);
        else pane.style.removeProperty('--names');
        const centers=[],rows=pane.querySelector('.plRows');
        let y=0;
        for(const row of rows.querySelectorAll('.swLane')){
          const h=height(pane.dataset.mode,Number(row.querySelector('[data-ga-row]')?.dataset.gaRow));
          row.style.setProperty('--r',h+'px');
          centers.push(y+h/2);y+=h;
        }
        const svg=rows.querySelector('.plLinks');
        if(svg){
          svg.setAttribute('viewBox','0 0 1000 '+y);
          for(const link of svg.querySelectorAll('path[data-ga-from]')){
            const {gaFrom,gaTo,gaLeft,gaRight,gaTurn}=link.dataset;
            link.setAttribute('d',line(+gaLeft,+gaRight,centers[+gaFrom],centers[+gaTo],+gaTurn));
          }
        }
      }
      refresh();
    }
    function setGrip(el,value){
      const k=el.dataset.gaGrip,n=clamp(Math.round(value),...bounds[k]);
      if(k==='width'){if(value==null)delete dims.width;else dims.width=n;}
      else if(value==null)lanes.delete(+el.dataset.gaRow);
      else lanes.set(+el.dataset.gaRow,n);
      size();
    }
    root.addEventListener('input',ev=>{
      const key=ev.target.dataset.gaSize;
      if(key!=='width'&&key!=='height')return;
      if(key==='height')lanes.clear();
      dims[key]=clamp(+ev.target.value,...bounds[key]);size();saveSize();
    });
    root.addEventListener('dblclick',ev=>{
      const el=ev.target.closest('.gaGrip');
      if(el){setGrip(el,null);saveSize();}
    });
    root.addEventListener('keydown',ev=>{
      const el=ev.target.closest('.gaGrip');
      if(!el||ev.isComposing)return;
      const k=el.dataset.gaGrip,[min,max]=bounds[k];
      const keys=k==='width'?['ArrowLeft','ArrowRight']:['ArrowUp','ArrowDown'];
      if(!keys.includes(ev.key)&&!['Home','End','Enter'].includes(ev.key))return;
      ev.preventDefault();
      const n=gripValue(el)+(keys[0]===ev.key?-1:1)*(ev.shiftKey?10:1);
      setGrip(el,ev.key==='Enter'?null:ev.key==='Home'?min:ev.key==='End'?max:n);saveSize();
    });
    function paint(){
      const bar=root.querySelector('[data-ga="delay"]');
      if(!bar)return;
      const old=$('gaPanel'),details=old?.querySelector('details')?.open;
      old?.remove();
      root.querySelectorAll('[data-ga-trace]').forEach(b=>delete b.dataset.gaTrace);
      bar.setAttribute('aria-pressed',!!analysis);
      if(!analysis)return;
      const v=get(),{model}=context(),report=trace(v,model,analysis),{order,kind,steps,peak,path,blocks}=report;
      const panel=document.createElement('section');
      panel.id='gaPanel';panel.setAttribute('aria-label','納期遅れの分析');
      const late=Object.values(v.delivery.orders).filter(o=>o.margin<0).sort((a,b)=>a.margin-b.margin);
      const choice=order&&!late.includes(order)?[order,...late]:late;
      const opts=choice.map(o=>`<option value="${e(o.id)}" ${analysis===o.id?'selected':''}>${e(o.ticket||o.id)}${o.ticket&&o.ticket!==o.id?' ／ '+e(o.id):''}${o.margin<0?'　'+(-o.margin)+'分遅れ':''}</option>`).join('');
      const go=(id,label=id)=>button('locate',label,id,'gaGo');
      const text={
        ok:'この製番は納期内です。',unknown:order?'納入見込が未定です。未割付・良品判定・出荷対象を確認してください。':'納期超過の製番はありません。',
        missing:'この需要の作業はガントにありません。納期影響画面で確認してください。',
        release:'作業完了後の出荷可能時刻までに納期を超えています。良品判定などを確認してください。',
        shipping:'出荷可能時刻は納期内です。出荷・輸送中に納期を超えます。'
      };
      const peakIds=new Set(peak.flatMap(s=>s.group.map(t=>t.w.id)));
      const found=new Set();
      for(const b of root.querySelectorAll('.gtScroller .swBar')){
        const id=b.dataset.id;
        if(path.has(id)||blocks.has(id)){
          b.dataset.gaTrace=peakIds.has(id)?'peak':path.has(id)?'path':'busy';
          found.add(id);
        }
      }
      const fmt=x=>x.label+(x.at?' '+time(x.at)+' まで':'')+(x.minutes?' '+x.minutes+'分':'');
      const brief=s=>s.wait?'開始待ち '+s.wait+'分':'所要 '+s.span+'分';
      let body=`<span>${text[kind]||''}</span>`;
      if(kind==='work'&&peak.length){
        const first=peak[0],missing=steps.filter(s=>!s.group.some(t=>found.has(t.w.id))).length;
        const name=t=>t.w.id+'　'+t.w.spec.name;
        const facts=first.evidence.slice(0,2).map(x=>e(fmt(x))).join(' ／ ');
        body=`<div class="gaFocus"><strong>ボトルネック候補</strong>${go(first.task.w.id,name(first.task))}
          <b>${brief(first)}</b>${peak.length>1?'同率 '+peak.length+'件':''}
          ${facts?'<span>関連　'+facts+'</span>':''}
          ${missing?'<span>現在の表示にない工程 '+missing+'件</span>':''}</div>
          <details ${details?'open':''}><summary>工程別の根拠　${steps.length}件　<span>◆ 候補　━ 納期に関わる工程　┄ 同じ資源を使用</span></summary>
          <div class="gaList">${steps.map(s=>{
            const t=s.task;
            return `<div><span>${peak.includes(s)?'◆ ':''}${s.finish?'最終完了 ':''}${go(t.w.id,name(t))}${s.group.length>1?' 同一炉 '+s.group.length+'件':''}</span>
              <span>${span(t.r.a,t.r.b)}　${e(v.lanes[t.r.lane])}</span>
              <span>${s.wait?time(s.ready)+' から '+s.wait+'分待ち':'所要 '+s.span+'分'}</span>
              <span>${s.evidence.map(x=>e(fmt(x))+(x.id?' '+go(x.id):'')).join(' ／ ')||'—'}</span></div>`;
          }).join('')}</div><p>合流時は最も遅く終わる前工程をたどります。材料・開始条件がそろってからの最長の待ちを表示し、待ちがない場合は最長の作業を示します。時間の重なりは原因の候補で、合計や短縮可能時間を表しません。</p></details>`;
      }
      panel.innerHTML=`<div class="gaTop"><b>遅れ分析</b>${opts?'<select aria-label="分析する製番" id="gaOrder">'+opts+'</select>':''}
        ${order?`<span>納期 ${time(order.due)}　納入見込 ${order.eta==null?'未定':time(order.eta)}</span>
          <small>出荷可能 ${order.finish==null?'未定':time(order.finish)}　出荷・輸送 ${order.shipping}分</small>`:''}
        <button type="button" data-ga="dismiss" aria-label="遅れ分析を閉じる">閉じる</button></div>${body}`;
      root.querySelector('.gtActions').after(panel);
      $('gaOrder')?.addEventListener('change',ev=>{
        ev.stopPropagation();analysis=ev.target.value;paint();$('gaOrder')?.focus({preventScroll:true});
      });
    }
    function analyze(id){
      const {current,model}=context(),t=id?model.by.get(id):current;
      const worst=Object.values(get().delivery.orders).filter(o=>o.margin<0).sort((a,b)=>a.margin-b.margin)[0];
      analysis=(id||t?.late?t?.key:worst?.id)||t?.key||worst?.id||' ';
      paint();
    }
    function arm(on){
      armed=on&&canPlan();
      const el=root.querySelector('[data-ga=box]');
      if(!el)return;
      const usable=!!root.querySelector('.gtScroller:not(.plLoad) .swBar');
      el.disabled=!usable;
      if(!usable)armed=false;
      el.setAttribute('aria-pressed',armed);
      root.querySelector('.plChart')?.classList.toggle('gaArmed',armed);
      const info=$('gaInfo');
      if(info){
        info.textContent=armed?'作業バーをドラッグで囲む　Ctrlで追加　Escで中止':selectionNote;
        info.hidden=!info.textContent;
      }
    }
    root.addEventListener('click',ev=>{
      const b=ev.target.closest('[data-ga]');
      if(!b||root.inert)return;
      switch(b.dataset.ga){
        case 'box':selectionNote='';arm(!armed);break;
        case 'delay':if(!analysis){analyze();break;}
          // fall through
        case 'dismiss':analysis='';paint();break;
        case 'reset':lanes.clear();dims={};size();saveSize();break;
      }
    });
    // Use coordinates inside the scrolled content, independent of page scroll.
    function frame(d){
      const {box,start,ghost}=d,b=box.getBoundingClientRect();
      const left=b.left+box.querySelector('.swMachine').offsetWidth,top=b.top+box.querySelector('.swAxis').offsetHeight;
      const right=b.left+box.clientWidth,bottom=b.top+box.clientHeight-(box.querySelector('.plTotal')?.offsetHeight||0);
      const x=clamp(d.x,left,right)+box.scrollLeft-b.left,y=clamp(d.y,top,bottom)+box.scrollTop-b.top;
      const rect={left:Math.min(start.x,x),right:Math.max(start.x,x),top:Math.min(start.y,y),bottom:Math.max(start.y,y)};
      const x1=Math.max(left,b.left+rect.left-box.scrollLeft),x2=Math.min(right,b.left+rect.right-box.scrollLeft);
      const y1=Math.max(top,b.top+rect.top-box.scrollTop),y2=Math.min(bottom,b.top+rect.bottom-box.scrollTop);
      const raw=hits(d.bars,rect);
      const active=new Set(d.add?marked():[]);
      let excluded=0;
      for(const id of raw)if(d.allowed.has(id))active.add(id);else excluded++;
      d.ids=[...active];d.excluded=excluded;
      for(const item of d.bars)item.el.classList.toggle('gaInside',active.has(item.id));
      Object.assign(ghost.style,{left:x1+'px',top:y1+'px',width:Math.max(0,x2-x1)+'px',height:Math.max(0,y2-y1)+'px'});
      ghost.firstChild.textContent=active.size+' 作業'+(excluded?'　対象外 '+excluded:'');
      ghost.firstChild.style.left=Math.min(innerWidth-155-x1,4)+'px';
      const speed=(p,lo,hi)=>p<lo+12?-12:p>hi-12?12:0;
      cancelAnimationFrame(d.raf);
      if(d.moved){
        const dx=speed(d.x,left,right),dy=speed(d.y,top,bottom);
        if(dx||dy)d.raf=requestAnimationFrame(()=>{
          if(d!==pick)return;
          const x=box.scrollLeft,y=box.scrollTop;
          box.scrollBy(dx,dy);
          if(x!==box.scrollLeft||y!==box.scrollTop)frame(d);
        });
      }
    }
    function stop(abort){
      if(pick){
        const d=pick;pick=null;
        cancelAnimationFrame(d.raf);d.ghost.remove();
        for(const item of d.bars)item.el.classList.remove('gaInside');
        if(d.box.hasPointerCapture(d.pointer))d.box.releasePointerCapture(d.pointer);
      }
      if(scale){
        const s=scale;scale=null;
        if(abort)setGrip(s.el,s.old);else saveSize();
        if(s.el.hasPointerCapture(s.pointer))s.el.releasePointerCapture(s.pointer);
      }
    }
    // Capture before panning or a work drag. A rectangle belongs to one pane.
    root.addEventListener('pointerdown',ev=>{
      if(root.inert||ev.button!==0||!ev.isPrimary||pick||scale)return;
      const el=ev.target.closest('.gaGrip'),box=ev.target.closest('.gtScroller');
      if(!box)return;
      if(el){
        const width=el.dataset.gaGrip==='width';
        scale={el,width,n:gripValue(el),pointer:ev.pointerId,old:width?dims.width:lanes.get(+el.dataset.gaRow),start:width?ev.clientX:ev.clientY};
        el.setPointerCapture(ev.pointerId);el.focus({preventScroll:true});
      }else{
        if(!canPlan()||(!armed&&(!ev.shiftKey||ev.target.closest('button')))||box.dataset.mode==='load'||!ev.target.closest('.swTrack[data-minutes]'))return;
        const allowed=new Set(context().shown.filter(t=>gantt.movable(get(),t)).map(t=>t.w.id));
        const bounds=box.getBoundingClientRect(),ox=box.scrollLeft-bounds.left,oy=box.scrollTop-bounds.top;
        const bars=[...box.querySelectorAll('.swBar[data-id]')].map(el=>{
          const r=el.getBoundingClientRect();
          return {el,id:el.dataset.id,left:r.left+ox,right:r.right+ox,top:r.top+oy,bottom:r.bottom+oy};
        });
        const ghost=document.createElement('div');ghost.id='gaFrame';ghost.append(document.createElement('b'));root.append(ghost);
        const x=ev.clientX,y=ev.clientY;
        pick={box,bars,ghost,x,y,x0:x,y0:y,start:{x:x+ox,y:y+oy},allowed,
          pointer:ev.pointerId,revision:get().revision,add:ev.ctrlKey||ev.metaKey};
        box.setPointerCapture(ev.pointerId);frame(pick);
      }
      ev.stopImmediatePropagation();ev.preventDefault();
    },true);
    root.addEventListener('pointermove',ev=>{
      if(scale?.pointer===ev.pointerId){
        setGrip(scale.el,scale.n+(scale.width?ev.clientX:ev.clientY)-scale.start);
      }else if(pick?.pointer===ev.pointerId){
        pick.x=ev.clientX;pick.y=ev.clientY;
        pick.moved=Math.max(Math.abs(pick.x-pick.x0),Math.abs(pick.y-pick.y0))>=4;
        frame(pick);
      }
    });
    root.addEventListener('pointerup',ev=>{
      if(scale?.pointer===ev.pointerId){stop(false);return;}
      if(pick?.pointer!==ev.pointerId)return;
      const d=pick;d.x=ev.clientX;d.y=ev.clientY;frame(d);stop(false);
      if(!d.moved||!canPlan()||d.revision!==get().revision){arm(false);return;}
      if(!d.ids.length){
        selectionNote='移動できる未着手の作業がありません。選択は変更していません。';
        arm(false);return;
      }
      selectionNote=d.excluded?'固定・着手済み・同一炉など '+d.excluded+' 作業を除外':'';
      arm(false);choose(d.ids);
    });
    function cancel(){stop(true);selectionNote='';arm(false);}
    for(const type of ['lostpointercapture','pointercancel'])root.addEventListener(type,ev=>{
      if(scale?.pointer===ev.pointerId||pick?.pointer===ev.pointerId)cancel();
    });
    window.addEventListener('blur',()=>{if(pick||scale||armed)cancel();});
    window.addEventListener('resize',()=>{if(pick||scale)cancel();refresh();});
    root.addEventListener('wheel',ev=>{
      if(!pick&&!scale)return;
      ev.stopImmediatePropagation();ev.preventDefault();
    },{capture:true,passive:false});
    window.addEventListener('keydown',ev=>{
      if(ev.key==='Escape'&&(armed||pick||scale)){
        ev.preventDefault();ev.stopImmediatePropagation();cancel();
      }
    },true);
    function after(){
      // Default dimensions are already in the chart. Avoid rewriting every
      // connector on wheel zoom when the user has not resized any row.
      if(dims.height||dims.width||lanes.size)size();else refresh();
      paint();arm(armed);
    }
    function clear(){cancel();analysis='';}
    function clearNote(){selectionNote='';arm(false);}
    // Individual rows are tied to the current equipment list. Only a
    // transient return to the previous layout can carry them across a switch.
    function setSize(size,rows){
      dims={...size};lanes=new Map(rows);
    }
    return {buttons,settings,grip,after,clear,clearNote,analyze,before:()=>stop(true),cleanRows:()=>lanes.clear(),
      sizeKey:storeKey,setSize,dimensions:()=>({...dims}),rowSizes:()=>new Map(lanes)};
  }
  function line(l,r,y,z,turn){
    const dir=Math.sign(z-y)||1,mid=y+(dir>0?18:-17),tail=z-(dir>0?18:-17);
    return y===z?`M${l} ${y}H${r-2}`:
      `M${l} ${y}h3V${mid}H${turn}V${tail}H${r-5}V${z}H${r-1}`;
  }
  return {setup,trace,hits,line};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=GanttAssist;
