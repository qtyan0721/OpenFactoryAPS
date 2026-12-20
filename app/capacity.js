'use strict';
// Staged edits use the same replay as a real write. No new event is saved
// until the user has reviewed the recalculated plan and chosen to apply it.
function createCapacityUI({$,root,e,btn,input,select,tbl,empty,num,time,span,text,timeInput,parseTime,
  get,simulate,render,choose,save,canPlan,run,announce,engines}){
  const sample=/*rules*/null;
  const defaults=()=>({shifts:[],stops:[],holidays:[],workers:[],processes:[],changes:[],overrides:[],freeze:0});
  const current=()=>structuredClone(get().state.rules||defaults());
  const groups={calendar:'操業時間・停止',resources:'設備・資格・治工具',setup:'段取り時間',priority:'特急・固定・開始下限'};
  const button=(op,title,id='',cls='',disabled=false)=>btn('cap-'+op,title,id,cls,disabled);
  let draft=null,section='calendar',focus='',compared=null;
  const row=(view,id)=>view.schedule.find(r=>r.id===id);
  const reset=()=>{draft=null;compared=null;focus='';};
  const card=(title,info,form,table='')=>`<section class="card swBlock capCard"><div class="swPad"><h2>${title}</h2>
    <p>${info}</p>${canPlan()&&form?'<div class="swLine capForm">'+form+'</div>':''}</div>${table}</section>`;
  function list(key,titles,cells){
    if(!rules()[key].length)return '';
    return tbl([...titles,''],rules()[key].map((v,i)=>'<tr>'+cells(v).map(t=>'<td>'+e(t)+'</td>').join('')+
      '<td>'+(canPlan()?button('remove','削除',key+'/'+i,'swLink'):'')+'</td></tr>').join(''));
  }
  const rules=()=>draft?.state.rules||get().state.rules||defaults();
  const lane=m=>get().lanes[m];
  const machine=(id,title='設備')=>select(id,title,get().state.catalog.machines.map((m,i)=>[i,m.code+'　'+m.name]));
  const code=(id,title,v='')=>input(id,title,v,'text','maxlength="32" spellcheck="false"');
  const flag=(id,title,value)=>`<label><input type="checkbox" id="${id}" ${value?'checked':''}> ${title}</label>`;
  const day=d=>d?'＋'+d+'日':'当日';
  function calendar(){
    return card('勤務帯','設備ごとに毎日繰り返します。休憩の前後に分けて登録してください。未設定の設備は24時間操業です。',
      machine('cLane')+timeInput('cStart','開始',0)+timeInput('cEnd','終了',240)+button('add','勤務帯を追加','shifts'),
      list('shifts',['設備','操業開始','操業終了','時間'],v=>[lane(v.lane),time(v.start),time(v.end),v.end-v.start+' 分']))+
    card('設備停止・保全','段取り開始から加工完了まで連続して入る時間帯を探します。停止が重なる分は一度だけ差し引きます。',
      machine('cStopLane')+timeInput('cOff','停止開始',get().state.clock)+timeInput('cOn','復旧予定',get().state.clock+60)+
      input('cReason','停止理由','定期点検','text','maxlength="48"')+button('add','停止を追加','stops'),
      list('stops',['設備','停止期間','理由'],v=>[lane(v.lane),span(v.start,v.end),v.reason]))+
    card('全設備の休日','生産日は当日08:00から翌08:00までです。日付の代わりに起点からの日数で指定します。',
      select('cHoliday','生産日',Array.from({length:31},(_,i)=>[i,day(i)]),1)+button('add','休日を追加','holidays'),
      list('holidays',['生産日','休止期間'],v=>[day(v),span(v*1440,(v+1)*1440)]));
  }
  function resources(){
    const processes=Object.keys(get().state.masters).map(k=>[k,k+'　'+get().state.masters[k].at(-1).name]);
    const machines=get().state.catalog.machines;
    return card('作業者と保有資格','資格コードを半角カンマで区切ります。氏名の代わりに作業者IDを使用します。同じIDを指定すると内容を置き換えます。',
      code('cWorker','作業者ID')+input('cSkills','資格コード（複数可）')+button('add','作業者を設定','workers'),
      list('workers',['作業者','保有資格'],v=>[v.id,v.skills.join('、')]))+
    card('工程ごとの資源','全工程版に共通です。標準設備と代替設備から完了が早い設備を選びます。指定した資格者1名と治工具1点を作業中ずっと占有します。空欄は制約なしです。',
      processes.length?select('cProcess','工程',processes)+code('cSkill','必要資格')+code('cTool','治工具ID')+
      `<details class="capAlts"><summary>代替設備を選ぶ</summary>${machines.map((m,i)=>flag('cAlt'+i,e(m.code+'　'+m.name))).join('')}</details>`+
      button('add','工程条件を設定','processes'):'',
      processes.length?list('processes',['工程','代替設備','資格','治工具'],v=>[v.code,v.alternatives.map(lane).join('、')||'—',v.skill||'—',v.tool||'—']):empty('工程を登録すると設定できます。'));
  }
  function setup(){
    return card('設備別の段取り時間','品種コードの既定値は工程コードです。「特急・固定・開始下限」で作業別に品種を指定できます。逆順は別に登録します。初回、同一品種、未登録の組は0分です。',
      machine('cChange')+code('cFrom','切替前の品種')+code('cTo','切替後の品種')+
      input('cMinutes','段取り（分）',15,'number','min="0" max="720"')+button('add','段取りを設定','changes'),
      list('changes',['設備','切替前','切替後','段取り'],v=>[lane(v.lane),v.from,v.to,v.minutes+' 分']));
  }
  function priority(){
    const pending=get().state.work.filter(w=>w.start===null);
    const t=pending.find(w=>w.id===focus)||pending[0];
    const o=rules().overrides.find(v=>v.id===t?.id);
    const lanes=t&&(draft||get()).route_lanes[t.id];
    return card('作業単位の調整','特急は前工程も優先します。ランの開始下限・特急・固定は全搭載作業に適用します。ランの品種はレシピコードです。固定は確定時刻・設備・担当・治工具・品種・段取りを守ります。開始下限には工程の指定とここでの指定のうち遅い方を使います。',
      t?select('cJob','未着手作業',pending.map(w=>[w.id,w.id+'　'+w.spec.name]),t.id)+code('cFamily','品種（省略可）',o?.family)+
      timeInput('cEarliest','開始下限',o?.earliest||0)+(lanes?select('cLaneOverride','設備指定',[['','自動'],...lanes.map(m=>[m,lane(m)])],o?.lane??''):'')+flag('cUrgent','特急',o?.urgent)+flag('cPin','基準計画に固定',o?.pin)+button('add','作業条件を設定','overrides'):'',
      t?list('overrides',['作業','品種','開始下限','設備','特急','固定'],v=>[v.id,v.family||'工程コード',time(v.earliest),v.lane==null?'自動':lane(v.lane),v.urgent?'特急':'—',v.pin?'固定':'—']):empty('未着手の作業がありません。'))+
    card('凍結期間','基準計画の開始が指定時刻より前の未着手作業をまとめて固定します。解除するには当日08:00を指定してください。',
      timeInput('cFreeze','凍結の終了',rules().freeze)+button('add','凍結を設定','freeze'),
      `<p class="swPad">${rules().freeze?'当日08:00 〜 '+time(rules().freeze)+' 未満':'凍結なし'}</p>`);
  }
  function measures(view){
    const tasks=view.schedule.filter(r=>r.status==='pending');
    const due=new Map(view.state.work.map(w=>[w.id,w.due]));
    const joined=new Set(Object.values(view.state.runs).flatMap(run=>run.slots.slice(1).map(s=>s.work)));
    const late=tasks.map(r=>Math.max(0,r.b-due.get(r.id)));
    const s=Planning.score(view);
    return [s.blocked,s.unknown,s.late,s.minutes,late.filter(Boolean).length,
      late.reduce((a,b)=>a+b,0),tasks.reduce((s,r)=>s+(joined.has(r.id)?0:r.setup),0),tasks.length?time(Math.max(...tasks.map(r=>r.b))):'—'];
  }
  function metrics(views,buttons=false){
    return tbl(['計算案','未割付','納期不明','納期超過','納期遅れ（分）','作業期限超過','作業遅れ（分）','段取り（分）','未着手の最終完了',''],
      views.map(([name,v])=>`<tr><td>${name}</td>${measures(v).map((k,i)=>`<td class="${i<4&&k?'bad':''}">${k}</td>`).join('')}
        <td>${buttons?(get().method===v.method?'表示中':button('choose','ガントで確認',v.method,'swLink')):''}</td></tr>`).join(''));
  }
  function preview(){
    if(!draft)return '';
    const changes=draft.schedule.filter(r=>{
      const old=row(get(),r.id);
      return ['lane','a','b','setup','worker','tool','locked','family','reason'].some(k=>r[k]!==old[k]);
    });
    const show=r=>e(r.reason||[lane(r.lane),span(r.a,r.b),r.family,r.setup?'段取'+r.setup+'分':'',r.worker,r.tool,r.locked?'固定':''].filter(Boolean).join('　'));
    return `<div class="card swBlock capPreview"><div class="swBetween swPad"><h2>試算中　変更 ${changes.length} 件</h2>
       <div class="swLine">${button('discard','試算を破棄')}${button('apply','条件を保存して再計算','','primary')}</div></div>
       ${metrics([['保存済み',get()],['変更案',draft]])}
       ${changes.length?`<details class="swPad"><summary>変更される作業を見る</summary>${tbl(['作業','保存済み','変更案'],changes.map(r=>`<tr><td>${e(r.id)}</td><td>${show(row(get(),r.id))}</td><td>${show(r)}</td></tr>`).join(''))}</details>`:''}</div>`;
  }
  function view(){
    const v=get();
    return `<div class="swHeading"><div><h1>計画条件</h1><p>勤務帯・停止は当日08:00が起点です。翌日02:00は「+1 02:00」と入力します。コードは半角英大文字・数字・ハイフン・下線を使います。</p></div>
      <div class="swLine">${canPlan()&&v.seed==='ready'&&!v.revision?button('sample','点検と特急の例を試す','','primary'):''}
      ${btn('tab','生産計画へ','board')}</div></div>
      <div class="swLine capTabs">${Object.entries(groups).map(([k,t])=>button('group',t,k,k===section?'picked':'')).join('')}</div>
      ${!v.state.rules?'<div class="swHint">初回の保存で31日間の計画と、着手時の開始下限・設備条件の照合が有効になります。条件をすべて削除しても照合は継続します。</div>':''}
      ${preview()}${({calendar,resources,setup,priority})[section]() }
      <p class="swBlock">${canPlan()?'設定後に試算します。「条件を保存して再計算」でまとめて反映します。基準計画の確定は別操作です。':'閲覧専用です。'}</p>`;
  }
  function stage(v){
    draft=simulate(get().method,{type:'rules',rules:v});
    render();
    $('swContent').scrollIntoView({block:'start'});
  }
  function add(v,id){
    const n=k=>num($(k)),csv=k=>text(k).split(',').map(v=>v.trim());
    function set(item,match){v[id]=v[id].filter(x=>!match(x));v[id].push(item);}
    switch(id){
      case 'shifts':v.shifts.push({lane:n('cLane'),start:parseTime('cStart'),end:parseTime('cEnd')});break;
      case 'stops':v.stops.push({lane:n('cStopLane'),start:parseTime('cOff'),end:parseTime('cOn'),reason:text('cReason')});break;
      case 'holidays':v.holidays.push(n('cHoliday'));v.holidays.sort((a,b)=>a-b);break;
      case 'freeze':v.freeze=parseTime('cFreeze');break;
      case 'changes':{
        const lane=n('cChange'),from=text('cFrom'),to=text('cTo');
        set({lane,from,to,minutes:n('cMinutes')},x=>x.lane===lane&&x.from===from&&x.to===to);break;
      }
      case 'workers':set({id:text('cWorker'),skills:csv('cSkills')},x=>x.id===text('cWorker'));break;
      case 'processes':{
        const alternatives=get().lanes.map((_,i)=>i).filter(i=>$('cAlt'+i).checked);
        set({code:text('cProcess'),alternatives,skill:text('cSkill')||null,tool:text('cTool')||null},x=>x.code===text('cProcess'));break;
      }
      case 'overrides':{
        focus=text('cJob');
        set({id:focus,lane:$('cLaneOverride')?.value?+text('cLaneOverride'):null,family:text('cFamily')||null,earliest:parseTime('cEarliest'),urgent:$('cUrgent').checked,pin:$('cPin').checked},x=>x.id===focus);break;
      }
    }
  }
  function action(op,id){
    switch(op){
      case 'compare':
        compared=compared?null:Object.entries(engines).map(([key,name])=>[name,key===get().method?get():simulate(key)]);
        return render();
      case 'choose':return choose(id);
      case 'group':section=id;return render();
      case 'discard':draft=null;return render();
    }
    if(!canPlan())throw Error('計画担当の権限が必要です。');
    const v=structuredClone(rules());
    if(op==='sample')return stage(sample);
    if(op==='add'){add(v,id);return stage(v);}
    if(op==='remove'){
      const [key,i]=id.split('/');v[key].splice(+i,1);return stage(v);
    }
    if(op==='apply'&&draft){
      const blocked=measures(draft)[0];
      if(blocked&&!confirm('未割付が '+blocked+' 件あります。条件を保存して、割付を見直しますか？'))return;
      return save({type:'rules',rules:v},'計画条件を保存しました。基準計画は変更していません。');
    }
  }
  function change(el){
    if(el.id==='cJob'){focus=el.value;render();}
    if(el.id==='cProcess'){
      const v=rules().processes.find(p=>p.code===el.value);
      $('cTool').value=v?.tool||'';$('cSkill').value=v?.skill||'';
      get().lanes.forEach((_,i)=>$('cAlt'+i).checked=!!v?.alternatives.includes(i));
    }
  }
  // Horizontal edits change a lower bound. Show the actual decoded result
  // before accepting because a break, predecessor or setup can move it again.
  let drag=null,suppress=false;
  root.addEventListener('pointerdown',ev=>{
    const b=ev.target.closest('.swBar[draggable="false"]');
    if(!b||ev.button!==0||!ev.isPrimary||!canPlan())return;
    const track=b.closest('.swTrack');
    drag={b,id:b.dataset.id,x:ev.clientX,y:ev.clientY,track,unit:+track.dataset.minutes/track.clientWidth,pointer:ev.pointerId,revision:get().revision};
    b.setPointerCapture(ev.pointerId);
  });
  function clear(){
    if(drag){drag.b.style.transform='';drag.b.classList.remove('moving');
      root.querySelectorAll('.plTarget,.plCanDrop').forEach(el=>el.classList.remove('plTarget','plCanDrop'));}
    drag=null;
  }
  root.addEventListener('pointermove',ev=>{
    if(drag?.pointer!==ev.pointerId)return;
    const dx=ev.clientX-drag.x,dy=drag.track.hasAttribute('data-lane')?ev.clientY-drag.y:0;
    if(!drag.moved&&Math.max(Math.abs(dx),Math.abs(dy))<5)return;
    const allowed=get().route_lanes[drag.id];
    if(!drag.moved)root.querySelectorAll('.swTrack[data-lane]').forEach(t=>t.classList.toggle('plCanDrop',allowed.includes(+t.dataset.lane)));
    drag.moved=true;
    drag.b.classList.add('moving');
    drag.b.style.transform='translate('+dx+'px,'+dy+'px)';
    root.querySelector('.plTarget')?.classList.remove('plTarget');
    document.elementFromPoint(ev.clientX,ev.clientY)?.closest('.plCanDrop')?.classList.add('plTarget');
  });
  root.addEventListener('pointercancel',clear);
  root.addEventListener('lostpointercapture',clear);
  root.addEventListener('click',ev=>{if(suppress){ev.preventDefault();ev.stopImmediatePropagation();suppress=false;}},true);
  root.addEventListener('pointerup',ev=>{
    if(drag?.pointer!==ev.pointerId)return;
    const d=drag,target=document.elementFromPoint(ev.clientX,ev.clientY)?.closest('.swTrack[data-minutes]');
    clear();
    if(!d.moved)return;
    suppress=true;setTimeout(()=>{suppress=false;},150);
    run(async()=>{
      const v=get(),r=row(v,d.id);
      if(!canPlan()||v.revision!==d.revision||!r||r.locked||r.status!=='pending')throw Error('対象作業を再確認してください。');
      if(!target)return;
      const edit={id:d.id},labels=[];
      if(target!==d.track){
        const m=+target.dataset.lane;
        if(!v.route_lanes[d.id]?.includes(m))throw Error('この工程で使用できない設備です。計画は変更していません。');
        edit.lane=m;labels.push('設備 '+lane(m));
      }
      if(Math.abs(ev.clientX-d.x)>=5){
        edit.earliest=Math.max(0,Math.round((r.a+(ev.clientX-d.x)*d.unit)/5)*5);
        labels.push('開始下限 '+time(edit.earliest));
      }
      if(!labels.length)return;
      const cmd=Planning.condition(v,[edit]);
      const after=simulate(v.method,cmd),next=row(after,d.id);
      const a=Planning.score(v),b=Planning.score(after,v),diff=Planning.differences(v,after);
      const msg=(v.state.rules?'':'初回の条件保存で、31日間の計画と開始下限の照合が有効になります。\n')+d.id+'　'+labels.join('　')+' を設定しますか？\n再計算後　'+
        (next.reason||lane(next.lane)+'　'+span(next.a,next.b))+'\n変更 '+b.changed+' 作業　未割付 '+b.blocked+' 件\n納期超過 '+a.late+' → '+b.late+' 件　遅れ '+a.minutes+' → '+b.minutes+' 分'+
        (diff.worse.length?'\n納期悪化　'+diff.worse.map(([,o])=>o.id).join('、'):'');
      if(confirm(msg))await save(cmd,d.id+' の'+labels.join('　')+' を設定しました。');

    });
  });
  return {view,reset,action,change,staged:()=>!!draft,
    comparison:()=>compared?card('未着手作業の比較','同じ履歴を4方式で再計算しています。未割付は遅れの集計から除外します。','',''+metrics(compared,true)):'',
    compareButton:()=>button('compare',compared?'比較を閉じる':'4案を比較'),
    afterRender:()=>{if($('cProcess'))change($('cProcess'));}};
}
