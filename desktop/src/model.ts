export type Lang='tr'|'en';
export type Profile='quick'|'standard'|'comparison'|'custom';
export type Target={id:string; name:string;kind:string;version:string;capabilities:string[];frameReportSource?:string};
export type Timing={warmupMs:number;durationMs:number;captureMs:number};
type PreviewText={label:string; description?:string; detailKey?:string};
export type PreviewAsset=PreviewText & {translations?:Partial<Record<Lang,Partial<PreviewText>>>};
export type Scenario={previewAssets?:PreviewAsset[];id:string;name:string;description?:string;warmupMs:number;durationMs:number;captureMs?:number;quickTimingByTarget?:Record<string,Timing>;version?:string;expectedImage?:string;referenceTargetId?:string;expectedImagesByTarget?:Record<string,string>;details?:Record<string,string>;workload:string;applicationId?:string;targetFiles?:Record<string,unknown>;translations?:Record<string,{name?:string;description?:string;details?:Record<string,string>}>};
export type Adapter={name:string;luid:string;integrated?:boolean};
export type Catalog={targets:Target[];scenarios:Scenario[];requireAllScenarios?:boolean;sets?:{normal?:string[];stress?:string[]};embedded?:{quickScenarios:string[];defaultTargets:string[];comparisonScenarios?:string[];comparisonDurationMs?:number};custom:boolean};
export type Request={mode:'bench';targets:string[];scenarios:string[];profile:Profile;timing?:Timing;gpu:string}|{mode:'repair';suite:string;slots:number[]}|{mode:'resume';suite:string};
export type Slot={number:number;status:string;reason?:string;retryable?:boolean;completedOnRetry?:boolean;scenarioId:string;targetId:string;targetName?:string;scenarioName?:string;gpuName?:string;repetition?:number;fps?:number};
export type Delivery={count:number;publishedCount:number|null;firstPublishedRunId?:string|null;duplicate:boolean;receiptSaved:boolean;destination:string};
export type Session={suiteId:string;startedUtc:string;archived:boolean;sent?:boolean;delivery?:Delivery;readOnly?:boolean;resumeBlockReason?:string;hasDeletedMeasurement?:boolean;requireAllScenarios?:boolean;slots:Slot[]};
export type RunEvent=Partial<Slot>&{type:string;eligible?:boolean;sessionPath?:string;id?:string;measurementMs?:number;pairs?:Slot[];durationMs?:number;stage?:string;manual?:boolean;locked?:boolean;retry?:boolean;hotkey?:boolean};
export type RunControls={paused:boolean;manual:boolean;locked:boolean;retry:boolean;hotkey:boolean;powerWarning:boolean;lockWarning:boolean};
export const initialControls=():RunControls=>({paused:false,manual:false,locked:false,retry:false,hotkey:false,powerWarning:false,lockWarning:false});
export type Sample={atMs:number;intervalMs:number;targetCpuPercent?:number;gpu3dPercent?:number;ramMiB?:number};
export type Trace={id:string;slot?:number;readyMs?:number;warmupMs?:number;durationMs?:number;scenario:string;target:string;targetName?:string;recordedUtc:string;status:string;
  targetLiveness?:{source:string;status:string;samples:number;unresponsiveSamples:number};
  probeChecks?:{startMs:number;endMs:number;outcome:'response'|'timeout'}[];configuredDurationMs:number;rendererGpu?:string;gpu?:string;fps?:{fps?:number;method?:string;source?:string;frameTimes?:{p95Ms:number}};frameTimeline?:{source:string;startMs:number;endMs:number;complete:boolean;frameMs:number[]};repetition?:{group:string;eligible:boolean;repetition:number;repetitions:number};resourceIntervals?:Sample[]};

// Accept Turkish and English decimal seconds, without rounding sub-millisecond values.
function parseMs(value:string){
  const s=value.trim().replace(',','.');
  if(!/^\d+(?:\.\d{1,3})?$/.test(s))return NaN;
  const [seconds,fraction='']=s.split('.');
  return Number(seconds)*1000+Number(fraction.padEnd(3,'0'));
}
export function customTiming(warm:string,duration:string,capture:string):Timing|'warmup'|'duration'|'capture'{
  const warmupMs=parseMs(warm),durationMs=parseMs(duration),captureMs=parseMs(capture);
  if(!(warmupMs>=0&&warmupMs<=120000))return 'warmup';
  if(!(durationMs>=1000&&durationMs<=600000))return 'duration';
  if(!(captureMs>=0&&captureMs<durationMs))return 'capture';
  return {warmupMs,durationMs,captureMs};
}
export function gpuOptions(adapters:Adapter[]){
  const names=adapters.map(({name})=>name.trim()
    .replace(/^NVIDIA\s+GeForce\s+(?=(?:GTX|RTX|GT)\s)/i,'')
    .replace(/^Intel(?:\(R\))?\s+UHD\s+Graphics\s+(?=\d)/i,'UHD '));
  return adapters.map((a,i)=>({
    id:'adapter:'+a.luid,full:a.name,
    label:names.indexOf(names[i])===names.lastIndexOf(names[i])?names[i]
      :names[i]+' · '+names.slice(0,i+1).filter(x=>x===names[i]).length
  }));
}
export function scenariosFor(catalog:Catalog,application:string){
  return catalog.scenarios.filter(s=>(s.applicationId||'')===application);
}
export function supports(target:Target,scene:Scenario,method:string) {
  return target.capabilities.includes(scene.workload)&&(!scene.targetFiles||Object.hasOwn(scene.targetFiles,target.id))
    &&(!scene.applicationId||scene.applicationId===target.id)&&(method!=='custom'||!!target.frameReportSource);
}
export function preset(scene:Scenario, target:string, profile:Profile, comparisonMs?:number, timing?:Timing):Timing{
  if(profile==='custom'&&timing)return timing;
  if(profile==='quick')return scene.quickTimingByTarget?.[target]??{warmupMs:3000,durationMs:4000,captureMs:3000};
  const override=profile==='comparison'?comparisonMs:undefined;
  const durationMs=override??scene.durationMs;
  const captureMs=override?Math.floor(override/2):scene.captureMs??Math.floor(durationMs/2);
  return {warmupMs:scene.warmupMs,durationMs,captureMs};
}
export function referenceTargets(scene:Scenario,targets:string[]){
  const keys=Object.keys(scene.expectedImagesByTarget??{});
  const preferred=scene.referenceTargetId;
  const first=preferred&&targets.includes(preferred)?[preferred]:[];
  const options=[...first,...targets,...(preferred?[preferred]:[]),...keys].filter(id=>keys.includes(id));
  return [...new Set([...options,''])];
}
export function isLocked(session:Session){
  return !!(!session.suiteId||session.sent||session.readOnly||session.hasDeletedMeasurement||session.resumeBlockReason);
}
export function repairable(session:Session){
  if(session.requireAllScenarios||isLocked(session))return [];
  return session.slots.filter(s=>s.status!=='complete'&&s.status!=='deleted'&&!s.completedOnRetry&&s.retryable!==false).map(s=>s.number);
}
// Resume restores saved measurements in the original plan. A finalized ZIP can only be retried separately.
export function canResume(session:Session){
  if(session.archived||isLocked(session))return false;
  return session.slots.some(s=>['pending','cancelled','failed'].includes(s.status)||(session.requireAllScenarios&&s.status==='partial'))
    &&session.slots.every(s=>s.status!=='deleted'&&!s.completedOnRetry&&s.retryable!==false);
}
export function planTime(pairs:{target:string;scenario:string}[],catalog:Catalog,profile:Profile,cards:number,timing?:Timing){
  if(profile==='custom'&&!timing)return 0;
  const scenes=new Map(catalog.scenarios.map(s=>[s.id,s]));
  let ms=0;
  for(const pair of pairs){
    const scene=scenes.get(pair.scenario);
    if(!scene)return 0;
    const step=preset(scene,pair.target,profile,catalog.embedded?.comparisonDurationMs,timing);
    ms+=step.warmupMs+step.durationMs;
  }
  return ms*cards*(profile==='comparison'?3:1);
}
export function timeLabel(ms:number,lang:Lang){
  const m=Math.floor(ms/60000),seconds=(ms%60000)/1000;
  return [m?m+(lang==='tr'?' dk':' min'):'',seconds?seconds.toLocaleString(lang)+(lang==='tr'?' sn':' s'):''].filter(Boolean).join(' ');
}
export function scenarioLabel(slot:Slot,catalog:Catalog|undefined,lang:Lang){
  const scene=catalog?.scenarios.find(s=>s.id===slot.scenarioId);
  return scene?.translations?.[lang]?.name||scene?.name||slot.scenarioName||slot.scenarioId;
}
export function slotLabel(s:Slot,lang:Lang){
  const repeat=s.repetition?(lang==='tr'?'Tekrar ':'Repeat ')+s.repetition+'/3':'';
  return [s.targetName||s.targetId,repeat,s.gpuName==='Windows default'?'':s.gpuName].filter(Boolean).join(' · ');
}
export function dateLabel(stamp:string,lang:Lang){
  const value=new Date(stamp);
  return Number.isFinite(value.getTime())?value.toLocaleString(lang==='tr'?'tr-TR':'en-GB',{dateStyle:'medium',timeStyle:'short'}):'—';
}
export function statusOf(e:RunEvent){
  if(e.type==='deferred')return 'pending';
  if(e.type==='stepFailed'||(e.status==='partial'&&e.eligible===false))return 'failed';
  return e.status??'pending';
}
export function groupFor(run:Trace,all:Trace[]){
  const r=run.repetition, frame=run.frameTimeline;
  if(!r?.eligible||!r.group||r.repetitions!==3||!frame?.complete||!frame.source)return [run];
  const eligible=all.filter(x=>x.repetition?.eligible&&x.repetition.group===r.group);
  const unique=eligible.filter(x=>x.frameTimeline?.complete&&x.frameTimeline.source===frame.source&&
    x.configuredDurationMs===run.configuredDurationMs&&[1,2,3].includes(x.repetition!.repetition)&&
    eligible.filter(y=>y.repetition!.repetition===x.repetition!.repetition).length===1);
  return unique.some(x=>x.id===run.id)?unique.sort((a,b)=>a.repetition!.repetition-b.repetition!.repetition):[run];
}
export function windowStats(run:Trace,from:number,to:number,threshold:number){
  const f=run.frameTimeline, times=f?.frameMs??[];
  const overlap=(a:number,b:number)=>Math.max(0,Math.min(to,b)-Math.max(from,a));
  const duration=f?overlap(f.startMs,f.endMs):0;
  const count=times.filter(t=>t>=from&&(t<to||(t===to&&to===f?.endMs))).length;
  const gaps:number[]=[];
  let long=0, slow=0, covered=0;
  for(let i=1;i<times.length;i++){
    const a=times[i-1], b=times[i], ms=b-a, span=overlap(a,b);
    if(a>=from&&b<=to)gaps.push(ms);
    if(span>0&&ms>threshold){long++;slow+=span}
    covered+=span;
  }
  gaps.sort((a,b)=>a-b);
  function average(k:keyof Sample){
    let total=0,weight=0;
    for(const s of run.resourceIntervals??[]){
      const ms=overlap(s.atMs-s.intervalMs,s.atMs),v=s[k];
      if(ms>0&&v!=null&&Number.isFinite(v)&&v>=0){total+=v*ms;weight+=ms}
    }
    return weight?total/weight:null;
  }
  return {fps:duration?1000*count/duration:null,count:duration?count:null,long:covered?long:null,
    share:covered?100*slow/covered:null,p95:gaps.length>=20?gaps[Math.ceil(.95*gaps.length)-1]:null,
    cpu:average('targetCpuPercent'),ram:average('ramMiB'),gpu:average('gpu3dPercent')};
}

// An interval is known only if both bordering frames were recorded.
export function longestGap(row:Trace,from:number,to:number){
  const times=row.frameTimeline?.frameMs??[];
  let best:{start:number;end:number;ms:number}|undefined;
  for(let i=1;i<times.length;i++){
    const start=times[i-1],end=times[i],ms=end-start;
    if(start>=from&&end<=to&&ms>0&&(!best||ms>best.ms))best={start,end,ms};
  }
  return best;
}
export function gapAt(row:Trace,at:number){
  const f=row.frameTimeline?.frameMs??[];
  let lo=0,hi=f.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(f[mid]<=at)lo=mid+1;else hi=mid;
  }
  return lo===0||lo===f.length?null:f[lo]-f[lo-1];
}
export function drawTrace(canvas: HTMLCanvasElement, opts: {run:Trace;threshold:number;scale:number}) {
  function paint() {
    const ctx=canvas.getContext('2d'); if(!ctx)return;
    const w=Math.round(canvas.clientWidth*devicePixelRatio),h=Math.round(canvas.clientHeight*devicePixelRatio);
    canvas.width=w;canvas.height=h;
    const colors=getComputedStyle(canvas);
    const data=opts.run.frameTimeline?.frameMs??[];
    const x=w/opts.run.configuredDurationMs;
    for(let i=1;i<data.length;i++){
      const gap=data[i]-data[i-1],height=Math.max(2,Math.min(h,gap*h/opts.scale));
      ctx.fillStyle=colors.getPropertyValue(gap>opts.threshold?'--amber':'--lime');
      ctx.fillRect(data[i-1]*x,h-height,Math.max(1,gap*x-devicePixelRatio*.6),height);
    }
  }
  const ro=new ResizeObserver(paint);ro.observe(canvas);
  return {update(next:typeof opts){opts=next;paint()},destroy(){ro.disconnect()}};
}
