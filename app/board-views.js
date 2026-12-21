'use strict';
// The display model only knows layout values. Never copy the workshop, its
// roles, a work ID, the search string or uncommitted edits into storage.
const BoardViews=(()=>{
  const key='OpenFactoryAPS.board.views.v1';
  const modes={machine:'設備別',person:'人別',order:'製番別',load:'負荷率'};
  const colors={order:'製番',status:'進捗',due:'納期'};
  const labels={auto:'自動',job:'作業ID',ticket:'製番',step:'工程名',worker:'担当者',lane:'設備名',start:'開始時刻',end:'終了時刻'};
  const sorts={route:'工程順',due:'納期順',margin:'余裕の少ない順',name:'名称順'};
  const densities={compact:'コンパクト',standard:'標準',large:'大きめ'};
  const defaults={mode:'machine',color:'order',links:true,baseline:true,daily:false,zoom:0,label:'auto',sort:'route',wait:false,split:false,other:'person',ratio:50};
  const tools={wheel:true,chain:false,cross:false,map:false};
  // The older shortcuts under 表示 only change the bar style and row order.
  const presets={
    floor:{mode:'machine',color:'status',label:'auto',sort:'route',links:false,baseline:false},
    planning:{mode:'machine',color:'order',label:'auto',sort:'route',links:true,baseline:true},
    sales:{mode:'order',color:'due',label:'lane',sort:'margin',links:true,baseline:true}
  };
  const standard=(board={},density='standard',size={},aux={})=>({board:{...defaults,...board},density,size,tools:{...tools,...aux}});
  const builtins=[
    {name:'現場',hint:'設備ごとの進捗を大きく読む',view:standard(presets.floor,'large',{height:68})},
    {name:'生産計画',hint:'設備と担当者を上下で照合',view:standard({...presets.planning,split:true},'standard',{},{map:true,chain:true})},
    {name:'納期管理',hint:'製番を納期余裕の少ない順に',view:standard(presets.sales,'standard',{width:160},{chain:true})}
  ];
  const range=(n,lo,hi)=>Number.isInteger(n)&&n>=lo&&n<=hi;
  const valid=(values,k)=>typeof k==='string'&&Object.hasOwn(values,k);
  function board(value,partial=false){
    const out={};
    for(const [k,d] of Object.entries(defaults)){
      const v=value?.[k],allowed={mode:modes,other:modes,color:colors,label:labels,sort:sorts}[k];
      if(allowed?valid(allowed,v):k==='zoom'?range(v,0,4):k==='ratio'?range(v,25,75):typeof v==='boolean')out[k]=v;
      else if(partial)out[k]=d;
      else return null;
    }
    return out;
  }
  function clean(raw){
    const plan=board(raw?.board);
    if(!plan||!valid(densities,raw.density)||!raw.size||typeof raw.size!=='object'||Array.isArray(raw.size))return null;
    const out=standard(plan,raw.density);
    for(const [k,min,max] of [['width',92,360],['height',44,120]]){
      if(!Object.hasOwn(raw.size,k))continue;
      if(!range(raw.size[k],min,max))return null;
      out.size[k]=raw.size[k];
    }
    for(const k of Object.keys(tools)){
      if(typeof raw.tools?.[k]!=='boolean')return null;
      out.tools[k]=raw.tools[k];
    }
    return out;
  }
  const normalize=s=>s.normalize('NFKC').toLowerCase();
  function nameFor(input,items,except=-1){
    const name=typeof input==='string'?input.trim():'';
    if(!name||[...name].length>32||/[\p{Cc}\p{Cf}]/u.test(name))throw Error('ビュー名は表示できる文字で1～32文字にしてください。');
    if(builtins.some(b=>b.name===name)||items.some((v,i)=>i!==except&&normalize(v.name)===normalize(name)))
      throw Error('同じ名前があります。別の名前にしてください。');
    return name;
  }
  const empty=()=>({items:[],start:''});
  function decode(text){
    if(text===null)return empty();
    const raw=JSON.parse(text),state=empty();
    if(!Array.isArray(raw?.items)||raw.items.length>12)throw Error('views');
    for(const row of raw.items){
      const name=nameFor(row?.name,state.items),view=clean(row.view);
      if(!view)throw Error('view');
      state.items.push({name,view});
    }
    if([...builtins,...state.items].some(v=>v.name===raw.start))state.start=raw.start;
    return state;
  }
  // Compare with the copy shown in this dialog, including on a reset. A
  // failed write must never be reported as a successful save or deletion.
  function read(){
    let text;
    try{text=localStorage.getItem(key);}
    catch{return {state:empty(),error:'ブラウザーで保存できません。標準ビューはこの画面で使えます。'};}
    try{return {text,state:decode(text)};}
    catch{return {text,state:empty(),error:'保存内容を読み取れません。初期化すると再び保存できます。'};}
  }
  function write(previous,next){
    let before;
    try{before=localStorage.getItem(key);}catch{throw Error('保存領域にアクセスできません。');}
    if(before!==previous.text)throw Error('別の画面で変更されています。閉じてから開き直してください。');
    try{
      if(next===null)localStorage.removeItem(key);
      else{
        const state=decode(JSON.stringify(next)),text=JSON.stringify(state);
        localStorage.setItem(key,text);
        return {text,state};
      }
    }catch{throw Error('変更を保存できません。ブラウザーの空き容量と保存設定を確認してください。');}
  }
  function describe({board:b,density,tools:g}){
    const lower=b.mode===b.other?(b.mode==='machine'?'person':'machine'):b.other;
    return [modes[b.mode]+(b.split?' ＋ '+modes[lower]:''),b.mode==='load'?'設備占有率':colors[b.color]+'色',
      densities[density],b.daily?'日別':b.zoom?'拡大 '+b.zoom:'全体',g.map?'全体図':''].filter(Boolean).join('　');
  }

  // Use a native modal outside the inert workshop. Only an explicit choice
  // returns a layout to the caller. Save, rename and startup do not apply it.
  async function open({e,current,canReturn}){
    let saved=read();
    const dialog=document.createElement('dialog');
    dialog.id='pvDialog';
    dialog.setAttribute('aria-labelledby','pvTitle');
    dialog.innerHTML=`<div class="pvHead"><div><h2 id="pvTitle">業務ビュー</h2>
        <p>ガントの見せ方を切り替えます。権限・計画・絞り込みは変わりません。</p></div>
        <button type="button" data-pv="close" aria-label="閉じる" autofocus>✕</button></div>
      <div class="pvBody"><div id="pvOptions"></div>
      <div class="pvSave"><form id="pvForm"><label for="pvName">今の表示を保存</label>
        <input id="pvName" autocomplete="off" placeholder="例　朝会用" aria-describedby="pvPrivacy">
        <button class="pvPrimary" id="pvSave" type="submit">名前を付けて保存</button></form>
        <p id="pvPrivacy">同じブラウザーで共有します。個人名・製番は名前に含めないでください。</p>
        <p>検索語・選択作業・入力値・設備別の行高は保存しません。</p></div>
      <div id="pvList"></div></div>
      <div class="pvFoot"><div id="pvStatus" role="status" aria-live="polite"></div>
        <button type="button" data-pv="reset" class="pvDanger">表示設定を初期化</button></div>`;
    const q=s=>dialog.querySelector(s);
    const action=(act,title,i,desc='')=>`<button type="button" data-pv="${act}" data-i="${i}" aria-label="${e(title+' '+desc)}">${title}</button>`;
    const tell=(msg,error=false)=>{
      q('#pvStatus').textContent=msg;
      q('#pvStatus').classList.toggle('pvError',error);
    };
    const name=q('#pvName');
    function draw(){
      const {items,start}=saved.state;
      const entries=[...builtins,...items];
      const match=entries.find(v=>JSON.stringify(clean(v.view))===JSON.stringify(current));
      q('#pvOptions').innerHTML=`<div class="pvNow"><div><b>現在の表示${match?'　'+e(match.name):''}</b><p>${describe(current)}</p></div>
        ${canReturn?action('back','直前の表示に戻す',-1):''}</div>
        <div class="pvGrid">${builtins.map((b,i)=>`<button type="button" data-pv="use" data-i="${i}" aria-pressed="${b===match}">
        <svg aria-hidden="true" width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round">
        <path d="${['M4 26V6h8v9l8-5v5l8-5v16H4M10 21h2m6 0h3','M5 6h22M5 26h22M6 13h8m3 6h9','M5 8h22v19H5zM11 5v6m10-6v6M10 19l4 4 8-8'][i]}"/></svg>
        <span><b>${b.name}</b><small>${b.hint}</small></span></button>`).join('')}</div>
        <label class="pvStartup">起動時の表示<select id="pvStart"><option value="">前回の基本設定</option>
          ${entries.map((v,i)=>`<option value="${i}" ${start===v.name?'selected':''}>${e(v.name)}</option>`).join('')}</select></label>`;
      q('#pvList').innerHTML=`<h3>保存したビュー <span>${items.length} / 12</span></h3>`+
        (items.length?items.map((v,i)=>`<div class="pvRow"><button type="button" data-pv="use" data-i="${i+builtins.length}" aria-pressed="${v===match}">
          <b>${e(v.name)}</b><small>${describe(v.view)}</small></button>
          <div>${action('replace','上書き',i,v.name)+action('rename','名前変更',i,v.name)+action('delete','削除',i,v.name)}</div></div>`).join(''):
          '<p>名前を付けると、ここから呼び出せます。</p>');
      q('#pvStart').disabled=!!saved.error;
      name.disabled=q('#pvSave').disabled=!!saved.error||items.length>=12;
      q('[data-pv=reset]').disabled=saved.text===undefined;
    }
    function change(fn,success,focus){
      try{
        const next=decode(saved.text);
        fn(next);
        saved=write(saved,next);
        draw();tell(success);
        (q(focus)||q('#pvStart')).focus();
        return true;
      }catch(err){tell(err.message,true);return false;}
    }
    draw();tell(saved.error||'保存先はこのブラウザーです。',!!saved.error);
    document.body.append(dialog);
    try{
      return await new Promise(resolve=>{
        dialog.oncancel=dialog.onclose=()=>resolve(null);
        q('#pvForm').onsubmit=ev=>{
          ev.preventDefault();
          if(name.disabled)return;
          if(change(s=>s.items.push({name:nameFor(name.value,s.items),view:current}),
              '今の表示を保存しました。','#pvName'))name.value='';
          else name.focus();
        };
        dialog.onchange=ev=>{
          if(ev.target.id!=='pvStart')return;
          const pick=ev.target.value;
          if(!change(s=>{s.start=pick===''?'':[...builtins,...s.items][+pick].name;},
            '起動時の表示を保存しました。','#pvStart'))draw();
        };
        dialog.onclick=ev=>{
          const b=ev.target.closest('button[data-pv]');
          if(!b)return;
          const i=Number(b.dataset.i),{items,start}=saved.state,v=items[i];
          const focus='[data-pv=use][data-i="'+(i+builtins.length)+'"]';
          switch(b.dataset.pv){
            case 'close':return resolve(null);
            case 'back':return resolve({back:true});
            case 'use':return resolve([...builtins,...items][i]);
            case 'reset':
              if(confirm('このブラウザーの保存ビュー、起動時の指定、ガントの表示設定をすべて消しますか？\n計画・操作履歴・権限・入力中の値は維持します。')){
                try{write(saved,null);resolve({reset:true});}
                catch(err){tell(err.message,true);}
              }
              return;
            case 'replace':
              if(confirm('「'+v.name+'」を現在の表示で上書きしますか？')){
                change(s=>{s.items[i].view=current;},'今の表示で上書きしました。',focus);
              }
              break;
            case 'rename':{
              const proposed=prompt('新しいビュー名（1～32文字）',v.name);
              if(proposed!==null)change(s=>{
                const next=nameFor(proposed,s.items,i);
                if(s.start===v.name)s.start=next;
                s.items[i].name=next;
              },'名前を変更しました。',focus);
              break;
            }
            case 'delete':
              if(confirm('「'+v.name+'」を削除しますか？'+(start===v.name?' 起動時の指定も解除します。':''))){
                change(s=>{if(s.start===v.name)s.start='';s.items.splice(i,1);},'削除しました。',focus);
              }
              break;
          }
        };
        dialog.showModal();
      });
    }finally{
      if(dialog.open)dialog.close();
      dialog.remove();
    }
  }
  function startup(){
    const {items,start}=read().state;
    return [...builtins,...items].find(v=>v.name===start)?.view;
  }
  return {board,clean,standard,decode,read,write,open,startup,modes,colors,labels,sorts,presets,builtins,nameFor};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=BoardViews;
