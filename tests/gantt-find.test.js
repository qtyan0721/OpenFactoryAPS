'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {index,matches}=require('../app/gantt-find.js');
const roles={pieces:r=>r.team.duties,phase:d=>['段取り','加工','取出し'][d.phase],skill:()=>'EPI',
  time:m=>m==null?'—':'時刻'+m,stateNames:{pending:'未着手',blocked:'未割付'}};
const handover=[
  {worker:'P01',a:0,b:10,phase:0},
  {worker:'P02',a:70,b:75,phase:2}
];
function task(id,a=0,duties=handover){
  return {w:{id,order:'SO-73',ticket:'LOT-12',revision:2,spec:{code:'EP',name:'エピ成長'},inputs:['IN-A'],outputs:['OUT-R']},
    r:{lane:0,a,b:a==null?null:a+75,status:a==null?'blocked':'pending',team:{duties}},order:{customer:'東工業'}};
}
const rows=index([task('E10'),task('E1',20),task('ZZ',null)],{lanes:['成長炉０１']},roles);
const find=q=>matches(rows,q).map(x=>x.row.id);

test('ガント位置検索は全半角、大小文字、複数語と完全一致順を扱う',()=>{
  assert.deepEqual(find('　Ｅ１　成長炉01　'),['E1','E10']);
  assert.deepEqual(find('ｓｏ－７３ LOT-12 東工業 IN-A out-r EPI エピ'),['E10','E1','ZZ']);
  assert.deepEqual(find(''),['E10','E1','ZZ']);
  assert.deepEqual(find('<img>'),[]);
  assert.deepEqual(find('['),[]);
});

test('引継ぎの前後にいる別の担当者と区間を組み合わせない',()=>{
  assert.deepEqual(find('P01 取り出し'),[]);
  assert.deepEqual(find('P02 段取り'),[]);
  assert.deepEqual(find('P01 P02'),[]);
  assert.deepEqual(matches(rows,'Ｐ０２ 取出 時刻70').map(x=>[x.row.id,x.duty]),[['E10',1],['E1',1]]);
  assert.equal(matches(rows,'E1')[0].duty,-1);
  assert.equal(matches(rows,'P01 段取り')[0].duty,0);
});

test('未割付には担当者や時刻を補わない。元のデータや順序を変えない',()=>{
  const before=JSON.stringify(rows);
  assert.deepEqual(find('未割付'),['ZZ']);
  assert.deepEqual(find('未割付 P01'),[]);
  assert.deepEqual(find('未割付 —'),[]);
  assert.deepEqual(find('未着手'),['E10','E1']);
  assert.equal(JSON.stringify(rows),before);
});

test('同じ作業の複数区間を1件と数え、炉の同時処理では作業IDを保つ',()=>{
  const tasks=[task('A'),task('B')];
  for(const t of tasks)t.w.run='RUN-45';
  const entries=index(tasks,{lanes:['成長炉']},roles);
  assert.deepEqual(matches(entries,'run-45').map(x=>[x.row.id,x.row.duties.length]),[['A',2],['B',2]]);
});

test('作業全体の終了時刻を別の担当者の終了時刻と混同しない',()=>{
  const time=m=>new Map([[0,'08:00'],[10,'08:10'],[70,'09:10'],[75,'09:15']]).get(m);
  const entries=index([task('E1')],{lanes:['成長炉']},{...roles,time});
  assert.equal(matches(entries,'P01 09:15').length,0);
  assert.equal(matches(entries,'取出し 08:00').length,0);
  assert.equal(matches(entries,'P02 09:15')[0].duty,1);
  assert.equal(matches(entries,'E1 09:15')[0].duty,-1);
});
