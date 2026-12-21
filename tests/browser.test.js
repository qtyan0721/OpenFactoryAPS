// Run the packaged UI in a fresh local-only profile on Windows and Linux.
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {existsSync,mkdtempSync,readFileSync,writeFileSync,rmSync}=require('node:fs');
const {join,win32}=require('node:path');
const {tmpdir}=require('node:os');
const {pathToFileURL}=require('node:url');

async function exercise(){
  const $=s=>document.querySelector(s);
  const check=(ok,note)=>{if(!ok)throw Error(note+'　'+($('#swMessage')?.textContent||''));};
  const settle=()=>new Promise(resolve=>setTimeout(resolve,15));
  const click=async (op,id,expectError=false)=>{
    const selector='#workshop [data-op="'+op+'"]'+(id?'[data-id="'+id+'"]':'');
    const b=$(selector);
    check(b&&!b.disabled&&b.getClientRects().length,selector);
    b.click();await settle();
    check(!!$('.swAlert')===expectError,op);
  };
  const fill=async(id,v)=>{
    const el=$('#'+id);
    check(el,id);
    el.value=v;
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
    await settle();
  };
  window.confirm=()=>true;
  const read=()=>JSON.parse(localStorage.getItem('OpenFactoryAPS.v25.line')||'[]');
  const op=s=>'tr-fab-'+s;
  await settle();
  check(EngineBridge.ready&&!$('#swBootError')&&$('#workshop .brand').innerText.includes('0.25.3')&&
    $('#swNav [data-id="board"]')&&$('#swContent').textContent.trim(),'manufacturing application startup');
  await fill('swSeed','line');
  await click(op('new'));
  check($('#wfLot').value==='','manual orders must not silently select a reel');
  await click(op('preview'),null,true);
  await click(op('close'));
  await click('tr-root','RED-01');
  await click(op('new'),'RED-01');
  check($('#wfLot').value==='RED-01'&&$('#wfSource').textContent.includes('12,000'),'remaining segment');
  await click(op('close'));
  await click(op('find'));
  await fill('wfItem','2芯束線　2 芯');
  await click(op('rank'));
  check($('#wfList').textContent.includes('690 mm'),'1195 - 500 - 5');
  await click(op('pick'),'C1-2');
  check($('#wfLot').value==='C1-2'&&$('#wfQty').value==='500','picked lot');
  await click(op('close'));
  for(const [step,name,count] of [[0,'REV1',1],[1,'MID1',3],[2,'LEN1',1],[3,'END1',2]]){
    await click(op('demo'));
    check($('#wfId').value===name,'example '+name);
    check(document.documentElement.scrollWidth<=innerWidth,'form overflow');
    await click(op('preview'));
    check(read().length===3*step,'preview is read-only');
    if(step===1){
      check($('#wfPreview').innerText.includes('11,305')&&$('#wfPreview').innerText.includes('21,805'),'both source ranges');
      await fill('wfBegin','5');
      check(!$('[data-op="tr-fab-save"]'),'stale preview');
      await click(op('preview'),null,true);
      check(!$('#wfPreview button'),'invalid kerf');
      await fill('wfBegin','195');
      await click(op('preview'));
    }
    check(document.documentElement.scrollWidth<=innerWidth,'preview overflow');
    await click(op('save'));
    check(read().at(-1).command.order.id===name,'saved '+name);
    await click('start');
    await click('finish',null,true);
    check(read().length===step*3+2,'ungraded finish blocked');
    for(let i=0;i<count;i++)await fill('trGrade'+i,'good');
    await click('finish');
    check(!!$('#trPoint'),'return to reel');
  }
  check(read().length===12,'all operations recorded');
  await fill('trPoint','11555');
  await click('tr-search');
  check($('#trPath').innerText.includes('END1-1'),'history at cut boundary');
  await click(op('find'));
  await fill('wfItem','2芯束線　2 芯');
  await fill('wfNeed','190');
  await click(op('rank'));
  check($('#wfList tbody tr').innerText.includes('そのまま使用可'),'exact match first');
  await click(op('close'));
  await click(op('new'),'MID1-1');
  await fill('wfKind','reverse');
  await fill('wfId','HOLD1');
  await fill('wfTicket','WO-103');
  await fill('wfReason','再検査');
  await click(op('preview'));
  await click(op('save'));
  await click('start');
  await fill('trGrade0','hold');
  await click('finish');
  check($('#trPath').innerText.includes('保留'),'held reel visible in history');
  await click(op('find'));
  await fill('wfItem','2芯束線　2 芯');
  await fill('wfNeed','190');
  await click(op('rank'));
  check(!$('#wfList').innerText.includes('HOLD1-1')&&!$('#wfList').innerText.includes('そのまま使用可'),'exclude held reel');
  await click(op('close'));
  await click('tab','master');
  await click('newMaster');
  await fill('swKind','gather');
  check(!!$('#swWire option[value="scale"]')&&!$('#swWire option[value="reverse"]'),'gather modes');
  await fill('swKind','process');
  check(!!$('#swWire option[value="reverse"]'),'reel modes');
  await fill('swSeed','service');
  check($('.auTree').innerText.includes('PCB-0742'),'tree serial');
  await click('tr-needs');
  check($('.auPanel').innerText.includes('Q9-1'),'shortage');
  await click('tr-backUnit');
  await click('tr-partial');
  await fill('trId','D1');
  await fill('trReason','基板交換');
  await click('tr-preview',null,true);
  $('.auRemove[value="2"]').click();
  await click('tr-preview');
  await click('tr-apply');
  await click('start');
  await click('finish',null,true);
  await fill('trGrade1','hold');
  await click('finish');
  await click('tr-order');
  check($('#trInput0').value==='D1-1'&&!$('#trInput1 option[value="D1-2"]'),'retained and held');
  await fill('trInput1','BOARD-B');
  await fill('trId','B1');
  await fill('trReason','代替基板B');
  await click('tr-preview');
  check($('#trPreview').innerText.includes('PCB-0801'),'confirm new board');
  await click('tr-apply');
  await click('start');
  await click('finish');
  await click('tab','units');
  await click('tr-impact');
  await click('tr-exampleImpact');
  check($('#trResults').innerText.includes('取外済'),'old board removed');
  await fill('swSeed','cutting');
  await click('nest-compare');
  check($('#nxOutput').innerText.includes('96.92%'),'net yield');
  check(document.querySelectorAll('.nxChoices button').length===3,'three objectives');
  await click('nest-pick','1');
  check($('#nxOutput').innerText.includes('2,240 mm'),'material-efficient reel');
  await fill('nxRate','5');
  check(!$('[data-op="nest-apply"]'),'changed settings invalidate the cut plan');
  await click('nest-compare');
  await click('nest-apply');
  await click('work','NEST1-01');
  await click('start');
  check($('#trGrade0').value==='scrap','trim is never inventory');
  await click('finish',null,true);
  await fill('trGrade1','good');
  await fill('trGrade2','good');
  await click('finish');
  check(!$('#nxLots [data-lot="NEST1-01-2"]'),'cannot re-use a customer piece');
  check(!!$('#nxLots [data-lot="NEST1-01-3"]'),'remnant available');
  await click('nest-cancel','NEST1');
  check($('#swContent').innerText.includes('取消分あり'),'unstarted job only');
  await fill('swSeed','cutcost');
  await click('nest-compare');
  check($('.ncLedger').innerText.includes('6,390.25 円'),'priced cutting breakdown');
  check(document.querySelectorAll('.ncLane').length===2,'parallel lanes');
  await click('nest-pick','3');
  check($('.ncLedger').innerText.includes('6,490.25 円'),'single cutter cost');
  await fill('nxCredit','101');
  check(!$('.ncLedger'),'changed price clears quote');
  await click('nest-compare',null,true);
  await fill('nxCredit','85');
  await click('nest-compare');
  await click('nest-apply');
  check($('.ncHistory').innerText.includes('6,390.25 円'),'retained estimate');
  check(document.documentElement.scrollWidth<=window.innerWidth,'cost layout must fit');
  await fill('swSeed','mrp');
  check($('#mrpResult').innerText.includes('1,500 mm'),'time-phased shortage');
  await click('mrp-tab','edit');
  await fill('mr1Qty','5');
  await click('mrp-trial');
  check($('#mrpTrial').innerText.includes('2,500 mm'),'trial uses new sets');
  await fill('mr1Qty','0');
  check($('#mrpSave').disabled&&!$('#mrpTrial').innerText,'invalidated trial');
  await click('mrp-trial',null,true);
  await fill('mr1Qty','5');
  await click('mrp-trial');
  await click('mrp-save');
  await click('mrp-propose','RED|180');
  check($('#mrpQty').value==='3000','rounded receipt');
  await click('mrp-post');
  await click('mrp-receive','IN-003');
  await fill('mrpLot','MRP-L');
  await fill('mrpQty','3001');
  await click('mrp-post',null,true);
  await fill('mrpQty','1000');
  await click('mrp-post');
  check($('#mrpPage').innerText.includes('一部受入'),'partial receipt');
  await click('mrp-cancel','IN-003');
  check($('#mrpPage').innerText.includes('取消 2,000'),'cancel balance only');
  check(document.documentElement.scrollWidth<=window.innerWidth,'MRP layout must fit');
  await fill('swSeed','delivery');
  await click('dl-plus');
  const impact=()=>$('#dlResult').innerText;
  check(impact().includes('90 分遅れ')&&impact().includes('35 分遅れ')&&impact().includes('余裕なし'),'direct and capacity delays');
  check(!localStorage.getItem('OpenFactoryAPS.v25.delivery'),'trial must not persist');
  await fill('dlAt','11:99');
  check($('[data-op=dl-save]').disabled,'invalidated arrival preview');
  await click('dl-trial',null,true);
  await fill('dlAt','10:30');
  await click('dl-trial');
  await click('dl-save');
  check(impact().includes('登録済み')&&impact().includes('+150 分'),'committed estimate');
  await fill('dlClock','10:31');
  await click('dl-time');
  check(impact().includes('見込未定')&&impact().includes('入荷遅れ'),'overdue impact');
  check(document.documentElement.scrollWidth<=window.innerWidth,'delivery layout must fit');
  await fill('swSeed','dispatch');
  check(document.querySelectorAll('.swBar').length===40&&$('.plStats').innerText.includes('80 分'),'planning board');
  await click('pl-mode','order');
  check(document.querySelectorAll('.plRows .swMachine').length===8,'one row per order');
  await click('pl-mode','load');
  check($('.plRows .plHeat').innerText==='100%','capacity by hour');
  await click('pl-mode','machine');
  await click('pl-filter','late');
  check(document.querySelectorAll('.swBar').length===15,'highlight late orders');
  await click('pl-clear');
  await click('pl-solve');
  for(let i=0;i<100&&!$('[data-op=pl-apply]');i++)await settle();
  check(!localStorage.getItem('OpenFactoryAPS.v25.dispatch'),'recovery must be a preview');
  check(document.querySelectorAll('.plProposal').length===25,'proposed change overlay');
  check(document.documentElement.scrollWidth<=window.innerWidth,'planning board layout must fit');
  await click('pl-apply');
  check($('.plCustomer').innerText.includes('余裕 5 分'),'material recovery applied');
  await fill('swSeed','staff');
  const journal=()=>JSON.parse(localStorage.getItem('OpenFactoryAPS.v25.staff')||'[]');
  check($('#plScroll').dataset.mode==='person','staff view');
  // Switch display only, with real unsaved fields in a live planning board.
  const pv=async(op,i)=>{
    const b=$('#pvDialog [data-pv="'+op+'"]'+(i==null?'':'[data-i="'+i+'"]'));
    check(b&&!b.disabled,'view action '+op);
    b.click();await settle();
  };
  await click('pl-multi');
  $('#gtMinutes').value='17';$('#plFloor').value='11:32';$('#plUrgent').checked=true;
  const draft=()=>$('#gtMinutes')?.value==='17'&&$('#plFloor')?.value==='11:32'&&$('#plUrgent')?.checked;
  await click('pl-settings');
  check(draft(),'opening display controls must retain pending edits');
  await click('pl-settings');
  await click('pl-views');
  check($('#pvDialog').open&&$('#pvDialog').scrollWidth<=$('#pvDialog').clientWidth,'view dialog fits');
  $('#pvName').value='交替時';
  $('#pvSave').click();
  check($('#pvList').innerText.includes('交替時'),'save current view');
  await pv('use',1);
  check($('#plScroll').dataset.mode==='machine'&&$('#plSecond')?.dataset.mode==='person'&&$('#gxMap')&&draft(),'equipment + people');
  await click('pl-views');await pv('use',2);
  check($('#plScroll').dataset.mode==='order'&&$('#plColor').value==='due'&&draft(),'delivery layout');
  await click('pl-views');await pv('use',0);
  check($('#workshop').dataset.density==='large'&&$('#plColor').value==='status'&&draft(),'floor layout');
  await click('pl-views');await pv('use',3);
  check($('#plScroll').dataset.mode==='person'&&!$('#plSecond')&&draft()&&!journal().length,'saved view did not edit workshop');
  await click('pl-views');await pv('reset');
  check(!localStorage.getItem('OpenFactoryAPS.board.views.v1')&&draft()&&!journal().length,'reset display only');
  await click('pl-clearMarks');
  $('[data-ga=delay]').click();
  const diag=$('#gaPanel');
  check(diag?.innerText.includes('開始待ち 65分')&&diag.textContent.includes('P02 勤務外・不在 45分'),'waiting time and closed hours are distinct');
  check($('#plScroll [data-id="H104-1-A"]')?.dataset.gaTrace==='peak'&&!!$('#plScroll [data-id="H103-1-I"][data-ga-trace=busy]'),'cross-order resource evidence');
  $('[data-ga=dismiss]').click();
  const grip=$('#plScroll [data-ga-grip=width]');
  const before=grip.parentElement.offsetWidth;
  grip.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
  check(grip.parentElement.offsetWidth===before+1,'resize with arrow key');
  grip.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
  check(grip.parentElement.offsetWidth===before&&!journal().length,'resize and inspect must not commit');
  for(const name of ['chain','map','cross'])$('[data-gx='+name+']').click();
  check($('#gxLegend')?.textContent.includes('H104-1-A')&&!!$('[data-gx-route=before]')&&!!$('[data-gx-route=after]'),'trace work in both directions');
  check($('#gxMap canvas')&&$('#gxMap output').textContent,'timeline overview and visible interval');
  const under=$('#plScroll .swTrack[data-minutes]');
  const left=under.getBoundingClientRect().left;
  const at=()=>{const t=$('#plScroll .swTrack[data-minutes]');return (left+260-t.getBoundingClientRect().left)*Number(t.dataset.minutes)/t.getBoundingClientRect().width;};
  const start=at();
  under.dispatchEvent(new WheelEvent('wheel',{clientX:Math.round(left+260),deltaY:-100,bubbles:true,cancelable:true}));
  check($('#plScroll').scrollLeft>0&&Math.abs(at()-start)<2,'keep the time under the pointer');
  await click('pl-zoom','fit');
  for(const name of ['chain','map','cross'])$('[data-gx='+name+']').click();
  check(!$('#gxMap')&&!$('[data-gx-route]')&&!journal().length,'exploring cannot record a command');

  check(document.querySelectorAll('#plScroll .swBar').length===35,'person projection');
  check($('.gtUnassigned').innerText.includes('担当記録なし 5件'),'actuals without an assignment');
  await click('pl-switch','split');
  check(document.querySelectorAll('#plSecond .swBar').length===40,'equipment projection');
  await click('pl-switch','wait');
  check($('.gtGapInfo').innerText.includes('65'),'wait for assembly');
  await click('pl-mark','H104-1-A');
  await click('pl-mark','H104-1-I');
  await click('pl-shift','1');
  check(!journal().length&&$('[data-op=pl-apply]'),'batch is a trial');
  check(document.documentElement.scrollWidth<=window.innerWidth,'dual pane layout');
  await click('pl-apply');
  await click('pl-undo');
  await click('pl-redo');
  check(journal().length===3,'one event per batch / undo / redo');
  await fill('swSeed','workforce');
  // Locate a short phase without hiding adjacent work or editing the plan.
  await fill('plSearch','W101');
  const originalBars=document.querySelectorAll('#plScroll .swBar').length;
  await click('pl-find-open');
  await fill('gfQuery','Ｅ１　Ｐ０２ 取出し');
  check($('#gfResults .gfBest')?.textContent.includes('09:10'),'unloading duty');
  $('#gfResults .gfPick').click();await settle();
  check($('#gfTrail')?.textContent.includes('09:10 – 09:15')&&$('#plScroll .gfTarget')?.dataset.id==='E1','selected duty');
  check(document.querySelectorAll('#plScroll .swBar').length>originalBars,'context restored while finding');
  await click('pl-find-back');
  check(!$('#gfTrail')&&$('#plSearch').value==='W101'&&document.querySelectorAll('#plScroll .swBar').length===originalBars,'return from search');
  check(!localStorage.getItem(WorkshopJournal.key('workforce')),'finding a duty cannot save a command');
  await fill('plSearch','');
  check(document.querySelectorAll('#plScroll .wfMonitor').length===2,'two monitoring bands');
  await fill('plSearch','ZZZ');
  await click('issue');
  check($('#guiIssue[open]')&&$('#guiCounts').textContent.includes('条件に合わない 14件も確定'),'pending outside a zero-result search');
  check(document.activeElement===$('#guiIssue button[value=cancel]'),'default action must be cancel');
  document.activeElement.click();await settle();
  check(!$('#guiIssue')&&!localStorage.getItem(WorkshopJournal.key('workforce')),'cancel leaves the journal unchanged');
  await fill('plSearch','');
  await click('labor','cost');
  await click('cap-wf-compare');
  check(document.querySelectorAll('[data-op=cap-wf-pick]').length===4,'four staffing scenarios');
  await click('cap-wf-pick','0');
  await click('cap-apply');
  await click('tab','board');
  check($('.wfSummary').innerText.includes('327,046'),'normal hours only');
  await click('pl-undo');
  check($('.wfSummary').innerText.includes('41,124'),'restore staffing policy');
  // A ticket, an order ID and the revision actually used by a task are distinct.
  await fill('swSeed','revisions');
  check($('.plCustomer').innerText.includes('製番 H101')&&$('.plCustomer').innerText.includes('指示番号 OLD'),'order vs ticket');
  await fill('plSearch','NEW');
  await click('issue');
  const targets=[...document.querySelectorAll('#guiIssue tbody tr')];
  const workRow=id=>targets.find(row=>row.querySelector('th').textContent===id)?.innerText||'';
  check(targets.length===4&&workRow('OLD-1-A').includes('H101')&&workRow('OLD-1-A').includes('FIT 第1版'),'old process revision');
  check(workRow('NEW-1-A').includes('H102')&&workRow('NEW-1-A').includes('FIT 第2版'),'new process revision');
  $('#guiIssue button[value=cancel]').click();await settle();
  check(!localStorage.getItem(WorkshopJournal.key('revisions')),'revision preview is read-only');
  // Dated change and two occurrences of a shared component in the packaged HTML.
  await fill('swSeed','lifecycle');
  await fill('ecDecision','検査済み');
  await click('ec-approve');
  await click('ec-tab','tree');
  await fill('ecBom','HAR/2');
  check($('.ecPair').innerText.includes('不足 2 品目'),'three-level BOM');
  await click('ec-tab','dates');
  await fill('ecDate','2027-01-01');
  await click('ec-find');
  check($('#ecFound').innerText.includes('HAR 第2版'),'effective date');
  await click('ec-order');
  check($('#catDate').value==='2027-01-01'&&$('#catUse').value==='HAR:2','dated order transfer');
  // QA04 keep the unsaved command through a cancelled switch and retry.
  await fill('swSeed','ready');
  const readyKey=WorkshopJournal.key('ready'), write=Storage.prototype.setItem;
  Storage.prototype.setItem=function(k,v){
    if(k===readyKey)throw new DOMException('full','QuotaExceededError');
    return write.call(this,k,v);
  };
  await click('tab','work');
  await click('work','G1');
  await click('start',null,true);
  const prompts=[];
  window.confirm=message=>{prompts.push(message);return false;};
  await fill('swSeed','blank');
  check(prompts.length===1&&$('#swSeed').value==='ready'&&$('#swTools').innerText.includes('未保存'),'cancel switch');
  Storage.prototype.setItem=write;
  if($('#swSettings').hidden)await click('settings',null,true);
  await click('retry-save');
  check(JSON.parse(localStorage.getItem(readyKey))[0].command.id==='G1','retry saved original command');
  // QA05 the broken dataset stays untouched and other datasets remain usable.
  const badKey=WorkshopJournal.key('blank');
  localStorage.setItem(badKey,'{');
  await fill('swSeed','blank');
  check($('#swImport')&&$('[data-op=export]')&&$('#swSeed'),'recovery controls');
  await fill('swSeed','ready');
  check(localStorage.getItem(badKey)==='{'&&$('#swTools').innerText.includes('更新 1'),'isolated recovery');
}

// On Windows CI both supported browsers are required, even if one is missing.
// A local Windows 11 run can also use a single installed browser.
function browsers(platform,env,exists=existsSync){
  const ci=env.GITHUB_ACTIONS==='true';
  if(platform!=='win32'){
    if(env.APS_CHROMIUM)return [['APS_CHROMIUM',env.APS_CHROMIUM]];
    return ci?[['Chrome','google-chrome']]:[];
  }
  if(!ci&&env.APS_CHROMIUM)return [['APS_CHROMIUM',env.APS_CHROMIUM]];
  const roots=[env.ProgramW6432,env.ProgramFiles,env['ProgramFiles(x86)'],env.LOCALAPPDATA].filter(Boolean);
  const find=relative=>roots.map(root=>win32.join(root,relative)).find(exists);
  const targets=[
    ['Chrome',find('Google/Chrome/Application/chrome.exe')],
    ['Edge',find('Microsoft/Edge/Application/msedge.exe')]
  ];
  const installed=targets.filter(([,exe])=>exe);
  return ci||!installed.length?targets:installed;
}

test('Windows browser coverage is required even when discovery fails',()=>{
  const env={ProgramFiles:'C:\\Program Files','ProgramFiles(x86)':'C:\\Program Files (x86)',
    LOCALAPPDATA:'C:\\Users\\試験 氏名\\AppData\\Local'};
  const chrome=env.LOCALAPPDATA+'\\Google\\Chrome\\Application\\chrome.exe';
  const edge=env['ProgramFiles(x86)']+'\\Microsoft\\Edge\\Application\\msedge.exe';
  const ci={...env,GITHUB_ACTIONS:'true'};
  assert.deepEqual(browsers('win32',ci,p=>p===chrome||p===edge),[['Chrome',chrome],['Edge',edge]]);
  assert.deepEqual(browsers('win32',ci,p=>p===edge),[['Chrome',undefined],['Edge',edge]]);
  assert.deepEqual(browsers('win32',env,p=>p===edge),[['Edge',edge]]);
  assert.deepEqual(browsers('win32',env,()=>false),[['Chrome',undefined],['Edge',undefined]]);
  assert.deepEqual(browsers('win32',{APS_CHROMIUM:chrome}),[['APS_CHROMIUM',chrome]]);
});

const targets=browsers(process.platform,process.env);
const scenario='wire processing, partial repair, grading and component tracing cutting plans, MRP and replanning';
if(!targets.length)test.skip(scenario+' (set APS_CHROMIUM to run locally)',()=>{});
for(const [name,exe] of targets)test(scenario+' in '+name,t=>{
  assert.ok(exe,name+' が見つかりません。Windows CI には Chrome と Edge の両方が必要です。ローカルでは APS_CHROMIUM に実行ファイルを指定できます。');
  const dir=mkdtempSync(join(tmpdir(),'aps-browser-'));
  try{
    const path=join(dir,'exercise.html');
    const harness='<script>('+exercise.toString()+')().then(()=>document.body.textContent="APS_OK",e=>document.body.textContent="APS_ERROR "+e.message+" "+e.stack)</script>';
    writeFileSync(path,readFileSync(join(__dirname,'..','dist','board.html'),'utf8').replace('</body>',()=>harness+'</body>'));
    for(const width of [1366,390]){
      const r=spawnSync(exe,[
        '--headless','--no-first-run','--no-default-browser-check','--disable-gpu','--disable-background-networking',
        '--user-data-dir='+join(dir,'profile-'+width),'--window-size='+width+',960',
        '--virtual-time-budget=9000','--dump-dom',pathToFileURL(path).href
      ],{encoding:'utf8',timeout:50000,maxBuffer:6*1024*1024});
      assert.equal(r.status,0,r.error?.message||r.stderr?.slice(-800));
      assert(r.stdout.includes('<body>APS_OK</body>'),width+'px '+(r.stdout.match(/<body>APS_ERROR[^<]*/)?.[0]||r.stdout.slice(-300)));
      t.diagnostic(name+' '+width+'px APS_OK');
    }
  }finally{rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:150});}
});
