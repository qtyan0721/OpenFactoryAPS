'use strict';
// Only the display preference is persisted here. A plan is always issued by
// workshop.js through its normal role, journal, revision and snapshot checks.
const PlanDisplay=(()=>{
  const key='OpenFactoryAPS.board.density';
  const sizes={compact:'コンパクト',standard:'標準',large:'大きめ'};
  function init(root){
    let value;
    try{value=localStorage.getItem(key);}catch{/* The board also works without storage. */}
    root.dataset.density=Object.hasOwn(sizes,value)?value:'standard';
  }
  function density(root,select){
    return '<div class="guiScale">'+select('guiDensity','文字・余白',Object.entries(sizes),root.dataset.density)+
      '<span id="guiScaleStatus" role="status"></span></div>';
  }
  function resize(root,el){
    if(!Object.hasOwn(sizes,el.value))return;
    root.dataset.density=el.value;
    const status=document.getElementById('guiScaleStatus');
    try{localStorage.setItem(key,el.value);status.textContent='';}
    catch{status.textContent='表示設定を保存できません。今回はこの画面に適用します。';}
  }
  // Count pending work IDs, not bars. A single task can appear in both panes,
  // be split across shifts or share a bar with other wafers in a furnace run.
  function scope(rows,matched){
    const pending=rows.filter(r=>r.status==='pending');
    const outside=pending.filter(r=>!matched.has(r.id));
    const inside=pending.filter(r=>matched.has(r.id));
    return {pending,inside,outside};
  }
  async function confirmIssue({pending,inside,outside},context,{state,lanes},method,e,span){
    if(!pending.length)return false;
    const total=pending.length;
    const dialog=document.createElement('dialog');
    dialog.id='guiIssue';
    dialog.setAttribute('aria-labelledby','guiTitle');
    dialog.setAttribute('aria-describedby','guiCounts guiNotice guiUndo');
    const byId=new Map(state.work.map(w=>[w.id,w]));
    const row=(r,group)=>{
      const w=byId.get(r.id);
      const order=w.order&&w.order!==w.ticket?'<small>指示番号 '+e(w.order)+'</small>':'';
      const process=e(w.spec.name)+'<small>'+e(w.spec.code)+' 第'+e(w.revision)+'版</small>';
      return '<tr><td>'+group+'</td><th scope="row">'+e(r.id)+'</th><td>'+e(w.ticket)+order+'</td>'+
        '<td>'+process+'</td><td>'+e(lanes[r.lane])+'</td><td>'+span(r.a,r.b)+'</td></tr>';
    };
    const filtered=outside.length>0;
    dialog.innerHTML=`
      <div class="guiIssueBody">
        <div class="guiIssueMeta">基準計画　第${state.issues+1}版　／　${e(method)}</div>
        <h2 id="guiTitle">未着手の全${total}件を確定しますか？</h2>
        <div id="guiCounts" class="${filtered?'guiWarn':''}">${filtered?
          '条件に一致する <b>'+inside.length+'件</b> に加え、<b>条件に合わない '+outside.length+'件も確定</b>します。':
          'すべての未着手作業が確定対象です。'}</div>
        <div id="guiNotice">
          <p>絞り込みや選択にかかわらず、現在の割付を確定します。着手中・完了済みの作業は変わりません。</p>
          ${context.trial?'<p class="guiWarn">未反映の試算があります。確定すると試算は破棄されます。採用する場合は「戻る」から「選択案を反映」を先に行ってください。</p>':''}
        </div>
        <details ${filtered?'open':''}>
          <summary>確定対象の一覧（全${total}件）</summary>
          <div class="guiList" role="region" aria-label="確定する作業" tabindex="0">
            <table><thead><tr><th>絞り込み</th><th>作業</th><th>製番</th><th>工程・版</th><th>設備</th><th>開始 ～ 終了</th></tr></thead>
            <tbody>${outside.map(r=>row(r,'不一致')).join('')}${inside.map(r=>row(r,'一致')).join('')}</tbody></table>
          </div>
        </details>
        <p id="guiUndo">確定後は「元に戻す」で取り消せません。</p>
      </div>
      <form method="dialog"><button value="cancel" autofocus>戻る</button>
        <button value="issue" class="primary">全${total}件を確定</button></form>`;
    // run() makes the workshop inert until the dialog closes and any write
    // finishes. Keep modal controls outside that subtree, with no data-op.
    document.body.append(dialog);
    try{
      // Native close notifications can wait for a rendering frame. Resolve
      // clicks on submit itself, and require the explicit confirmation button.
      const decision=new Promise(resolve=>{
        dialog.addEventListener('submit',event=>{
          event.preventDefault();
          resolve(event.submitter?.value==='issue');
        });
        dialog.addEventListener('cancel',()=>resolve(false));
        dialog.addEventListener('close',()=>resolve(false));
      });
      dialog.showModal();
      return await decision;
    }finally{
      if(dialog.open)dialog.close();
      dialog.remove();
    }
  }
  return {key,init,density,resize,scope,confirmIssue};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PlanDisplay;
