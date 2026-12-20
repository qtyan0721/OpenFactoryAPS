// Local journal I/O. Keep the last durable bytes separate from unsaved edits.
// Only a validated, replayable journal may replace a dataset.
const WorkshopJournal=(()=>{
  'use strict';
  const versions=['25','24','23','22','21','20','19','18','17','16','15','12','11','10','09'];
  const key=(seed,v=versions[0])=>'OpenFactoryAPS.v'+v+'.'+seed;
  const changed='別画面の更新があります。記録を退避し、最新版を取得してください。';
  function validate(log){
    if(!Array.isArray(log)||log.some((r,i)=>r?.revision!==i+1||
      typeof r.actor!=='string'||typeof r.recorded_at!=='string'||
      typeof r.command?.type!=='string'))throw Error('履歴の形式または更新番号が不正です。');
    return log;
  }
  // Reopening uses the full recorded count. "base" is the longest method
  // name, even when the last edit was made under "ga", "sa" or "mix".
  function checkReplaySize(seed,log){
    const request={schema:'aps.workshop.v1',seed,method:'base',events:log.map(r=>r.command),recorded:log.length};
    if(new TextEncoder().encode(JSON.stringify(request)).length>4*1024*1024)
      throw Error('保存後の再読込に必要なデータが4 MiBを超えます。元の記録は変更していません。「保存・接続」で記録を退避し、今回の入力を減らしてください。');
  }
  function lookup(seed){
    for(const v of versions){
      const source=key(seed,v),raw=localStorage.getItem(source);
      if(raw!==null)return {source,raw};
    }
    return {source:key(seed),raw:null};
  }
  function open(seed,decode){
    let record;
    try{record=lookup(seed);}
    catch{
      // Reading storage is unavailable. Never overwrite an unknown baseline.
      return {seed,log:[],value:decode([]),unavailable:true};
    }
    const {source,raw}=record;
    let log,value;
    try{
      log=raw===null?[]:validate(JSON.parse(raw));
      value=decode(log);
    }catch(error){
      return {seed,source,raw,error:error.message};
    }
    const entry={seed,log,raw,value};
    if(source!==key(seed)){
      // Migration keeps the old key intact, including on quota failure.
      try{
        checkReplaySize(seed,log);
        if(localStorage.getItem(key(seed))!==null||localStorage.getItem(source)!==raw)throw Error(changed);
        localStorage.setItem(key(seed),raw);
      }catch{entry.readOnly=true;}
    }
    return entry;
  }
  function store(entry,log){
    if(entry.readOnly)throw Error('旧版の記録は読取専用です。先に記録を保存してください。');
    checkReplaySize(entry.seed,log);
    if(entry.unavailable)return false;
    const k=key(entry.seed),source=entry.source||k;
    let now,old;
    try{
      now=localStorage.getItem(k);
      old=source===k?now:localStorage.getItem(source);
    }catch{return false;}
    if(old!==entry.raw||(source!==k&&now!==null))throw Error(changed);
    const raw=JSON.stringify(log);
    try{
      // Preserve corrupt bytes before replacing an existing current-version key.
      // A failed archive or restore never changes the active journal.
      if(entry.error&&source===k&&now!==null&&!entry.archive){
        const archive=k+'.recovery.'+Date.now();
        if(localStorage.getItem(archive)!==null)return false;
        localStorage.setItem(archive,now);
        entry.archive=archive;
      }
      localStorage.setItem(k,raw);
    }catch{return false;}
    return true;
  }
  return {key,validate,lookup,open,store};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=WorkshopJournal;
