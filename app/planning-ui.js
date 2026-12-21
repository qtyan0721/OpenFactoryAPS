'use strict';
function createPlanningUI({$,root,e,btn,run,getLog,role,select,tbl,empty,time,span,timeInput,parseTime,workLink,jumpLot,capacity,
    get,selected,selectWork,save,canPlan,render,announce,summary,tag,delta,stateNames,simulate}){
  const {modes,colors,labels,sorts,presets}=BoardViews;
  const status={done:1,running:2,pending:0,blocked:3};
  const prefs='OpenFactoryAPS.board.preferences';
  const ui=BoardViews.board(null,true);
  let hasPreferences=false,previousView=null;
  try{
    const saved=JSON.parse(localStorage.getItem(prefs));
    Object.assign(ui,BoardViews.board(saved,true));
    hasPreferences=typeof saved?.mode==='string'&&Object.hasOwn(modes,saved.mode);
  }catch{/* browser storage is optional */}
  function remember(){if(finder.active())return;try{localStorage.setItem(prefs,JSON.stringify(ui));}catch{}}
  let settings=false;
  let source='',model,current,keys,shown,filter='',query='',tab='list',trial=null,choice=0;
  let links=[],personView,staffDay=-1;
  let scroll={x:0,y:0,second:0},pan=null,resetScroll=false,reveal=false;
  const compareRows=()=>tab==='recovery'?trial?.results[choice]?.moves||[]:[];
  function reset(seed){
    controls.assist.clear();finder.reset();trial=null;controls.reset();if(tab==='recovery')tab='list';
    if(seed!==source){
      previousView=null;
      controls.assist.cleanRows();
      if(!source){
        const initial=BoardViews.startup();
        if(initial){setView(initial);hasPreferences=true;}
      }
      if(['staff','workforce'].includes(seed)&&source){ui.mode='person';ui.other='machine';ui.daily=false;ui.zoom=0;remember();}
      if(['staff','workforce'].includes(seed)&&!source&&!hasPreferences)ui.mode='person';
      source=seed;staffDay=-1;settings=false;filter=query='';tab='list';resetScroll=true;
    }
  }
  const button=(op,label,id='',cls='',disabled=false)=>btn('pl-'+op,label,id,cls,disabled);
  const toggle=(op,label,id,on)=>`<button class="${on?'plOn':''}" data-op="pl-${op}" data-id="${e(id)}" aria-pressed="${on}">${e(label)}</button>`;
  const explore=GanttExplore.setup({$,root,e,get,ui,remember,render,time,span,stateNames,context:()=>({model,current})});
  const controls=createGanttControls({$,root,e,explore,btn,button,toggle,select,run,render,get,getLog,role,canPlan,simulate,
    save,time,span,selectWork,stage,remember,ui,modes,context:()=>({model,current,shown})});
  const lowerMode=()=>ui.other===ui.mode?(ui.mode==='machine'?'person':'machine'):ui.other;
  const finder=GanttFind.setup({$,root,ui,e,get,selectWork,selected,render,span,time,stateNames,remember,lowerMode,
    context:()=>({model,view:{query,filter,tab,settings,staffDay,selection:controls.selection()}}),
    restore:s=>{
      query=s.query;filter=s.filter;
      if(s.selection){
        controls.restore(s.selection);tab=s.tab==='recovery'&&!trial?'list':s.tab;settings=s.settings;staffDay=s.staffDay;
      }else controls.reset();
    },
    zoomFor:minutes=>{
      // Use actual scale steps; enlarge a short assignment without changing
      // the start/end instants or adding an artificial minimum duration.
      while(ui.zoom<4&&minutes*71/horizon(get()).unit<34)ui.zoom++;
      return ui.zoom;
    }
  });
  const margin=o=>o.margin==null?'<b class="bad">見込不明</b>':o.margin<0?`<b class="bad">${-o.margin} 分遅れ</b>`:`<b class="ok">余裕 ${o.margin} 分</b>`;
  const printed=t=>t.w.order||t.w.ticket;

  function captureView(){
    return BoardViews.clean({board:ui,density:root.dataset.density,size:controls.assist.dimensions(),tools:explore.view()});
  }
  function setView(view,rows){
    Object.assign(ui,view.board);
    root.dataset.density=view.density;
    controls.assist.setSize(view.size,rows);
    explore.setView(view.tools);
  }
  // Only preserve these fields on a synchronous layout change. Loading
  // a different work item, role or revision must use its own fresh inputs.
  function redrawLayout(){
    const fields=['plFloor','plLane','plAssignee','plUrgent','plPin','gtMinutes'];
    const draft=fields.map($).filter(Boolean).map(el=>[el.id,el.value,el.checked]);
    render();
    for(const [id,value,checked] of draft){
      const el=$(id);
      if(el){el.value=value;if(el.type==='checkbox')el.checked=checked;}
    }
  }
  function viewButton(){
    return `<button id="pvOpen" type="button" data-op="pl-views" aria-haspopup="dialog"
      ${finder.active()?'disabled title="作業検索から戻ると切り替えられます"':'title="業務別の切り替えと表示設定の保存"'}>
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="1" y="2" width="14" height="12" rx="1"/><path d="M6 2v12M6 8h9"/></svg>業務ビュー</button>`;
  }
  async function chooseView(){
    if(finder.active())return;
    const currentView=captureView();
    const result=await BoardViews.open({e,current:currentView,canReturn:!!previousView});
    if(!result)return;
    const {assist}=controls;
    const next=result.reset?BoardViews.standard(['staff','workforce'].includes(source)?{mode:'person'}:{}):
      result.back?previousView.view:result.view;
    const rows=result.back?previousView.rows:undefined;
    previousView=result.reset||result.back?null:{view:currentView,rows:assist.rowSizes()};
    setView(next,rows);
    pan=current?.r.a??0;
    redrawLayout();
    try{
      if(result.reset){
        for(const k of [prefs,PlanDisplay.key,assist.sizeKey])localStorage.removeItem(k);
      }else{
        localStorage.setItem(prefs,JSON.stringify(ui));
        localStorage.setItem(PlanDisplay.key,next.density);
        localStorage.setItem(assist.sizeKey,JSON.stringify(next.size));
      }
    }catch{
      announce(result.reset?'保存ビューを削除しましたが、基本設定が残っている可能性があります。':
        '表示を切り替えました。基本設定の一部を保存できませんでした。');
    }
  }
  const hue=t=>ui.color==='status'?status[t.r.status]:ui.color==='due'?(t.order.margin==null?7:t.late?3:t.order.margin<30?2:1):keys.get(t.key)%8;
  const related=t=>[...(model.runs.get(t.w.run)||[t])];
  function match(t){
    const {r,w,order}=t;
    const hit=!filter||({late:t.late,wait:t.waiting,moved:t.changed,unknown:order.eta==null})[filter]||r.status===filter;
    return hit&&(!query||[w.id,w.ticket,w.order,w.spec.name,w.spec.code,order.customer,w.run,Gantt.label(r),Gantt.skill(get(),t),
      get().lanes[r.lane],...w.inputs,...w.outputs].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  }
  function counts(v){
    const s=Planning.score(v),tasks=model.tasks;
    const fields=[['','全作業',tasks.length],['done','完了',tasks.filter(t=>t.r.status==='done').length],
      ['running','着手中',tasks.filter(t=>t.r.status==='running').length],
      ['wait','入荷待ち',tasks.filter(t=>t.waiting).length],['moved','基準差異',tasks.filter(t=>t.changed).length],
      ['blocked','未割付',s.blocked],['unknown','納期不明',s.unknown],['late','納期超過',s.late,'製番 / '+s.minutes+' 分']];
    return '<div class="plStats">'+fields.map(([id,title,n,sub])=>`<button data-op="pl-filter" data-id="${id}" aria-pressed="${filter===id}" class="${['unknown','late','blocked'].includes(id)&&n?'plBad':''}"><span>${title}</span><b>${n}</b>${sub?'<small>'+sub+'</small>':''}</button>`).join('')+'</div>';
  }
  function toolbar(){
    return `<div class="plTools">
     <div class="plSeg">${Object.entries(modes).map(([k,l])=>toggle('mode',l,k,ui.mode===k)).join('')}</div>
     <div class="gfTools"><button type="button" id="gfOpen" data-op="pl-find-open" title="絞り込まず作業へ移動（/）" aria-haspopup="dialog" aria-keyshortcuts="/">
       <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M12.5 12.5L18 18"/></svg>作業を探す</button>
       <input id="plSearch" type="search" aria-label="製番・設備・得意先・ロットで絞り込み" placeholder="絞り込み" title="製番・設備・担当者などで絞り込み" value="${e(query)}"></div>
     ${ui.mode==='load'?'<span class="plMuted">全作業の設備占有率</span>':select('plColor','色',Object.entries(colors),ui.color)+
       toggle('switch','基準','baseline',ui.baseline)+toggle('switch','工程線','links',ui.links)}
     ${viewButton()}
     ${toggle('settings',settings?'表示 ▴':'表示 ▾','',settings)}
     <div class="plZoom">${toggle('switch','日別','daily',ui.daily)+button('jump','実績時点')+button('zoom','−','out','',!ui.zoom||ui.daily)+button('zoom','全体','fit')+button('zoom','＋','in','',ui.zoom===4&&!ui.daily)}</div></div>
      ${settings?`<div class="plPrefs">
        ${button('preset','現場','floor')+button('preset','生産計画','planning')+button('preset','納期管理','sales')}
        ${select('plLabel','バーの表示',Object.entries(labels),ui.label)+select('plSort','行の並び',Object.entries(sorts),ui.sort)}
        <span>このブラウザーに表示設定を保存</span>${controls.assist.settings()}
      </div>`:''}`;
  }
  function horizon(v){
    let end=Math.max(300,v.state.clock);
    for(const t of model.tasks)end=Math.max(end,t.w.baseline?.[1]||0,t.r.b||0,t.order.eta||0);
    for(const [,r] of compareRows())end=Math.max(end,r.b||0);
    const base=end>14400?1440:end>5400?720:end>2160?360:end>1080?180:end>660?120:60;
    const unit=ui.daily?1440:[1440,720,360,180,120,60,30,15,10,5].slice([1440,720,360,180,120,60].indexOf(base))[ui.zoom];
    const day=unit===1440;
    const max=day?Math.ceil(end/unit)*unit:Math.max(end,Math.min(Planning.end,(Math.ceil(end/base)+1)*base));
    const bins=[];
    for(let a=0;a<max;){
      const b=Math.min(max,a+unit);
      bins.push({a,b,label:day?(a?'+'+(a/1440)+'日 08時':'当日 08時'):time(a)});a=b;
    }
    return {max,bins,unit};
  }
  // Expand the selected route, including coupled wafers, only in the view.
  function displayRows(v,mode){
    const rows=[],visible=new Set(shown);
    if(mode==='person'){
      for(const row of personView.rows){
        Planning.pack(row.bars).forEach((bars,i)=>rows.push({...row,bars,subtrack:i,
          name:i?row.name+' ／ '+(i+1):row.name,base:i?[]:row.base}));
      }
    }
    else if(mode==='order'){
      for(const [key,group] of model.groups){
        const tasks=group.filter(t=>visible.has(t));
        if(!tasks.length)continue;
        const tracks=Planning.pack(tasks.filter(t=>t.r.a!=null));
        tracks.forEach((bars,i)=>rows.push({name:printed(tasks[0]),key,bars,group:tasks,
          sub:i?'並行 '+(i+1):tasks[0].order.customer||tasks[0].w.ticket,
          base:i?[]:tasks,order:tasks[0].order}));
      }
    }else{
      const lanes=new Set(),alternates=new Map();
      for(const {w} of shown)if(v.route_lanes[w.id])alternates.set(w.spec.code,v.route_lanes[w.id]);
      for(const {r,w} of shown){
        lanes.add(w.spec.lane);
        for(const id of alternates.get(w.spec.code)||[])lanes.add(id);
        lanes.add(r.lane);
        if(w.baseline)lanes.add(w.baseline_lane);
      }
      for(const [,r] of compareRows())if(visible.has(model.by.get(r.id)))lanes.add(r.lane);
      const seen=new Set();
      for(const lane of lanes){
        if(v.lanes[lane]==null)continue;
        const bars=(model.machines.get(lane)||[]).filter(t=>related(t).some(k=>visible.has(k)));
        const base=shown.filter(({w})=>{
          if(!w.baseline||w.baseline_lane!==lane||w.baseline_run&&seen.has(w.baseline_run))return false;
          if(w.baseline_run)seen.add(w.baseline_run);
          return true;
        });
        rows.push({name:v.lanes[lane],lane,bars,base});
      }
    }
    if(ui.sort==='name')rows.sort((a,b)=>a.name.localeCompare(b.name,'ja',{numeric:true}));
    if(ui.sort==='margin'||ui.sort==='due'){
      const key=o=>o[ui.sort]??-Infinity;
      const rank=r=>r.order?key(r.order):Math.min(...r.bars.map(t=>key(t.order)));
      rows.sort((a,b)=>rank(a)-rank(b));
    }
    return rows;
  }
  function heat(lane,bin,u){
    const {used,available,pct,conflict,setup}=u;
    const label=pct==null?'休':pct+'%';
    const name=lane===null?'設備計':get().lanes[lane];
    const title=name+'　'+span(bin.a,bin.b)+'　'+used+' / '+available+' 分　段取り '+setup+' 分'+(conflict?'　稼働外・超過あり':'');
    const color=conflict?'red':pct==null?'off':pct>=95?'amber':pct>=75?'deep':pct>=45?'mid':pct?'low':'';
    return `<button type="button" class="plHeat ${color}" title="${e(title)}" aria-label="${e(title)}" data-op="pl-heat" data-id="${lane??''},${bin.a},${bin.b}" style="flex:${bin.b-bin.a}">${conflict?'! ':''}${label}</button>`;
  }
  function graph(v,mode,secondary=false){
    if(!shown.length)return empty('該当する作業がありません。検索条件を解除してください。');
    const {max,bins,unit}=horizon(v);
    const rows=displayRows(v,mode),pct=m=>100*m/max+'%',place=(a,b)=>`left:${pct(a)};width:${pct(b-a)}`;
    const load=mode==='load',people=mode==='person',resource=mode==='machine',physical=people||resource;
    const suffix=secondary?'B':'A';
    if(people&&!rows.length)return empty('「計画条件」→「設備・資格・治工具」で作業者と必要資格を設定してください。');
    const linked=Planning.chain(current,model.runs);
    const positions=new Map(),totals=bins.map(()=>({used:0,available:0,conflict:false,setup:0}));
    const height=load?53:56;
    const clock=`<i class="swClock" style="left:${pct(v.state.clock)}"></i>`;
    const due=o=>o.due<=max&&o.due>=0?`<i class="plDue" style="left:${pct(o.due)}" title="顧客納期 ${time(o.due)}"></i>`:'';
    const title=people?'担当 ／ 作業時間':mode==='order'?'製番 ／ 得意先':'設備 ／ 負荷率';
    const head=`<div class="swLane swAxis"><div class="swMachine">${title}${controls.assist.grip('width')}</div><div class="swTrack">${bins.map(x=>`<div class="plTick" style="${place(x.a,x.b)}">${x.label}</div>`).join('')}
      <span class="plNow" style="left:${pct(v.state.clock)}">${time(v.state.clock)}</span>${current?due(current.order):''}</div></div>`;
    const body=rows.map((item,i)=>{
      const {name,lane,bars,base,sub,key,order,person}=item;
      const active=people?Gantt.actors(current?.r).includes(person):lane==null?key===current?.key:lane===current?.r.lane;
      const u=people?Gantt.utilization(item,0,max):lane==null?null:Planning.utilization(model,v.closed,lane,0,max);
      const subtitle=people&&item.subtrack?'<small>同時監視</small>':people?`<small>${e((item.helper?'応援 ':'')+(item.skills.join(' · ')||'過去の担当'))}</small><span class="gtUsed">${u.used}分 ${item.hasShift&&u.pct!=null?' / '+u.pct+'%':''}</span>`:u?`<div class="plGauge"><i><i style="width:${Math.min(u.pct||0,100)}%"></i></i>${u.pct==null?'休':u.pct+'%'}</div>`:`<small>${e(sub)}</small>`;
      let inside='';
      if(people){
        inside=(item.extra||[]).filter(([a])=>a<max).map(([a,b])=>`<span class="wfExtra" title="残業可能　${span(a,b)}" style="${place(a,Math.min(b,max))}"></span>`).join('');
        inside+=item.closed.filter(([a])=>a<max).map(([a,b])=>`<span class="swClosed" title="勤務外・不在 ${span(a,b)}" style="${place(a,Math.min(b,max))}"></span>`).join('');
      }else if(u){
        const cells=bins.map((bin,j)=>{
          const cell=Planning.utilization(model,v.closed,lane,bin.a,bin.b);
          const total=totals[j];
          total.used+=cell.used;total.available+=cell.available;total.setup+=cell.setup;total.conflict ||=cell.conflict;
          return load?heat(lane,bin,cell):'';
        });
        if(load)inside=cells.join('');
        else inside=v.closed[lane].filter(([a])=>a<max).map(([a,b])=>`<span class="swClosed" title="非稼働 ${span(a,b)}" style="${place(a,Math.min(b,max))}"></span>`).join('');
      }
      if(!load){
        if(ui.baseline)inside+=base.filter(t=>t.w.baseline).map(({w})=>`<span class="swBaseline" title="${e(w.baseline_run||w.id)}　確定 ${span(...w.baseline)}" style="${place(...w.baseline)}"></span>`).join('');
        for(const t of bars){
          const {w,r}=t;
          const members=physical?related(t.source||t):[t];
          const cycle=physical&&w.run;
          const picked=members.includes(current);
          const lit=ui.links&&members.some(t=>linked.has(t));
          const text=cycle?cycle+' ×'+members.length:({
            auto:t.duty?((r.b-r.a)/unit<.22?'':(r.b-r.a)/unit<.66?w.id:Gantt.phase(t.duty)+' '+w.id):physical?printed(t):w.spec.name,worker:Gantt.label(r)||'—',job:w.id,ticket:w.ticket,step:w.spec.name,
            lane:v.lanes[r.lane],start:time(r.a),end:time(r.b)
          })[ui.label];
          const mark=r.locked?'◆':r.status==='done'?'✓':r.status==='running'?'▶':'';
          const label=[cycle||w.id,w.spec.name,v.lanes[r.lane],t.duty?Gantt.phase(t.duty):null,t.duty?r.worker:Gantt.label(r),span(r.a,r.b),stateNames[r.status],
            r.setup?'段取り '+r.setup+'分':'',r.locked?'固定':'',t.order.customer,'納期 '+time(t.order.due)].filter(Boolean).join('　');
          const move=(!t.duty||t.duty===r.team.duties[0])&&canPlan()&&!r.locked&&r.status==='pending'&&!w.run&&v.route_lanes[w.id];
          const color=members.some(t=>t.late);
          const thin=(r.b-r.a)/unit<.48;
          for(const m of members)positions.set(m,{i,t});
          inside+=`<button type="button" class="swBar ${t.duty?'wfPhase'+t.duty.phase+(t.duty.shared?' wfMonitor':''):''} ${controls.marked(w.id)?'gtMarked':''} plC${hue(t)} ${r.status} ${lit?'plLit':''} ${picked?'chosen':''} ${color?'over':''} ${thin?'plThin':''}" ${move?'draggable="false"':''} data-op="focus" data-id="${e(w.id)}" data-begin="${r.a}" data-end="${r.b}" title="${e(label)}" aria-label="${e(label)}" aria-pressed="${picked}" style="${place(r.a,r.b)}">${r.setup?`<i class="swSetup" style="width:${100*r.setup/(r.b-r.a)}%"></i>`:''}${!people&&r.team?.unload?`<i class="wfUnload" style="width:${100*r.team.unload/(r.b-r.a)}%"></i>`:''}${mark?'<i>'+mark+'</i>':''}${e(text)}</button>`;
        }
        if(ui.wait)for(const edge of links){
          if(!(people?bars.some(v=>(v.source||v)===edge.t&&v.r.a===edge.t.r.a):bars.includes(edge.t))||!(edge.minutes>0)||!linked.has(edge.t)||!linked.has(edge.pred))continue;
          const text=edge.pred.w.id+' → '+edge.t.w.id+'　待ち '+edge.minutes+' 分';
          inside+=`<span class="gtGap" title="${e(text)}" style="${place(edge.pred.r.b,edge.t.r.a)}"><i>${edge.minutes}分</i></span>`;
        }
        for(const [,r] of compareRows()){
          const m=model.by.get(r.id);
          if(r.a==null||!shown.includes(m)||item.subtrack||(!people&&(resource?r.lane!==lane:!bars.includes(m))))continue;
          if(physical&&m.w.run&&v.state.runs[m.w.run].slots[0].work!==m.w.id)continue;
          for(const seg of people?Gantt.pieces(r).filter(d=>d.worker===person):[r])
          inside+=`<span class="plProposal" style="${place(seg.a,seg.b)}" title="試算　${e(r.id)}　${e(v.lanes[r.lane])}　${e(Gantt.label(r))}　${span(r.a,r.b)}"></span>`;
        }
        inside+=clock+(order?due(order):'');
      }
      return `<div class="swLane ${active?'plActive':''}"><div class="swMachine" title="${e(name)}${u?'　'+u.used+' / '+u.available+' 分':''}"><strong>${e(name)}</strong>${subtitle}${lane!=null?controls.assist.grip('height',lane):''}</div>
       <div class="swTrack" data-minutes="${max}" ${resource?'data-lane="'+lane+'"':people?'data-worker="'+e(person)+'"':''}>${inside}</div></div>`;
    }).join('');
    const footer=people||mode==='order'?'':`<div class="swLane plTotal"><div class="swMachine">設備合計</div><div class="swTrack">${bins.map((bin,i)=>{
      const u=totals[i];u.pct=u.available?Math.round(100*u.used/u.available):null;return heat(null,bin,u);
    }).join('')}</div></div>`;
    const connectors=!load&&ui.links&&!(people&&v.workforce)?arrows(linked,positions,max,height,rows.length,suffix):'';
    const min=Math.max(640,bins.length*(ui.zoom||unit>=120?90:71));
    return `<div id="${secondary?'plSecond':'plScroll'}" data-mode="${mode}" tabindex="0" aria-label="${modes[mode]}ガント。矢印キーでスクロール" class="swScroll gtScroller ${load?'plLoad':''}"><div class="plGrid" style="min-width:calc(${min}px + var(--names));--r:${height}px;--unit:${pct(unit)}">${head}<div class="plRows">${body}${connectors}</div>${footer}</div></div>`;
  }
  function arrows(linked,positions,max,height,n,suffix){
    const path=new Map(),x=t=>Math.round(10000*t/max)/10;
    // For links spanning other lanes, use a nearby free column to avoid text.
    function corridor(first,last,preferred){
      const lo=Math.min(first,last),hi=Math.max(first,last);
      const busy=[...positions.values()].filter(p=>p.i>lo&&p.i<hi).map(({t})=>[x(t.r.a),x(t.r.b)]);
      return [preferred,...busy.flatMap(([a,b])=>[a-3,b+3])]
        .filter(k=>k>0&&k<1000&&!busy.some(([a,b])=>a<k+1&&b>k-1))
        .sort((a,b)=>Math.abs(a-preferred)-Math.abs(b-preferred))[0]??preferred;
    }
    for(const from of linked){
      const a=positions.get(from);
      if(!a)continue;
      for(const to of from.outputs){
        const b=positions.get(to);
        if(!b||!linked.has(to)||a.t===b.t)continue;
        const l=x(from.r.b),r=x(to.r.a),y=a.i*height+28,z=b.i*height+28;
        if(a.i===b.i&&r-l<8)continue;
        const turn=corridor(a.i,b.i,r-l>22?r-8:l+4);
        path.set(GanttAssist.line(l,r,y,z,turn),{from:a.i,to:b.i,l,r,turn});
      }
    }
    if(!path.size)return '';
    return `<svg class="plLinks" viewBox="0 0 1000 ${n*height}" preserveAspectRatio="none" aria-hidden="true"><defs><marker id="plArrow${suffix}" viewBox="0 0 8 8" markerWidth="5" markerHeight="5" refX="7" refY="4" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#124975"/></marker></defs>${[...path].map(([d,p])=>`<path data-ga-from="${p.from}" data-ga-to="${p.to}" data-ga-left="${p.l}" data-ga-right="${p.r}" data-ga-turn="${p.turn}" d="${d}" fill="none" stroke="#124975" stroke-width="1.65" vector-effect="non-scaling-stroke" marker-end="url(#plArrow${suffix})"/>`).join('')}</svg>`;
  }
  function detail(t){
    const {w,r,order:o}=t;
    const op=get().delivery.operations.find(x=>x.id===w.id&&!x.forecast);
    const material=op?.material.filter(m=>m.lot?.startsWith('@'))||[];
    const steps=[...Planning.chain(t,model.runs)].sort((a,b)=>(a.r.a??Infinity)-(b.r.a??Infinity));
    const route=steps.map(k=>`<button data-op="pl-locate" class="${k===t?'plStep':''}" title="${e(k.w.id)}　${e(k.w.spec.name)}　${span(k.r.a,k.r.b)}" data-id="${e(k.w.id)}">${e(k.w.spec.name)}</button>`).join('');
    return `<aside class="card plSide swSummary">
      <div class="plCustomer"><div class="swBetween"><b>製番 ${e(w.ticket)}</b>${margin(o)}</div>
      ${w.order&&w.order!==w.ticket?'<div>指示番号 '+e(w.order)+'</div>':''}
      ${o.customer&&o.customer!==w.ticket?'<strong>'+e(o.customer)+'</strong>':''}
      <div class="guiDue"><span>顧客納期 <b>${time(o.due)}</b></span><span>納入見込 <b>${o.eta==null?'未定':time(o.eta)}</b></span></div></div>
      <div class="plDetails">${summary(w,r)}
      ${ui.wait?waitSummary(t):''}
      ${material.map(m=>`<div class="plWait">${jumpLot(m.lot)}　入荷予定 ${time(m.at)}</div>`).join('')}
      ${steps.length>1?`<div class="plRoute">${route}</div>`:''}
      <div class="swLine">${btn('work','作業・実績を開く',w.id,'primary')}${btn('lot','製造履歴',w.outputs[0])}</div></div>
    </aside>`;
  }
  function adjustment(v){
    const {w,r}=current;
    const options=v.route_lanes[w.id],people=Gantt.qualified(v,current);
    if(!options||!canPlan())return '';
    const rules=v.state.rules;
    const setting=rules?.overrides.find(o=>o.id===w.id);
    const frozen=w.baseline&&w.baseline[0]<rules?.freeze;
    if(frozen)return '<div class="plAdjust">凍結期間内のため、基準計画に固定されています。</div>';
    return `<div class="plAdjust">
      <b>${e(w.id)}</b>
      ${select('plLane','設備',[['','自動'],...options.map(m=>[m,v.lanes[m]])],setting?.lane??'')}
      ${people.length?select('plAssignee',r.team?'先頭担当':'担当',[['','自動'],...people.map(k=>[k,k])],setting?.worker??''):''}
      ${timeInput('plFloor','開始下限',setting?.earliest||0)}
      <label><input type="checkbox" id="plUrgent" ${setting?.urgent?'checked':''}>特急</label>
      <label><input type="checkbox" id="plPin" ${setting?.pin?'checked':''} ${w.baseline?'':'disabled'}>基準に固定</label>
      ${button('adjust','変更を試算',w.id)}
    </div>`;
  }
  function workTable(){
    if(!shown.length)return empty('表示する作業がありません。');
    return tbl(['選択','作業','製番','工程','設備','担当','進捗','基準計画','実績・見込','完了差（基準比）','作業期限','出力ロット'],shown.map(t=>{
      const {w,r}=t;
      return `<tr class="${t===current?'sel':''}"><td>${canPlan()&&Gantt.movable(get(),t)?`<button data-op="pl-mark" data-id="${e(w.id)}" aria-label="${e(w.id)} を選択" class="gtCheck" aria-pressed="${controls.marked(w.id)}">${controls.marked(w.id)?'✓':''}</button>`:'—'}</td><td>${workLink(w.id)} ${button('locate','表示',w.id,'swLink')}</td><td>${e(w.ticket)}</td><td>${e(w.spec.name)}</td><td>${e(get().lanes[r.lane])}</td><td>${e(Gantt.label(r)||'—')}</td><td>${tag(r.status)}</td><td>${w.baseline?span(...w.baseline):'—'}</td><td>${r.reason?e(r.reason):span(r.a,r.b)}</td><td>${delta(!w.baseline||r.b==null?null:r.b-w.baseline[1])}</td><td class="${r.b>w.due?'bad':''}">${time(w.due)}</td><td>${w.outputs.map(jumpLot).join(' ')}</td></tr>`;
    }).join(''));
  }
  function deliveries(v){
    const rows=Object.values(v.delivery.orders).filter(o=>
      (filter!=='late'||o.margin<0)&&(filter!=='unknown'||o.eta==null)).sort((a,b)=>(a.margin??-Infinity)-(b.margin??-Infinity));
    if(!rows.length)return empty('該当する製番はありません。');
    return tbl(['製番','得意先','納期','完了見込','輸送等','納入見込','余裕','関連入荷'],rows.map(o=>{
      const t=model.groups.get(o.id)?.[0];
      return `<tr class="${o.id===current?.key?'sel':''}"><td>${t?button('locate',printed(t),t.w.id,'swLink'):e(o.id)+'（未指示）'}</td><td>${e(o.customer||o.ticket)}</td><td>${time(o.due)}</td><td>${time(o.finish)}</td><td>${o.shipping} 分</td><td>${time(o.eta)}</td><td>${margin(o)}</td><td>${o.supplies.map(k=>jumpLot('@'+k)).join(' ')||'—'}</td></tr>`;
    }).join(''));
  }
  const label=s=>`納期超過 ${s.late} 件 / ${s.minutes} 分　不明 ${s.unknown} 件　未割付 ${s.blocked} 件`;
  function trials(){
    if(!trial)return empty('「納期回復案」で引当変更、特急、代替設備を比較できます。');
    const {base,results,skipped,attempts,manual}=trial;
    const picked=results[choice];
    const text=`<div class="plInfo"><b>現行　${label(base)}</b>
      <p>${manual?'指定した条件で再計算しました。固定すると確定済みの設備、時刻、段取り、担当を維持します。':
        `選択製番と納期超過・見込不明の製番を対象に ${attempts} 案を単独試算。制約違反など ${skipped} 案を除外。納期不明、未割付、超過件数、遅れ合計、変更作業数、段取りの順で比較します。未指示の見込を含みます。`}</p></div>`;
    if(!picked)return text+empty('納期を改善できる単独案がありません。入荷時刻、操業時間、工程の代替設備を確認してください。');
    const comparison=tbl(['変更内容','超過製番','遅れ合計','不明','未割付','変更作業','段取り','悪化',''],results.map(({title,detail,score:s,diff},i)=>
      `<tr class="${choice===i?'sel':''}"><td><b>${e(title)}</b><br><small>${e(detail)}</small></td><td>${s.late}</td><td>${s.minutes} 分</td><td>${s.unknown}</td><td>${s.blocked}</td><td>${s.changed}</td><td>${s.setup} 分</td><td class="${diff.worse.length?'bad':''}">${diff.worse.length} 件</td><td>${button('choose',choice===i?'選択中':'比較する',String(i),'',choice===i)}</td></tr>`).join(''));
    const requested=picked.requests?.length?tbl(['対象作業','現行','開始下限の指定','試算後','担当','下限との差'],picked.requests.map(({edit,a,b})=>
      `<tr><td>${e(edit.id)}</td><td>${span(a.a,a.b)}</td><td>${time(edit.earliest)}</td><td>${span(b.a,b.b)}</td><td>${e(Gantt.label(b)||'—')}</td><td>${edit.earliest==null?'—':delta(b.a-edit.earliest)}</td></tr>`).join('')):'';
    const changes=picked.moves.length?`<details class="plMoves"><summary>変更する作業　${picked.moves.length} 件を確認</summary>${tbl(['作業','現行設備','現行の時刻','変更後の設備','変更後の時刻','担当変更','段取り差'],
      picked.moves.map(([a,b])=>`<tr><td>${button('locate',b.id,b.id,'swLink')}</td><td>${e(get().lanes[a.lane])}</td><td>${span(a.a,a.b)}</td>
      <td>${e(get().lanes[b.lane])}</td><td>${span(b.a,b.b)}</td><td>${e(a.worker||'—')} → ${e(Gantt.label(b)||'—')}</td><td>${delta(b.setup-a.setup)}</td></tr>`).join(''))}</details>`:'';
    const affected=tbl(['製番','得意先','納期','現行の納入','変更後の納入','移動','変更後の余裕'],picked.diff.changed.map(([b,o])=>
      `<tr><td>${e(o.id)}</td><td>${e(o.customer||o.ticket)}</td><td>${time(o.due)}</td><td>${time(b.eta)}</td><td>${time(o.eta)}</td><td>${delta(b.eta==null||o.eta==null?null:o.eta-b.eta)}</td><td>${margin(o)}</td></tr>`).join(''));
    return text+comparison+`<div class="swBetween plInfo"><div><b>${e(picked.title)}</b>　${e(picked.detail)}
      <p class="${picked.diff.worse.length?'bad':''}">${picked.diff.worse.length?'納期悪化　'+e(worseNames(picked.diff)):'納期超過の悪化なし'}　計画は未変更です。</p></div>
      <div class="swLine">${button('show','ガントで比較')+button('discard','試算を閉じる')+button('apply','選択案を反映','','primary',!canPlan())}</div></div>`+requested+changes+(picked.diff.changed.length?affected:'');
  }
  const worseNames=diff=>diff.worse.map(([,o])=>o.id).join('、');
  function moved(v,next){
    return next.schedule.map((r,i)=>[v.schedule[i],r]).filter(([a,b])=>
      JSON.stringify(a.team)!==JSON.stringify(b.team)||['a','b','lane','worker','tool','setup'].some(k=>a[k]!==b[k]));
  }
  function adjust(id){
    const v=get();
    if(!canPlan()||!v.route_lanes[id]||current?.w.id!==id)throw Error('未着手作業を選択してください。');
    const edit={id,lane:$('plLane').value===''?null:+$('plLane').value,earliest:parseTime('plFloor'),
      worker:$('plAssignee')?.value||null,urgent:$('plUrgent').checked,pin:$('plPin').checked};
    const detail=[v.lanes[edit.lane]||'設備自動',edit.worker?'担当 '+edit.worker:'担当自動','開始下限 '+time(edit.earliest),
      edit.urgent?'特急':'通常',edit.pin?'固定':'固定なし'].join('　');
    stage([edit],id+'　作業調整',detail);
  }
  function stage(edits,title,detail){
    const v=get();
    if(!canPlan()||!edits.length)throw Error('対象の作業を確認してください。');
    const cmd=Planning.condition(v,edits);
    const next=simulate(cmd),score=Planning.score(next,v),diff=Planning.differences(v,next);
    if(!next.valid_forecasts||diff.lost.length)throw Error('この条件では作業を割り付けられません。開始下限・設備・担当者の勤務を確認してください。');
    const requests=edits.map(edit=>({edit,a:model.by.get(edit.id).r,b:next.schedule.find(r=>r.id===edit.id)}));
    trial={manual:true,base:Planning.score(v),results:[{cmd,score,diff,moves:moved(v,next),title,detail,requests}]};
    choice=0;tab='recovery';reveal=true;render();
  }
  async function solve(){
    const v=get(),base=Planning.score(v),results=[];
    const candidates=Planning.candidates(v,current?.key,capacity);
    let skipped=0;
    announce('納期回復案を試算中です。');
    for(const candidate of candidates){
      await new Promise(ok=>setTimeout(ok,0));
      let next;
      try{next=simulate(candidate.cmd);}catch{skipped++;continue;}
      const score=Planning.score(next,v),diff=Planning.differences(v,next);
      if(!next.valid_forecasts||diff.lost.length||diff.changed.some(([b,o])=>b.eta!=null&&o.eta==null)){
        skipped++;continue;
      }
      if(score.unknown>=base.unknown&&score.blocked>=base.blocked&&score.late>=base.late&&score.minutes>=base.minutes)continue;
      results.push({...candidate,score,diff,moves:moved(v,next)});
    }
    results.sort((a,b)=>Planning.compare(a.score,b.score));
    trial={base,results,skipped,attempts:candidates.length};choice=0;
    tab='recovery';reveal=true;render();
  }
  function pane(v){
    const tabs={list:'作業一覧　'+shown.length,waits:'工程間待ち',people:'人員負荷',orders:filter==='late'?'納期超過のみ':filter==='unknown'?'見込不明のみ':'納期一覧　'+Object.keys(v.delivery.orders).length,recovery:(trial?.manual?'作業調整案':'回復案')+(trial?'　'+trial.results.length:'')};
    return `<section class="plPane card" id="plPane"><div class="plTabs">${Object.entries(tabs).map(([k,title])=>toggle('pane',title,k,tab===k)).join('')}
       ${tab==='list'?select('plFilter','作業',[['','全件'],...Object.entries(stateNames),['wait','入荷待ち'],['moved','基準差異'],['late','納期超過'],['unknown','納期不明']],filter):''}
       ${tab==='recovery'?button('solve','回復案を再試算'):''}
       ${btn('tab','納期影響を開く →','delivery','swLink')}</div>
       ${tab==='list'?workTable():tab==='orders'?deliveries(v):tab==='waits'?waitTable():tab==='people'?staffTable(v):trials()}</section>`;
  }
  function waitSummary(t){
    const edges=links.filter(x=>x.t===t||x.pred===t);
    if(!edges.length)return '';
    return `<div class="gtGapInfo"><b>工程間の待ち</b>${edges.map(edge=>{
      const from=edge.t===t,other=from?edge.pred:edge.t;
      return `<div>${from?'前':'次'}　${button('locate',other.w.spec.name,other.w.id,'swLink')}<b>${edge.minutes==null?'未定':edge.minutes+' 分'}</b></div>`;
    }).join('')}</div>`;
  }
  function waitTable(){
    const visible=new Set(shown);
    const edges=links.filter(x=>visible.has(x.t)||visible.has(x.pred));
    if(!edges.length)return empty('表示中の作業に前後工程はありません。');
    return `<p class="gtNote">前工程の完了から次の段取り開始までの経過時間です。材料待ちや休憩を含みます。複数の前工程が並行する場合は個別に表示します。</p>`+
      tbl(['製番','前工程','完了','次工程','開始','工程間待ち','基準との差'],edges.map(({pred,t,minutes})=>{
        const prev=pred.w.baseline,after=t.w.baseline;
        const diff=prev&&after&&minutes!=null?minutes-(after[0]-prev[1]):null;
        return `<tr class="${pred===current||t===current?'sel':''}"><td>${e(printed(t))}</td>
        <td>${button('locate',pred.w.id,pred.w.id,'swLink')}　${e(pred.w.spec.name)}</td><td>${time(pred.r.b)}</td>
        <td>${button('locate',t.w.id,t.w.id,'swLink')}　${e(t.w.spec.name)}</td><td>${time(t.r.a)}</td>
        <td><b>${minutes==null?'未定':minutes+' 分'}</b></td><td>${delta(diff)}</td></tr>`;
      }).join(''));
  }
  function staffTable(v){
    const {max,bins}=horizon(v);
    const days=Array.from({length:Math.min(31,Math.ceil(max/1440))},(_,i)=>[i,i?'+'+i+'日 08時から':'当日 08時から']);
    if(staffDay>=days.length)staffDay=-1;
    const from=Math.max(0,staffDay)*1440,to=staffDay<0?max:from+1440;
    const choose=select('plStaffDay','集計',[[ -1,'表示期間'],...days],staffDay);
    const periods=staffDay<0?bins:Array.from({length:24},(_,i)=>({a:from+60*i,b:from+60*(i+1)}));
    const rows=personView.rows.map(row=>{
      const u=Gantt.utilization(row,from,to);
      const w=v.state.rules?.workers.find(w=>w.id===row.person);
      const ranges=windows=>(windows||[]).map(x=>span(...x)).join(' ／ ')||'—';
      const count=new Set(row.all.filter(({r})=>Planning.overlap(r.a,r.b,from,to)>0).map(t=>t.w.id)).size;
      const peak=periods.map(b=>({...Gantt.utilization(row,b.a,b.b),...b})).filter(x=>x.used).sort((a,b)=>b.pct-a.pct)[0];
      const open=Gantt.openings(row,from,to,v.state.clock);
      const slots=open.length?`<details class="gtFree"><summary>${open.reduce((sum,[a,b])=>sum+b-a,0)} 分</summary>${open.map(([a,b])=>`<div>${span(a,b)}　${b-a} 分</div>`).join('')}</details>`:row.hasShift?'0 分':'—';
      return `<tr class="${Gantt.actors(current?.r).includes(row.person)?'sel':''}"><td><b>${e(row.person)}</b></td><td>${e(row.skills.join('・'))}</td>
        <td>${ranges(w?.shifts)}${v.workforce&&w?.profile?.roster?.length?' ※交替あり':''}</td><td>${ranges(w?.absences?.filter(([a,b])=>Planning.overlap(a,b,from,to)))}</td><td>${count}</td>
        <td>${u.used} 分</td><td>${row.hasShift?u.available+' 分':'未設定'}</td><td>${row.hasShift&&!u.conflict?u.available-u.used+' 分':'—'}</td>
        <td>${slots}</td><td class="${u.conflict?'bad':''}">${u.conflict?'勤務外あり':row.hasShift&&u.pct!=null?u.pct+'%':'—'}</td>
        <td>${peak&&row.hasShift?span(peak.a,peak.b)+'　'+(peak.pct==null?'勤務外':peak.pct+'%'):'—'}</td></tr>`;
    });
    return `<div class="gtNote">${choose}　${span(from,to)}　検索対象外を含む全作業を集計。「今後の空き」で実績時点以降の時間帯を確認できます。 ${btn('tab','勤務帯・資格の設定','capacity','swLink')}</div>`+
      (rows.length?tbl(['担当','資格','毎日の勤務帯','不在','作業数','作業時間','勤務可能','未使用','今後の空き','負荷率','負荷のピーク'],rows.join('')):empty('担当者を登録してください。'))+unassigned(true);
  }
  function unassigned(expanded=false){
    const groups=personView.notAssigned;
    const titles={record:'担当記録なし',automatic:'担当指定のない工程',blocked:'未割付'};
    const total=Object.values(groups).reduce((n,a)=>n+a.length,0);
    if(!total)return '';
    return `<details class="gtUnassigned" ${expanded?'open':''}><summary>人別ガントの行に含めない作業　${Object.entries(groups).filter(([,ts])=>ts.length).map(([key,ts])=>titles[key]+' '+ts.length+'件').join(' ／ ')}</summary>
    ${Object.entries(groups).map(([key,ts])=>ts.length?`<div><b>${titles[key]}</b>　${ts.map(t=>button('locate',t.w.id,t.w.id,'swLink')+(t.r.reason?' '+e(t.r.reason):'')).join('　')}</div>`:'').join('')}</details>`;
  }
  function charts(v){
    const lower=lowerMode();
    const workers=ui.mode==='person'||(ui.split&&lower==='person');
    const panes=ui.split?`<div id="gtPanes" style="--top:${ui.ratio}%">
      ${graph(v,ui.mode)}<div id="gtGrip" tabindex="0" role="separator" aria-label="上下の表示比率" aria-orientation="horizontal" aria-valuemin="25" aria-valuemax="75" aria-valuenow="${ui.ratio}">
       <span>${modes[ui.mode]} ↑</span><i></i><span>↓ ${modes[lower]}</span>
      </div>${graph(v,lower,true)}</div>`:graph(v,ui.mode);
    return panes+(workers?unassigned():'');
  }
  function view(){
    const v=get();
    model=Planning.index(v);current=model.by.get(selected());
    keys=new Map([...model.groups.keys()].map((k,i)=>[k,i]));
    shown=model.tasks.filter(match);
    links=Gantt.waits(model.tasks);
    personView=Gantt.people(v,model,new Set(shown));
    if(!model.tasks.length){
      if(!Object.keys(v.delivery.orders).length)return viewButton()+'<div class="swEmpty">'+btn('tab','初期設定を始める','setup','primary')+'　設備と製品を登録してから、材料の受入と製造指示へ進みます。「Excel取込」のひな形も試せます。</div>';
      tab='orders';filter=query='';return viewButton()+counts(v)+pane(v);
    }
    const legend=ui.daily?'生産日ごとに当日08:00から翌08:00までを集計。＋か全体で時間表示に戻ります。':ui.mode==='load'?'稼働可能時間に占める作業・段取りの割合。セルを選択すると該当時間の設備別ガントへ移動します。':
      (ui.color==='status'?'緑 完了　黄 着手中　青 未着手　':ui.color==='due'?'緑 余裕30分以上　黄 30分未満　赤 超過　灰 不明　':'')+
      '✓ 完了　▶ 着手中　◆ 固定　<span>━ 基準</span>　<b>━ 納期超過</b>　斜線 停止　黄帯 段取り';
    return counts(v)+`<div class="plStage" id="plWorkspace"><section class="card plChart">${toolbar()}${controls.tools()}
      ${filter||query?`<div class="plFiltered">${shown.length} / ${model.tasks.length} 作業を表示　負荷率は表示設備の全作業で計算 ${button('clear','絞り込み解除','','swLink')}</div>`:''}
      ${tab==='recovery'&&trial?.results.length?`<div class="plFiltered"><b>試算　${e(trial.results[choice].title)}</b>　${ui.mode==='load'?'負荷率は現行の値':'緑の細線が変更後の位置'}　${button('results','比較表へ','','swLink')}${button('discard','試算を閉じる','','swLink')}</div>`:''}
      ${finder.bar()}${charts(v)}<div class="plKey">空白をドラッグで移動　/ で作業を探す　${legend}${v.workforce?'　紫 取出し　橙 背景は残業枠　点線 同時監視':''}</div>${current?adjustment(v):''}</section>${current?detail(current):''}</div>`+pane(v);
  }
  function beforeRender(){
    explore.before();controls.before();
    const box=$('plScroll');
    if(box)scroll={x:box.scrollLeft,y:box.scrollTop,second:$('plSecond')?.scrollTop||0};
    if(resetScroll){scroll={x:0,y:0,second:0};resetScroll=false;}
  }
  function afterRender(){
    controls.assist.after();
    const first=$('plScroll'),second=$('plSecond');
    for(const box of [first,second]){
      if(!box)continue;
      box.scrollLeft=scroll.x;box.scrollTop=box===first?scroll.y:scroll.second;
      if(pan!=null){
        const track=box.querySelector('.swTrack[data-minutes]');
        if(track)box.scrollLeft=pan/+track.dataset.minutes*track.clientWidth-(box.clientWidth-track.offsetLeft)/3;
      }
      if(pan!=null||ui.split){
        const anchor=box.querySelector('.chosen')||box.querySelector('.plActive');
        if(anchor){
          const dy=anchor.getBoundingClientRect().top-box.getBoundingClientRect().top;
          if(dy<40||dy>box.clientHeight-65)box.scrollTop+=dy-60;
        }
      }
      const other=box===first?second:first;
      if(other)box.addEventListener('scroll',()=>{
        if(Math.abs(box.scrollLeft-other.scrollLeft)>1)other.scrollLeft=box.scrollLeft;
      },{passive:true});
    }
    explore.after(reveal);
    pan=null;
    finder.after();
    if(reveal){$('plPane')?.scrollIntoView({block:'start'});reveal=false;}
  }
  function locate(id){
    const t=model.by.get(id);if(!t)return;
    selectWork(id);if(!match(t))filter=query='';
    if(ui.mode==='load'||(ui.mode==='person'&&!t.r.worker))ui.mode='machine';
    pan=t.r.a??0;render();
    $('plScroll')?.scrollIntoView({block:'nearest'});
  }
  async function action(op,id,b){
    if(op.startsWith('find-'))return finder.act(op.slice(5));
    switch(op){
      case 'undo':case 'redo':case 'menu':case 'mark':case 'shift':case 'multi':case 'clearMarks':
      case 'diagnose':case 'earlier':case 'later':
      case 'all':case 'priority':case 'pin':case 'orderMark':return controls.act(op,id,b);
      case 'related':ui.wait=true;tab='waits';return locate(id);
      case 'solve':return solve();
      case 'adjust':return adjust(id);
      case 'discard':trial=null;tab='list';break;
      case 'show':{
        if(ui.mode==='load')ui.mode='machine';
        filter=query='';
        pan=current?.r.a??0;render();
        $('plScroll')?.scrollIntoView({block:'center'});return;
      }
      case 'results':$('plPane')?.scrollIntoView({block:'start'});return;
      case 'choose':choice=Number(id);return render();
      case 'apply':{
        const selected=trial?.results[choice];
        if(!canPlan()||!selected)throw Error('試算内容を確認してください。');
        const {cmd,score,title,detail,diff}=selected;
        const warning=diff.worse.length?'\n納期悪化　'+worseNames(diff):'';
        const msg=title+'\n'+detail+'\n現行　'+label(trial.base)+'\n変更後　'+label(score)+warning+'\nこの変更を記録して再計算しますか？';
        if(confirm(msg)){
          await save(cmd,title+' を反映しました。基準計画は維持しています。',()=>{tab='orders';filter=query='';});
          $('plScroll')?.scrollIntoView({block:'nearest'});
        }
        return;
      }
      case 'views':return chooseView();
      case 'settings':settings=!settings;break;
      case 'preset':Object.assign(ui,presets[id],{daily:false,zoom:0});pan=current?.r.a??0;break;
      case 'mode':if(ui.other===id)ui.other=ui.mode;ui.mode=id;pan=current?.r.a??0;break;
      case 'switch':ui[id]=!ui[id];if(id==='daily')pan=current?.r.a??0;break;
      case 'zoom':ui.zoom=ui.daily?0:ui.zoom;ui.daily=false;ui.zoom=id==='fit'?0:Math.min(4,Math.max(0,ui.zoom+(id==='in'?1:-1)));pan=ui.zoom?current?.r.a??0:0;break;
      case 'jump':pan=get().state.clock;break;
      case 'filter':controls.reset();filter=id===filter?'':id;tab=['unknown','late'].includes(filter)?'orders':'list';break;
      case 'clear':query=filter='';break;
      case 'pane':tab=id;if(id==='waits')ui.wait=true;if(id==='recovery'&&!trial)return solve();break;
      case 'locate':return finder.locate(id);
      case 'heat':{
        const [lane,a,b]=id.split(',');
        const t=model.tasks.find(t=>(lane===''||t.r.lane===+lane)&&t.r.a!=null&&Planning.overlap(t.r.a,t.r.b,+a,+b));
        if(t)selectWork(t.w.id);
        ui.mode='machine';ui.daily=false;ui.zoom=Math.max(1,ui.zoom);pan=+a;filter=query='';break;
      }
    }
    remember();
    if(['settings','preset','mode','switch','zoom','jump'].includes(op))redrawLayout();
    else render();
  }
  function change(el){
    if(['plLane','plAssignee'].includes(el.id))return;
    if(el.id==='plStaffDay')staffDay=+el.value;
    if(el.id==='plOther')ui.other=el.value;
    if(el.id==='plColor')ui.color=el.value;
    if(el.id==='plSort')ui.sort=el.value;
    if(el.id==='plLabel')ui.label=el.value;
    if(el.id==='plFilter'){controls.reset();filter=el.value;}
    remember();redrawLayout();
  }
  // Keep the original input alive during IME composition.
  function search(el){
    controls.reset();query=el.value;tab='list';
    const node=document.createElement('div');
    node.innerHTML=view();
    beforeRender();
    const chart=root.querySelector('.plChart');
    chart.querySelectorAll(':scope > :not(.plTools)').forEach(n=>n.remove());
    chart.append(...node.querySelectorAll('.plChart > :not(.plTools)'));
    $('plPane').replaceWith(node.querySelector('#plPane'));afterRender();
  }
  function issueContext(){
    return {matched:new Set(shown.map(t=>t.w.id)),trial:!!trial?.results.length};
  }
  return {view,action,change,search,reset,beforeRender,afterRender,issueContext,focus:controls.focus};
}
