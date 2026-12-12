import test from 'node:test';
import assert from 'node:assert/strict';
import {advance,breakdown,estimatePlan,finish,finishTime,learn,median,newClock,overhead,remaining} from '../src/forecast.ts';
import {smoothness,description} from '../src/smoothness.ts';

const catalog={custom:true,targets:[{id:'web',version:'2'}],scenarios:[{id:'a',warmupMs:2000,durationMs:10000}]};
const row=(slot,seconds,readyMs,gpu='A')=>({slot,recordedUtc:new Date(seconds*1000).toISOString(),gpu,
  target:'web',scenario:'a',targetVersion:'2',suiteId:'s',fpsMethod:'custom',readyMs,warmupMs:2000,durationMs:10000});
const history=learn([row(4,900,10000),row(3,74,5000,'B'),row(2,54,12000),row(1,27,14000)],catalog);
const pairs=[{target:'web',scenario:'a'}];
test('startup medians and contiguous residuals by app, scene and GPU',()=>{
  assert.equal(median([]),null);
  assert.equal(median([3,1]),2);
  assert.deepEqual(overhead(history,'web','a','A'),{ready:12000,extra:3000,known:true});
  assert.equal(overhead(history,'web','unseen','B').ready,5000);
  assert.deepEqual(estimatePlan(72000,pairs,['A','B'],3,history),{ms:141000,known:true});
  assert.deepEqual(estimatePlan(1000,[...pairs,{target:'missing',scenario:'a'}],['A'],1,history),{ms:1000,known:false});
});
test('invalid, old and other-method observations do not train estimates',()=>{
  const base=row(1,25,2000);
  assert.equal(learn([{...base,readyMs:null},{...base,targetVersion:'1'},{...base,fpsMethod:'presentmon'}],catalog).size,0);
  const dup=learn([base,base,row(2,49,9000)],catalog);
  assert.equal(overhead(dup,'web','a').extra,0);
});
const slot=(number,status)=>({number,status,targetId:'web',scenarioId:'a',gpuName:'A'});
test('lock retry resets the interrupted sample and paused time never counts as running',()=>{
  const clock=newClock({mode:'bench'},0), slots=[slot(1,'running')];
  const emit=(type,time)=>advance(clock,{type,number:1},slots,time);
  emit('step',0); emit('measure',100); emit('interrupted',400);
  assert.equal(clock.entries.length,0);
  emit('paused',500); emit('paused',1500); emit('resumed',3500);
  emit('step',3500); emit('measure',3800); emit('saved',4500); emit('paused',4500);
  finish(clock,8000);
  assert.deepEqual(breakdown(clock),{total:1500,opening:300,warm:0,measure:700,other:500});
});
test('live time uses the actual plan and learns from successful steps only',()=>{
  const clock=newClock({mode:'bench',profile:'standard'},0);
  const slots=[slot(1,'running'),slot(2,'pending')];
  const emit=(type,now,fields={})=>advance(clock,{type,...fields},slots,now);
  emit('step',500,{number:1});
  assert.deepEqual(remaining(clock,slots,catalog,history,1500),{ms:53000,known:true});
  emit('warmup',7500,{durationMs:2000,measurementMs:10000});
  assert.equal(remaining(clock,slots,catalog,history,8500).ms,38000);
  emit('measure',9500,{durationMs:10000});
  emit('finalizing',19500);
  emit('saved',20500,{number:1,status:'complete'});
  slots[0].status='complete';
  assert.deepEqual(remaining(clock,slots,catalog,new Map(),20500),{ms:20000,known:true});
  finish(clock,21000);
  assert.deepEqual(breakdown(clock),{total:21000,opening:7000,warm:2000,measure:10000,other:2000});
});
test('selective retry, no history, cancellation and midnight',()=>{
  const clock=newClock({mode:'repair',slots:[2],suite:'id'},100);
  const slots=[slot(1,'complete'),slot(2,'running')];
  advance(clock,{type:'step',number:2},slots,200);
  assert.deepEqual(remaining(clock,slots.slice(1),catalog,history,200),{ms:0,known:false});
  advance(clock,{type:'measure',durationMs:4000},slots,5000);
  assert.deepEqual(remaining(clock,slots.slice(1),catalog,new Map(),5700),{ms:3300,known:true});
  assert.equal(breakdown(finish(clock,7000)).measure,2000);
  assert.match(finishTime(new Date(2026,11,12,23,59,59),2000,'en'),/13 Dec/);
});
const trace=(frameMs,startMs=0,endMs=3000,complete=true)=>({frameTimeline:{frameMs,startMs,endMs,complete}});
test('silence at edges, observed zero and absent coverage are distinct',()=>{
  assert.equal(smoothness({},0,3000,30,100),null);
  assert.equal(smoothness(trace([],1000),0,999,30,100),null);
  const zero=smoothness(trace([],120,2800,false),0,3000,30,100);
  assert.deepEqual([zero.maxSilence,zero.stutters,zero.smooth,zero.below,zero.pending,zero.partial],[2680,null,0,2,2,true]);
  const short=smoothness(trace([0,400,500,700,1800]),300,1200,30,100);
  assert.deepEqual([short.maxSilence,short.stutters,short.gaps,short.smooth,short.below,short.low1],[500,1,2,null,null,null]);
  assert.match(description(short,30,100,'tr'),/en az 1 saniyelik/);
  assert.match(description(short,30,100,'en'),/at least 1 second/);
});
test('target uses full seconds, handles ties and leaves unfinished recovery open',()=>{
  const s=smoothness(trace([0,0,1000,3000,3100,4999,5000],0,5000),0,5000,2,100);
  assert.deepEqual([s.seconds,s.below,s.smooth,s.recovery,s.pending],[5,3,40,2,1]);
  assert.match(description(s,2,100,'tr'),/gözlenmedi/);
  assert.match(description(s,2,100,'en'),/No return/);
});
test('low FPS uses the mean duration of the worst intervals at sample limits',()=>{
  function flow(n){
    const times=Array.from({length:n+1},(_,i)=>i*10);
    times[n]+=90;
    return smoothness(trace(times,0,11000),0,11000,30,100);
  }
  assert.equal(flow(99).low1,null);
  assert.equal(flow(100).low1,10);
  assert.equal(flow(101).low1,2000/110);
  assert.equal(flow(999).low01,null);
  assert.equal(flow(1000).low01,10);
  assert.equal(flow(1000).low1,10000/190);
  assert.equal(smoothness(trace(Array(101).fill(0)),0,3000,30,100).low1,null);
});
