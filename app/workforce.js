'use strict';
// Every figure, including the interactive alternatives, comes from a complete
// Rust replay. Cost parameters are estimates. Workstation actions never post a
// schedule assembled from DOM rows.
const Workforce=(()=>{
  const number=x=>x.toLocaleString('ja-JP');
  const yen=x=>'¥'+number(x);
  const rate=m=>m.capacity?(100*m.busy/m.capacity).toFixed(1)+'%':'—';
  const money=m=>yen(m.regular+m.overtime);
  function band(v,btn){
    const m=v.workforce;
    if(!m)return '';
    return `<div class="wfSummary card"><div><b>人員計画</b><small>実績時点以降</small></div>
      ${[['人件費計',money(m)],['残業費（内数）',yen(m.overtime)],['残業',m.extra_minutes+' 分'],['応援',m.support_minutes+' 分'],['設備稼働率',rate(m)],['評価額',yen(m.total)]].map(([label,x])=>`<div><small>${label}</small><strong>${x}</strong></div>`).join('')}
      <div class="swLine">${btn('labor','スキル表','skills')+btn('labor','人員案を比較','cost','primary')}</div></div>`;
  }
  function detail(r,e,span){
    if(!r.team||r.a==null)return '';
    const duties=r.team.duties;
    const workEnd=r.b-r.team.unload;
    const steps=duties.some(d=>d.phase===3)?[[r.a,r.b,3]]:
      [[r.a,Math.min(workEnd,r.a+r.setup),0],[r.a+r.setup,workEnd,1],[workEnd,r.b,2]];
    let out='';
    for(const [a,b,phase] of steps){
      if(a>=b)continue;
      const parts=duties.filter(d=>d.phase===phase);
      const marks=[...new Set([a,b,...parts.flatMap(d=>[d.a,d.b])])].sort((a,b)=>a-b);
      for(let k=1;k<marks.length;k++){
        const start=marks[k-1],end=marks[k];
        const team=parts.filter(d=>d.a<=start&&d.b>=end);
        out+=`<div><span>${Gantt.phase(team[0]||{phase})}　${span(start,end)}</span><b>${e(team.map(d=>d.worker).join('・')||'無人')}</b></div>`;
      }
    }
    return `<section class="wfDetail"><strong>区分別の担当（計画・見込み）</strong>${out}</section>`;
  }
  function compare(views,tbl,choose){
    if(!views.some(([,v])=>v?.workforce))return '';
    const ok=views.filter(([,v])=>v?.workforce&&!v.workforce.blocked&&v.valid_forecasts);
    const best=Math.min(...ok.map(([,v])=>v.workforce.total));
    const body=views.map(([name,v],i)=>{
      const m=v?.workforce;
      if(!m)return `<tr><td>${name}</td><td colspan="9">${v?'人員条件なし':'担当指定と両立しない条件'}</td></tr>`;
      const valid=v.valid_forecasts&&!m.blocked;
      const recommended=valid&&best===m.total;
      return `<tr class="${recommended?'sel':''}"><td>${name}</td><td>${m.blocked||(!valid?'要確認':0)}</td>
        <td>${yen(m.regular)}</td><td>${yen(m.overtime)} ・ ${m.extra_minutes}分</td><td>${m.support_minutes}分</td>
        <td>${number(m.late)}分</td><td>${rate(m)}</td><td>${number(m.idle)}分</td>
        <td><b>${valid?yen(m.total):'—'}</b> ${recommended&&ok.length>1?'最小':''}</td><td>${choose&&valid?choose(i):''}</td></tr>`;
    }).join('');
    return tbl(['人員条件','未割付','通常人件費','残業費・時間','応援','計画遅れ合計','稼働率','遊休','評価額',''],body);
  }
  return {band,detail,compare};
})();

function createLaborPanel({$,e,card,select,flag,code,day,input,button,tbl,empty,timeInput,parseTime,span,time,num,text,get,canPlan,simulate,stage,render,rules}){
  const panels={cost:'費用・人員案',skills:'スキルマトリクス',crew:'工程別人数',shifts:'交替勤務・残業'};
  const defaults={late:100,idle:5,labor_percent:100,overtime_percent:125,support:false,overtime:false};
  const n=(id,label,value,min,max)=>input('cWf'+id,label,value,'number',`step="1" min="${min}" max="${max}"`);
  const read=id=>num($('cWf'+id));
  const act=(op,title,key='',style='')=>button('wf-'+op,title,key,style);
  let tab='cost',comparison=[],person='',process='',processRev=null,tested=null,exchange=[];
  const resetResults=()=>{comparison=[];tested=null;exchange=[];};
  function reset(){resetResults();person=process='';processRev=null;}
  const current=()=>rules().workers.find(w=>w.id===person)||rules().workers[0];
  const chooseWorker=()=>select('cWfWorker','作業者',rules().workers.map(w=>[w.id,w.id]),current().id);
  const help='人件費は作業に割り付けた時間分の見積です。同時監視の重複時間は1回だけ数えます。';
  const economics='計画遅れは未完了作業の予定と輸送時間で比較します。出荷判定を含む納入見込みは「納期影響」で確認してください。評価額 ＝（通常人件費 ＋ 残業費）× 人件費の重み ＋ 遅れ分数 × 遅れ単価 ＋ 遊休分数 × 遊休単価。稼働率は実績時点から最終完了までの対象設備の可動時間に占める占有時間です。';
  function cost(){
    const v=tested||rules().labor||defaults;
    const form=n('Late','遅れ単価（円/分）',v.late,0,100000)+n('Idle','遊休単価（円/分）',v.idle,0,100000)
       +n('Weight','人件費の重み（%）',v.labor_percent,0,500)+n('Premium','残業時給（%）',v.overtime_percent,100,400)
       +flag('cWfSupport','応援を許可',v.support)+flag('cWfOvertime','登録枠内の残業を許可',v.overtime)
       +act('policy','条件を試算')+act('compare','4通りを比較','','primary');
    return card('人員配置と費用の比較',help,form,
      (comparison.length?Workforce.compare(comparison,tbl,i=>act('pick','この案で試算',i,'swLink')):Workforce.compare([['保存済み',get()]],tbl))+
      `<div class="swPad wfDesc">${economics}<p>未割付を先に減らし、次に評価額を小さくします。未指示の所要量は含みません。原価・給与の確定値ではありません。</p>
      ${rules().workers.some(w=>!w.profile?.wage)?'<b class="bad">時給未設定の担当者は0円で計算します。スキルマトリクスで設定してください。</b>':''}</div>`);
  }
  function matrix(){
    const v=rules(),w=current();
    if(!w)return empty('「設備・資格・治工具」で作業者を先に登録してください。');
    const cols=[...new Set(v.workers.flatMap(x=>x.skills).concat(v.processes.flatMap(p=>[p.skill,...(p.crew?.skills||[])]).filter(Boolean)))].sort();
    const lines=v.workers.map(x=>{
      const f=x.profile;
      return `<tr class="${w===x?'sel':''}"><td>${act('edit',x.id,x.id,'swLink')}</td><td>${f?.support?'応援':'通常'}</td><td>${f?.wage?.toLocaleString()||'0'} 円</td><td>${f?.parallel||1} 台</td>${cols.map(k=>{
        const pct=x.skills.includes(k)?f?.efficiency[k]||100:0;
        return `<td>${pct?`<span class="wfSkill ${pct>100?'expert':pct<100?'junior':''}">${pct}%</span>`:'—'}</td>`;
      }).join('')}</tr>`;
    }).join('');
    const f=w.profile;
    return card('スキルマトリクス','有資格者の標準能率は100%。125%なら標準50分の加工を40分で計算します。共同作業は最も低い能率を使用します。',
      chooseWorker()+n('Wage','見積時給（円）',f?.wage||0,0,1000000)+n('Limit','監視上限（台）',f?.parallel||1,1,8)
      +flag('cWfHelper','応援要員',f?.support)+w.skills.map((skill,i)=>n('Rate'+i,skill+'（%）',f?.efficiency[skill]||100,25,400)).join('')
      +act('profile','能率・時給を試算','','primary'),
      tbl(['担当','区分','時給','同時監視',...cols.map(e)],lines)+`<p class="swPad">資格の追加・削除は「設備・資格・治工具」で行います。監視、交替制の加工、炉ラン、EPI、取り合わせは標準の加工時間を使います。</p>`);
  }
  function phases(){
    const v=rules(),masters=get().state.masters,keys=Object.keys(masters);
    if(!keys.length)return empty('工程マスタを先に登録してください。');
    const key=keys.includes(process)?process:keys[0],rev=processRev??masters[key].length;
    const p=Planning.requirement(v,key,rev),c=p?.crew;
    const titles=['段取り','加工','取出し'];
    const controls=select('cWfProcess','工程',keys.map(k=>[k,k+'　'+masters[k].at(-1).name]),key)
      +select('cWfRevision','適用する版',MasterData.options(masters[key]),rev)
      +'<strong class="revHint">'+e(rev?MasterData.scope(p)+'　試算時に第 '+rev+' 版専用に設定します。':'共通設定を使う全版が対象です。')+e('　工程の資格 '+(p?.skill||'なし'))+'</strong>'
      +titles.map((title,k)=>`<div class="wfPart">${n('Num'+k,title+'（人）',c?.counts[k]??(k===1&&p?.skill?1:0),0,8)}
        ${code('cWfSkill'+k,'必要資格',c?.skills[k]||'')}${n('Min'+k,'最低能率（%）',c?.min_efficiency?.[k]||0,0,400)}
        ${k===1?`<small>${rev?'標準 '+masters[key][rev-1].minutes+' 分':'標準時間は版別'}</small>`:n('Time'+k,k===0?'投入・準備（分）':'取出し（分）',k===0?c?.load||0:c?.unload||0,0,720)}</div>`).join('')
      +flag('cWfFixed','能率で加工時間を変えない',c?.fixed_time)+flag('cWfMonitor','加工中は多台監視',c?.monitor)+flag('cWfRotate','加工中に交替可',c?.handover)
      +act('crew','工程を試算','','primary')+(c?act('clear','区分設定を解除',key):'');
    const rows=v.processes.filter(p=>p.crew).map(p=>{
      const c=p.crew;
      return `<tr><td>${act('process',p.code+(p.revision?' v'+p.revision:' 共通'),p.code+(p.revision?'/'+p.revision:''),'swLink')}　${e(p.revision?masters[p.code][p.revision-1].name:'')}</td>${c.counts.map((n,i)=>`<td>${n?n+'人 ・ '+e(c.skills[i]||p.skill)+(c.min_efficiency?.[i]?' ≥'+c.min_efficiency[i]+'%':''):'無人'}　${i===1?'':(i===0?c.load:c.unload)+'分'}</td>`).join('')}
      <td>${[c.fixed_time?'時間固定':'',c.monitor?'多台監視':'',c.handover?'引継ぎ可':''].filter(Boolean).join(' ／ ')||'交替なし'}</td></tr>`;
    });
    return card('工程別の人員設定','投入・準備は品種切替の段取りに加算します。0人の区分も設備を占有します。資格の空欄は工程の資格を使います。最低能率は0で制限なし、25～400%で下限を指定します。',controls,
      rows.length?tbl(['工程','段取り','加工','取出し','作業条件'],rows.join('')):empty('区分未設定の工程は従来の工程条件を使用します。'));
  }
  function shifts(){
    const w=current();
    if(!w)return empty('作業者を登録してください。');
    const p=w.profile;
    const days=Array.from({length:31},(_,i)=>[i,day(i)]);
    const times=r=>r.map(x=>span(...x)).join(' ／ ')||'休み';
    const lines=[...(p?.roster||[]).map(({day:d,shifts},i)=>['roster',i,'交替勤務　'+day(d),times(shifts)]),
      ...(p?.extra||[]).map((pair,i)=>['extra',i,'残業可能',span(...pair)])];
    const form=chooseWorker()+select('cWfType','設定',[['shift','当日の勤務を置換'],['off','指定日を休み'],['extra','残業枠を追加']],'shift')
      +select('cWfDay','生産日',days,0)+timeInput('cWfFrom','開始',0)+timeInput('cWfTo','終了',240)
      +flag('cWfSplit','後半あり')+timeInput('cWfFrom2','後半開始',285)+timeInput('cWfTo2','後半終了',540)
      +act('shift','勤務を試算','','primary');
    const swap=rules().workers.length<2?'':card('交替案の比較','選択した生産日の所定勤務だけを2人の間で交換します。本人の不在・資格・時給・残業可能枠は変わりません。',
      select('cWfLeft','作業者 A',rules().workers.map(w=>[w.id,w.id]),exchange[0]?.[0]||w.id)
      +select('cWfRight','作業者 B',rules().workers.map(w=>[w.id,w.id]),exchange[0]?.[1]||rules().workers.find(x=>x!==w).id)
      +select('cWfDate','交換日',days,exchange[0]?.[2]??Math.ceil(get().state.clock/1440))+act('swap','勤務交換を比較')+act('search','A の交換先を探索','','primary'),
      '<p class="swPad">探索では、指定日の作業者 A と勤務帯が異なる全員を候補にして、同じ計算方式で評価額の低い実行可能な案を最大3件表示します。</p>'+
      (!exchange.length?'':Workforce.compare(exchange.slice(1),tbl,i=>i?act('accept','交換案を試算',i,'swLink'):'')));
    return card('交替勤務と残業枠','日別の勤務は通常の勤務帯を置き換えます。選択日の朝08:00を起点に、翌朝02:00は「+1 02:00」と入力します。残業は登録枠の中でのみ割付可能です。',form,
      `<p class="swPad"><b>${e(w.id)}　通常勤務</b>　${w.shifts?.length?times(w.shifts):'制限なし'}　不在や共通休日は勤務・残業より優先されます。</p>`+
      (lines.length?tbl(['区分','時間帯',''],lines.map(([type,i,title,period])=>`<tr><td>${title}</td><td>${period}</td><td>${canPlan()?act('remove','削除',type+'/'+i,'swLink'):''}</td></tr>`).join('')):empty('日別の変更はありません。')))+swap;
  }
  function view(){
    const tabs=Object.entries(panels).map(([key,label])=>act('panel',label,key,tab===key?'picked':'')).join('');
    return `<div class="swLine wfTabs">${tabs}</div>${({cost,skills:matrix,shifts,crew:phases})[tab]() }`;
  }
  function policy(){
    return {late:read('Late'),idle:read('Idle'),labor_percent:read('Weight'),overtime_percent:read('Premium'),
      overtime:$('cWfOvertime').checked,support:$('cWfSupport').checked};
  }
  function change(el){
    if(['cWfLeft','cWfRight','cWfDate'].includes(el.id)&&exchange.length){
      exchange=[];
      $('swContent').querySelector('[data-op="cap-wf-swap"]').closest('section').querySelector('.swScroll')?.remove();
    }
    if(el.id==='cWfWorker'){person=el.value;render();}
    if(el.id==='cWfProcess'){process=el.value;processRev=null;render();}
    if(el.id==='cWfRevision'){processRev=+el.value;render();}
  }
  // Only the ordinary shift changes hands. The complete Rust replay checks
  // extra hours, qualifications, existing reservations and coverage per phase.
  async function exchangeShifts(v,automatic){
    const a=text('cWfLeft'),b=text('cWfRight'),d=read('Date');
    if(!automatic&&a===b)throw Error('異なる作業者を選んでください。');
    if(d*1440<get().state.clock)throw Error('開始済みの生産日は交換できません。');
    const hours=p=>p.profile?.roster.find(r=>r.day===d)?.shifts??(p.shifts?.length?p.shifts:[[0,1440]]);
    const left=hours(v.workers.find(w=>w.id===a));
    const others=v.workers.filter(w=>w.id!==a&&(automatic||w.id===b)&&JSON.stringify(hours(w))!==JSON.stringify(left));
    if(!others.length)throw Error(automatic?'勤務帯の異なる交換先がありません。':'この日の勤務帯は同じです。');
    const before=simulate(get().method,{type:'rules',rules:v});
    const candidates=[];
    const dialog=document.createElement('dialog');
    const progress=document.createElement('p'),stop=document.createElement('button');
    if(automatic){
      stop.textContent='探索を中止';
      stop.onclick=()=>dialog.close();
      dialog.append(progress,stop);
      document.body.append(dialog);
      dialog.showModal();
    }
    try{
      for(const [index,other] of others.entries()){
        if(automatic){
          progress.textContent=`勤務交換を比較中　${index+1} / ${others.length} 人`;
          await new Promise(resolve=>setTimeout(resolve,12));
          if(!dialog.open)return;
        }
        const rules=structuredClone(v);
        for(const [id,shifts] of [[a,hours(other)],[other.id,left]]){
          const worker=rules.workers.find(w=>w.id===id);
          const p=worker.profile??={roster:[]};
          p.roster=p.roster.filter(r=>r.day!==d);
          p.roster.push({day:d,shifts});p.roster.sort((a,b)=>a.day-b.day);
        }
        let after;
        try{after=simulate(get().method,{type:'rules',rules});}
        catch(error){
          if(automatic&&/所定勤務・共通休日|交替勤務・残業は計/.test(error.message))continue;
          throw error;
        }
        if(automatic&&(after.workforce.blocked||!after.valid_forecasts))continue;
        candidates.push([e(a)+' ⇄ '+e(other.id)+'　'+day(d),after]);
        candidates.sort(([,x],[,y])=>x.workforce.total-y.workforce.total||x.workforce.late-y.workforce.late);
        if(candidates.length>3)candidates.pop();
      }
    }finally{dialog.remove();}
    if(!candidates.length)throw Error('残業枠・人員・勤務条件を満たす交換案がありません。');
    exchange=[[a,b,d],['現在の条件',before],...candidates];
    return render();
  }
  function action(op,id){
    if(op==='panel'){tab=id;return render();}
    if(op==='edit'){person=id;return render();}
    if(op==='process'){const [key,rev]=id.split('/');process=key;processRev=Number(rev||0);return render();}
    if(!canPlan())throw Error('計画担当の権限が必要です。');
    const v=structuredClone(rules());
    v.labor??={...defaults};
    const w=v.workers.find(x=>x.id===current()?.id);
    const profile=()=>w.profile??={wage:0,support:false,parallel:1,efficiency:{},extra:[],roster:[]};
    switch(op){
      case 'swap':case 'search':return exchangeShifts(v,op==='search');
      case 'accept':return stage(exchange[+id+1][1].state.rules);
      case 'policy':v.labor=policy();break;
      case 'compare':{
        const common=policy();
        const variants=[['所定内',false,false],['応援可',true,false],['残業可',false,true],['応援・残業可',true,true]];
        const result=[];
        for(const [name,support,overtime] of variants){
          const labor={...common,support,overtime};
          const blocked=v.overrides.some(o=>o.worker&&!support&&v.workers.find(w=>w.id===o.worker)?.profile?.support);
          result.push([name,blocked?null:simulate(get().method,{type:'rules',rules:{...v,labor}})]);
        }
        comparison=result;tested=common;return render();
      }
      case 'pick':return stage(comparison[+id][1].state.rules);
      case 'profile':{
        Object.assign(profile(),{wage:read('Wage'),parallel:read('Limit'),support:$('cWfHelper').checked,
          efficiency:Object.fromEntries(w.skills.map((k,i)=>[k,read('Rate'+i)]))});break;
      }
      case 'clear':delete Planning.editRequirement(v,id,+text('cWfRevision')).crew;break;
      case 'crew':{
        process=text('cWfProcess');
        processRev=+text('cWfRevision');
        const p=Planning.editRequirement(v,process,processRev);
        const counts=[0,1,2].map(i=>read('Num'+i)),skills=counts.map((_,i)=>text('cWfSkill'+i)||null);
        if(counts.some((n,i)=>n&&!skills[i]&&!p.skill))throw Error('人数を指定した区分に必要資格を入力してください。');
        const min=counts.map((n,k)=>read('Min'+k));
        if(min.some((v,k)=>v&&(!counts[k]||v<25||v>400)))throw Error('最低能率は有人区分で25～400%、制限なし・無人は0にしてください。');
        p.crew={min_efficiency:min,fixed_time:$('cWfFixed').checked,load:read('Time0'),unload:read('Time2'),counts,skills,monitor:$('cWfMonitor').checked,handover:$('cWfRotate').checked};
        break;
      }
      case 'shift':{
        const type=text('cWfType'),d=read('Day'),f=profile();
        const slot=t=>[parseTime('cWfFrom'+t),parseTime('cWfTo'+t)];
        if(type==='extra'){
          if($('cWfSplit').checked)throw Error('残業枠は時間帯ごとに登録してください。');
          const pair=slot('');
          if(pair[1]>1440)throw Error('残業枠は翌日08:00までです。');
          f.extra.push(pair.map(m=>m+1440*d));f.extra.sort((a,b)=>a[0]-b[0]);
        }else{
          const segments=type==='off'?[]:[slot('')];
          if(type==='shift'&&$('cWfSplit').checked)segments.push(slot('2'));
          f.roster=f.roster.filter(x=>x.day!==d);f.roster.push({day:d,shifts:segments});f.roster.sort((a,b)=>a.day-b.day);
        }
        break;
      }
      case 'remove':{
        const [type,i]=id.split('/');profile()[type].splice(+i,1);break;
      }
      default:return;
    }
    return stage(v);
  }
  return {view,change,action,reset,resetResults,show:id=>{tab=id;}};
}
