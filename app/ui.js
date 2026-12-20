(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const {model,decode,cmp,copy,time,names}=Planner;
  let d,base,hand,plans,cur,key,equip=true,large=false,drag=null,report='';
  $('engine').textContent=EngineBridge.label;
  const titles=['納期超過','遅れ合計','段取り時間','基準から変更','全件完了'];
  const units=['件','分','分','工程',''];
  let shared;
  function reset(stops=[],published=null){
    d=model($('case').value); d.stops=stops;
    base={...decode(d,d.start),mode:'base'};hand=null;plans=[base];cur=base;
    key=d.mode==='tiny'?'D.0':'W22.1';equip=true;large=false;drag=null;
    report='各方式の候補を比較し、行を選んで表示できます。';
    if(published){
      cur={...decode(d,published.x,base),mode:'published'};
      if(cur.score.some((v,i)=>v!==published.score[i]))throw Error('共有計画と計算結果が一致しません。');
      plans.push(cur);report='共有版の確定案を表示中です。再探索の出発案は基準案です。';
    }
    $('viewport').scrollLeft=0; draw();
  }
  function showScores(){
    $('which').textContent=names[cur.mode];
    $('intro').textContent=`${d.jobs.length} 製番・${cur.rows.length} 工程・${d.lanes.length} 設備　｜　先頭の ${d.fixed} は初工程を 08:00 に固定`;
    $('stats').innerHTML=cur.score.map((v,i)=>{
      const diff=v-base.score[i],val=i===4?time(v):v;
      const mark=diff?`<em class="${diff>0?'bad':''}">${diff>0?'+':'−'}${Math.abs(diff)}${i===4?'分':''}</em>`:'';
      return `<div><b>${titles[i]}</b><strong class="${i<2?(v?'bad':'ok'):''}">${val}</strong><small>${units[i]}</small>${mark}</div>`;
    }).join('');
    $('results').innerHTML=plans.map((p,i)=>`<tr data-i="${i}" class="${p===cur?'sel':''}"><td><button aria-pressed="${p===cur}">${names[p.mode]}</button></td>${p.score.map((v,k)=>`<td class="${!k?v?'bad':'ok':''}">${k===4?time(v):v+' '+units[k]}</td>`).join('')}<td>${p.x.order.join(' → ')}</td></tr>`).join('');
    $('status').textContent=EngineBridge.label+'　｜　'+report;
  }
  function chart(){
    const tiny=d.mode==='tiny', gran=tiny?30:60;
    const stops=Planner.calendar(d);
    const horizon=Math.ceil(Math.max(tiny?180:480,...d.stops.map(z=>z.end),cur.score[4],...d.jobs.map(j=>j.due))/gran)*gran;
    const pct=m=>(100*m/horizon)+'%';
    const active=cur.ops[key];
    $('zoom').textContent=large?'縮小 −':'拡大 ＋';
    $('grid').style.minWidth=Math.max(large?1420:735,(horizon/gran)*(large?140:70)+144)+'px';
    for(const e of ['lane','order']){
      const ok=(e==='lane')===equip;
      $(e).classList.toggle('on',ok);$(e).setAttribute('aria-pressed',ok);
    }
    const legend=tiny?[['X','品目群 X'],['Y','品目群 Y']]:[['W','長物'],['E','半導体'],['A','組立'],['M','複合']];
    legend.push(['set','段取り'],['redline',equip?'納期超過':'納期線']);
    if(d.stops.length)legend.push(['offhours','停止']);
    $('legend').innerHTML=legend.map(([c,t])=>`<span><i class="${c}"></i>${t}</span>`).join('');
    const row=(cl,l,r,inside,m='')=>`<div class="row ${cl}"><div class="name">${l}<small>${r}</small></div><div class="track" data-m="${m}" data-h="${horizon}" style="background-size:${pct(gran)} 100%,${pct(gran/2)} 100%">${inside}</div></div>`;
    let ticks='';
    for(let i=0;i<horizon;i+=gran)ticks+=`<span class="tick" style="left:${pct(i)}">${time(i)}</span>`;
    let h=row('axis',equip?'設備名':'製番',equip?(tiny?'稼働分':'日負荷'):'製造期限',ticks);
    function bar(r){
      const j=d.by[r.id],late=cur.done[r.id].delay&&r.k===j.ops.length-1;
      const title=`${r.id}　${r.op.name}　${d.lanes[r.m][0]}　${time(r.a+r.s)}〜${time(r.b)}${r.s?'　段取り '+r.s+' 分':''}${r.fixed?'　固定':''}${late?'　納期超過':''}`;
      let caption=equip?r.id:r.op.name;
      if(equip && (large||r.op.min/horizon>.14))caption+=' '+r.op.name;
      if(r.fixed)caption='◆ '+caption;
      return (r.s?`<span class="slot set" title="段取り ${r.s} 分" style="left:${pct(r.a)};width:${pct(r.s)}"></span>`:'')+
        `<button data-key="${r.key}" title="${title}" aria-label="${title}" class="op ${j.group}${r.key===key?' chosen':''}${late?' late':''}" draggable="${equip&&!r.fixed}" style="left:${pct(r.a+r.s)};width:${pct(r.op.min)}">${caption}</button>`;
    }
    if(equip)d.lanes.forEach(([name],m)=>{
      const available=480-stops[m].reduce((sum,z)=>sum+Math.max(0,Math.min(480,z.end)-z.start),0);
      const occ=cur.sum[m],cl=(active.m===m?'active ':'')+(occ>available?'over':'');
      const cover=stops[m].map(z=>'<span class="offhours" title="停止 '+time(z.start)+' 〜 '+time(z.end)+'" style="left:'+pct(z.start)+';width:'+pct(z.end-z.start)+'"></span>').join('');
      const rate=available?Math.round(occ/available*100)+'%':'全休';
      h+=row(cl,name,tiny?occ+' 分':rate,cover+cur.rows.filter(r=>r.m===m).map(bar).join(''),m);
    });
    else d.jobs.forEach(j=>{
      const content=cur.rows.filter(r=>r.id===j.id).map(bar).join('')+`<span class="due" style="left:${pct(j.due)}"></span>`;
      h+=row(j.id===active.id?'active':'',j.id,time(j.due),content);
    });
    $('grid').innerHTML=h;
  }
  function detail(){
    const r=cur.ops[key],j=d.by[r.id],x=cur.x,delay=cur.done[j.id].delay;
    const jump=o=>`<button data-key="${o.key}" class="${key===o.key?'current':''}">${o.key.split('.')[0]}　${o.name}</button>`;
    const prev=j.pred.map(p=>jump(d.by[p].ops.at(-1))).join(' ＋ ');
    const next=d.jobs.filter(n=>n.pred.includes(j.id)).map(n=>jump(n.ops[0])).join(' ／ ');
    $('route').innerHTML='<span>前後工程</span>'+[prev,...j.ops.map(jump),next].filter(Boolean).join(' → ');
    const priority=x.order.indexOf(r.id),dis=r.fixed?'disabled':'';
    const alt= j.ops[0].resources,reason=[];
    if(r.stopped)reason.push('設備停止の終了');
    if(r.free===r.a&&r.free)reason.push('設備の空き');
    if(r.ready===r.a&&r.ready)reason.push(r.k||j.pred.length?'先行作業の完了':'着手可能時刻');
    if(r.wait===r.a&&r.wait)reason.push('開始下限');
    const fields=[['設備',d.lanes[r.m][0]],['段取り開始',r.s?time(r.a)+'（'+r.s+'分）':'なし'],['加工時間帯',time(r.a+r.s)+' 〜 '+time(r.b)],['着手可能',time(r.ready)],['設備の空き',time(r.free)],['製番の納期',time(j.due)]];
    const first=r.id===d.fixed;
    $('detail').innerHTML=`<h2>${r.id}　${r.op.name}<span class="badge ${delay?'bad':''}">${delay?delay+'分遅れ':'納期内'}</span></h2>
      <h3>${j.label} <b>　${r.k+1} / ${j.ops.length} 工程</b></h3>
      <dl>${fields.map(([a,b])=>`<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl>
      <p class="result">${r.fixed?'先頭作業を固定しています。':reason.length?'開始を決めた条件　'+reason.join('・'):'始業と同時に開始できます。'}</p>
      <div class="form"><label>開始下限<input type="time" min="08:00" max="19:00" step="60" required id="earliest" value="${time(r.wait)}" ${dis}></label>
      <label>製番の優先順<select id="priority" ${first?'disabled':''}>${x.order.map((_,i)=>i<1&&!first?'':`<option value="${i}" ${priority===i?'selected':''}>${i+1} 番目</option>`).join('')}</select></label>
      ${alt.length>1?`<label>初工程の設備<select id="resource">${alt.map(m=>`<option value="${m}" ${x.choice[j.id]===m?'selected':''}>${d.lanes[m][0]}</option>`).join('')}</select></label>`:''}
      <div class="two"><button id="edit" class="primary" ${dis}>手動案を作成</button><button id="release" ${r.wait?'':'disabled'}>下限解除</button></div></div>
      <p>開始下限は段取りを含む最早時刻です。探索中も守ります。優先順と設備は探索で変わる場合があります。</p>`;
    $('edit').onclick=()=>{
      if(!$('earliest').reportValidity())return;
      const x=copy(cur.x);const [hh,mm]=$('earliest').value.split(':').map(Number);
      x.delays[key]=(hh-8)*60+mm;
      x.order.splice(Number($('priority').value),0,...x.order.splice(priority,1));
      if($('resource'))x.choice[j.id]=Number($('resource').value);
      manual(x);
    };
    $('release').onclick=()=>{const x=copy(cur.x);delete x.delays[key];manual(x);};
  }
  function draw(){showScores();chart();detail();shared?.changed();}
  function manual(x){
    hand={...decode(d,x,base),mode:'hand'};plans=[base,hand];cur=hand;
    report='手動案を更新しました。次の探索は手動案から始めます。';draw();
  }
  function choose(e){
    const b=e.target.closest('[data-key]');
    if(b){key=b.dataset.key;chart();detail();}
  }
  $('grid').onclick=choose;$('route').onclick=choose;
  $('grid').ondragstart=e=>{
    const b=e.target.closest('.op');
    if(!b||!equip||cur.ops[b.dataset.key].fixed){e.preventDefault();return;}
    drag={r:cur.ops[b.dataset.key],offset:e.clientX-b.getBoundingClientRect().left};
    e.dataTransfer.setData('text/plain',drag.r.key);e.dataTransfer.effectAllowed='move';
  };
  $('grid').ondragend=()=>{drag=null;};
  $('grid').ondragover=e=>{if(drag&&e.target.closest('.track')?.dataset.m===String(drag.r.m))e.preventDefault();};
  $('grid').ondrop=e=>{
    const t=e.target.closest('.track');
    if(!t||!drag||t.dataset.m!==String(drag.r.m))return;
    e.preventDefault();
    const b=t.getBoundingClientRect(),x=copy(cur.x);
    const a=Math.round((e.clientX-b.left-drag.offset)*Number(t.dataset.h)/b.width)-drag.r.s;
    key=drag.r.key;drag=null;x.delays[key]=Math.max(0,Math.min(660,a));manual(x);
  };
  $('results').onclick=e=>{const row=e.target.closest('tr');if(row){cur=plans[Number(row.dataset.i)];draw();}};
  $('run').onclick=()=>{
    if(!$('seed').reportValidity())return;
    const seed=Number($('seed').value),budget=Number($('budget').value);
    const start=hand||base,modes=['ga','sa','mix'];
    if(d.mode==='tiny')modes.push('exact');
    const protect=$('protect').checked;let results;
    try { results=modes.map(m=>EngineBridge.run(d,start,base,m,seed,budget,protect)); }
    catch(e){$('status').textContent='計算を中止しました。'+e.message;return;}
    plans=[base,...(hand?[hand]:[]),...results];cur=[...results].sort(cmp)[0];
    const hits=results.filter(r=>cmp(cur,r)===0);
    report=`${names[start.mode]}から探索　${protect?'遅れ上限あり':'遅れ上限なし'}　シード ${seed}・各 ${budget} 回${d.mode==='tiny'?' ＋ 全24通り':''}　${hits.length>1?'首位 '+hits.length+' 案が同点':'首位 '+names[cur.mode]}`;
    draw();
  };
  $('save').onclick=()=>{
    const obj={engine:EngineBridge.label,format:'aps-demo-0.8',input:d,selected:cur.mode,scoreOrder:titles,plans};
    const url=URL.createObjectURL(new Blob([JSON.stringify(obj,null,2)],{type:'application/json'}));
    const a=document.createElement('a');a.download='schedule-'+d.mode+'.json';a.href=url;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  $('lane').onclick=()=>{equip=true;chart();};$('order').onclick=()=>{equip=false;chart();};
  $('zoom').onclick=()=>{large=!large;chart();};
  names.published='確定案';
  shared=connectBoard(()=>({d,cur,hand,base}),reset);
  $('case').onchange=()=>shared.switchBoard();$('reset').onclick=()=>{$('seed').value=42;$('budget').value=1200;$('protect').checked=true;shared.switchBoard();};
  reset();
})();
