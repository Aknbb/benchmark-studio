import test from 'node:test';
import assert from 'node:assert/strict';
import { canResume, customTiming, gpuOptions, scenariosFor, longestGap,repairable,planTime,timeLabel,scenarioLabel,preset, referenceTargets, gapAt, windowStats, groupFor, supports, statusOf } from '../src/model.ts';
test('resume is limited to intact, unfinished, writable plans',()=>{
  const session={suiteId:'saved',slots:['complete','failed','pending','cancelled'].map((status,i)=>({status,number:i+1,retryable:true}))};
  assert.ok(canResume(session));
  const required={...session,requireAllScenarios:true};
  assert.ok(canResume(required));
  assert.deepEqual(repairable(required),[]);
  assert.equal(canResume({...required,resumeBlockReason:'scenario_policy'}),false);
  assert.equal(canResume({...required,archived:true}),false);
  for(const key of ['archived','sent','readOnly','hasDeletedMeasurement','resumeBlockReason']){
    assert.equal(canResume({...session,[key]:true}),false);
  }
  assert.equal(canResume({...session,suiteId:''}),false);
  for(const slot of [{status:'deleted'},{status:'failed',completedOnRetry:true},{status:'pending',retryable:false}]){
    assert.equal(canResume({...session,slots:[...session.slots,slot]}),false);
  }
  for(const status of ['complete','partial','pending','cancelled','failed']){
    assert.equal(canResume({...session,slots:[{status}]}),!['complete','partial'].includes(status));
  }
});
test('protocol and selection respect targets and unfinished attempts',()=>{
  const web={id:'web',capabilities:['timed']};
  const scene={workload:'timed',targetFiles:{web:'a'}};
  assert.equal(supports(web,scene,'presentmon'),true);
  assert.equal(supports(web,scene,'custom'),false);
  assert.equal(supports({...web,id:'java'},scene,'presentmon'),false);
  assert.equal(statusOf({type:'saved',status:'partial',eligible:false}),'failed');
  assert.equal(statusOf({type:'restored',status:'partial'}),'partial');
  assert.equal(statusOf({type:'deferred'}),'pending');
});
const run=n=>({id:String(n),configuredDurationMs:1000,frameTimeline:{source:'draw',complete:true,startMs:0,endMs:1000,frameMs:[100,100,200,350,400]},
  repetition:{eligible:true,group:'a',repetition:n,repetitions:3},resourceIntervals:[
    {atMs:100,intervalMs:100,targetCpuPercent:10,ramMiB:100},{atMs:400,intervalMs:300,targetCpuPercent:50,ramMiB:200}]});
test('group comparison excludes unverified, mismatched and duplicate data',()=>{
  const a=run(1), b=run(2), c=run(3);
  assert.deepEqual(groupFor(c,[c,b,a]),[a,b,c]);
  assert.deepEqual(groupFor(a,[a,b,b,c]),[a,c]);
  b.frameTimeline.complete=false;c.repetition.eligible=false;
  assert.deepEqual(groupFor(a,[a,b,c]),[a]);
});
test('strict threshold, clipped intervals, overlap weighted CPU, missing samples',()=>{
  const s=windowStats(run(1),0,1000,100);
  assert.deepEqual([s.long,s.share,s.fps,s.p95,s.cpu,s.ram,s.gpu],[1,50,5,null,40,175,null]);
  assert.equal(windowStats(run(1),220,280,100).share,100);
  assert.equal(windowStats(run(1),600,900,100).long,null);
  assert.equal(windowStats(run(1),0,1000,150).long,0);
  assert.equal(windowStats({...run(1),frameTimeline:null},0,1000,100).fps,null);
});

test('inspection finds adjacent frames and never extrapolates a missing edge',()=>{
  const row=run(1);
  assert.deepEqual([0,100,349,350,400,500].map(t=>gapAt(row,t)),[null,100,150,50,null,null]);
});

test('timing and reference images use the selected target and comparison preset',()=>{
  const scene={warmupMs:5000,durationMs:15000,captureMs:7000,
    quickTimingByTarget:{java:{warmupMs:3000,durationMs:8000,captureMs:6000}},
    referenceTargetId:'web',expectedImagesByTarget:{web:'web.png',java:'java.png'}};
  assert.equal(preset(scene,'java','quick').durationMs,8000);
  assert.equal(preset(scene,'web','quick').durationMs,4000);
  assert.equal(preset(scene,'java','standard').captureMs,7000);
  assert.deepEqual(preset(scene,'java','comparison',20000),{warmupMs:5000,durationMs:20000,captureMs:10000});
  assert.deepEqual(referenceTargets(scene,['java','web']),['web','java','']);
  assert.deepEqual(referenceTargets(scene,['java']),['java','web','']);
});

test('repair never offers complete, deleted, non-retryable or locked slots',()=>{
  const session={suiteId:'test',slots:['complete','partial','failed','deleted','pending'].map((status,i)=>({status,number:i+1,retryable:i!==2}))};
  assert.deepEqual(repairable(session),[2,5]);
  for(const key of ['sent','readOnly','hasDeletedMeasurement','resumeBlockReason']){
    assert.deepEqual(repairable({...session,[key]:true}),[]);
  }
  assert.deepEqual(repairable({...session,suiteId:''}),[]);
});
test('plan time sums per-target timings, repeats and adapters without application launch time',()=>{
  const catalog={scenarios:[{id:'a',warmupMs:5000,durationMs:15000,quickTimingByTarget:{test:{warmupMs:3000,durationMs:8000}},
    translations:{tr:{name:'Yerel'}},name:'Local'}],embedded:{comparisonDurationMs:20000}};
  const pairs=[{target:'test',scenario:'a'},{target:'test2',scenario:'a'}];
  assert.equal(planTime(pairs,catalog,'quick',1),18000);
  assert.equal(planTime(pairs,catalog,'comparison',2),300000);
  assert.equal(timeLabel(450000,'tr'),'7 dk 30 sn');
  assert.equal(timeLabel(17500,'tr'),'17,5 sn');
  assert.equal(timeLabel(60000,'en'),'1 min');
  assert.equal(scenarioLabel({scenarioId:'a'},catalog,'tr'),'Yerel');
  assert.equal(scenarioLabel({scenarioId:'a'},catalog,'en'),'Local');
});
test('longest gap uses full frame pairs inside the selection only',()=>{
  assert.deepEqual(longestGap(run(1),0,1000),{start:200,end:350,ms:150});
  assert.deepEqual(longestGap(run(1),100,349),{start:100,end:200,ms:100});
  assert.equal(longestGap(run(1),201,349),undefined);
  assert.equal(longestGap({},0,1000),undefined);
});

test('private scenes and shared scenarios are separate catalogs',()=>{
  const a={id:'a',applicationId:'app-a'},b={id:'b',applicationId:'app-b'},c={id:'c'};
  const catalog={scenarios:[a,b,c]};
  assert.deepEqual(scenariosFor(catalog,''),[c]);
  assert.deepEqual(scenariosFor(catalog,'app-b'),[b]);
  assert.deepEqual(scenariosFor(catalog,'absent'),[]);
});
test('custom seconds honor engine bounds and retain millisecond precision in previews and totals',()=>{
  const times=customTiming('0','9,125','4.2');
  assert.deepEqual(times,{warmupMs:0,durationMs:9125,captureMs:4200});
  assert.deepEqual(customTiming('120','600','599.999'),{warmupMs:120000,durationMs:600000,captureMs:599999});
  for(const n of ['','-1','12.1234','120,001','Infinity','1e5'])assert.equal(customTiming(n,'1','0'),'warmup');
  for(const n of ['','0.999','601'])assert.equal(customTiming('1',n,'0'),'duration');
  for(const n of ['2','-1','3.5','1.1.1'])assert.equal(customTiming('1','2',n),'capture');
  assert.equal(planTime([{scenario:'a',target:'x'}],{scenarios:[{id:'a'}]},'custom',2,times),18250);
  assert.equal(preset({},'x','custom',20000,times),times);
});
test('GPU label shortening keeps physical identity and distinguishes identical cards',()=>{
  const list=gpuOptions([{name:'NVIDIA GeForce GTX 1650',luid:'a'},{name:'Intel(R) UHD Graphics 630',luid:'b'},{name:'Other',luid:'c'},{name:'Other',luid:'d'}]);
  assert.deepEqual(list.map(x=>x.label),['GTX 1650','UHD 630','Other · 1','Other · 2']);
  assert.equal(list[1].id,'adapter:b');
});
