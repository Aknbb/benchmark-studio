import {preset, timeLabel, type Catalog, type Lang, type Request, type RunEvent, type Slot} from './model.ts';

export type HistoryRow={
  runId:string; suiteId?:string; slot?:number; recordedUtc:string; target:string; targetVersion:string;
  scenario:string; gpu?:string; fpsMethod:string; readyMs:number; warmupMs:number; durationMs:number;
};
type Sample={scenario:string; gpu?:string; ready:number; extra?:number};
export type History=Map<string,Sample[]>;
type Estimate={ms:number; known:boolean};
export function median(values:number[]){
  if(!values.length)return null;
  const sorted=[...values].sort((a,b)=>a-b);
  const i=Math.floor(sorted.length/2);
  return sorted.length%2?sorted[i]:(sorted[i-1]+sorted[i])/2;
}
// Input is verified, newest first. Never count overnight pauses or duplicate slots as startup costs.
export function learn(rows:HistoryRow[],catalog:Catalog):History{
  const history:History=new Map();
  const prev=new Map<string,number|null>();
  for(const r of rows){
    if(!r.suiteId||!r.slot)continue;
    const key=r.suiteId+'/'+r.slot;
    prev.set(key,prev.has(key)?null:Date.parse(r.recordedUtc));
  }
  for(const r of rows){
    if(!Number.isFinite(r.readyMs)||r.readyMs<0||r.fpsMethod!==(catalog.custom?'custom':'presentmon')
      ||!catalog.targets.some(t=>t.id===r.target&&t.version===r.targetVersion))continue;
    const samples=history.get(r.target)??[];
    const before=r.suiteId&&r.slot?prev.get(r.suiteId+'/'+(r.slot-1)):null;
    const elapsed=before!=null?Date.parse(r.recordedUtc)-before:NaN;
    const extra=elapsed-r.readyMs-r.warmupMs-r.durationMs;
    const unique=prev.get(r.suiteId+'/'+r.slot)!=null;
    samples.push({scenario:r.scenario,gpu:r.gpu,ready:r.readyMs,
      extra:unique&&Number.isFinite(r.warmupMs)&&r.durationMs>0&&extra>=0&&extra<=30000?extra:undefined});
    history.set(r.target,samples);
  }
  return history;
}

export function overhead(history:History,target:string,scenario:string,gpu?:string){
  const rows=history.get(target)??[];
  const same=rows.filter(x=>x.scenario===scenario);
  const pool=same.length?same:rows;
  const exact=gpu?pool.filter(x=>x.gpu===gpu):[];
  const samples=(exact.length?exact:pool).slice(0,12);
  const ready=median(samples.map(x=>x.ready));
  const extra=median(rows.map(x=>x.extra).filter(x=>x!==undefined).slice(0,12));
  return {ready:ready??0,extra:extra??0,known:ready!==null};
}
export function estimatePlan(base:number,pairs:{target:string;scenario:string}[],gpus:string[],repeat:number,history:History):Estimate{
  let ms=base,known=base>0;
  for(const {target,scenario} of pairs)for(const gpu of gpus){
    const add=overhead(history,target,scenario,gpu);
    ms+=repeat*(add.ready+add.extra);
    known&&=add.known;
  }
  return {ms:known?ms:base,known};
}

type Phase='step'|'warmup'|'measure'|'finalizing';
type Entry={number:number; target:string; scenario:string; gpu?:string; began:number; phase:Phase; since:number;
  warmupMs?:number; durationMs?:number; actual:Record<Phase,number>; done?:boolean};
export type Clock={start:number; end?:number; pausedAt?:number; request:Request; entries:Entry[]};
function unpause(clock:Clock,now:number){
  if(clock.pausedAt===undefined)return;
  clock.start+=Math.max(0,now-clock.pausedAt);
  delete clock.pausedAt;
}
export const newClock=(request:Request,now:number):Clock=>({start:now,request,entries:[]});
export function advance(clock:Clock,event:RunEvent,slots:Slot[],now:number){
  if(event.type==='paused'){clock.pausedAt??=now;return}
  if(event.type==='resumed'){unpause(clock,now);return}
  const last=clock.entries.at(-1);
  if(event.type==='interrupted'&&last&&last.number===event.number&&last.done===undefined){
    clock.entries.pop();return;
  }
  if(event.type==='step'&&event.number){
    const slot=slots[event.number-1];
    if(!slot)return;
    clock.entries.push({number:event.number,target:slot.targetId,scenario:slot.scenarioId,gpu:slot.gpuName,
      began:now,phase:'step',since:now,actual:{step:0,warmup:0,measure:0,finalizing:0}});
  }else if(last&&last.done===undefined&&(!event.number||event.number===last.number)){
    const kind=event.type;
    if(!['warmup','measure','finalizing','saved','stepFailed'].includes(kind))return;
    last.actual[last.phase]+=Math.max(0,now-last.since);
    last.since=now;
    if(kind==='saved'||kind==='stepFailed'){last.done=kind==='saved'&&event.status==='complete';return}
    if(kind==='warmup'){last.warmupMs=event.durationMs;last.durationMs=event.measurementMs}
    if(kind==='measure')last.durationMs=event.durationMs;
    last.phase=kind as Phase;
  }
}
export function finish(clock:Clock,now:number){
  unpause(clock,now);
  const last=clock.entries.at(-1);
  if(last&&last.done===undefined){last.actual[last.phase]+=Math.max(0,now-last.since);last.done=false}
  clock.end=now;
  return clock;
}
export function breakdown(clock:Clock){
  const sum=(phase:Phase)=>clock.entries.reduce((n,r)=>n+r.actual[phase],0);
  const total=(clock.end??clock.start)-clock.start;
  const opening=sum('step'),warm=sum('warmup'),measure=sum('measure');
  return {total,opening,warm,measure,other:Math.max(0,total-opening-warm-measure)};
}

// The runner's warmup/measure events are authoritative. Don't assume a profile for an old repair.
export function remaining(clock:Clock,slots:Slot[],catalog:Catalog|undefined,history:History,now:number):Estimate{
  const req=clock.request;
  const active=clock.entries.at(-1);
  const scenes=new Map(catalog?.scenarios.map(x=>[x.id,x]));
  const durationsByPair=new Map<string,Entry>();
  const peersByTarget=new Map<string,Entry[]>();
  for(const entry of clock.entries){
    if(!entry.done)continue;
    durationsByPair.set(entry.target+'/'+entry.scenario,entry);
    const peers=peersByTarget.get(entry.target)??[];
    peers.push(entry);
    peersByTarget.set(entry.target,peers);
  }
  const recent=new Map([...peersByTarget].map(([target,peers])=>[target,{
    opening:median(peers.map(e=>e.actual.step)),saving:median(peers.map(e=>e.actual.finalizing))
  }]));
  const forecasts=new Map<string,ReturnType<typeof overhead>>();
  let ms=0,planned=0,known=true;
  for(const s of slots){
    if(s.status!=='pending'&&s.status!=='running')continue;
    const current=active?.number===s.number?active:undefined;
    const scene=scenes.get(s.scenarioId);
    const step=scene&&req.mode==='bench'?preset(scene,s.targetId,req.profile,catalog?.embedded?.comparisonDurationMs,req.timing):undefined;
    const peers=recent.get(s.targetId);
    const durations=durationsByPair.get(s.targetId+'/'+s.scenarioId);
    const warm=current?.warmupMs??step?.warmupMs??durations?.warmupMs;
    const measure=current?.durationMs??step?.durationMs??durations?.durationMs;
    const phase=current?.phase??'step';
    const elapsed=current?Math.max(0,now-current.since):0;
    const key=s.targetId+'/'+s.scenarioId+'/'+s.gpuName;
    const old=forecasts.get(key)??overhead(history,s.targetId,s.scenarioId,s.gpuName);
    forecasts.set(key,old);
    const opening=peers?.opening??old.ready+old.extra;
    const saving=peers?.saving??0;
    if(phase==='step'){
      if(!old.known&&!peers)known=false;
      ms+=Math.max(0,opening-elapsed);
    }
    if(phase==='step'||phase==='warmup'){
      if(warm==null)known=false;
      planned+=Math.max(0,(warm??0)-(phase==='warmup'?elapsed:0));
    }
    if(phase!=='finalizing'){
      if(measure==null)known=false;
      planned+=Math.max(0,(measure??0)-(phase==='measure'?elapsed:0));
    }
    ms+=Math.max(0,saving-(phase==='finalizing'?elapsed:0));
  }
  return {ms:planned+(known?ms:0),known:known&&planned+ms>0};
}
export function roundedTime(ms:number,lang:Lang){
  return timeLabel(Math.ceil(ms/1000)*1000,lang)||(lang==='tr'?'0 sn':'0 s');
}
export function finishTime(date:Date,remainingMs:number,lang:Lang){
  const end=new Date(date.getTime()+remainingMs);
  const sameDay=date.toDateString()===end.toDateString();
  return end.toLocaleString(lang==='tr'?'tr-TR':'en-GB',{...(sameDay?{}:{day:'numeric',month:'short'}),hour:'2-digit',minute:'2-digit',second:'2-digit'});
}
