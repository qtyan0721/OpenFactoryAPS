/* Shared edition uses only the server that served this page.
   Offline files keep all calculations in memory. */
function connectBoard(current, reset) {
  'use strict';
  const $=name=>document.getElementById(name);
  let token='',snapshot=null,verified=null,busy=false;
  const online=location.protocol==='https:'||
    (location.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(location.hostname));
  $('online').hidden=!online;
  const status=(text,bad=false)=>{
    $('syncStatus').textContent=text;
    $('syncStatus').className=bad?'bad':'ok';
  };
  const showRoles=()=>{
    $('auth').hidden=$('connect').hidden=!!snapshot;
    $('disconnect').hidden=$('refresh').hidden=$('actions').hidden=!snapshot;
    const canEdit=!snapshot||['publisher','planner'].includes(snapshot.role);
    $('reason').hidden=$('propose').hidden=!canEdit;
    $('addStop').disabled=!canEdit;
    $('approve').hidden=snapshot?.role!=='publisher';
    $('approve').disabled=!verified;
    $('syncTag').textContent=snapshot?'共有 第 '+snapshot.revision+' 版　'+snapshot.user:'端末内の試算';
  };
  const readReason=()=>{
    const reason=$('reason').value.trim();
    if(!reason)throw Error('変更・確定の理由を入力してください。');
    return reason;
  };
  async function request(path='',method='GET',data=null) {
    const name=$('case').value;
    const r=await fetch('/api/v1/boards/'+encodeURIComponent(name)+path,{
      method,redirect:'error',cache:'no-store',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:data?JSON.stringify(data):undefined
    });
    const out=await r.json();
    if(!r.ok)throw Error(typeof out.detail==='string'?out.detail:'入力内容を確認してください。');
    return out;
  }
  function run(action){
    if(busy)return;
    busy=true;
    const main=document.querySelector('main');
    main.inert=true;$('case').disabled=$('reset').disabled=true;
    Promise.resolve().then(action).catch(e=>{
      verified=null;$('approve').disabled=true;
      status(e.message||'処理に失敗しました。',true);
    }).finally(()=>{
      busy=false;main.inert=false;$('case').disabled=$('reset').disabled=false;
    });
  }
  const canonical=v=>{
    if(Array.isArray(v))return v.map(canonical);
    if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));
    return v;
  };
  const same=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
  async function load(){
    const latest=await request();
    const {stops=[],...fromServer}=latest.model;
    const {by,...local}=Planner.model($('case').value);
    if(!same(local,fromServer))throw Error('データの版が異なります。ページを再読み込みしてください。');
    const d=Planner.model($('case').value);d.stops=stops;
    const base=Planner.decode(d,d.start);
    if(latest.published)checkPlan(Planner.decode(d,latest.published.x,base),latest.published);
    snapshot=latest;
    $('audit').hidden=true;$('reason').value='';
    reset(stops,latest.published);
    status(latest.published?'確定案を読み込みました。':'未確定の共有版です。');
  }
  function checkPlan(candidate,solution){
    if(!same(solution.x,candidate.x)||!same(solution.score,candidate.score)||
       solution.rows.length!==candidate.rows.length||
       solution.rows.some(r=>['m','a','s','b'].some(v=>candidate.ops[r.key]?.[v]!==r[v])))
       throw Error('表示案とサーバーの再計算が一致しません。');
  }
  function changed(){
    verified=null;showRoles();
    status('');
    const {d}=current(),select=$('equipment');
    if(select.dataset.mode!==d.mode){
      select.replaceChildren(...d.lanes.map(([name],i)=>new Option(name,String(i))));
      select.dataset.mode=d.mode;
    }
    $('stopList').replaceChildren(...d.stops.map((z,i)=>{
      const b=document.createElement('button');
      b.disabled=['operator','viewer'].includes(snapshot?.role);
      b.textContent=d.lanes[z.m][0]+'　'+Planner.time(z.start)+'〜'+Planner.time(z.end)+(b.disabled?'':'　解除 ×');
      b.onclick=()=>run(()=>setStops(d.stops.filter((_,k)=>k!==i)));
      return b;
    }));
  }
  function switchBoard(){
    const wasConnected=!!snapshot;
    snapshot=null;verified=null;$('audit').hidden=true;$('audit').textContent='';
    reset();
    if(wasConnected)run(async()=>{try{await load();}catch(err){token='';throw err;}});
  }
  async function setStops(stops){
    if(stops.length>128)throw Error('停止区間の上限は128件です。');
    const {d}=current();
    try{Planner.decode({...d,stops},d.start);}
    catch{throw Error('停止時間が固定作業と重なります。変更を見送りました。');}
    if(snapshot){
      const reason=readReason();
      if(snapshot.published&&!confirm('停止設定を更新すると確定案は履歴に移り、再確定が必要になります。続けますか？'))return;
      await request('/calendar','PUT',{revision:snapshot.revision,stops,reason});
      await load();
    }else reset(stops);
    status('停止時間を反映しました。');
  }
  $('toggleStops').onclick=()=>{
    $('stopPanel').hidden=!$('stopPanel').hidden;
    $('toggleStops').setAttribute('aria-expanded',String(!$('stopPanel').hidden));
  };
  $('addStop').onclick=()=>run(()=>{
    const minute=id=>{
      const [h,m]=$(id).value.split(':').map(Number);
      return (h-8)*60+m;
    };
    const z={m:Number($('equipment').value),start:minute('begin'),end:minute('finish')};
    if(!$('begin').checkValidity()||!$('finish').checkValidity()||!(z.end>z.start))
      throw Error('08:00〜19:00の範囲で復帰を停止より後にしてください。');
    return setStops([...current().d.stops,z]);
  });
  $('connect').onclick=()=>run(async()=>{
    token=$('auth').value.trim();$('auth').value='';
    if(!token)throw Error('接続キーを入力してください。');
    try{await load();}catch(err){token='';throw err;}
  });
  $('refresh').onclick=()=>run(load);
  $('disconnect').onclick=()=>{
    token='';snapshot=null;$('reason').value='';switchBoard();status('共有版から切断しました。');
  };
  $('propose').onclick=()=>run(async()=>{
    const {cur,hand,base}=current();
    const search=['ga','sa','mix','exact'].includes(cur.mode);
    const body={revision:snapshot.revision,mode:search?cur.mode:'base',
      manual:search?(hand||base).x:cur.x,seed:cur.seed??42,budget:cur.mode==='exact'?1200:cur.count??1200,
      protect_lateness:cur.protect_lateness??true};
    const result=await request('/proposals','POST',body);
    checkPlan(cur,result.solution);
    verified=result.proposal;showRoles();
    status('照合済み　案 '+verified.slice(0,8));
  });
  $('approve').onclick=()=>run(async()=>{
    if(!verified)throw Error('先に計画を照合してください。');
    const reason=readReason();
    const {cur}=current();
    if(!confirm('共有 第 '+snapshot.revision+' 版の表示案を確定しますか？　納期超過 '+cur.score[0]+' 件、変更 '+cur.score[3]+' 工程'))return;
    await request('/publish','POST',{proposal:verified,revision:snapshot.revision,reason});
    await load();status('確定案を共有しました。');
  });
  $('history').onclick=()=>run(async()=>{
    const history=await request('/history');
    $('audit').hidden=false;
    $('audit').textContent=history.map(row=>'第 '+row.revision+' 版　'+
      new Date(row.recorded_at).toLocaleString('ja-JP')+'　'+row.actor+'　'+
      (row.action==='calendar'?'停止更新':'確定')+'　'+row.reason).join('\n')||'更新履歴はありません。';
  });
  return {changed,switchBoard};
}
