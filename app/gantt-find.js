'use strict';
// Search the scheduled work, not the rendered bars. A furnace run may have
// several work IDs and a single work ID may have several duties in two panes.
const GanttFind=(()=>{
  const normalize=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/取り出し|取出(?!し)/g,'取出し').trim();
  function index(tasks,v,{pieces,phase,skill,time,stateNames}){
    return tasks.map(t=>{
      const {w,r,order}=t;
      const fields=[w.id,w.ticket,w.order,w.spec.code,w.spec.name,w.run,order?.customer,
        v.lanes[r.lane],skill(v,t),stateNames[r.status],...(r.a==null?[]:[time(r.a),time(r.b)]),...w.inputs,...w.outputs].map(normalize);
      const duties=r.a==null?[]:pieces(r).map(d=>({
        worker:d.worker,a:d.a,b:d.b,phase:d.phase,title:phase(d),
        text:normalize([d.worker,phase(d),time(d.a),time(d.b)].join(' '))
      }));
      return {id:w.id,fields,text:fields.join(' '),duties,start:r.a};
    });
  }
  function matches(rows,query){
    const words=normalize(query).split(/\s+/).filter(Boolean);
    const times=words.filter(w=>/^\d{1,2}:\d{2}$/.test(w));
    const found=[];
    for(const row of rows){
      let rank=0;
      const rest=words.filter(word=>{
        const exact=row.fields.indexOf(word);
        if(exact>=0)rank+=exact===0?8:4;
        else if(row.fields[0].startsWith(word))rank+=2;
        return !row.text.includes(word);
      });
      // Keep worker and phase together. A handover is not an assignment of
      // every phase to every person who took part in the operation.
      let duty=-1;
      if(rest.length){
        // An endpoint may also be the beginning or end of the whole job.
        // In a worker/phase search it must belong to that same duty.
        duty=row.duties.findIndex(d=>rest.every(word=>d.text.includes(word))&&times.every(w=>d.text.includes(w)));
        if(duty<0)continue;
      }
      found.push({row,duty,rank});
    }
    return found.sort((a,b)=>b.rank-a.rank||(a.row.start??Infinity)-(b.row.start??Infinity));
  }
  const limit=24;
  function picker({entries,query,initial,model,v,e,time,span,stateNames}){
    const dlg=document.createElement('dialog');
    dlg.id='gfDialog';
    dlg.setAttribute('aria-labelledby','gfTitle');
    dlg.innerHTML=`<header><div><h2 id="gfTitle">作業を探す</h2>
      <p>全作業から検索します。選ぶと周囲の作業も一緒に表示します。</p></div>
      <button type="button" data-close aria-label="検索を閉じる">閉じる</button></header>
      <div class="gfBox"><input id="gfQuery" type="search" placeholder="製番・指示番号・作業・設備・担当者・ロット" autofocus
        aria-label="ガントの作業を探す" aria-controls="gfResults" aria-describedby="gfHelp" autocomplete="off" maxlength="160">
      <div id="gfHelp">空白で条件を追加できます。例「E1 取出し」「P02 09:10」</div></div>
      <div class="gfCount"><strong id="gfCount" role="status"></strong><span id="gfPage"></span></div>
      <ol id="gfResults"></ol><footer><span>↑ ↓ で選択　Enter で移動　Esc で閉じる</span>
      <button type="button" data-page="-1">前のページ</button><button type="button" data-page="1">次のページ</button></footer>`;
    const find=s=>dlg.querySelector(s);
    const input=find('#gfQuery'),list=find('#gfResults');
    input.value=query;
    let results=matches(entries,query),cursor=Math.max(0,results.findIndex(x=>x.row.id===initial));
    const card=({row,duty},i)=>{
      const {w,r}=model.by.get(row.id);
      const order=w.order&&w.order!==w.ticket?'　指示 '+e(w.order):'';
      const status=r.a==null?'未割付　'+e(r.reason||'作業の詳細を確認'):span(r.a,r.b)+'　'+e(v.lanes[r.lane]);
      const parts=row.duties.map((d,k)=>`<button type="button" data-item="${i}" data-duty="${k}" class="gfDuty${k===duty?' gfBest':''}">
        <b>${e(d.title)}</b> ${e(d.worker)}　${span(d.a,d.b)}</button>`).join('');
      return `<li data-row="${i}" class="${i===cursor?'gfActive':''}">
        <button type="button" class="gfPick" data-item="${i}" data-duty="${duty}">
          <span><b>${e(w.id)}</b>　${e(w.spec.name)} <small>${e(w.spec.code)} 第${e(w.revision)}版</small>
          <small>製番 ${e(w.ticket)}${order}　${e(stateNames[r.status])}</small></span>
          <span class="gfTime">${status}</span><span aria-hidden="true">›</span></button>
        ${parts?'<div class="gfPhases">'+parts+'</div>':''}</li>`;
    };
    const count=()=>{
      find('#gfCount').textContent=results.length?results.length+'件中 '+(cursor+1)+'件目　'+results[cursor].row.id:'該当する作業はありません';
    };
    function draw(){
      const start=Math.floor(cursor/limit)*limit,end=Math.min(start+limit,results.length);
      list.innerHTML=results.length?results.slice(start,end).map((hit,n)=>card(hit,n+start)).join(''):
        '<li class="gfEmpty">検索語を短くするか、製番や設備名を確認してください。</li>';
      count();
      find('#gfPage').textContent=results.length>limit?(start+1)+' – '+end+'件を表示':'';
      find('[data-page="-1"]').disabled=start===0;
      find('[data-page="1"]').disabled=end===results.length;
      dlg.querySelectorAll('[data-page]').forEach(b=>b.hidden=results.length<=limit);
      list.scrollTop=0;
    }
    function point(i){
      if(!results.length)return;
      const prior=cursor;
      cursor=(i+results.length)%results.length;
      if(Math.floor(prior/limit)!==Math.floor(cursor/limit))draw();
      else{
        list.querySelector('.gfActive')?.classList.remove('gfActive');
        list.querySelector('[data-row="'+cursor+'"]').classList.add('gfActive');
        count();
      }
      list.querySelector('.gfActive .gfPick')?.scrollIntoView({block:'nearest'});
    }
    const choice=new Promise(resolve=>{
      const pick=(i,duty)=>{
        if(!results[i])return;
        results[i].duty=duty;
        resolve({query:input.value,results,i,duty});
      };
      dlg.addEventListener('cancel',()=>resolve(null));
      dlg.addEventListener('close',()=>resolve(null));
      dlg.addEventListener('click',ev=>{
        const b=ev.target.closest('button');
        if(!b)return;
        if(b.hasAttribute('data-close'))return resolve(null);
        if(b.dataset.page){
          point((Math.floor(cursor/limit)+Number(b.dataset.page))*limit);
          input.focus({preventScroll:true});return;
        }
        pick(+b.dataset.item,+b.dataset.duty);
      });
      input.addEventListener('input',()=>{
        results=matches(entries,input.value);
        cursor=0;draw();
      });
      input.addEventListener('keydown',ev=>{
        if(ev.isComposing||ev.keyCode===229||ev.altKey||ev.ctrlKey||ev.metaKey)return;
        if(ev.key==='Enter'){ev.preventDefault();pick(cursor,results[cursor]?.duty);}
        if(['ArrowDown','ArrowUp'].includes(ev.key)){ev.preventDefault();point(cursor+(ev.key==='ArrowUp'?-1:1));}
        if(ev.key==='Escape'){ev.preventDefault();resolve(null);}
      });
    });
    document.body.append(dlg);
    draw();dlg.showModal();input.select();point(cursor);
    return choice.finally(()=>{if(dlg.open)dlg.close();dlg.remove();});
  }

  // Mouse panning starts only on empty chart space. Leave task drags, the
  // split handle, load cells, touch scrolling and text editing to their owners.
  function attachPan(root){
    let drag=null;
    root.addEventListener('pointerdown',ev=>{
      if(ev.pointerType!=='mouse'||ev.button!==0||!ev.isPrimary||root.inert||ev.target.closest('button,input,select,a'))return;
      const box=ev.target.closest('.gtScroller');
      if(!box||!ev.target.closest('.swTrack[data-minutes]'))return;
      drag={box,id:ev.pointerId,x:ev.clientX,y:ev.clientY,left:box.scrollLeft,top:box.scrollTop};
      box.setPointerCapture(ev.pointerId);
      box.classList.add('gfPan');ev.preventDefault();
    });
    root.addEventListener('pointermove',ev=>{
      if(drag?.id!==ev.pointerId)return;
      const {box,x,y,left,top}=drag;
      box.scrollLeft=left+x-ev.clientX;box.scrollTop=top+y-ev.clientY;
    });
    for(const type of ['lostpointercapture','pointercancel','pointerup'])root.addEventListener(type,ev=>{
      if(drag?.id!==ev.pointerId)return;
      drag.box.classList.remove('gfPan');drag=null;
    });
    return ()=>{drag=null;};
  }
  function setup({$,root,ui,e,get,selectWork,selected,render,context,restore,remember,lowerMode,zoomFor,span,time,stateNames}){
    let trail=null,jump=false,back=null;
    const inputs=['plFloor','plLane','plAssignee','plUrgent','plPin','gtMinutes'];
    const cancelPan=attachPan(root);
    const button=(id,label,title='')=>`<button type="button" data-op="pl-find-${id}"${title?' title="'+e(title)+'"':''}>${label}</button>`;
    function capture(){
      const pos=el=>el?[el.scrollLeft,el.scrollTop]:null;
      return {ui:{...ui},id:selected(),...context().view,
        pos:[pos($('plScroll')),pos($('plSecond')),pos($('plPane')?.querySelector('.swScroll'))],
        inputs:inputs.filter(id=>$(id)).map(id=>[id,$(id).value,$(id).checked]),
        x:window.scrollX,y:window.scrollY};
    }
    const target=()=>{
      const hit=trail.results[trail.i],t=context().model.by.get(hit.row.id);
      return {t,d:hit.row.duties[trail.duty]};
    };
    function travel(){
      const {t,d}=target();
      const orig=trail.origin.ui;
      ui.mode=orig.mode;ui.other=orig.other;
      const person=ui.mode==='person'||(ui.split&&lowerMode()==='person');
      if(d&&!person){ui.mode='person';if(ui.split)ui.other=orig.mode;}
      else if(!d&&(ui.mode==='load'||(ui.mode==='person'&&!Gantt.pieces(t.r).length)))ui.mode='machine';
      ui.daily=false;ui.zoom=orig.zoom;
      if(t.r.a!=null)ui.zoom=zoomFor(d?d.b-d.a:t.r.b-t.r.a);
      restore({query:'',filter:''});selectWork(t.w.id);
      jump=true;render();
    }
    function locate(id){
      const t=context().model.by.get(id);
      if(!t)return;
      const origin=trail?.origin||capture();
      trail={origin,query:id,results:[{row:{id,duties:[]},duty:-1}],i:0,duty:-1};
      travel();
    }
    async function act(op){
      if(op==='open'){
        const {model,view}=context();
        const origin=trail?.origin||capture(),v=get();
        const entries=index(model.tasks,v,{pieces:Gantt.pieces,phase:Gantt.phase,skill:Gantt.skill,time,stateNames});
        const pick=await picker({entries,model,query:trail?.query??view.query,initial:trail?.results[trail.i].row.id,v,e,time,span,stateNames});
        if(!pick){focus('gfOpen');return;}
        trail={origin,...pick};travel();return;
      }
      if(!trail)return;
      if(op==='back'){
        back=trail.origin;trail=null;
        Object.assign(ui,back.ui);restore(back);selectWork(back.id);render();return;
      }
      if(op==='stay'){
        trail=null;$('gfTrail')?.remove();root.querySelectorAll('.gfTarget').forEach(b=>b.classList.remove('gfTarget'));
        remember();focus('gfOpen');return;
      }
      if(op==='align'){travel();return;}
      if(op==='next'||op==='prev'){
        const n=trail.results.length;
        trail.i=(trail.i+(op==='next'?1:-1)+n)%n;
        trail.duty=trail.results[trail.i].duty;
        travel();
      }
    }
    function focus(id){
      setTimeout(()=>$(id)?.focus({preventScroll:true}),0);
    }
    function bar(){
      if(!trail)return '';
      const {t,d}=target(),n=trail.results.length,orig=trail.origin;
      const details=d?'<span>'+e(d.title)+' '+e(d.worker)+'</span>　<span>'+span(d.a,d.b)+'</span>':
        t.r.a==null?'未割付　'+e(t.r.reason||''):'<span>'+span(t.r.a,t.r.b)+'</span>';
      return `<div id="gfTrail" role="region" aria-label="検索した作業">
        <button type="button" id="gfBack" data-op="pl-find-back" title="移動前の選択・絞り込み・表示位置に戻す（Esc）">↶ 元の位置へ</button>
        <div class="gfCaption" role="status"><small>${trail.i+1} / ${n} 件　検索先${orig.query||orig.filter?'　元の絞り込みに戻れます':''}</small>
        <div><b>${e(t.w.id)}　${e(t.w.spec.name)}</b>　${details}</div></div>
        <div class="gfSteps">${n>1?button('prev','前へ','Shift + F3')+button('next','次へ','F3'):''}
        ${button('align','再表示','検索した作業の位置に移動')}${button('stay','検索終了','今の位置で検索を終了')}</div></div>`;
    }
    function center(box,t,d){
      if(!box||t.r.a==null)return;
      const person=box.dataset.mode==='person',order=box.dataset.mode==='order';
      const id=order||!t.w.run?t.w.id:get().state.runs[t.w.run].slots[0].work;
      const row=Array.from(box.querySelectorAll('.swBar')).find(b=>b.dataset.id===id&&(!person||!d||
        (+b.dataset.begin===d.a&&+b.dataset.end===d.b&&b.closest('.swTrack').dataset.worker===d.worker)));
      const frame=box.getBoundingClientRect(),track=box.querySelector('.swTrack[data-minutes]');
      if(!track)return;
      const head=track.previousElementSibling.offsetWidth;
      // A person can be present only during setup and unloading. Center an
      // actual duty if the middle of the operation falls in an unattended gap.
      const mid=d?(d.a+d.b)/2:person&&row?(+row.dataset.begin + +row.dataset.end)/2:(t.r.a+t.r.b)/2;
      box.scrollLeft=track.clientWidth*mid/+track.dataset.minutes-(box.clientWidth-head)/2;
      if(!row)return;
      if(!d||person)row.classList.add('gfTarget');
      const rect=row.getBoundingClientRect(),axis=box.querySelector('.swAxis').offsetHeight;
      box.scrollTop+=rect.top-frame.top+rect.height/2-(box.clientHeight+axis)/2;
    }
    function after(){
      cancelPan();
      if(!$('plWorkspace')){reset();return;}
      if(back){
        const snap=back;back=null;
        [$('plScroll'),$('plSecond'),$('plPane')?.querySelector('.swScroll')].forEach((el,i)=>{
          if(el&&snap.pos[i])el.scrollTo(...snap.pos[i]);
        });
        for(const [id,value,checked] of snap.inputs)if($(id)){
          $(id).value=value;if($(id).type==='checkbox')$(id).checked=checked;
        }
        window.scrollTo(snap.x,snap.y);focus('gfOpen');
      }else if(trail&&jump){
        jump=false;
        const {t,d}=target();
        center($('plScroll'),t,d);center($('plSecond'),t,d);
        const section=$('gfTrail'),box=$('gtPanes')||$('plScroll');
        if(section){
          const chart=section.closest('.plChart'),top=chart.getBoundingClientRect().top;
          const bottom=box?.getBoundingClientRect().bottom??section.getBoundingClientRect().bottom;
          // Keep the toolbar and the detail heading in view when both fit.
          if(top<0||bottom>innerHeight){
            const anchor=bottom-top+16<=innerHeight?chart:section;
            window.scrollBy(0,anchor.getBoundingClientRect().top-8);
          }
        }
        focus('gfBack');
      }
    }
    function reset(){
      if(trail)Object.assign(ui,trail.origin.ui);
      trail=null;back=null;jump=false;cancelPan();
    }
    document.addEventListener('keydown',ev=>{
      if(root.hidden||root.inert||!$('gfOpen')?.getClientRects().length||$('gtMenu')||ev.defaultPrevented||ev.isComposing||ev.ctrlKey||ev.metaKey||ev.altKey||
         ev.target.closest('input,textarea,select,[contenteditable]')||root.querySelector('.moving,.gfPan'))return;
      const op=ev.key==='/'?'open':!trail?'':ev.key==='Escape'?'back':ev.key==='F3'&&trail.results.length>1?(ev.shiftKey?'prev':'next'):'';
      if(!op)return;
      ev.preventDefault();
      if(!ev.repeat)root.querySelector('[data-op="pl-find-'+op+'"]')?.click();
    },true);
    return {act,locate,after,bar,reset,active:()=>!!trail};
  }
  return {index,matches,setup};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=GanttFind;
