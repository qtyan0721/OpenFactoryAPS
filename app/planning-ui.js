'use strict';
function createPlanningUI({$,root,e,btn,select,tbl,empty,time,span,timeInput,parseTime,workLink,jumpLot,capacity,
    get,selected,selectWork,save,canPlan,render,announce,summary,tag,delta,stateNames,simulate}){
  const modes={machine:'設備別',order:'製番別',load:'負荷率'};
  const colors={order:'製番',status:'進捗',due:'納期'};
  const labels={auto:'自動',job:'作業ID',ticket:'製番',step:'工程名',lane:'設備名',start:'開始時刻',end:'終了時刻'};
  const sorts={route:'工程順',due:'納期順',margin:'余裕の少ない順',name:'名称順'};
  const presets={
    floor:{mode:'machine',color:'status',label:'auto',sort:'route',links:false,baseline:false},
    planning:{mode:'machine',color:'order',label:'auto',sort:'route',links:true,baseline:true},
    sales:{mode:'order',color:'due',label:'lane',sort:'margin',links:true,baseline:true}
  };
  const status={done:1,running:2,pending:0,blocked:3};
  const prefs='OpenFactoryAPS.board.preferences';
  const ui={mode:'machine',color:'order',links:true,baseline:true,daily:false,zoom:0,label:'auto',sort:'route'};
  try{
    const saved=JSON.parse(localStorage.getItem(prefs));
    if(Object.hasOwn(modes,saved.mode))ui.mode=saved.mode;
    if(Object.hasOwn(colors,saved.color))ui.color=saved.color;
    if(Object.hasOwn(labels,saved.label))ui.label=saved.label;
    if(Object.hasOwn(sorts,saved.sort))ui.sort=saved.sort;
    for(const k of ['links','baseline','daily'])if(typeof saved[k]==='boolean')ui[k]=saved[k];
    if([0,1,2,3,4].includes(saved.zoom))ui.zoom=saved.zoom;
  }catch{/* browser storage is optional */}
  function remember(){try{localStorage.setItem(prefs,JSON.stringify(ui));}catch{}}
  let settings=false;
  let source='',model,current,keys,shown,filter='',query='',tab='list',trial=null,choice=0;
  let scroll={x:0,y:0},pan=null,resetScroll=false,reveal=false;
  const compareRows=()=>tab==='recovery'?trial?.results[choice]?.moves||[]:[];
  function reset(seed){
    trial=null;
    if(seed!==source){
      source=seed;settings=false;filter=query='';tab='list';resetScroll=true;
    }
  }
  const button=(op,label,id='',cls='',disabled=false)=>btn('pl-'+op,label,id,cls,disabled);
  const toggle=(op,label,id,on)=>`<button class="${on?'plOn':''}" data-op="pl-${op}" data-id="${e(id)}" aria-pressed="${on}">${e(label)}</button>`;
  const margin=o=>o.margin==null?'<b class="bad">見込不明</b>':o.margin<0?`<b class="bad">${-o.margin} 分遅れ</b>`:`<b class="ok">余裕 ${o.margin} 分</b>`;
  const printed=t=>t.w.order||t.w.ticket;
  const hue=t=>ui.color==='status'?status[t.r.status]:ui.color==='due'?(t.order.margin==null?7:t.late?3:t.order.margin<30?2:1):keys.get(t.key)%8;
  const related=t=>[...(model.runs.get(t.w.run)||[t])];
  function match(t){
    const {r,w,order}=t;
    const hit=!filter||({late:t.late,wait:t.waiting,moved:t.changed,unknown:order.eta==null})[filter]||r.status===filter;
    return hit&&(!query||[w.id,w.ticket,w.order,w.spec.name,w.spec.code,order.customer,w.run,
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
     <input id="plSearch" type="search" aria-label="製番・設備・得意先・ロットを検索" placeholder="製番・設備・得意先…" value="${e(query)}">
     ${ui.mode==='load'?'<span class="plMuted">全作業の設備占有率</span>':select('plColor','色',Object.entries(colors),ui.color)+
       toggle('switch','基準','baseline',ui.baseline)+toggle('switch','工程線','links',ui.links)}
     ${toggle('settings',settings?'表示 ▴':'表示 ▾','',settings)}
     <div class="plZoom">${toggle('switch','日別','daily',ui.daily)+button('jump','実績時点')+button('zoom','−','out','',!ui.zoom||ui.daily)+button('zoom','全体','fit')+button('zoom','＋','in','',ui.zoom===4&&!ui.daily)}</div></div>
      ${settings?`<div class="plPrefs">
        ${button('preset','現場','floor')+button('preset','生産計画','planning')+button('preset','納期管理','sales')}
        ${select('plLabel','バーの表示',Object.entries(labels),ui.label)+select('plSort','行の並び',Object.entries(sorts),ui.sort)}
        <span>このブラウザーに表示設定を保存</span>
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
  function displayRows(v){
    const rows=[],visible=new Set(shown);
    if(ui.mode==='order'){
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
  function graph(v){
    if(!shown.length)return empty('該当する作業がありません。検索条件を解除してください。');
    const {max,bins,unit}=horizon(v);
    const rows=displayRows(v),pct=m=>100*m/max+'%',place=(a,b)=>`left:${pct(a)};width:${pct(b-a)}`;
    const load=ui.mode==='load',resource=ui.mode==='machine';
    const linked=Planning.chain(current,model.runs);
    const positions=new Map(),totals=bins.map(()=>({used:0,available:0,conflict:false,setup:0}));
    const height=load?53:56;
    const clock=`<i class="swClock" style="left:${pct(v.state.clock)}"></i>`;
    const due=o=>o.due<=max&&o.due>=0?`<i class="plDue" style="left:${pct(o.due)}" title="顧客納期 ${time(o.due)}"></i>`:'';
    const title=ui.mode==='order'?'製番 ／ 得意先':'設備 ／ 負荷率';
    const head=`<div class="swLane swAxis"><div class="swMachine">${title}</div><div class="swTrack">${bins.map(x=>`<div class="plTick" style="${place(x.a,x.b)}">${x.label}</div>`).join('')}
      <span class="plNow" style="left:${pct(v.state.clock)}">${time(v.state.clock)}</span>${current?due(current.order):''}</div></div>`;
    const body=rows.map(({name,lane,bars,base,sub,key,order},i)=>{
      const active=lane==null?key===current?.key:lane===current?.r.lane;
      const u=lane==null?null:Planning.utilization(model,v.closed,lane,0,max);
      const subtitle=u?`<div class="plGauge"><i><i style="width:${Math.min(u.pct||0,100)}%"></i></i>${u.pct==null?'休':u.pct+'%'}</div>`:`<small>${e(sub)}</small>`;
      let inside='';
      if(u){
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
          const members=resource?related(t):[t];
          const cycle=resource&&w.run;
          const picked=members.includes(current);
          const lit=ui.links&&members.some(t=>linked.has(t));
          const text=cycle?cycle+' ×'+members.length:({
            auto:resource?printed(t):w.spec.name,job:w.id,ticket:w.ticket,step:w.spec.name,
            lane:v.lanes[r.lane],start:time(r.a),end:time(r.b)
          })[ui.label];
          const mark=r.locked?'◆':r.status==='done'?'✓':r.status==='running'?'▶':'';
          const label=[cycle||w.id,w.spec.name,v.lanes[r.lane],span(r.a,r.b),stateNames[r.status],
            r.setup?'段取り '+r.setup+'分':'',r.locked?'固定':'',t.order.customer,'納期 '+time(t.order.due)].filter(Boolean).join('　');
          const move=canPlan()&&!r.locked&&r.status==='pending'&&!w.run&&v.route_lanes[w.id];
          const color=members.some(t=>t.late);
          const thin=(r.b-r.a)/unit<.48;
          for(const m of members)positions.set(m,{i,t});
          inside+=`<button type="button" class="swBar plC${hue(t)} ${r.status} ${lit?'plLit':''} ${picked?'chosen':''} ${color?'over':''} ${thin?'plThin':''}" ${move?'draggable="false"':''} data-op="focus" data-id="${e(w.id)}" title="${e(label)}" aria-label="${e(label)}" aria-pressed="${picked}" style="${place(r.a,r.b)}">${r.setup?`<i class="swSetup" style="width:${100*r.setup/(r.b-r.a)}%"></i>`:''}${mark?'<i>'+mark+'</i>':''}${e(text)}</button>`;
        }
        for(const [,r] of compareRows()){
          const m=model.by.get(r.id);
          if(r.a==null||!shown.includes(m)||(resource?r.lane!==lane:!bars.includes(m)))continue;
          if(resource&&m.w.run&&v.state.runs[m.w.run].slots[0].work!==m.w.id)continue;
          inside+=`<span class="plProposal" style="${place(r.a,r.b)}" title="試算　${e(r.id)}　${e(v.lanes[r.lane])}　${span(r.a,r.b)}"></span>`;
        }
        inside+=clock+(order?due(order):'');
      }
      return `<div class="swLane ${active?'plActive':''}"><div class="swMachine" title="${e(name)}${u?'　'+u.used+' / '+u.available+' 分':''}"><strong>${e(name)}</strong>${subtitle}</div>
       <div class="swTrack" data-minutes="${max}" ${resource?'data-lane="'+lane+'"':''}>${inside}</div></div>`;
    }).join('');
    const footer=ui.mode==='order'?'':`<div class="swLane plTotal"><div class="swMachine">設備合計</div><div class="swTrack">${bins.map((bin,i)=>{
      const u=totals[i];u.pct=u.available?Math.round(100*u.used/u.available):null;return heat(null,bin,u);
    }).join('')}</div></div>`;
    const links=!load&&ui.links?arrows(linked,positions,max,height,rows.length):'';
    const min=Math.max(640,bins.length*(ui.zoom||unit>=120?90:71));
    return `<div id="plScroll" class="swScroll ${load?'plLoad':''}"><div class="plGrid" style="min-width:calc(${min}px + var(--names));--r:${height}px;--unit:${pct(unit)}">${head}<div class="plRows">${body}${links}</div>${footer}</div></div>`;
  }
  function arrows(linked,positions,max,height,n){
    const path=new Set(),x=t=>Math.round(10000*t/max)/10;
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
        const dir=Math.sign(z-y)||1,mid=y+(dir>0?21:-18);
        const tail=z-(dir>0?19:-18);
        const turn=corridor(a.i,b.i,r-l>22?r-8:l+4);
        const d=a.i===b.i&&r-l>=8?`M${l} ${y}H${r-2}`:
          `M${l} ${y}h3V${mid}H${turn}V${tail}H${r-5}V${z}H${r-1}`;
        path.add(d);
      }
    }
    if(!path.size)return '';
    return `<svg class="plLinks" viewBox="0 0 1000 ${n*height}" preserveAspectRatio="none" aria-hidden="true"><defs><marker id="plArrow" viewBox="0 0 8 8" markerWidth="5" markerHeight="5" refX="7" refY="4" orient="auto"><path d="M0 0L8 4L0 8Z" fill="#124975"/></marker></defs>${[...path].map(d=>`<path d="${d}" fill="none" stroke="#124975" stroke-width="1.65" vector-effect="non-scaling-stroke" marker-end="url(#plArrow)"/>`).join('')}</svg>`;
  }
  function detail(t){
    const {w,r,order:o}=t;
    const op=get().delivery.operations.find(x=>x.id===w.id&&!x.forecast);
    const material=op?.material.filter(m=>m.lot?.startsWith('@'))||[];
    const steps=[...Planning.chain(t,model.runs)].sort((a,b)=>(a.r.a??Infinity)-(b.r.a??Infinity));
    const route=steps.map(k=>`<button data-op="pl-locate" class="${k===t?'plStep':''}" title="${e(k.w.id)}　${e(k.w.spec.name)}　${span(k.r.a,k.r.b)}" data-id="${e(k.w.id)}">${e(k.w.spec.name)}</button>`).join('');
    return `<aside class="card plSide swSummary">
      <div class="plCustomer"><div class="swBetween"><b>${e(printed(t))}</b>${margin(o)}</div>
      <strong>${e(o.customer||o.ticket)}</strong><div>納期 ${time(o.due)}　納入見込 ${time(o.eta)}</div></div>
      <div class="plDetails">${summary(w,r)}
      ${material.map(m=>`<div class="plWait">${jumpLot(m.lot)}　入荷予定 ${time(m.at)}</div>`).join('')}
      ${steps.length>1?`<div class="plRoute">${route}</div>`:''}
      <div class="swLine">${btn('work','作業・実績を開く',w.id,'primary')}${btn('lot','製造履歴',w.outputs[0])}</div></div>
    </aside>`;
  }
  function adjustment(v){
    const {w,r}=current;
    const options=v.route_lanes[w.id];
    if(!options||!canPlan())return '';
    const rules=v.state.rules;
    const setting=rules?.overrides.find(o=>o.id===w.id);
    const frozen=w.baseline&&w.baseline[0]<rules?.freeze;
    if(frozen)return '<div class="plAdjust">凍結期間内のため、基準計画に固定されています。</div>';
    return `<div class="plAdjust">
      <b>${e(w.id)}</b>
      ${select('plLane','設備',[['','自動'],...options.map(m=>[m,v.lanes[m]])],setting?.lane??'')}
      ${timeInput('plFloor','開始下限',setting?.earliest||0)}
      <label><input type="checkbox" id="plUrgent" ${setting?.urgent?'checked':''}>特急</label>
      <label><input type="checkbox" id="plPin" ${setting?.pin?'checked':''} ${w.baseline?'':'disabled'}>基準に固定</label>
      ${button('adjust','変更を試算',w.id)}
    </div>`;
  }
  function workTable(){
    if(!shown.length)return empty('表示する作業がありません。');
    return tbl(['作業','製番','工程','設備','進捗','基準計画','実績・見込','完了差','作業期限','出力ロット'],shown.map(t=>{
      const {w,r}=t;
      return `<tr class="${t===current?'sel':''}"><td>${workLink(w.id)} ${button('locate','表示',w.id,'swLink')}</td><td>${e(w.ticket)}</td><td>${e(w.spec.name)}</td><td>${e(get().lanes[r.lane])}</td><td>${tag(r.status)}</td><td>${w.baseline?span(...w.baseline):'—'}</td><td>${r.reason?e(r.reason):span(r.a,r.b)}</td><td>${delta(!w.baseline||r.b==null?null:r.b-w.baseline[1])}</td><td class="${r.b>w.due?'bad':''}">${time(w.due)}</td><td>${w.outputs.map(jumpLot).join(' ')}</td></tr>`;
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
    const changes=picked.moves.length?`<details class="plMoves"><summary>変更する作業　${picked.moves.length} 件を確認</summary>${tbl(['作業','現行設備','現行の時刻','変更後の設備','変更後の時刻','段取り差'],
      picked.moves.map(([a,b])=>`<tr><td>${button('locate',b.id,b.id,'swLink')}</td><td>${e(get().lanes[a.lane])}</td><td>${span(a.a,a.b)}</td>
      <td>${e(get().lanes[b.lane])}</td><td>${span(b.a,b.b)}</td><td>${delta(b.setup-a.setup)}</td></tr>`).join(''))}</details>`:'';
    const affected=tbl(['製番','得意先','納期','現行の納入','変更後の納入','移動','変更後の余裕'],picked.diff.changed.map(([b,o])=>
      `<tr><td>${e(o.id)}</td><td>${e(o.customer||o.ticket)}</td><td>${time(o.due)}</td><td>${time(b.eta)}</td><td>${time(o.eta)}</td><td>${delta(b.eta==null||o.eta==null?null:o.eta-b.eta)}</td><td>${margin(o)}</td></tr>`).join(''));
    return text+comparison+`<div class="swBetween plInfo"><div><b>${e(picked.title)}</b>　${e(picked.detail)}
      <p class="${picked.diff.worse.length?'bad':''}">${picked.diff.worse.length?'納期悪化　'+e(worseNames(picked.diff)):'納期超過の悪化なし'}　計画は未変更です。</p></div>
      <div class="swLine">${button('show','ガントで比較')+button('discard','試算を閉じる')+button('apply','選択案を反映','','primary',!canPlan())}</div></div>`+changes+(picked.diff.changed.length?affected:'');
  }
  const worseNames=diff=>diff.worse.map(([,o])=>o.id).join('、');
  function moved(v,next){
    return next.schedule.map((r,i)=>[v.schedule[i],r]).filter(([a,b])=>
      ['a','b','lane','worker','tool','setup'].some(k=>a[k]!==b[k]));
  }
  function adjust(id){
    const v=get();
    if(!canPlan()||!v.route_lanes[id]||current?.w.id!==id)throw Error('未着手作業を選択してください。');
    const edit={id,lane:$('plLane').value===''?null:+$('plLane').value,earliest:parseTime('plFloor'),
      urgent:$('plUrgent').checked,pin:$('plPin').checked};
    const cmd=Planning.condition(v,[edit]);
    const next=simulate(cmd),score=Planning.score(next,v),diff=Planning.differences(v,next);
    if(!next.valid_forecasts||diff.lost.length)throw Error('この条件では作業を割り付けられません。開始下限と設備を確認してください。');
    const detail=[v.lanes[edit.lane]||'設備自動','開始下限 '+time(edit.earliest),
      edit.urgent?'特急':'通常',edit.pin?'固定':'固定なし'].join('　');
    trial={manual:true,base:Planning.score(v),results:[{cmd,score,diff,moves:moved(v,next),title:id+'　作業調整',detail}]};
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
    const tabs={list:'作業一覧　'+shown.length,orders:filter==='late'?'納期超過のみ':filter==='unknown'?'見込不明のみ':'納期一覧　'+Object.keys(v.delivery.orders).length,recovery:(trial?.manual?'作業調整案':'回復案')+(trial?'　'+trial.results.length:'')};
    return `<section class="plPane card" id="plPane"><div class="plTabs">${Object.entries(tabs).map(([k,title])=>toggle('pane',title,k,tab===k)).join('')}
       ${tab==='list'?select('plFilter','作業',[['','全件'],...Object.entries(stateNames),['wait','入荷待ち'],['moved','基準差異'],['late','納期超過'],['unknown','納期不明']],filter):''}
       ${tab==='recovery'?button('solve','回復案を再試算'):''}
       ${btn('tab','納期影響を開く →','delivery','swLink')}</div>
       ${tab==='list'?workTable():tab==='orders'?deliveries(v):trials()}</section>`;
  }
  function view(){
    const v=get();
    model=Planning.index(v);current=model.by.get(selected());
    keys=new Map([...model.groups.keys()].map((k,i)=>[k,i]));
    shown=model.tasks.filter(match);
    if(!model.tasks.length){
      if(!Object.keys(v.delivery.orders).length)return empty('「Excel取込」でひな形を試すか、品目・設備と工程マスタから登録を始めてください。');
      tab='orders';filter=query='';return counts(v)+pane(v);
    }
    const legend=ui.daily?'生産日ごとに当日08:00から翌08:00までを集計。＋か全体で時間表示に戻ります。':ui.mode==='load'?'稼働可能時間に占める作業・段取りの割合。セルを選択すると該当時間の設備別ガントへ移動します。':
      (ui.color==='status'?'緑 完了　黄 着手中　青 未着手　':ui.color==='due'?'緑 余裕30分以上　黄 30分未満　赤 超過　灰 不明　':'')+
      '✓ 完了　▶ 着手中　◆ 固定　<span>━ 基準</span>　<b>━ 納期超過</b>　斜線 停止　黄帯 段取り';
    return counts(v)+`<div class="plStage"><section class="card plChart">${toolbar()}
      ${filter||query?`<div class="plFiltered">${shown.length} / ${model.tasks.length} 作業を表示　負荷率は表示設備の全作業で計算 ${button('clear','絞り込み解除','','swLink')}</div>`:''}
      ${tab==='recovery'&&trial?.results.length?`<div class="plFiltered"><b>試算　${e(trial.results[choice].title)}</b>　${ui.mode==='load'?'負荷率は現行の値':'緑の細線が変更後の位置'}　${button('results','比較表へ','','swLink')}${button('discard','試算を閉じる','','swLink')}</div>`:''}
      ${graph(v)}<div class="plKey">${legend}</div>${current?adjustment(v):''}</section>${current?detail(current):''}</div>`+pane(v);
  }
  function beforeRender(){
    const box=$('plScroll');
    if(box)scroll={x:box.scrollLeft,y:box.scrollTop};
    if(resetScroll){scroll={x:0,y:0};resetScroll=false;}
  }
  function afterRender(){
    const box=$('plScroll');
    if(box){
      box.scrollLeft=scroll.x;box.scrollTop=scroll.y;
      if(pan!=null){
        const track=box.querySelector('.swTrack[data-minutes]');
        if(track)box.scrollLeft=pan/+track.dataset.minutes*track.clientWidth-(box.clientWidth-track.offsetLeft)/3;
        const anchor=box.querySelector('.chosen')||box.querySelector('.plActive');
        if(anchor){
          const dy=anchor.getBoundingClientRect().top-box.getBoundingClientRect().top;
          if(dy<40||dy>box.clientHeight-55)box.scrollTop+=dy-70;
        }
        pan=null;
      }
    }
    if(reveal){$('plPane')?.scrollIntoView({block:'nearest'});reveal=false;}
  }
  function locate(id){
    const t=model.by.get(id);if(!t)return;
    selectWork(id);if(!match(t))filter=query='';
    if(ui.mode==='load')ui.mode='machine';
    pan=t.r.a??0;render();
    $('plScroll')?.scrollIntoView({block:'nearest'});
  }
  async function action(op,id){
    switch(op){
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
      case 'settings':settings=!settings;break;
      case 'preset':Object.assign(ui,presets[id],{daily:false,zoom:0});pan=current?.r.a??0;break;
      case 'mode':ui.mode=id;pan=current?.r.a??0;break;
      case 'switch':ui[id]=!ui[id];if(id==='daily')pan=current?.r.a??0;break;
      case 'zoom':ui.zoom=ui.daily?0:ui.zoom;ui.daily=false;ui.zoom=id==='fit'?0:Math.min(4,Math.max(0,ui.zoom+(id==='in'?1:-1)));pan=ui.zoom?current?.r.a??0:0;break;
      case 'jump':pan=get().state.clock;break;
      case 'filter':filter=id===filter?'':id;tab=['unknown','late'].includes(filter)?'orders':'list';break;
      case 'clear':query=filter='';break;
      case 'pane':tab=id;if(id==='recovery'&&!trial)return solve();break;
      case 'locate':return locate(id);
      case 'heat':{
        const [lane,a,b]=id.split(',');
        const t=model.tasks.find(t=>(lane===''||t.r.lane===+lane)&&t.r.a!=null&&Planning.overlap(t.r.a,t.r.b,+a,+b));
        if(t)selectWork(t.w.id);
        ui.mode='machine';ui.daily=false;ui.zoom=Math.max(1,ui.zoom);pan=+a;filter=query='';break;
      }
    }
    remember();render();
  }
  function change(el){
    if(el.id==='plLane')return;
    if(el.id==='plColor')ui.color=el.value;
    if(el.id==='plSort')ui.sort=el.value;
    if(el.id==='plLabel')ui.label=el.value;
    if(el.id==='plFilter')filter=el.value;
    remember();render();
  }
  // Keep the original input alive during IME composition.
  function search(el){
    query=el.value;tab='list';
    const node=document.createElement('div');
    node.innerHTML=view();
    beforeRender();
    root.querySelectorAll('.plFiltered,#plScroll,.plChart .swEmpty').forEach(n=>n.remove());
    const key=root.querySelector('.plChart .plKey');
    for(const n of node.querySelectorAll('.plFiltered,#plScroll,.plChart .swEmpty'))key.before(n);
    $('plPane').replaceWith(node.querySelector('#plPane'));afterRender();
  }
  return {view,action,change,search,reset,beforeRender,afterRender};
}
