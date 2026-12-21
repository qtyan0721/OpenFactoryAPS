'use strict';
// Read-only projections of the current plan. Scheduling stays in the existing
// engine. Direction is important at a split: a sibling is not a successor.
const GanttExplore=(()=>{
  function relatives(model,id){
    const t=model.by.get(id);
    const group=x=>model.runs.get(x.w.run)||[x];
    const same=new Set(t?group(t).map(x=>x.w.id):[]);
    function walk(key){
      const found=new Set(),seen=new Set(same),stack=t?[...group(t)]:[];
      while(stack.length){
        for(const link of stack.pop()[key]){
          if(seen.has(link.w.id))continue;
          for(const x of group(link)){
            if(seen.has(x.w.id))continue;
            found.add(x.w.id);seen.add(x.w.id);stack.push(x);
          }
        }
      }
      return found;
    }
    return {same,before:walk('inputs'),after:walk('outputs')};
  }
  // Share rounding and resource choice with the actual pointer-up operation.
  function request(d,target,x,v,time){
    if(!target)return null;
    const dx=x-d.x,delta=Math.abs(dx)<5?0:Math.round(dx*d.unit/5)*5;
    const resource={},labels=[];
    if(target!==d.track){
      if(target.dataset.worker)resource.worker=target.dataset.worker;
      else if(target.hasAttribute('data-lane'))resource.lane=+target.dataset.lane;
      else return null;
      labels.push(resource.worker?'担当 '+resource.worker:'設備 '+v.lanes[resource.lane]);
    }
    if(!labels.length&&!delta)return null;
    if(delta)labels.push(d.ids.length===1?'開始下限 '+time(d.start+delta):(delta>0?'+':'')+delta+' 分');
    return {delta,resource,detail:labels.join('　')};
  }
  function outcome(v,next,t,api,time,span,assigned){
    const r=next.schedule.find(x=>x.id===t.w.id),diff=api.differences(v,next);
    if(!next.valid_forecasts||!r||r.a==null||diff.lost.length)
      return {bad:true,body:'未割付または勤務外になるため移動できません。'};
    const a=api.score(v),b=api.score(next,v),order=next.delivery.orders[t.key];
    const delivery=o=>o?.eta==null?'未定':time(o.eta);
    const warning=diff.worse.length?'　悪化 '+diff.worse.length+'件':'';
    const lines=['再計算　'+span(r.a,r.b),'納入見込　'+delivery(t.order)+' → '+delivery(order),
      '全体の納期超過　'+a.late+' → '+b.late+' 件　遅れ '+a.minutes+' → '+b.minutes+' 分'+warning];
    const prior=assigned?.(v,t.r),revised=assigned?.(next,r);
    if(prior!==revised)lines.splice(1,0,'割付　'+prior+' → '+revised);
    if(a.unknown||b.unknown)lines.push('納期不明　'+a.unknown+' → '+b.unknown+' 件');
    return {bad:!!diff.worse.length,body:lines.join('\n')};
  }
  function preview({$,context,get,simulate,canPlan,time,span}){
    let timer=0,previous=null;
    function stop(){clearTimeout(timer);previous=null;$('gtDragNote')?.remove();}
    function place(el,x,y){
      const left=x+18+el.offsetWidth<innerWidth?x+18:x-el.offsetWidth-18;
      el.style.left=Math.max(5,Math.min(innerWidth-el.offsetWidth-5,left))+'px';
      el.style.top=Math.max(5,Math.min(innerHeight-el.offsetHeight-5,y-el.offsetHeight-14))+'px';
    }
    function update(d,target,x,y){
      const note=$('gtDragNote'),v=get(),spec=request(d,target,x,v,time);
      if(!note)return;
      if(previous&&previous.target===target&&previous.delta===spec?.delta){
        previous.x=x;previous.y=y;place(note,x,y);return;
      }
      clearTimeout(timer);
      const move=previous={x,y,target,delta:spec?.delta};
      const {model}=context(),t=model.by.get(d.id);
      const format=(body,bad=false)=>{
        note.classList.toggle('gxBad',bad);
        note.textContent=d.id+'　'+span(t.r.a,t.r.b)+(d.ids.length>1?'　選択 '+d.ids.length+'件':'')+
          (spec?'\n'+spec.detail:'')+'\n'+body;
        place(note,move.x,move.y);
      };
      if(!spec)return format(target===d.track?'移動なし':'移動先を選んでください');
      format('納期への影響を試算中…');
      // A movement in the same five-minute slot only repositions the note.
      timer=setTimeout(()=>{
        if(previous!==move||!note.isConnected)return;
        if(get()!==v||get().revision!==d.revision||!canPlan())return format('最新版を確認してください。',true);
        try{
          const edits=Gantt.batch(v,model,d.ids,spec.delta,spec.resource);
          const next=simulate(Planning.condition(v,edits));
          const result=outcome(v,next,t,Planning,time,span,
            (plan,row)=>[plan.lanes[row.lane],Gantt.label(row)||'担当なし'].join(' '));
          format(result.body,result.bad);
        }catch(err){format('移動不可　'+err.message,true);}
      },125);
    }
    return {stop,update};
  }

  const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));
  const track=box=>box?.querySelector('.swTrack[data-minutes]');
  const selector='.gtScroller .swBar[data-id]';
  function setup({$,root,e,get,context,ui,remember,render,time,span,stateNames}){
    const q=s=>root.querySelector(s);
    const prefs={wheel:true,chain:false,cross:false,map:false,full:false};
    let native=false,fullY=0,hover=null,hoverTimer=0,tip=null,cursor=null,watch=null,frame=0;
    let marked=null,panning=null,wheelAt=-Infinity;
    const labels={
      wheel:['ホイール','マウス位置を中心に拡大・縮小。オフで通常のスクロール'],
      chain:['前後工程','選択または指している作業から投入・出力ロットをたどる'],
      cross:['十字線','マウス位置を時刻と縦横の線で表示'],
      map:['全体図','表全体の縮小図を開く。クリックまたはドラッグで移動'],
      full:['全画面','ガントを画面いっぱいに表示。Escで戻る']
    };
    const icon={wheel:'M2 7h12 M7 2v10 M12 12l4 4',chain:'M2 4h5v4H2z M11 10h5v4h-5z M7 6h4v6',cross:'M1 9h16 M9 1v16 M6 6h6v6H6z',
      map:'M2 3h14v12H2z M5 6h4 M9 9h4 M4 12h3',full:'M2 7V2h5 M11 2h5v5 M16 11v5h-5 M7 16H2v-5'};
    const buttons=()=>'<div class="gxTools" role="group" aria-label="ガントの表示">'+Object.entries(labels).map(([k,[title,hint]])=>
      `<button type="button" data-gx="${k}" title="${hint}" aria-pressed="${prefs[k]}"><svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.7" aria-hidden="true"><path d="${icon[k]}"/></svg><span>${k==='full'&&prefs.full?'全画面解除':title}</span></button>`).join('')+'</div>';
    function info(bar){
      const {model,current}=context();
      const base=model.by.get(bar.dataset.id);
      if(!base)return {};
      const box=bar.closest('.gtScroller'),row=bar.closest('.swTrack');
      const run=box.dataset.mode!=='order'&&base.w.run?model.runs.get(base.w.run):null;
      const t=run?.includes(current)?current:base;
      const start=Math.round(parseFloat(bar.style.left)*+row.dataset.minutes/100);
      const duty=box.dataset.mode==='person'?Gantt.pieces(t.r).find(d=>d.worker===row.dataset.worker&&d.a===start):null;
      return {t,duty,run};
    }
    function chain(bar){
      const {model,current}=context();
      const id=prefs.chain?(bar?info(bar).t:current)?.w.id:null;
      if(marked===id)return;
      marked=id;
      root.querySelectorAll('[data-gx-route]').forEach(b=>delete b.dataset.gxRoute);
      const label=$('gxLegend');
      if(!label)return;
      label.hidden=!prefs.chain;
      if(!id){label.textContent='作業を選ぶと前後の工程を表示します';return;}
      const {same,before,after}=relatives(model,id);
      const links=root.querySelectorAll(selector);
      for(const b of links){
        const k=b.dataset.id;
        if(same.has(k))b.dataset.gxRoute='here';
        else if(before.has(k))b.dataset.gxRoute='before';
        else if(after.has(k))b.dataset.gxRoute='after';
      }
      label.innerHTML=`<span>全経路</span><span class="gxPre">← 前工程 ${before.size}件</span>
      <b>${e(id)}${same.size>1?' ほか同一炉 '+(same.size-1)+'件':''}</b><span class="gxPost">後工程 ${after.size}件 →</span>`;
    }
    function hideTip(){
      clearTimeout(hoverTimer);
      if(hover&&tip){
        hover.setAttribute('title',tip.originalTitle);
        hover.removeAttribute('aria-describedby');
      }
      tip?.remove();tip=null;hover=null;
    }
    function describe(bar){
      const {t,duty,run}=info(bar);
      if(!t)return;
      const {w,r,order}=t;
      const row=(k,v)=>`<dt>${k}</dt><dd>${e(v)}</dd>`;
      const margin=order.margin==null?'納期不明':order.margin<0?-order.margin+'分遅れ':'余裕 '+order.margin+'分';
      const el=document.createElement('aside');
      el.id='gxTip';el.setAttribute('role','tooltip');
      el.innerHTML=`<div><b>${e(w.id)}　${e(w.spec.name)}</b><span>${e(stateNames[r.status])}</span></div>
        <small>製番 ${e(w.ticket)}${w.order&&w.order!==w.ticket?'　指示 '+e(w.order):''}　${e(w.spec.code)} 第${e(w.revision)}版</small>
        <dl>${run?row('同一炉',w.run+'　'+run.map(x=>x.w.id).join('・')):''}
        ${duty?row(Gantt.phase(duty),duty.worker+'　'+span(duty.a,duty.b)):''}
        ${row('作業全体',span(r.a,r.b)+'　'+(r.b-r.a)+'分')}
        ${row('設備',get().lanes[r.lane]||'—')}${!duty?row('担当',Gantt.label(r)||'—'):''}
        ${row('顧客納期',time(order.due))}${row('納入見込',time(order.eta))}</dl>
        <strong class="${order.margin<0?'gxLate':''}">${margin}</strong>`;
      el.originalTitle=bar.title;bar.removeAttribute('title');bar.setAttribute('aria-describedby',el.id);
      root.append(el);tip=el;
      const rct=bar.getBoundingClientRect(),b=bar.closest('.gtScroller').getBoundingClientRect();
      const x=clamp(rct.left,b.left,b.right)+10;
      el.style.left=clamp(x,6,Math.max(6,innerWidth-el.offsetWidth-6))+'px';
      el.style.top=clamp(rct.bottom+el.offsetHeight+14<innerHeight?rct.bottom+8:rct.top-el.offsetHeight-8,6,Math.max(6,innerHeight-el.offsetHeight-6))+'px';
    }
    function show(bar){
      if(hover===bar)return;
      hideTip();hover=bar;
      if(!bar){chain();return;}
      hoverTimer=setTimeout(()=>{
        if(bar.isConnected&&!root.inert&&!$('gtMenu')&&!q('.moving,.gfPan')){
          chain(bar);describe(bar);
        }
      },220);
    }

    function hideCross(){cursor?.remove();cursor=null;}
    function cross(ev){
      if(!prefs.cross||ev.pointerType==='touch')return;
      const box=ev.target.closest('.gtScroller'),axis=track(box);
      if(!axis||ev.target.closest('.swMachine')||ev.buttons){hideCross();return;}
      const r=axis.getBoundingClientRect(),boxRect=box.getBoundingClientRect();
      const left=boxRect.left+axis.previousElementSibling.offsetWidth;
      if(ev.clientX<left||ev.clientX>=boxRect.left+box.clientWidth){hideCross();return;}
      if(!cursor){
        cursor=document.createElement('div');cursor.id='gxCursor';cursor.setAttribute('aria-hidden','true');
        cursor.innerHTML='<i></i><i></i><b></b><span></span>';root.append(cursor);
      }
      const ratio=(ev.clientX-r.left)/r.width;
      root.querySelectorAll('.gtScroller').forEach((pane,index)=>{
        const tr=track(pane),rect=pane.getBoundingClientRect(),line=cursor.children[index];
        if(!tr){line.hidden=true;return;}
        const bounds=tr.getBoundingClientRect(),x=bounds.left+ratio*bounds.width;
        line.hidden=x<rect.left+tr.previousElementSibling.offsetWidth||x>rect.left+pane.clientWidth;
        Object.assign(line.style,{left:x+'px',top:rect.top+'px',height:pane.clientHeight+'px'});
      });
      const horizontal=cursor.children[2],tag=cursor.lastElementChild;
      Object.assign(horizontal.style,{left:boxRect.left+'px',top:ev.clientY+'px',width:box.clientWidth+'px'});
      tag.textContent=time(Math.round(+axis.dataset.minutes*ratio));
      Object.assign(tag.style,{top:Math.max(0,boxRect.top+3)+'px',left:clamp(ev.clientX-tag.offsetWidth/2,left,boxRect.right-tag.offsetWidth-3)+'px'});
    }
    function wheel(ev){
      const box=ev.target.closest('.gtScroller'),tr=track(box);
      if(!prefs.wheel||!tr||root.inert||ev.buttons||ev.ctrlKey||ev.altKey||ev.metaKey||ev.shiftKey||
         ev.target.closest('.swMachine')||!ev.deltaY||Math.abs(ev.deltaX)>Math.abs(ev.deltaY)||$('gtMenu'))return;
      const x=ev.clientX,rect=tr.getBoundingClientRect();
      if(x<box.getBoundingClientRect().left+tr.previousElementSibling.offsetWidth)return;
      const level=ui.daily?-1:ui.zoom,next=level+(ev.deltaY<0?1:-1);
      if(next<0||next>4)return;
      ev.preventDefault();
      if(performance.now()-wheelAt<65&&ev.deltaMode===0&&Math.abs(ev.deltaY)<60)return;
      const minute=+tr.dataset.minutes*(x-rect.left)/rect.width;
      const saved=Array.from(root.querySelectorAll('#plWorkspace input[id],#plWorkspace select[id]'),f=>[f.id,f.value,f.checked]);
      const focused=document.activeElement.id;
      const view=[scrollX,scrollY],top=[$('plScroll')?.scrollTop,$('plSecond')?.scrollTop];
      const pane=$('plPane')?.querySelector('.swScroll'),pos=pane&&[pane.scrollLeft,pane.scrollTop];
      ui.daily=false;ui.zoom=next;remember();render();
      for(const [id,value,checked] of saved){
        const input=$(id);
        if(input){input.value=value;if(input.type==='checkbox')input.checked=checked;}
      }
      if(pos)$('plPane')?.querySelector('.swScroll')?.scrollTo(...pos);
      const fresh=$(box.id),base=track(fresh);
      if(!base)return;
      if(focused)$(focused)?.focus({preventScroll:true});
      window.scrollTo(...view);
      const bounds=base.getBoundingClientRect();
      const desired=fresh.scrollLeft+bounds.left+minute*bounds.width/+base.dataset.minutes-x;
      [$('plScroll'),$('plSecond')].forEach((b,i)=>{if(b)b.scrollTo(desired,top[i]||0);});
      viewport();wheelAt=performance.now();
    }
    const mapBox=()=>track($('plScroll'))?$('plScroll'):$('plSecond');
    // Use the same work area for drawing, locating and the viewport. The
    // sticky axis and equipment totals are outside that coordinate system.
    function plot(box){
      const rows=box.querySelector('.plRows');
      const fixed=box.querySelector('.swAxis').offsetHeight+(box.querySelector('.plTotal')?.offsetHeight||0);
      return {rows,content:Math.max(1,rows.offsetHeight),visible:Math.max(0,box.clientHeight-fixed)};
    }
    function mapCanvas(){
      const el=$('gxMap'),box=mapBox();
      if(!el||!box)return;
      const canvas=el.querySelector('canvas'),w=canvas.clientWidth,h=canvas.clientHeight;
      if(!w||!h)return;
      const scale=Math.min(2,window.devicePixelRatio||1);
      canvas.width=w*scale;canvas.height=h*scale;
      const ctx=canvas.getContext('2d');
      if(!ctx)return;
      ctx.scale(scale,scale);
      const {rows,content}=plot(box);
      rows.querySelectorAll('.swTrack[data-minutes]').forEach((row,i)=>{
        const lane=row.parentElement,top=h*lane.offsetTop/content,rh=h*lane.offsetHeight/content;
        ctx.fillStyle=i%2?'#f2f6fa':'#fff';ctx.fillRect(0,top,w,rh);
        const colors={red:'#a32328',amber:'#b46b08',deep:'#15668c',mid:'#548cad',low:'#a2c7d9',off:'#d5dce3'};
        let x=0;
        for(const b of row.querySelectorAll('.swBar,.plHeat')){
          const heat=b.classList.contains('plHeat');
          const width=heat?w*(+b.style.flexGrow)/+row.dataset.minutes:w*parseFloat(b.style.width)/100;
          if(!heat)x=w*parseFloat(b.style.left)/100;
          ctx.fillStyle=heat?colors[b.classList[1]]||'#edf4f8':b.classList.contains('chosen')?'#003c35':
            b.classList.contains('over')?'#b94a37':'#6b9bb2';
          ctx.fillRect(x,top+Math.min(1,rh*.1),Math.max(1,width),Math.max(rh*.8,1));x+=width;
        }
      });
      viewport();
    }
    function viewport(){
      const el=$('gxMap'),box=mapBox(),tr=track(box);
      if(!el||!tr)return;
      const {content,visible}=plot(box);
      const pct=x=>clamp(x*100,0,100)+'%';
      const width=box.clientWidth-tr.previousElementSibling.offsetWidth;
      Object.assign(el.querySelector('i').style,{width:pct(width/tr.clientWidth),left:pct(box.scrollLeft/tr.clientWidth),
        top:pct(box.scrollTop/content),height:pct(visible/content)});
      const max=+tr.dataset.minutes,start=Math.round(box.scrollLeft*max/tr.clientWidth);
      const label=span(start,Math.min(max,Math.round((box.scrollLeft+width)*max/tr.clientWidth)));
      const slider=el.querySelector('[role=slider]');
      slider.setAttribute('aria-valuenow',start);slider.setAttribute('aria-valuetext',label);
      el.querySelector('output').textContent=label;
    }
    function moveMap(ev){
      const box=mapBox(),tr=track(box),slider=$('gxMap')?.querySelector('[role=slider]');
      if(!tr||!slider)return;
      const r=slider.querySelector('canvas').getBoundingClientRect(),{content,visible}=plot(box);
      const w=box.clientWidth-tr.previousElementSibling.offsetWidth;
      box.scrollLeft=(ev.clientX-r.left)/r.width*tr.clientWidth-w/2;
      box.scrollTop=(ev.clientY-r.top)/r.height*content-visible/2;
      viewport();
    }
    function overview(){
      watch?.disconnect();cancelAnimationFrame(frame);$('gxMap')?.remove();
      const box=mapBox(),tr=track(box);
      if(!prefs.map||!tr)return;
      const end=+tr.dataset.minutes;
      const el=document.createElement('div');el.id='gxMap';
      el.innerHTML=`<div class="gxScale"><b>${ui.split?(box.id==='plScroll'?'上段':'下段'):''}全体図</b>
        <span>${time(0)}</span><output></output><span>${time(end)}</span></div>
        <div class="gxMapPlot" role="slider" tabindex="0" aria-label="全体図の表示範囲。矢印キーで移動" aria-valuemin="0" aria-valuemax="${end}">
        <canvas aria-hidden="true"></canvas><i></i></div>`;
      q('.plKey').before(el);
      const slider=el.querySelector('[role=slider]');
      slider.addEventListener('pointerdown',ev=>{
        if(ev.button||!ev.isPrimary)return;
        panning=ev.pointerId;slider.setPointerCapture(panning);moveMap(ev);
      });
      slider.addEventListener('pointermove',ev=>{if(panning===ev.pointerId)moveMap(ev);});
      for(const name of ['lostpointercapture','pointercancel','pointerup'])slider.addEventListener(name,()=>{panning=null;});
      slider.addEventListener('keydown',ev=>{
        const dx=Math.max(24,(box.clientWidth-tr.previousElementSibling.offsetWidth)/2);
        const change={ArrowLeft:[-dx,0],ArrowRight:[dx,0],ArrowUp:[0,-56],ArrowDown:[0,56],Home:[-box.scrollWidth,0],End:[box.scrollWidth,0]}[ev.key];
        if(change){ev.preventDefault();box.scrollBy(...change);}
      });
      watch=new ResizeObserver(()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(mapCanvas);});
      watch.observe(slider);watch.observe(box);
      // Resetting two differently sized rows can keep their total unchanged.
      box.querySelectorAll('.swTrack[data-minutes]').forEach(row=>watch.observe(row));
      mapCanvas();
    }

    function full(enabled){
      if(enabled===prefs.full)return;
      const button=q('[data-gx=full]');
      prefs.full=enabled;
      root.classList.toggle('gxFull',enabled);
      document.documentElement.classList.toggle('gxLock',enabled);
      if(button){
        button.setAttribute('aria-pressed',String(enabled));
        button.querySelector('span').textContent=enabled?'全画面解除':'全画面';
      }
      if(enabled){
        fullY=window.scrollY;
        if(document.fullscreenEnabled&&!document.fullscreenElement){
          // Keep dialogs and context menus in the same document top layer.
          document.documentElement.requestFullscreen().then(()=>{
            native=true;
            if(!prefs.full&&document.fullscreenElement===document.documentElement){
              native=false;document.exitFullscreen().catch(()=>{});
            }
          }).catch(()=>{}); // Embedded viewers can still use the whole window.
        }
      }else{
        if(native&&document.fullscreenElement===document.documentElement)document.exitFullscreen().catch(()=>{});
        native=false;window.scrollTo(window.scrollX,fullY);
      }
      if(button)button.focus({preventScroll:true});
      hideCross();hideTip();chain();viewport();
    }
    const dismiss=()=>{hideCross();hideTip();chain();};
    document.addEventListener('fullscreenchange',()=>{
      if(native&&!document.fullscreenElement)full(false);
      dismiss();
    });
    document.addEventListener('keydown',ev=>{
      if(root.inert||root.hidden||ev.isComposing||ev.defaultPrevented||$('gtMenu')||q('.moving'))return;
      if(ev.key==='Escape'&&(tip||prefs.full)){
        ev.preventDefault();
        if(prefs.full)full(false);else dismiss();
      }
      if(ev.key==='Tab'&&prefs.full){
        const items=Array.from(q('.plChart').querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]'))
          .filter(n=>n.getClientRects().length);
        const i=items.indexOf(document.activeElement);
        if(items.length&&(i<0||ev.shiftKey&&i===0||!ev.shiftKey&&i===items.length-1)){
          ev.preventDefault();items[ev.shiftKey?items.length-1:0].focus();
        }
      }
    },true);
    root.addEventListener('click',ev=>{
      const b=ev.target.closest('[data-gx]');
      if(!b||root.inert)return;
      const k=b.dataset.gx;
      if(k==='full'){full(!prefs.full);return;}
      prefs[k]=!prefs[k];b.setAttribute('aria-pressed',String(prefs[k]));
      if(k==='map'){
        overview();
        const el=$('gxMap');
        if(el&&!prefs.full){
          const delta=el.getBoundingClientRect().bottom-innerHeight+6;
          if(delta>0)window.scrollBy(0,Math.min(delta,Math.max(0,b.getBoundingClientRect().top-8)));
        }
      }
      dismiss();
    });
    root.addEventListener('wheel',wheel,{passive:false});
    root.addEventListener('pointermove',ev=>{
      if(root.inert||ev.buttons||ev.pointerType==='touch'||$('gtMenu'))return;
      show(ev.target.closest(selector));cross(ev);
    });
    root.addEventListener('focusin',ev=>{if(ev.target.matches(selector+':focus-visible'))show(ev.target);});
    root.addEventListener('focusout',ev=>{if(ev.target===hover)dismiss();});
    root.addEventListener('pointerleave',dismiss);
    root.addEventListener('pointerdown',dismiss,true);
    root.addEventListener('scroll',ev=>{
      if(ev.target.classList?.contains('gtScroller')){viewport();dismiss();}
    },true);
    window.addEventListener('blur',dismiss);
    window.addEventListener('resize',dismiss);
    window.addEventListener('scroll',dismiss,{passive:true});
    function before(){
      watch?.disconnect();cancelAnimationFrame(frame);hideTip();hideCross();
      marked=null;panning=null;
    }
    function after(reveal){
      if(!q('.plChart')||reveal)full(false);
      const actions=q('.gxTools');
      if(!actions)return;
      const legend=document.createElement('div');
      legend.id='gxLegend';legend.hidden=true;
      q('.gtActions').after(legend);
      chain();overview();
    }
    function view(){
      const {wheel,chain,cross,map}=prefs;
      return {wheel,chain,cross,map};
    }
    return {buttons,before,after,view,setView:value=>Object.assign(prefs,value)};
  }
  return {setup,request,outcome,relatives,preview};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=GanttExplore;
