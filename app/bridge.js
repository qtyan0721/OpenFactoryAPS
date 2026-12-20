const EngineBridge=(()=>{
  'use strict';
  // Replaced at build time. The source checkout also works without Rust.
  const encoded=/*bundle*/'';
  let api;
  if(encoded){
    try{
      const code=Uint8Array.from(atob(encoded),x=>x.charCodeAt(0));
      api=new WebAssembly.Instance(new WebAssembly.Module(code)).exports;
    }catch{api=undefined;}
  }
  function dispatch(request){
    if(!api)throw Error('製造管理には WebAssembly 版が必要です。');
    const input=new TextEncoder().encode(JSON.stringify(request));
    const addr=api.reserve_input(input.length);
    if(!addr)throw Error('計算データが4 MiBを超えました。入力を減らしてください。履歴を開けない場合は元の記録を退避してください。');
    new Uint8Array(api.memory.buffer,addr,input.length).set(input);
    const size=api.execute(),offset=api.read_output();
    const out=JSON.parse(new TextDecoder().decode(new Uint8Array(api.memory.buffer,offset,size)));
    if(out.error)throw Error(out.error);
    return out;
  }
  function run(d,start,base,mode,seed,budget,protect){
    if(!api)return Planner.optimize(d,start,base,mode,seed,budget,protect);
    const {by,...model}=d;
    const request={schema:'aps.demo.v1',model,mode,seed,budget,protect_lateness:protect,manual:start.x};
    const out=dispatch(request);
    // Fail closed if the independent display decoder disagrees with this proposal.
    const plan=Planner.decode(d,out.x,base);
    if((protect&&out.score[1]>start.score[1])||out.score.some((v,i)=>v!==plan.score[i])||out.rows.length!==plan.rows.length||
       out.rows.some(row=>['m','a','s','b'].some(name=>plan.ops[row.key]?.[name]!==row[name])))
      throw Error('日程の再照合に失敗しました。');
    return {...plan,mode,count:out.count,winning:out.winning,seed,protect_lateness:protect};
  }
  return {run,dispatch,ready:!!api,label:api?'Rust / WebAssembly':'JavaScript'};
})();
