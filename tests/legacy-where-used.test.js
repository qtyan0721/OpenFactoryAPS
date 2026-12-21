'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const m=require('../app/masters.js');

test('where-used can select named route inputs before and after an item code is registered',()=>{
  const material={item:'登録前素材',qty:1,unit:'個'};
  const step={step:'A',input:1,source:'@M',material};
  const route={code:'RY',revision:1};
  const catalog={orders:{},items:{},routes:{RY:[{route,inputs:[step]}]}};
  assert.deepEqual(m.materialOptions(catalog),[['登録前素材','品目コード未登録　登録前素材']]);
  catalog.items.AA={code:'AA',name:'別の品目',unit:'本'};
  catalog.routes.RY.push({route:{...route,revision:2},inputs:[step]});
  const choices=m.materialOptions(catalog);
  assert.deepEqual(choices.map(x=>x[0]),['別の品目','登録前素材']);
  assert.equal(m.whereUsed(catalog,choices[0][0]).length,0);
  assert.equal(m.whereUsed(catalog,choices[1][0]).length,2);
  catalog.items.BB={code:'BB',name:'登録前素材',unit:'個'};
  assert.deepEqual(m.materialOptions(catalog),[['別の品目','AA　別の品目'],['登録前素材','BB　登録前素材']]);
});
