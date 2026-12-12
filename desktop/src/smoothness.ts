import type {Trace,Lang} from './model';

export const defaultTarget=30;
export const defaultGap=100;

function low(gaps:number[],min:number){
  if(gaps.length<min)return null;
  const n=Math.ceil(gaps.length/min);
  let ms=0;
  for(let i=0;i<n;i++)ms+=gaps[gaps.length-1-i];
  return ms>0?1000*n/ms:null;
}

// Only use the intersection with the collector's observed interval. Never synthesize a
// frame at either boundary. Zero events in a known interval is a valid observation.
export function smoothness(run:Trace,from:number,to:number,target:number,threshold:number){
  const trace=run.frameTimeline;
  if(!trace||target<=0||threshold<=0)return null;
  const start=Math.max(from,trace.startMs),end=Math.min(to,trace.endMs);
  if(!(end>start))return null;
  const seconds=Math.floor((end-start)/1000);
  const counts=new Uint32Array(seconds);
  const gaps:number[]=[];
  let previous=start,frames=0,maxSilence=0,stutters=0;
  for(const at of trace.frameMs){
    if(at<start)continue;
    if(at>end)break;
    const elapsed=at-previous;
    maxSilence=Math.max(maxSilence,elapsed);
    if(frames){
      gaps.push(elapsed);
      if(elapsed>threshold)stutters++;
    }
    const bin=Math.floor((at-start)/1000);
    if(bin<seconds)counts[bin]++;
    frames++;
    previous=at;
  }
  maxSilence=Math.max(maxSilence,end-previous);
  gaps.sort((a,b)=>a-b);
  let below=0,pending=0,recovery:number|null=null;
  for(const fps of counts){
    if(fps<target){below++;pending++}
    else if(pending){
      recovery=Math.max(recovery??0,pending);
      pending=0;
    }
  }
  return {frames,seconds,below:seconds?below:null,smooth:seconds?100*(seconds-below)/seconds:null,
    recovery,pending,low1:low(gaps,100),low01:low(gaps,1000),maxSilence,
    stutters:gaps.length?stutters:null,gaps:gaps.length,observed:end-start,partial:!trace.complete};
}
export type Flow=NonNullable<ReturnType<typeof smoothness>>;
export function fmt(v:number|null,lang:Lang,unit=''){
  if(v===null)return '—';
  const value=v.toLocaleString(lang,{maximumFractionDigits:1});
  return unit==='%'&&lang==='tr'?'%'+value:value+unit;
}
export function description(flow:Flow,target:number,threshold:number,lang:Lang){
  const {seconds,below,pending,recovery,stutters}=flow;
  const tr=lang==='tr';
  const text=[];
  if(seconds){
    if(below===0)text.push(tr?'Her tam saniyede '+target+' FPS hedefine ulaşıldı.':
      'Every full second met the '+target+' FPS target.');
    else text.push(tr?seconds+' tam saniyenin '+below+' tanesinde '+target+' FPS hedefinin altında kalındı.':
      below+' of '+seconds+' full '+(seconds===1?'second':'seconds')+' fell below '+target+' FPS.');
    if(recovery!==null)text.push(tr?'Hedefe en uzun dönüş '+recovery+' sn sürdü.':'Longest return to target took '+recovery+' s.');
    if(pending)text.push(tr?'Son '+pending+' sn için hedefe dönüş gözlenmedi.':'No return to target observed in the last '+pending+' s.');
  }else text.push(tr?target+' FPS hedefini değerlendirmek için en az 1 saniyelik kayıt seçin.':
    'Select at least 1 second of recorded data to check the '+target+' FPS target.');
  if(stutters===null)text.push(tr?'Tam kare çifti yok.':'No complete frame pair.');
  else if(!stutters)text.push(tr?'Tam kare aralıklarının hiçbiri '+threshold+' ms eşiğini aşmadı.':
    'No complete frame gaps exceeded '+threshold+' ms.');
  else text.push(tr?stutters+' tam kare aralığı '+threshold+' ms eşiğini aştı.':
    stutters+' complete frame '+(stutters===1?'gap':'gaps')+' exceeded '+threshold+' ms.');
  return text.join(' ');
}
