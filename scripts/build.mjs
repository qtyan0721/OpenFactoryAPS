// From repository root, run after the WebAssembly Cargo build (see README).
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
const load=p=>readFileSync(p,'utf8');
const wasm=readFileSync('target/wasm32-unknown-unknown/web/schedule_browser.wasm');
let h=load('app/index.html').replace('<link rel="stylesheet" href="style.css">',()=>'<style>'+load('app/style.css')+'</style>');
h=h.replace('<link rel="stylesheet" href="gantt-explore.css">',()=>'<style>'+load('app/gantt-explore.css')+'</style>');
h=h.replace('<script src="gantt-explore.js"></script>',()=>'<script>'+load('app/gantt-explore.js')+'</script>');
h=h.replace('<link rel="stylesheet" href="workshop.css">',()=>'<style>'+load('app/workshop.css')+'</style>');
h=h.replace('<link rel="stylesheet" href="gantt-find.css">',()=>'<style>'+load('app/gantt-find.css')+'</style>');
h=h.replace('<script src="gantt-find.js"></script>',()=>'<script>'+load('app/gantt-find.js')+'</script>');
h=h.replace('<link rel="stylesheet" href="planning.css">',()=>'<style>'+load('app/planning.css')+'</style>');
h=h.replace('<link rel="stylesheet" href="engineering.css">',()=>'<style>'+load('app/engineering.css')+'</style>');
h=h.replace('<link rel="stylesheet" href="gantt-assist.css">',()=>'<style>'+load('app/gantt-assist.css')+'</style>');
for(const file of ['engine','bridge','shared','ui','trace','excel','masters','engineering','catalog','planning','gantt','gantt-assist','gantt-controls','planning-ui','workforce','capacity','runs','wire','assembly','tracking','cut-cost','cutting','mrp','delivery','journal','workshop']){
  let js=load('app/'+file+'.js');
  if(file==='engineering')js=js.replace("/*bulk*/''","'"+readFileSync('examples/master-start.xlsx').toString('base64')+"'")
    .replace('/*start*/null',()=>JSON.stringify(JSON.parse(load('examples/master-start.json'))));
  if(file==='excel')js=js.replace("/*xlsx*/''","'"+readFileSync('examples/import.xlsx').toString('base64')+"'");
  if(file==='capacity')js=js.replace('/*rules*/null',()=>JSON.stringify(JSON.parse(load('examples/shifts.json')).events[0].rules));
  if(file==='cut-cost')js=js.replace('/*price-example*/null',()=>JSON.stringify(JSON.parse(load('examples/cutting-cost.json')).cut_preview));
  if(file==='cutting')js=js.replace('/*cut-stock*/null',()=>JSON.stringify(JSON.parse(load('examples/cutting.json')).cut_preview));
  if(file==='wire')js=js.replace('/*wire-example*/[]',()=>JSON.stringify(JSON.parse(load('examples/wire.json')).events));
  if(file==='bridge')js=js.replace("/*bundle*/''","'"+wasm.toString('base64')+"'");
  h=h.replace('<script src="'+file+'.js"></script>',()=>'<script>'+js+'</script>');
}
h=h.replace('<link rel="stylesheet" href="plan-display.css">',()=>'<style>'+load('app/plan-display.css')+'</style>');
h=h.replace('<link rel="stylesheet" href="board-views.css">',()=>'<style>'+load('app/board-views.css')+'</style>');
h=h.replace('<link rel="stylesheet" href="setup-guide.css">',()=>'<style>'+load('app/setup-guide.css')+'</style>');
h=h.replace('<script src="plan-display.js"></script>',()=>'<script>'+load('app/plan-display.js')+'</script>');
h=h.replace('<script src="board-views.js"></script>',()=>'<script>'+load('app/board-views.js')+'</script>');
h=h.replace('<script src="setup-guide.js"></script>',()=>'<script>'+load('app/setup-guide.js')+'</script>');
const notice=(load('LICENSE')+'\n'+load('THIRD_PARTY_NOTICES.txt')).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
h=h.replace('</main>',()=>'<details><summary>ライセンスと第三者表示</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">'+notice+'</pre></details></main>');
mkdirSync('dist',{recursive:true});
writeFileSync('dist/board.html',h);
console.log('dist/board.html');
