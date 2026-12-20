'use strict';
// Cost inputs are part of the trial. Amounts returned by Rust are thousandths
// of a yen. Never round a row to whole yen before displaying the total.
function createCutCost({$,e,input,select,button,num,fmt,time,span,get}){
  const example=/*price-example*/null;
  const money=x=>fmt((x||0)/1000)+' 円';
  const prices=(ticket,c)=>Object.hasOwn(c.order_rates,ticket)?c.order_rates[ticket]:c.late_per_min;
  const field=(id,label,n,min=0,max=100000)=>input(id,label,n,'number',`min="${min}" max="${max}" step="1"`);
  const machines=()=>get().lanes.map((name,i)=>[i,name]);
  let index=0;
  function row(m){
    const i=++index;
    return `<div class="ncMachine" data-row="${i}">
      ${select('nxAltLane'+i,'追加の切断機',machines(),m.lane)}
      ${field('nxAltSetup'+i,'巻替 分／巻',m.setup,1,720)}
      ${field('nxAltCut'+i,'切断 分／回',m.per_cut,1,720)}
      ${field('nxAltRate'+i,'設備 円／分',m.per_min)}
      ${button('drop-machine','外す',i)}</div>`;
  }
  function fields(q){
    index=0;
    const c=q.costing||{...example.costing,others:[]};
    return `<div class="ncTerms ncOnly">
      <div class="ncTitle"><b>試算単価</b><small>入力例です。自社の条件に合わせて変更してください。</small></div>
      <div class="nxFields">
        ${field('nxPrice','材料 円／m',c.material_per_m,1)}
        ${field('nxDisposal','廃棄 円／m',c.disposal_per_m)}
        ${field('nxCredit','残材評価率 %',c.remnant_percent,0,100)}
        ${field('nxDelay','遅延 円／分',c.late_per_min)}
      </div>
      <p>保管残材の材料費に評価率を掛け、再利用を見込む分だけ差し引きます。注文別の遅延単価は下の一覧で変更できます。</p>
      <div class="swBetween"><b>切断機の追加</b>${button('add-machine','＋ 切断機を追加')}</div>
      <div id="nxOther">${c.others.map(row).join('')}</div>
      <small>基準機を含めて4台まで。刃幅と端面条件が共通の設備を選んでください。</small>
      <label class="ncStrict"><input type="checkbox" id="nxStrict" ${c.on_time_only?'checked':''}> 全注文が納期内で、既存作業の遅れが増えない案に絞る</label>
    </div>`;
  }
  function add(){
    const active=[...$('nxOther').querySelectorAll('select')];
    if(active.some(el=>!el.value))throw Error('先に追加した切断機を選択してください。');
    const chosen=new Set([num($('nxLane')),...active.map(num)]);
    if($('nxOther').children.length>=3)throw Error('基準機と合わせて4台まで追加できます。');
    if(chosen.size>=get().lanes.length)throw Error('「品目・設備」で使用できる設備を登録してください。');
    // Require an explicit choice: most machines in the catalog are not cutters.
    const q={lane:'',setup:$('nxSetup').value,per_cut:$('nxSpeed').value,per_min:$('nxPrimary').value};
    $('nxOther').insertAdjacentHTML('beforeend',row(q));
    const el=$('nxAltLane'+index);
    el.add(new Option('切断機を選択','','',true),0);
    el.focus();
  }
  function read(){
    const others=Array.from($('nxOther').children,el=>{
      const i=el.dataset.row;
      if(!$('nxAltLane'+i).value)throw Error('追加の切断機を選択してください。');
      return {lane:num($('nxAltLane'+i)),setup:num($('nxAltSetup'+i)),per_cut:num($('nxAltCut'+i)),per_min:num($('nxAltRate'+i))};
    });
    const order_rates={};
    for(const el of $('nxOrders').children){
      const field=el.querySelector('.ncPenalty input');
      if(field.value.trim()!=='')order_rates[el.querySelector('input').value.trim()]=num(field);
    }
    return {material_per_m:num($('nxPrice')),disposal_per_m:num($('nxDisposal')),remnant_percent:num($('nxCredit')),
      late_per_min:num($('nxDelay')),order_rates,primary_per_min:num($('nxPrimary')),others,on_time_only:$('nxStrict').checked};
  }
  function reuse(q){
    const c=q.costing;
    for(const [k,v] of Object.entries({
      nxCompareMode:'yen',nxLane:q.lane,nxSetup:q.setup,nxSpeed:q.per_cut,nxSaw:q.kerf,
      nxTrim:q.trim,nxMin:q.min_keep,nxCredit:c.remnant_percent,nxPrice:c.material_per_m,
      nxDelay:c.late_per_min,nxDisposal:c.disposal_per_m,nxPrimary:c.primary_per_min
    }))$(k).value=v;
    $('nxStrict').checked=c.on_time_only;
    $('nxOther').innerHTML=c.others.map(row).join('');
    $('nxForm').classList.add('ncEnabled');
    // Do not transfer customer references, due dates, order-specific rates or inventory.
    $('nxForm').scrollIntoView({block:'start'});
  }
  function details(p,initial=false){
    if(!p.estimate)return '';
    const c=p.query.costing,x=p.estimate;
    const lines=[['材料費',x.material],['保管残材の評価額',-x.credit],['廃棄費',x.disposal],['設備費',x.machine],['注文の遅延費',x.delay],['既存の遅れ増加分',x.existing]];
    const summary=`<div class="ncLedger">${lines.map(([n,v])=>`<div><small>${n}</small><b>${money(v)}</b></div>`).join('')}
      <div><small>試算合計</small><b>${money(x.total)}</b></div></div>`;
    const rates=`<small>材料 ${fmt(c.material_per_m)} 円/m　廃棄 ${fmt(c.disposal_per_m)} 円/m　残材評価 ${c.remnant_percent}%　共通遅延 ${fmt(c.late_per_min)} 円/分${Object.entries(c.order_rates).map(([k,v])=>'　'+e(k)+' '+fmt(v)+' 円/分').join('')}</small>`;
    if(initial)return `<details class="ncHistory"><summary>登録時の見積　${money(x.total)}　（取消・実績反映前）</summary>${summary}${rates}
      <p>${[{lane:p.query.lane,per_min:c.primary_per_min},...c.others].map(m=>e(get().lanes[m.lane])+' '+fmt(m.per_min)+' 円/分').join('　／　')}</p></details>`;
    return summary+rates;
  }
  function timeline(v,choices){
    const q=v.plan.query,c=q.costing;
    if(!c)return '';
    const primary=choices.find(t=>t.goals.includes('primary'));
    const delta=primary?primary.plan.estimate.total-v.plan.estimate.total:0;
    const label=primary&&primary!==v?`<b class="${delta<0?'bad':'ok'}">基準機のみの案より ${money(Math.abs(delta))} ${delta<0?'増加':delta>0?'削減':'差額なし'}</b>`:'';
    const begin=Math.min(...v.instructions.map(z=>z.start)),end=v.cost.end;
    const scale=n=>(n-begin)*100/(end-begin);
    const machines=[{lane:q.lane,per_min:c.primary_per_min},...c.others].map(m=>{
      const jobs=v.instructions.filter(j=>j.lane===m.lane).sort((a,b)=>a.start-b.start);
      if(!jobs.length)return '';
      const minutes=jobs.reduce((sum,j)=>sum+j.end-j.start,0);
      return `<div class="ncLane"><b>${e(get().lanes[m.lane])}</b>
        <div class="ncTrack">${jobs.map(j=>{
          const width=scale(j.end)-scale(j.start),note=j.lot+' '+span(j.start,j.end);
          return `<span title="${e(note)}" aria-label="${e(note)}" style="left:${scale(j.start)}%;width:${width}%">${width>=12?e(j.lot):''}</span>`;
        }).join('')}</div>
        <small>${minutes} 分 × ${fmt(m.per_min)} 円</small></div>`;
    }).join('');
    return `<div class="swBetween ncHead"><h3>費用の内訳</h3>${label}</div>${details(v.plan)}
      <div class="swBetween ncHead"><h3>設備別の切断予定</h3><b>${span(begin,end)} ・ ${end-begin} 分</b></div>
      <div class="ncChart">${machines}</div>`;
  }
  function penalty(t,d,i){
    if(!t.plan.query.costing)return '';
    const rate=prices(d.ticket,t.plan.query.costing);
    return `<td>${fmt(rate)}</td><td>${fmt(rate*Math.max(0,t.ready[i]-d.due))}</td>`;
  }
  return {example,fields,add,read,details,timeline,penalty,money,reuse};
}
