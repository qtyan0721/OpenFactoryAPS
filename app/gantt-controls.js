'use strict';
// One selection shared by both panes. The journal is authoritative for
// undo/redo, including after refresh and on a second workstation.
function createGanttControls({$,root,e,explore,btn,button,toggle,select,run,render,get,getLog,role,canPlan,
    simulate,save,time,span,selectWork,context,stage,remember,ui,modes}){
  let marked=new Set(),multi=false,anchor='',drag=null,grip=null,suppress=false;
  let menu,previous,origin;
  const assist=GanttAssist.setup({$,root,e,get,context,canPlan,span,time,button,marked:()=>marked,choose:mark});
  const preview=GanttExplore.preview({$,context,get,simulate,canPlan,time,span});
  const active=()=>$('plWorkspace')&&!root.hidden&&!root.inert;
  const movable=t=>canPlan()&&Gantt.movable(get(),t);
  function reset(){assist.clearNote();marked.clear();multi=false;anchor='';closeMenu();}
  function mark(ids){
    const {shown}=context();
    const allowed=new Set(shown.filter(movable).map(t=>t.w.id));
    marked=new Set(ids.filter(i=>allowed.has(i)));
    if(!marked.size)throw Error('表示中に移動できる未着手作業がありません。');
    multi=true;anchor=[...marked][0];
    selectWork(anchor);render();
  }
  function focus(id,ev={},bar){
    const {model,current}=context(),t=model.by.get(id);
    const range=ev.shiftKey&&bar?.closest('.plGrid');
    if((ev.ctrlKey||ev.metaKey||multi||range)&&movable(t)){
      if(range){
        const ids=[...new Set([...range.querySelectorAll('.swBar[draggable="false"]')].map(b=>b.dataset.id))];
        const first=ids.indexOf(anchor||current?.w.id),last=ids.indexOf(id);
        if(first>=0&&last>=0){
          if(!ev.ctrlKey&&!ev.metaKey)marked.clear();
          ids.slice(Math.min(first,last),Math.max(first,last)+1).forEach(k=>marked.add(k));
        }else marked.add(id);
      }else{
        if(!marked.size&&anchor&&anchor!==id&&bar&&!multi)marked.add(anchor);
        if(marked.has(id))marked.delete(id);else marked.add(id);
        anchor=marked.size?id:'';
      }
    }else if(!multi&&!ev.ctrlKey&&!ev.metaKey&&!range){reset();if(bar&&movable(t))anchor=id;}
    selectWork(id);render();
  }
  function canReverse(action){
    const v=get(),target=v.plan_history[action];
    if(!canPlan()||!target)return false;
    return role()==='publisher'||getLog()[target-1]?.actor===v.actor;
  }
  function tools(){
    const {current,shown}=context();
    const history=get().plan_history;
    const undo=(op,label,key)=>`<button type="button" data-op="pl-${op}" data-id="" aria-label="${label}" title="${label}　${key}　${history[op]?'変更 #'+history[op]:'対象なし'}" ${canReverse(op)?'':'disabled'}>${label[0]}<span>${label.slice(2)}</span></button>`;
    const splitMode=ui.mode===ui.other?(ui.mode==='machine'?'person':'machine'):ui.other;
    return `<div class="gtActions">
      ${button('menu','作業操作 ▾',current?.w.id||'','',!current)}
      ${canPlan()?toggle('multi','複数選択'+(marked.size?' '+marked.size:''),'',multi||marked.size>0):''}
      ${toggle('switch','上下分割','split',ui.split)}
      ${ui.split?select('plOther','下段',Object.entries(modes).filter(([k])=>k!==ui.mode),splitMode):''}
      ${toggle('switch','工程待ち','wait',ui.wait)}
      ${assist.buttons()}${explore.buttons()}
      <div class="gtUndo">${undo('undo','↶ 元に戻す','Ctrl+Z')}${undo('redo','↷ やり直す','Ctrl+Y')}</div>
    </div><div role="status" id="gaInfo" hidden></div>${multi||marked.size?`<div class="gtBatch" id="gtBatch">
      <b>${marked.size} 作業選択</b>${button('all','表示分を選択','','',!shown.some(movable))}
      <label>移動量 <input type="number" id="gtMinutes" step="1" min="1" max="44640" value="30"> 分</label>
      ${button('shift','← 前倒し','-1','',!marked.size)+button('shift','後ろ倒し →','1','',!marked.size)}
      ${button('priority','特急を試算','','',!marked.size)+button('clearMarks','選択解除','','swLink')}
    </div>`:''}`;
  }
  function closeMenu(restore=false){
    if(!menu)return;
    menu.remove();menu=null;
    if(restore)previous?.focus({preventScroll:true});
    previous=null;
  }
  function openMenu(id,b,x,y){
    closeMenu();
    const {model}=context(),t=model.by.get(id);
    if(!t)return;
    const rect=b.getBoundingClientRect();
    previous=b;origin=rect;
    menu=document.createElement('div');
    menu.id='gtMenu';menu.setAttribute('role','menu');
    menu.setAttribute('aria-label',id+' の操作');
    const setting=get().state.rules?.overrides.find(o=>o.id===id);
    const canUnpin=setting?.pin&&t.w.baseline&&t.w.baseline[0]>=get().state.rules.freeze;
    const batch=marked.has(id)&&marked.size>1;
    const ids=batch?[...marked]:[id],n=batch?ids.length+'作業':'この作業';
    const group=model.runs.get(t.w.run)||[t];
    const adjacent=key=>[...new Set(group.flatMap(part=>[...part[key]]))].filter(x=>x.r.a!=null);
    const prev=adjacent('inputs').sort((a,b)=>b.r.b-a.r.b)[0];
    const next=adjacent('outputs').sort((a,b)=>a.r.a-b.r.a)[0];
    const shift=(op,label)=>button(op,label,id,'gaPair',!ids.every(k=>movable(model.by.get(k))));
    menu.innerHTML=`<div>${e(id)}　${e(t.w.spec.name)}<small>${span(t.r.a,t.r.b)}　${e(Gantt.label(t.r))}</small></div>
       ${button('diagnose','この製番の遅れを分析',id,'gaMain')}
       ${button('locate','この作業に移動',id)}
       ${prev?button('locate','← 前工程　'+prev.w.id,prev.w.id):''}
       ${next?button('locate','→ 後工程　'+next.w.id,next.w.id):''}
       ${button('related','前後工程と待ち時間',id)}
       ${canPlan()?`<div class="gaHeading">${n}の開始下限を試算</div><div class="gaHalf">
          ${shift('earlier','← 30分前')+shift('later','30分後 →')}</div>`:''}
       ${button('orderMark','この製番の未着手を選択',id,'gaBreak',!canPlan())}
       ${button('mark',marked.has(id)?'選択から外す':'複数選択に追加',id,'',!movable(t))}
       ${marked.size?button('clearMarks','選択をすべて解除（'+marked.size+'件）'):''}
       ${button('priority',setting?.urgent?'特急を解除して試算':'特急にして試算',id,'',!movable(t))}
       ${button('pin',setting?.pin?'固定を解除して試算':'基準に固定して試算',id,'',!canPlan()||!t.w.baseline||!get().route_lanes[id]||(!movable(t)&&!canUnpin))}
       ${btn('work','作業・実績を開く',id)}${btn('lot','製造履歴を開く',t.w.outputs[0])}`;
    menu.querySelectorAll('button').forEach(el=>el.setAttribute('role','menuitem'));
    root.appendChild(menu);
    menu.style.left=Math.max(4,Math.min(x??rect.left,innerWidth-menu.offsetWidth-6))+'px';
    menu.style.top=Math.max(4,Math.min(y??rect.bottom,innerHeight-menu.offsetHeight-6))+'px';
    requestAnimationFrame(()=>menu?.querySelector('button:enabled')?.focus({preventScroll:true}));
  }
  root.addEventListener('contextmenu',ev=>{
    const bar=ev.target.closest('.swBar');
    if(!active()||!bar)return;
    ev.preventDefault();openMenu(bar.dataset.id,bar,ev.clientX,ev.clientY);
  });
  document.addEventListener('pointerdown',ev=>{if(menu&&!menu.contains(ev.target))closeMenu();},true);
  root.addEventListener('click',ev=>{
    if(menu?.contains(ev.target)&&ev.target.closest('button:enabled'))closeMenu();
  },true);
  window.addEventListener('resize',()=>closeMenu());
  // Scroll notifications can arrive after a click that brought a button into view.
  document.addEventListener('scroll',ev=>{
    if(!menu||menu.contains(ev.target))return;
    const rect=previous.getBoundingClientRect();
    if(Math.abs(origin.top-rect.top)>1||Math.abs(origin.left-rect.left)>1)closeMenu();
  },true);
  document.addEventListener('keydown',ev=>{
    if(!active()||ev.isComposing||ev.defaultPrevented)return;
    if(menu){
      if(ev.key==='Escape'||ev.key==='Tab'){closeMenu(true);if(ev.key==='Escape')ev.preventDefault();}
      else if(['ArrowDown','ArrowUp','Home','End'].includes(ev.key)){
        ev.preventDefault();
        const items=[...menu.querySelectorAll('button:enabled')],i=items.indexOf(document.activeElement);
        items[ev.key==='Home'?0:ev.key==='End'?items.length-1:(i+(ev.key==='ArrowDown'?1:-1)+items.length)%items.length].focus();
      }
      return;
    }
    if(ev.target.closest('input,select,textarea,[contenteditable]'))return;
    const bar=ev.target.closest('.swBar');
    if((ev.key==='ContextMenu'||ev.shiftKey&&ev.key==='F10')&&bar){
      ev.preventDefault();openMenu(bar.dataset.id,bar);return;
    }
    if(ev.key==='Escape'){
      if(drag){clearDrag();return;}
      if(marked.size||multi){reset();render();}
      return;
    }
    if(!(ev.ctrlKey||ev.metaKey)||ev.altKey||ev.repeat)return;
    const key=ev.key.toLowerCase();
    if(key==='z'||key==='y'){
      const op=key==='y'||ev.shiftKey?'redo':'undo';
      ev.preventDefault();
      if(canReverse(op))run(()=>reverse(op));
    }
  });
  async function reverse(op){
    if(!canReverse(op))throw Error('戻せる計画変更がありません。');
    const target=get().plan_history[op],cmd={type:op+'_plan',target},after=simulate(cmd);
    const note=op==='undo'?'元に戻す':'やり直す';
    const who=getLog()[target-1]?.actor||'';
    const info=impact(get(),after);
    if(confirm('計画条件の変更 #'+target+'（'+who+'）を'+note+'操作を記録しますか？\n'+info)){
      await save(cmd,'変更 #'+target+' を対象に「'+note+'」を記録しました。実績と基準計画は維持しています。');
    }
  }
  function impact(v,next){
    const a=Planning.score(v),b=Planning.score(next,v),diff=Planning.differences(v,next);
    return '変更 '+b.changed+' 作業　未割付 '+b.blocked+' 件\n納期超過 '+a.late+' → '+b.late+' 件　遅れ '+a.minutes+' → '+b.minutes+' 分'+
      (diff.worse.length?'\n納期悪化　'+diff.worse.map(([,o])=>o.id).join('、'):'');
  }
  function act(op,id,b){
    const {model,shown}=context(),v=get();
    if(op==='undo'||op==='redo')return reverse(op);
    if(op==='menu')return openMenu(id,b);
    if(op==='diagnose')return assist.analyze(id);
    if(!canPlan())throw Error('計画担当の権限が必要です。');
    switch(op){
      case 'multi':if(multi||marked.size)reset();else multi=true;return render();
      case 'clearMarks':reset();return render();
      case 'all':return mark(shown.map(t=>t.w.id));
      case 'orderMark':return mark(shown.filter(t=>t.key===model.by.get(id)?.key).map(t=>t.w.id));
      case 'mark':return focus(id,{ctrlKey:true});
      case 'earlier':case 'later':{
        const ids=marked.has(id)?[...marked]:[id],delta=op==='earlier'?-30:30;
        return stage(Gantt.batch(v,model,ids,delta),ids.length+' 作業の開始下限を変更',delta<0?'30分前倒し':'30分後ろ倒し');
      }
      case 'shift':{
        const n=Number($('gtMinutes').value);
        if(!Number.isSafeInteger(n)||n<=0)throw Error('移動量には正の整数分を入力してください。');
        const delta=Number(id)*n;
        return stage(Gantt.batch(v,model,[...marked],delta),marked.size+' 作業を一括移動',n+' 分'+(delta<0?'前倒し':'後ろ倒し'));
      }
      case 'priority':case 'pin':{
        const ids=id?[id]:[...marked];
        const field=op==='pin'?'pin':'urgent',value=!id||!v.state.rules?.overrides.find(o=>o.id===id)?.[field];
        const edits=ids.map(id=>({id,[field]:value}));
        return stage(edits,id||ids.length+' 作業',(op==='pin'?'基準に固定':'特急指定')+(value?'':'を解除'));
      }
    }
  }
  function allowed(target,ids,v){
    if(!target)return false;
    if(target.dataset.worker)return ids.every(id=>Gantt.qualified(v,context().model.by.get(id)).includes(target.dataset.worker));
    return target.hasAttribute('data-lane')&&ids.every(id=>v.route_lanes[id]?.includes(+target.dataset.lane));
  }
  function clearDrag(){
    if(drag){
      for(const b of drag.bars){b.style.transform='';b.classList.remove('moving');}
      root.querySelectorAll('.plTarget,.plCanDrop').forEach(el=>el.classList.remove('plTarget','plCanDrop'));
      preview.stop();
      if(drag.moved){
        suppress=true;setTimeout(()=>{suppress=false;},110);
      }
      drag=null;
    }
  }
  function ratio(n){
    ui.ratio=Math.max(25,Math.min(75,Math.round(n)));
    const pane=$('gtPanes');
    pane.style.setProperty('--top',ui.ratio+'%');
    $('gtGrip').setAttribute('aria-valuenow',ui.ratio);
  }
  function dropTarget(ev,d){
    const t=document.elementFromPoint(ev.clientX,ev.clientY)?.closest('.swTrack[data-minutes]');
    return t?.closest('.plGrid')===d.grid?t:null;
  }
  root.addEventListener('pointerdown',ev=>{
    if(ev.button!==0||!ev.isPrimary||!active())return;
    if(ev.target.closest('#gtGrip')){
      const rect=$('gtPanes').getBoundingClientRect();
      grip={y:rect.top,h:rect.height,pointer:ev.pointerId};$('gtGrip').setPointerCapture(ev.pointerId);return;
    }
    const b=ev.target.closest('.swBar[draggable="false"]');
    if(!b||!canPlan())return;
    const track=b.closest('.swTrack'),grid=b.closest('.plGrid'),id=b.dataset.id;
    const ids=marked.has(id)?[...marked]:[id];
    const bars=[...grid.querySelectorAll('.swBar')].filter(b=>ids.includes(b.dataset.id));
    drag={b,id,ids,bars,track,grid,x:ev.clientX,y:ev.clientY,unit:+track.dataset.minutes/track.clientWidth,
      pointer:ev.pointerId,revision:get().revision,start:context().model.by.get(id).r.a};
    b.setPointerCapture(ev.pointerId);
  });
  root.addEventListener('pointermove',ev=>{
    if(grip?.pointer===ev.pointerId){ratio(100*(ev.clientY-grip.y)/grip.h);return;}
    if(drag?.pointer!==ev.pointerId)return;
    const dx=ev.clientX-drag.x,vertical=drag.track.hasAttribute('data-lane')||drag.track.hasAttribute('data-worker');
    const dy=vertical?ev.clientY-drag.y:0;
    if(!drag.moved&&Math.max(Math.abs(dx),Math.abs(dy))<5)return;
    if(!drag.moved){
      drag.grid.querySelectorAll('.swTrack[data-minutes]').forEach(t=>t.classList.toggle('plCanDrop',allowed(t,drag.ids,get())));
      const note=document.createElement('div');note.id='gtDragNote';root.appendChild(note);
    }
    drag.moved=true;
    for(const b of drag.bars){
      b.classList.add('moving');b.style.transform='translate('+dx+'px,'+(b===drag.b?dy:0)+'px)';
    }
    root.querySelector('.plTarget')?.classList.remove('plTarget');
    const target=dropTarget(ev,drag),ok=allowed(target,drag.ids,get());
    if(ok)target.classList.add('plTarget');
    preview.update(drag,target,ev.clientX,ev.clientY);
  });
  for(const name of ['pointercancel','lostpointercapture'])root.addEventListener(name,ev=>{
    if(grip?.pointer===ev.pointerId){grip=null;remember();}
    if(drag?.pointer===ev.pointerId)clearDrag();
  });
  root.addEventListener('click',ev=>{
    if(suppress&&ev.target.closest('.swBar')){ev.preventDefault();ev.stopImmediatePropagation();suppress=false;}
  },true);
  root.addEventListener('pointerup',ev=>{
    if(grip?.pointer===ev.pointerId){grip=null;remember();return;}
    if(drag?.pointer!==ev.pointerId)return;
    const d=drag,target=dropTarget(ev,d);clearDrag();
    if(!d.moved||!target)return;
    run(async()=>{
      const v=get(),{model}=context();
      if(!canPlan()||v.revision!==d.revision)throw Error('最新版の作業を確認してください。');
      const spec=GanttExplore.request(d,target,ev.clientX,v,time);
      if(!spec)return;
      const {delta,resource,detail}=spec;
      const edits=Gantt.batch(v,model,d.ids,delta,resource);
      if(d.ids.length>1)return stage(edits,d.ids.length+' 作業を一括移動',detail);
      const cmd=Planning.condition(v,edits),next=simulate(cmd);
      const r=next.schedule.find(x=>x.id===d.id);
      if(!next.valid_forecasts||Planning.differences(v,next).lost.length)throw Error('未割付または勤務外の作業が発生します。計画は変更していません。');
      const msg=(v.state.rules?'':'初めての計画条件保存で31日間の計画と着手時の照合が有効になります。\n')+d.id+'　'+detail+' を設定しますか？\n再計算後　'+
        [v.lanes[r.lane],Gantt.label(r),span(r.a,r.b)].filter(Boolean).join('　')+'\n'+impact(v,next);
      if(confirm(msg))await save(cmd,d.id+' の'+detail+' を設定しました。',()=>selectWork(d.id));
    });
  });
  root.addEventListener('keydown',ev=>{
    if(ev.target.id!=='gtGrip'||!['ArrowUp','ArrowDown','Home','End'].includes(ev.key))return;
    ev.preventDefault();ratio(ev.key==='Home'?25:ev.key==='End'?75:ui.ratio+(ev.key==='ArrowUp'?-5:5));remember();
  });
  function selection(){return {ids:[...marked],multi,anchor};}
  function restore(saved){marked=new Set(saved.ids);multi=saved.multi;anchor=saved.anchor;}
  return {act,tools,focus,reset,selection,restore,assist,marked:id=>marked.has(id),before:()=>{assist.before();closeMenu();clearDrag();grip=null;}};
}
