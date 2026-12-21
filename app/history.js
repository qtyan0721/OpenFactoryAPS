// The split archive is a transport for the full journal. Neither an isolated
// segment nor a precomputed state can replace an accepted journal.
const WorkshopHistory=(()=>{
  'use strict';
  const schema='aps.workshop.segments.v1',span=100;
  const number=n=>n.toLocaleString('ja-JP');
  const minutes=n=>Math.floor(n/1440)+'日 '+Math.floor(n%1440/60)+'時間 '+n%60+'分';
  function usage(data){
    const c=data.capacity;
    if(!c)return null;
    const {max_work,max_events,max_bytes,max_minutes,free_work,free_events,free_bytes}=c;
    const warning=[];
    const remaining=Math.max(0,max_minutes-c.planned_end);
    const meters=[
      ['作業数',max_work-free_work,max_work,'残り '+number(free_work)+' 作業','完了済みを含む'],
      ['更新履歴',data.revision,max_events,'残り '+number(free_events)+' 件','完了用 '+number(c.completion_events)+' 件を除く'],
      ['再読込容量',c.replay_bytes,max_bytes,'残り '+number(free_bytes)+' B','完了用 '+number(c.completion_bytes)+' B を除く'],
      ['計画期間',Math.min(c.planned_end,max_minutes),max_minutes,minutes(remaining),'実績と最終予定から上限まで']
    ].map(([title,used,max,label,note],i)=>{
      const limit=i===3&&c.outside_horizon;
      const balance=[free_work,free_events,free_bytes,remaining][i];
      const near=limit||balance*5<=max;
      if(near)warning.push(limit?'31日内に収まらない作業があります':title+'　'+label);
      return '<div'+(near?' class="near"':'')+'><strong>'+title+'</strong><b>'+(limit?'期間超過':label)+'</b>'+
        '<progress aria-label="'+title+'の使用量" max="'+max+'" value="'+Math.min(max,max-balance)+'"></progress>'+
        '<small>'+number(used)+' / '+number(max)+[' 作業',' 件',' B',' 分'][i]+'<br>'+note+'</small></div>';
    }).join('');
    const shortage=c.completion_events+data.revision>max_events||c.completion_bytes+c.replay_bytes>max_bytes;
    const advice=shortage?'旧記録の完了枠が不足しています。':
      free_events<2?'新しい着手と完了には最低2件必要です。':'';
    const quality=c.held_lots?'保留中 '+number(c.held_lots)+' ロット。':'';
    const note='完了用は通常作業・炉ランごとに1件です。'+quality+'保留の再判定、見込変更、ブラウザの保存領域は別に必要です。';
    return {
      banner:warning.length?'<strong>'+warning.join('　／　')+'</strong>　'+advice+
        '「保存・接続」で記録を退避し、管理担当にご相談ください。退避しても残りは増えません。':'',
      detail:'<section class="jhPanel"><h2>記録と計画の残り</h2><div class="jhMeters">'+meters+
        '</div><p>'+note+' 計画期間は始業から31日です。</p></section>'
    };
  }

  // PostgreSQL JSONB and the local CLI can order object keys differently.
  // Preserve array order, especially slots, material ports and journal records.
  async function digest(value){
    if(!globalThis.crypto?.subtle)throw Error('分割記録の照合には配布HTMLをEdgeまたはChromeで直接開くか、HTTPS接続を使用してください。');
    const raw=JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
      ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(raw));
    return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
  }
  const projection=({state,schedule,plan_history,workforce,delivery,mrp})=>
    ({state,schedule,plan_history,workforce,delivery,mrp});
  async function split(data,log){
    const {seed,method,revision,calculation}=data;
    if(revision!==log.length||!calculation)throw Error('更新番号と計算版を取得し直してください。');
    const total=Math.max(1,Math.ceil(revision/span));
    const header={schema,seed,method,revision,calculation,total,replay:await digest(projection(data))};
    const group=await digest([header,log]);
    return Array.from({length:total},(_,i)=>({...header,group,part:i+1,log:log.slice(i*span,(i+1)*span)}));
  }
  async function restore(files,seed,validate,decode){
    const parts=[...files].sort((a,b)=>a?.part-b?.part);
    const first=parts[0];
    const mismatch=()=>Error('分割記録に不足、重複、別の組または変更があります。同じ更新の全ファイルを選択してください。');
    if(!first||first.schema!==schema||seed!==first.seed||
      !['base','ga','sa','mix'].includes(first.method)||!Number.isInteger(first.revision)||
      first.revision<0||first.revision>1000||first.total!==Math.max(1,Math.ceil(first.revision/span))||
      parts.length!==first.total)throw mismatch();
    const {method,revision,calculation,total,replay,group}=first;
    const header={schema,seed,method,revision,calculation,total,replay};
    for(const [i,p] of parts.entries()){
      if(!p||p.part!==i+1||p.group!==group||Object.keys(header).some(k=>JSON.stringify(p[k])!==JSON.stringify(header[k]))||
        !Array.isArray(p.log)||p.log.length!==Math.min(span,revision-i*span))throw mismatch();
    }
    const log=validate(parts.flatMap(p=>p.log));
    if(await digest([header,log])!==group)throw mismatch();
    const value=decode(log,method);
    if(value.seed!==seed||value.revision!==revision||value.method!==method||await digest(projection(value))!==replay)
      throw Error('再計算結果が保存時と一致しません。元の記録を保持します。保存時の版で照合してください。');
    return {log,value};
  }
  return {usage,split,restore};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=WorkshopHistory;
