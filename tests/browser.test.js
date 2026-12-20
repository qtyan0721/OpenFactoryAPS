// Run the packaged UI in a fresh local-only profile on Linux CI.
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {mkdtempSync,readFileSync,writeFileSync,rmSync}=require('node:fs');
const {join}=require('node:path');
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
  const read=()=>JSON.parse(localStorage.getItem('OpenFactoryAPS.v20.line')||'[]');
  const op=s=>'tr-fab-'+s;
  await settle();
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
}

test('wire processing, partial repair, grading and component tracing cutting plans and MRP in Chrome',{
  skip:process.platform!=='linux'||(!process.env.APS_CHROMIUM&&process.env.GITHUB_ACTIONS!=='true')
},()=>{
  const dir=mkdtempSync(join(tmpdir(),'aps-browser-'));
  try{
    const path=join(dir,'exercise.html');
    const harness='<script>('+exercise.toString()+')().then(()=>document.body.textContent="APS_OK",e=>document.body.textContent="APS_ERROR "+e.message+" "+e.stack)</script>';
    writeFileSync(path,readFileSync(join(__dirname,'..','dist','board.html'),'utf8').replace('</body>',()=>harness+'</body>'));
    for(const width of [1366,390]){
      const r=spawnSync(process.env.APS_CHROMIUM||'google-chrome',[
        '--headless','--no-first-run','--disable-gpu','--disable-background-networking',
        '--user-data-dir='+join(dir,'profile-'+width),'--window-size='+width+',960',
        '--virtual-time-budget=9000','--dump-dom',pathToFileURL(path).href
      ],{encoding:'utf8',timeout:50000,maxBuffer:6*1024*1024});
      assert.equal(r.status,0,r.error?.message||r.stderr?.slice(-800));
      assert(r.stdout.includes('<body>APS_OK</body>'),width+'px '+(r.stdout.match(/<body>APS_ERROR[^<]*/)?.[0]||r.stdout.slice(-300)));
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});
