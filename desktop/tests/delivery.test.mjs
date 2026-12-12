import test from 'node:test';
import assert from 'node:assert/strict';
import {publishedRun, recordDelivery, restoreDelivery, secondsLeft, rememberWait} from '../src/deliveryState.ts';

const first='00000000-0000-0000-0000-000000000001';
const second='00000000-0000-0000-0000-000000000002';
const receipt={count:3,publishedCount:1,firstPublishedRunId:second,receiptSaved:false,duplicate:false,destination:'https://panel.test/base/'};
test('only use a published id for partial results, including legacy receipts',()=>{
  assert.equal(publishedRun(receipt,first),second);
  assert.equal(publishedRun({...receipt,firstPublishedRunId:null},first),'');
  assert.equal(publishedRun({...receipt,firstPublishedRunId:'invalid'},first),'');
  assert.equal(publishedRun({...receipt,publishedCount:0},first),'');
  assert.equal(publishedRun({...receipt,publishedCount:null},first),'');
  assert.equal(publishedRun({...receipt,publishedCount:3,firstPublishedRunId:null},first),first);
});
test('a confirmed upload remains sent without the portable receipt, even after reload',async()=>{
  const cache=new Map();
  const prior=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v),removeItem:k=>cache.delete(k)}});
  try{
    const session={suiteId:first,archived:true,sent:false,startedUtc:'2026-12-01'};
    recordDelivery(session,receipt);
    assert.equal(restoreDelivery(session).sent,true);
    const reloaded=await import('../src/deliveryState.ts?restart');
    assert.deepEqual(reloaded.restoreDelivery(session).delivery,receipt);
    assert.equal(reloaded.restoreDelivery({...session,startedUtc:'2026-12-02'}).sent,true);
    assert.equal(reloaded.restoreDelivery({...session,suiteId:second}).sent,false);
    const native={...receipt,receiptSaved:true,publishedCount:3};
    assert.equal(reloaded.restoreDelivery({...session,sent:true,delivery:native}).delivery,native);
    const archived={...session,sent:true,delivery:native};
    // A refresh can also revoke visibility. The original .sent file is immutable.
    const refreshed={...native,publishedCount:0,firstPublishedRunId:null};
    reloaded.recordDelivery(archived,refreshed);
    const next=await import('../src/deliveryState.ts?fresh');
    assert.deepEqual(next.restoreDelivery(archived).delivery,refreshed);
    const other={...native,destination:'https://other.test/'};
    assert.equal(next.restoreDelivery({...archived,delivery:other}).delivery,other);
  }finally{
    if(prior)Object.defineProperty(globalThis,'localStorage',prior);
    else delete globalThis.localStorage;
  }
});
test('retry wait survives restart for its suite and destination and expires at the deadline',async t=>{
  const cache=new Map();
  const prior=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v),removeItem:k=>cache.delete(k)}});
  t.after(()=>{
    if(prior)Object.defineProperty(globalThis,'localStorage',prior);
    else delete globalThis.localStorage;
  });
  const now=Date.now();
  t.mock.method(Date,'now',()=>now);
  rememberWait('one',60);
  assert.equal(secondsLeft('one'),60);
  assert.equal(secondsLeft('other'),0);
  const reopened=await import('../src/deliveryState.ts?reopen');
  assert.equal(reopened.secondsLeft('one'),60);
  Date.now.mock.mockImplementation(()=>now+59100);
  assert.equal(secondsLeft('one'),1);
  Date.now.mock.mockImplementation(()=>now+61000);
  assert.equal(secondsLeft('one'),0);
  assert.equal(reopened.secondsLeft('one'),0);
  assert.equal(cache.size,0);
});
