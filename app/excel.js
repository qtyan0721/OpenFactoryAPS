// Value-only XLSX reader. No macros, formulas, external data fetches or ZIP extraction to disk.
const ExcelImport=(()=>{
'use strict';
const template=/*xlsx*/'';
const bytes=()=>Uint8Array.from(atob(template),c=>c.charCodeAt(0));
function ensure(value,reason='読み込めない形式です。通常の .xlsx ファイルを選んでください。'){
  if(!value)throw Error(reason);
}
function crc32(buf){
  let n=-1;
  for(const b of buf){
    n^=b;
    for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);
  }
  return (~n)>>>0;
}
async function unzip(buf){
  ensure(buf.length>=22&&buf.length<=3*1024*1024,'ファイルは3 MiB以内の .xlsx を指定してください。');
  const view=new DataView(buf.buffer,buf.byteOffset,buf.length);
  const short=i=>view.getUint16(i,true),long=i=>view.getUint32(i,true);
  const decode=arr=>new TextDecoder('utf-8',{fatal:true}).decode(arr);
  let end=buf.length-22;
  while(end>=Math.max(0,buf.length-65557)&&long(end)!==0x06054b50)end--;
  ensure(end>=0&&long(end)===0x06054b50&&short(end+4)===0&&short(end+6)===0&&end+22+short(end+20)===buf.length);
  const count=short(end+10),map=new Map();
  let pos=long(end+16),total=0;
  ensure(count<=256&&pos+long(end+12)===end&&count===short(end+8));
  const start=pos;
  for(let i=0;i<count;i++){
    ensure(pos+46<=end&&long(pos)===0x02014b50);
    const size=long(pos+24),compressed=long(pos+20),method=short(pos+10),off=long(pos+42),crc=long(pos+16);
    const name=decode(buf.subarray(pos+46,pos+46+short(pos+28)));
    total+=size;
    ensure(size<=4*1024*1024&&total<=12*1024*1024,'展開後の容量が上限を超えます。ファイルを分割してください。');
    ensure(!map.has(name)&&!name.includes('..')&&!name.includes('\\')&&!name.startsWith('/')&&(short(pos+8)&1)===0);
    ensure(!/(vbaproject|activex|externallinks|embeddings|connections\.xml|macrosheets)/i.test(name),'マクロ・埋め込み・外部接続のあるブックは対象外です。');
    ensure((method===0||method===8)&&off+30<=start&&long(off)===0x04034b50&&short(off+8)===method);
    const data=off+30+short(off+26)+short(off+28);
    ensure(data+compressed<=start&&decode(buf.subarray(off+30,off+30+short(off+26)))===name);
    map.set(name,{data,compressed,method,size,crc});
    pos+=46+short(pos+28)+short(pos+30)+short(pos+32);
  }
  ensure(pos===end);
  const cache=new Map();
  async function read(name){
    if(cache.has(name))return cache.get(name);
    const info=map.get(name);ensure(info);
    const {data,compressed,method,size,crc}=info;
    let raw=buf.subarray(data,data+compressed);
    if(method===8){
      if(typeof DecompressionStream==='undefined')throw Error('解凍機能が必要です。新しいEdgeまたはChromeで開いてください。');
      const stream=new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const reader=stream.getReader(),expanded=new Uint8Array(size);
      let offset=0;
      try{
        while(true){
          const {value,done}=await reader.read();
          if(done)break;
          ensure(offset+value.length<=size);
          expanded.set(value,offset);offset+=value.length;
        }
      }finally{await reader.cancel();}
      ensure(offset===size);
      raw=expanded;
    }
    ensure(raw.length===size&&crc32(raw)===crc,'ファイルの内部データに破損があります。');
    const xml=decode(raw);
    ensure(!/<!DOCTYPE|<!ENTITY/i.test(xml));
    const doc=new DOMParser().parseFromString(xml,'application/xml');
    ensure(doc.getElementsByTagName('parsererror').length===0);
    cache.set(name,doc);
    return doc;
  }
  return {read,has:key=>map.has(key)};
}
const tags=(el,tag)=>Array.from(el.getElementsByTagNameNS('*',tag));
const literal=el=>tags(el,'t').filter(t=>t.parentElement.localName!=='rPh').map(t=>t.textContent).join('');
function colNr(address){
  const m=/^([A-Z]{1,3})[1-9]\d*$/.exec(address);
  ensure(m,'セルの位置を読み取れません。');
  return [...m[1]].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1;
}
function isDateFormat(id,code=''){
  // Calendar, time, elapsed-time and locale-specific built-in number formats.
  if((id>=14&&id<=22)||(id>=27&&id<=36)||(id>=45&&id<=47)||(id>=50&&id<=58))return true;
  // Exclude literals, spacing/fill directives, colours, conditions and currencies.
  const tokens=code.replace(/"[^"]*"|[\\_*]./g,'');
  return /\[(?:h+|m+|s+|\$-f[48]00)\]/i.test(tokens)||/[ymdhs]/i.test(tokens.replace(/\[[^\]]*\]/g,''));
}
async function dateStyles(zip){
  if(!zip.has('xl/styles.xml'))return [];
  const doc=await zip.read('xl/styles.xml');
  // Conditional formatting can contain its own numFmt entries.
  const entries=(group,name)=>Array.from(tags(doc,group)[0]?.children||[]).filter(el=>el.localName===name);
  const formats=new Map(entries('numFmts','numFmt').map(f=>[Number(f.getAttribute('numFmtId')),f.getAttribute('formatCode')||'']));
  const parents=entries('cellStyleXfs','xf');
  return entries('cellXfs','xf').map(xf=>{
    const parent=parents[xf.getAttribute('xfId')];
    const id=Number(xf.getAttribute('numFmtId')??parent?.getAttribute('numFmtId')??0);
    return isDateFormat(id,formats.get(id));
  });
}
async function workbook(buf){
  const zip=await unzip(buf);
  const xml=await zip.read('xl/workbook.xml'),rels=await zip.read('xl/_rels/workbook.xml.rels');
  const links=new Map();
  for(const rel of tags(rels,'Relationship')){
    if(!rel.getAttribute('Type')?.endsWith('/worksheet'))continue;
    const path=rel.getAttribute('Target')||'';
    ensure(!rel.hasAttribute('TargetMode')||rel.getAttribute('TargetMode')==='Internal');
    const key=path.startsWith('/')?path.slice(1):'xl/'+path;
    ensure(/^xl\/worksheets\/[^/]+\.xml$/.test(key)&&![...links.values()].includes(key));
    links.set(rel.getAttribute('Id'),key);
  }
  const strings=zip.has('xl/sharedStrings.xml')?tags(await zip.read('xl/sharedStrings.xml'),'si').map(literal):[];
  const list=[],dateFormats=await dateStyles(zip);
  let used=0;
  const sheets=tags(xml,'sheet');
  ensure(sheets.length<=20,'シート数の上限は20です。');
  for(const sheet of sheets){
    const name=sheet.getAttribute('name');
    if(['hidden','veryHidden'].includes(sheet.getAttribute('state')))continue;
    const id=Array.from(sheet.attributes).find(a=>a.localName==='id')?.value;
    const path=links.get(id);
    if(!path)continue;
    const doc=await zip.read(path);
    const rows=[];
    for(const r of tags(doc,'row')){
      const cells=[],logical={},dates={},line=Number(r.getAttribute('r'));
      ensure(Number.isSafeInteger(line)&&line>0&&line<=1048576);
      for(const c of tags(r,'c')){
        const k=colNr(c.getAttribute('r'));
        ensure(++used<=50000&&k<256,'セル数または列数の上限を超えています。');
        const type=c.getAttribute('t'),value=tags(c,'v')[0]?.textContent??'';
        ensure(!tags(c,'f').length&&type!=='e',name+' '+c.getAttribute('r')+'　数式・エラーセルは値に変換してください。');
        let v=value;
        if(type==='b'){
          // Never reinterpret the XLSX payload 0/1 as a number or a code.
          // Unmapped helper columns are allowed to contain checkboxes.
          logical[k]=c.getAttribute('r');
          v=value==='1'||value==='true'?'TRUE':'FALSE';
        }else if(type==='s'){
          ensure(/^\d+$/.test(value)&&Number(value)<strings.length);
          v=strings[Number(value)];
        }else if(type==='inlineStr')v=literal(c);
        // Keep the address until the user has chosen the columns to import.
        ensure(v.length<=2048&&cells[k]===undefined,'長すぎる値または重複セルがあります。');
        cells[k]=v.trim();
        const numeric=type===null||type==='n';
        if(cells[k]&&(type==='d'||(numeric&&dateFormats[Number(c.getAttribute('s'))]))){
          dates[k]=c.getAttribute('r');
        }
      }
      if(cells.some(Boolean))rows.push({line,cells,logical,dates});
    }
    if(rows.length)list.push({name,rows});
  }
  ensure(list.length,'読み込めるシートがありません。');
  return list;
}
const fields={
  '品目':['品目コード','品目名','単位'],
  '設備':['設備コード','設備名'],
  '工程':['工程コード','工程版','工程名','種別','設備コード','標準分','投入','出力'],
  '経路':['経路コード','経路版','経路名','ステップ','工程コード','工程版','供給元'],
  '材料':['ロット番号','品目コード','数量'],
  '製造指示':['指示番号','製番','経路コード','経路版','セット数','開始下限分','期限分','材料ロット']
};
const types={'加工':'process','検査':'inspect','集合':'gather','解束':'separate','分割':'split','切断':'split','分割・切断':'split','組立':'assemble','チップ化':'dice'};
const keys={'品目':'items','設備':'machines','工程':'masters','経路':'routes','材料':'receipts','製造指示':'orders'};
const normalize=x=>String(x||'').normalize('NFKC').replace(/\s+/g,'');
function mapSheet(sheet,kind,header){
  const fieldsForKind=fields[kind]||[];
  const score=r=>fieldsForKind.filter(f=>r.cells.map(normalize).includes(f)).length;
  const best=sheet.rows.slice(0,20).reduce((a,b)=>score(a)>=score(b)?a:b);
  const row=sheet.rows.find(r=>r.line===header)||best,labels=row.cells.map(normalize);
  return {...sheet,kind,header:row.line,cols:fieldsForKind.map(k=>labels.indexOf(k)===labels.lastIndexOf(k)?labels.indexOf(k):-1)};
}
const autoMap=sheets=>sheets.map(s=>mapSheet(s,Object.hasOwn(fields,s.name)?s.name:''));
function integer(x,min=1){
  ensure(/^[0-9]+$/.test(x)&&Number.isSafeInteger(+x)&&+x>=min,'整数 '+min+' 以上を指定してください。入力値 '+x);
  return +x;
}
function parts(src){
  return src.split(',').map(token=>{
    const m=/^([A-Z0-9][A-Z0-9_-]*)\*(\d+)$/.exec(token.trim());
    ensure(m,'入出力は RED*1000,BLUE*1000 のように指定します。');
    return {item:m[1],qty:integer(m[2])};
  });
}
function bindings(src){
  const pairs=new Map();
  for(const token of src.split(',')){
    const m=/^([A-Z0-9][A-Z0-9_-]*)=(@?[A-Z0-9][A-Z0-9_-]*)$/.exec(token.trim());
    ensure(m&&!pairs.has(m[1]),'材料ロットは R=ST-RED,B=ST-BLUE のように指定し、材料欄を重複させないでください。');
    pairs.set(m[1],m[2]);
  }
  return Object.fromEntries(pairs);
}
// Use physical worksheet coordinates, including after a manual remapping.
function at(line,col,field,read){
  try{return read();}
  catch(err){
    if(!Number.isInteger(col)||col<0)throw err;
    let letters='';
    for(let n=col+1;n;n=Math.floor((n-1)/26))letters=String.fromCharCode(65+(n-1)%26)+letters;
    throw Error(letters+line+'　'+field+'　'+err.message);
  }
}
function remedy(message){
  const rules=[
    [/数式・エラーセル/,'元の数式を確認し、値だけを貼り付けたコピーを選び直してください。'],
    [/論理値|日付・時刻|日付のセル|YYYY-MM-DD/,'チェックボックスや日付書式を外して入力し直します。日付指定の列は文字列で 2027-01-15 の形式にします。'],
    [/列の不足|見出し|他列と兼用/,'見出しをひな形と照合し、必要な列を1つずつ指定してください。'],
    [/未入力/,'示された列の空欄を埋めるか、不要な行全体を削除してください。'],
    [/同じ品目コード|別の名称|重複|使用済み/,'同じコードの登録内容と元の行を照合し、別の対象には未使用のコードを付けます。'],
    [/工程版は1から|版番号/,'同じ工程コードの前版を確認し、新規は1、改訂は最終版の次の番号にします。'],
    [/勤務帯|稼働時間|0-240/,'08:00を0分とし、例 0-240,300-540 のように重ならない時間帯を入力します。'],
    [/設備と標準時間|標準分/,'設備コードの登録を確認し、標準分を1～720の半角整数で入力します。'],
    [/整数/,'指定範囲の半角整数を入力し、単位や桁区切りを外してください。'],
    [/種別|入出力/,'投入と出力は品目コード*数量の形式です。加工は等量、集合は等長の複数線、組立は2欄以上を投入します。'],
    [/未登録|供給元|版がありません/,'参照するコード・版と登録順を確認します。品目や設備は同じファイルにも追加できます。'],
    [/対象外のシート/,'マスタ専用と通常の取込ひな形を確認します。材料と製造指示は「Excel取込」で登録します。']
  ];
  return rules.find(([pattern])=>pattern.test(message))?.[1]||'ひな形の列名、記入形式、参照するマスタを確認してから再検査してください。';
}
function corrections(err,e){
  const lines=err.message.split('\n').filter(Boolean).slice(0,25);
  return '<div class="gsErrors" role="alert"><b>登録前に修正してください</b><ol>'+
    lines.map(line=>'<li><strong>'+e(line)+'</strong><span>'+e(remedy(line))+'</span></li>').join('')+
    '</ol><p>まだ登録されていません。ファイルを修正した場合は選び直してください。最大25件を表示します。</p></div>';
}
function convert(sheets){
  const batch={},refs=new Map(),errors=[],group=new Map();
  for(const {kind,name,rows,cols,header} of sheets){
    if(!kind)continue;
    const fieldsForKind=fields[kind],dest=keys[kind];
    const missing=fieldsForKind.filter((_,i)=>!(cols[i]>=0));
    if(missing.length||new Set(cols).size!==cols.length){
      errors.push(name+'　列の不足または重複　'+missing.join('、'));continue;
    }
    // Legacy eight-column sheets stay valid. These optional columns are
    // matched by header even when the required columns are manually mapped.
    const extra=kind==='製造指示'?['適用製品','製造拠点','生産日','条件固定']:[];
    const labels=rows.find(r=>r.line===header)?.cells.map(normalize)||[];
    const optional=extra.map(field=>{
      const i=labels.indexOf(field);
      ensure(i<0||(labels.lastIndexOf(field)===i&&!cols.includes(i)),name+'　'+field+' 列が重複または他列と兼用されています。');
      return i;
    });
    for(const {line,cells,logical={},dates={}} of rows){
      if(line<=header)continue;
      const vals=cols.map(i=>cells[i]||'');
      const pos=name+' '+line+'行';
      const cell=(i,read)=>at(line,cols[i],fieldsForKind[i],read);
      const count=(i,min)=>cell(i,()=>integer(vals[i],min));
      try{
        const dateIndex=cols.findIndex(i=>Object.hasOwn(dates,i));
        if(dateIndex!==-1)throw Error(dates[cols[dateIndex]]+'　'+fieldsForKind[dateIndex]+' に日付・時刻は指定できません。元の値を確認し、数値または文字列で入力し直してください。');
        const flag=cols.findIndex(i=>Object.hasOwn(logical,i));
        if(flag!==-1)throw Error(logical[cols[flag]]+'　'+fieldsForKind[flag]+' に論理値（TRUE / FALSE）は指定できません。数値または文字列を入力してください。');
        // A template can have checkboxes below its data. Keep validating partial rows and stray text.
        if(!vals.some(Boolean)&&cells.every((v,i)=>!v||Object.hasOwn(logical,i)))continue;
        const gap=vals.findIndex(v=>!v);
        if(gap!==-1)cell(gap,()=>ensure(false,'未入力の項目　'+fieldsForKind[gap]));
        const [a,b,c,d,e,f,g,h]=vals;
        let obj,key;
        switch(kind){
          case '品目': obj={code:a,name:b,unit:c};key=a;break;
          case '設備': obj={code:a,name:b};key=a;break;
          case '材料': obj={lot:a,item:b,qty:count(2)};key=a;break;
          case '工程':
            cell(3,()=>ensure(Object.hasOwn(types,d),'工程種別が不正です。'));
            obj={code:a,revision:count(1),name:c,kind:types[d],machine:e,minutes:cell(5,()=>{const n=integer(f);ensure(n<=720,'標準分は1～720で指定します。');return n;}),inputs:cell(6,()=>parts(g)),outputs:cell(7,()=>parts(h))};
            key=a+' v'+obj.revision;break;
          case '経路':{
            const revision=count(1);
            key=a+' v'+revision;
            obj=group.get(key)||{code:a,revision,name:c,steps:[]};
            cell(2,()=>ensure(obj.name===c,'同じ経路の名称が一致しません。'));
            cell(3,()=>ensure(!obj.steps.some(s=>s.key===d),'同一経路内に同じステップがあります。'));
            obj.steps.push({key:d,code:e,revision:count(5),sources:g.split(',').map(v=>v.trim())});
            if(group.has(key))continue;
            group.set(key,obj);break;
          }
          case '製造指示':{
            obj={id:a,ticket:b,route:c,revision:count(3),sets:count(4),not_before:count(5,0),due:count(6),lots:cell(7,()=>bindings(h))};
            const [product,site,date,lock]=optional.map(i=>{
              if(i<0)return '';
              ensure(!dates[i]&&!logical[i],(dates[i]||logical[i])+'　適用条件は文字列で指定してください。');
              return cells[i]||'';
            });
            if(product||site||date){
              ensure(product&&site&&/^\d{4}-\d{2}-\d{2}$/.test(date),'適用製品・製造拠点・生産日（YYYY-MM-DDの文字列）を一緒に指定してください。');
              obj.context={product,site,date};
            }
            at(line,optional[3],'条件固定',()=>ensure(!lock||['固定','追従'].includes(lock),'条件固定には「固定」または「追従」を指定してください。'));
            if(lock)obj.lock_conditions=lock==='固定';
            key=a;break;
          }
          default:throw Error('未対応シートです。');
        }
        const ref=kind+' '+key;
        cell(0,()=>ensure(!refs.has(ref),'重複しています　'+ref+'　'+refs.get(ref)));
        refs.set(ref,pos);
        (batch[dest]??=[]).push(obj);
      }catch(err){errors.push(pos+'　'+err.message);}
      if(errors.length>=25)throw Error(errors.join('\n')+'\n先頭25件を表示しています。');
    }
  }
  if(errors.length)throw Error(errors.join('\n'));
  ensure(refs.size,'対象シートと見出し行を確認してください。');
  return {batch,refs};
}
return {bytes,unzip,workbook,autoMap,fields,mapSheet,convert,isDateFormat,at,remedy,corrections};
})();
if(typeof module!=='undefined')module.exports=ExcelImport;
