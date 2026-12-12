<script lang="ts">
  import {ChevronDown, Cpu, ExternalLink, Crosshair, RotateCcw, ChartNoAxesColumn, ChartNoAxesColumnIncreasing, MoveHorizontal, MousePointerClick, Pin} from '@lucide/svelte';
  import {groupFor,windowStats,drawTrace,gapAt,longestGap,type Trace,type Lang,type Catalog} from './model';
  import FlowSummary from './FlowSummary.svelte';
  import {smoothness} from './smoothness';
  export let fpsGoal:number;
  export let threshold:number;
  export let initialRun:string;
  export let lang:Lang;
  export let runs:Trace[];
  export let skipped:number;
  export let catalog:Catalog|undefined;
  export let filtered:boolean;
  export let reset:()=>void;
  export let open:(s:string)=>void;
  const sorted=[...runs].sort((a,b)=>b.recordedUtc.localeCompare(a.recordedUtc));
  const initial=sorted.find(r=>r.id===initialRun)??sorted[0];
  let id=initial.id,from=0,to=initial.configuredDurationMs,detail=false;
  let originX=0,axis:HTMLDivElement;
  let pointer:number|null=null,pin:number|null=null,anchor:number|null=null,preview:number|null=null;
  $: point=anchor===null?(pointer??pin):null;
  $: t=lang==='tr'?(tr:string,_en:string)=>tr:(_tr:string,en:string)=>en;
  $: run=sorted.find(x=>x.id===id)??sorted[0];
  $: traces=groupFor(run,sorted);
  $: showRepeat=!!run.repetition;
  $: total=run.configuredDurationMs;
  $: names=new Map(catalog?.scenarios.map(s=>[s.id,s.translations?.[lang]?.name||s.name]));
  $: stats=traces.map(x=>windowStats(x,from,to,threshold));
  $: known=stats.filter(x=>x.long!==null).length;
  $: hits=stats.filter(x=>x.long).length;
  $: duration=to-from;
  $: checks=run.probeChecks?.filter(p=>p.startMs>=from&&p.endMs<=to);
  $: live=run.targetLiveness;
  $: flow=smoothness(run,from,to,fpsGoal,threshold);
  $: peak=longestGap(run,from,to);
  $: stamp=(ms:number)=>(ms/1000).toFixed(3).replace('.',lang==='tr'?',':'.')+t(' sn',' s');
  $: a=anchor===null?from:Math.min(anchor,preview??anchor);
  $: b=anchor===null?to:Math.max(anchor,preview??anchor);
  $: selected=a>0||b<total;
  $: seconds=new Intl.NumberFormat(lang,{maximumFractionDigits:3});
  $: time=(ms:number)=>seconds.format(ms/1000)+t(' sn',' s');
  $: scale=Math.max(50,...traces.map(longest));
  $: digits=new Intl.NumberFormat(lang,{maximumFractionDigits:1});
  $: number=(n:number|null|undefined,unit='')=>n==null?'—':digits.format(n)+unit;
  $: percent=(n:number|null)=>n==null?'—':lang==='tr'?'%'+number(n):number(n,'%');
  function longest(row:Trace){
    const f=row.frameTimeline?.frameMs??[];
    let longest=0;
    for(let i=1;i<f.length;i++)longest=Math.max(longest,f[i]-f[i-1]);
    return Math.ceil(longest/50)*50;
  }
  function resetRange(end=total){
    from=0;to=end;
    anchor=null;preview=null;pin=null;pointer=null;
  }
  function setRun(value:string){id=value;resetRange(sorted.find(x=>x.id===value)!.configuredDurationMs)}
  function focusPeak(){
    if(!peak)return;
    pointer=null;
    pin=Math.floor((peak.start+peak.end)/2);
    axis.focus({preventScroll:true});
  }
  function inspect(e:KeyboardEvent){
    const step=e.shiftKey?100:1;
    const current=pin??from;
    if(e.key==='ArrowRight'||e.key==='ArrowUp')pin=Math.min(total,current+step);
    else if(e.key==='ArrowLeft'||e.key==='ArrowDown')pin=Math.max(0,current-step);
    else if(e.key==='Home')pin=from;
    else if(e.key==='End')pin=to;
    else if(e.key==='Escape')pin=null;
    else return;
    pointer=null;
    e.preventDefault();
  }
  function at(e:PointerEvent){
    const box=(e.currentTarget as HTMLElement).getBoundingClientRect();
    return Math.round(Math.min(1,Math.max(0,(e.clientX-box.left)/box.width))*total);
  }
  function down(e:PointerEvent){
    if(e.isPrimary&&e.button===0){(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);originX=e.clientX;anchor=at(e);preview=anchor;pointer=null}
  }
  function up(e:PointerEvent){
    if(anchor===null||!e.isPrimary)return;
    const end=at(e);
    if(Math.abs(e.clientX-originX)>3&&anchor!==end){from=Math.min(anchor,end);to=Math.max(anchor,end);pin=null}
    else pin=pin===end?null:end;
    pointer=null;
    anchor=null;
  }
  function input(e:Event,left:boolean){
    const el=e.currentTarget as HTMLInputElement,v=Math.round(el.valueAsNumber*1000);
    if(left&&v>=0&&v<to)from=v;
    if(!left&&v>from&&v<=total)to=v;
    if(pin!==null&&(pin<from||pin>to))pin=null;
    el.value=String((left?from:to)/1000);
  }
  function label(x:Trace,locale:Lang,scenario:string){
    const recorded=new Date(x.recordedUtc).toLocaleString(locale==='tr'?'tr-TR':'en-GB',{dateStyle:'medium',timeStyle:'medium'});
    const repeat=x.repetition?(locale==='tr'?'Tekrar ':'Repeat ')+x.repetition.repetition:'';
    return [x.targetName||x.target,scenario,repeat,recorded].filter(Boolean).join(' · ');
  }
</script>
<div class="heading analysis-head">
  <div><h1>{t('Kare analizi','Frame analysis')}</h1>
    <p class="muted">{t('Yerel ölçümler','Local measurements')} · {runs.length} {t('koşu',runs.length===1?'run':'runs')}{skipped?' · '+skipped+t(' atlandı',' skipped'):''}</p></div>
  <div class="row">{#if filtered}<button class="plain" on:click={reset}>{t('Tüm sonuçlar','All results')}</button>{/if}
    <button on:click={()=>open('report')}><ExternalLink size={15}/>{t('Ayrıntılı rapor','Full report')}</button></div>
</div>
<div class="filters">
  <label class="field grow">{t('Ölçüm','Measurement')}
    <select value={id} on:change={e=>setRun(e.currentTarget.value)}>{#each sorted as item}<option value={item.id}>{label(item,lang,names.get(item.scenario)||item.scenario)}</option>{/each}</select>
  </label>
  {#if run.frameTimeline}
    <label class="field">{t('Hedef FPS','Target FPS')}
      <select bind:value={fpsGoal}>{#each [10,15,20,24,25,30,45,50,60,75,90,120,144,165,240] as fps}<option value={fps}>{fps}</option>{/each}</select>
    </label>
    <label class="field">{t('Uzun aralık eşiği','Long gap threshold')}
      <select bind:value={threshold}>{#each [33,50,100,150,200,500,1000] as ms}<option value={ms}>&gt; {ms} ms</option>{/each}</select>
    </label>
  {/if}
</div>
<section class="panel">
  <div class="graph">
    <div class="row justify-between">
      <div class="grow"><h2>{names.get(run.scenario)||run.scenario}</h2>
        <small>{[run.targetName||run.target,run.rendererGpu||run.gpu,run.fps?.method==='presentmon'?'PresentMon':run.fps?.method==='custom'?t('Uygulama bildirimi','Application report'):run.fps?.method].filter(Boolean).join(' · ')}</small>
      </div>
      {#if peak}
        <button class="peak" on:click={focusPeak} title={t('Bu aralığı grafikte göster','Locate this interval on the chart')}>
          <Crosshair size={16}/>{t('En uzun aralık','Longest gap')}<strong class:amber={peak.ms>threshold}>{number(peak.ms,' ms')}</strong>
          <span>{stamp(peak.start)} – {stamp(peak.end)}</span>
        </button>
      {/if}
    </div>
    {#if run.frameTimeline && total>0}
      <div class="guide row wrap justify-between">
        <p id="gap-guide"><ChartNoAxesColumnIncreasing size={18} strokeWidth={3} aria-hidden="true"/>{t('Çubuk yükseldikçe kareler arası süre uzar.','Taller bars mean more time between frames.')}</p>
        <div id="gap-legend" class="row wrap">
          <span class="key">{t('Eşik içinde','Within threshold')} ≤ {threshold} ms</span>
          <span class="key high">{t('Uzun aralık','Long gap')} &gt; {threshold} ms</span>
        </div>
      </div>
      <div class="tracks" class:single={traces.length===1}>
        {#if traces.length>1}
          <div class="tracknames">
            {#each traces as row}
              <button aria-pressed={row.id===id} on:click={()=>id=row.id}>{t('Tekrar ','Repeat ')}{row.repetition?.repetition}</button>
            {/each}
          </div>
        {/if}
        <div class="scales" aria-hidden="true">
          {#each traces as _}
            <div><span>{number(scale,' ms')}</span><span>0</span></div>
          {/each}
        </div>
        <div>
          <div role="slider" tabindex="0" bind:this={axis} aria-label={t('Ortak zaman ekseni','Shared time axis')} aria-describedby="gap-guide gap-legend trace-help" aria-valuemin={0} aria-valuemax={total} aria-valuenow={point??from} aria-valuetext={stamp(point??from)+' · '+number(gapAt(run,point??from),' ms')} on:keydown={inspect} class="trace" on:pointerdown={down} on:pointermove={e=>{if(anchor!==null&&e.isPrimary)preview=at(e);else if(pin===null)pointer=at(e)}} on:pointerleave={()=>pointer=null} on:pointerup={up} on:lostpointercapture={()=>anchor=null}>
            {#each traces as row}
              <canvas use:drawTrace={{run:row,threshold,scale}} aria-label={label(row,lang,names.get(row.scenario)||row.scenario)+' · 0 – '+scale+' ms'}></canvas>
            {/each}
            {#if selected}<div class="band" style:left={a/total*100+'%'} style:width={(b-a)/total*100+'%'}></div>{/if}
            {#if point!==null}
              <div class="cursor-line" style:left={Math.min(99.9,point/total*100)+'%'}>
                <div class="cursor-label" class:flip={point>total/2}>
                  <b>{#if pin!==null}<Pin size={12}/>{/if}{stamp(point)}</b>
                  {#each traces as row}
                    {@const gap=gapAt(row,point)}
                    <span class:amber={gap!==null&&gap>threshold}>
                      {#if traces.length>1}{t('Tekrar ','Repeat ')}{row.repetition?.repetition} · {/if}
                      {gap===null?t('Aralık yok','No interval'):gap>threshold?t('Uzun aralık','Long gap'):t('Kare aralığı','Frame gap')} {gap===null?'':number(gap,' ms')}
                    </span>
                  {/each}
                </div>
              </div>
            {/if}
          </div>
          <div class="axis">{#each [0,1,2,3,4,5] as i}<span>{time(total*i/5)}</span>{/each}</div>
        </div>
      </div>
      <div class="insight row wrap justify-between">
        <span id="trace-help"><MousePointerClick size={15}/>
          {pin!==null?t('Sabitlemeyi kaldırmak için Esc tuşuna basın.','Press Esc to unpin.'):t('Anı sabitlemek için tıklayın.','Click to pin a moment.')}
          {selected?t('Soluk çubuklar seçimin dışında kalır.','Dimmed bars are outside the selection.'):t('Aralık seçmek için sürükleyin.','Drag to select a range.')}
        </span>
        {#if known>1}<span aria-live="polite">{t('Eşiği aşan tekrarlar','Repeats above threshold')} <b>{hits} / {known}</b></span>{/if}
      </div>
      <div class="range" class:selected role="group" aria-label={t('Zaman aralığı','Time range')}>
        <div class="range-info" aria-live="polite">
          <MoveHorizontal size={17}/>
          <strong>{selected?t('Seçili aralık','Selected range'):t('Tüm süre','Full range')}</strong>
          <span>{selected?time(b-a)+' / ':''}{time(total)}</span>
        </div>
        <label>{t('Başlangıç (sn)','Start (s)')}<input type="number" step=".001" min="0" max={(to-1)/1000} value={a/1000} on:change={e=>input(e,true)}/></label>
        <label>{t('Bitiş (sn)','End (s)')}<input type="number" step=".001" min={(from+1)/1000} max={total/1000} value={b/1000} on:change={e=>input(e,false)}/></label>
        <button class="reset-range" disabled={duration===total&&pin===null} on:click={()=>resetRange()}
          title={t('Tüm süreyi göster ve sabitlenen anı kaldır','Show the entire run and clear the pinned time')}>
          <RotateCcw size={16}/>{t('Aralığı sıfırla','Reset range')}
        </button>
      </div>
      {#if !run.frameTimeline.complete}<small>{t('Kısmi gözlem. Yalnız gözlenen kareler kullanıldı.','Partial coverage. Only observed frames are included.')}</small>{/if}
    {:else}
      <div class="empty"><ChartNoAxesColumn size={24}/>{t('Kare zamanları kaydedilmedi.','Frame timestamps unavailable.')}
        <strong>{number(run.fps?.fps,' FPS')} · P95 {number(run.fps?.frameTimes?.p95Ms,' ms')}</strong></div>
    {/if}
  </div>
  {#if run.frameTimeline}
    <table class:summary={!showRepeat} aria-label={t('Aralıktaki kare ölçümleri','Frame statistics in range')}><thead><tr>
      {#if showRepeat}<th>{t('Tekrar','Repeat')}</th>{/if}
      <th>{t('Kare sayısı','Frames')}</th><th>FPS</th><th>{t('P95 aralığı','P95 gap')}</th><th>{t('Kesişen uzun aralık','Overlapping long gaps')}</th><th>{t('Süre payı','Time share')}</th>
    </tr></thead>
      <tbody>{#each stats as s,i}<tr class:picked={showRepeat&&traces[i].id===id}>
        {#if showRepeat}<td>{traces[i].repetition?.repetition}</td>{/if}
        <td>{number(s.count)}</td><td><strong>{number(s.fps)}</strong></td><td>{number(s.p95,' ms')}</td><td class:amber={!!s.long}>{number(s.long)}</td><td>{percent(s.share)}</td>
      </tr>{/each}</tbody>
    </table>
  {/if}
  {#if flow}
    <FlowSummary {flow} {lang} target={fpsGoal} {threshold}/>
  {:else if run.frameTimeline}
    <small class="p-4">{t('Bu kesitte gözlem yok.','No coverage in this range.')}</small>
  {/if}
  <div class="response">
    <b>{t('Yanıt kontrolü','Response checks')}</b>
    {#if live}
      <span>{live.source==='win32_window_message_pump'?t('Pencere','Window'):t('Tarayıcı','Browser')}</span>
      {#if checks?.length}
        <span class:amber={checks.some(p=>p.outcome==='timeout')}>{t('Kesitteki zaman aşımı','Timeouts in range')} {checks.filter(p=>p.outcome==='timeout').length} / {checks.length}</span>
      {:else if duration===total}
        <span>{t('Yanıtsız örnek','Unanswered probes')} {live.unresponsiveSamples} / {live.samples}</span>
      {:else}
        <span>{t('Kesitte tam kontrol yok.','No complete checks in range.')}</span>
      {/if}
      {#if duration===total&&live.status==='unresponsive'}<span class="amber">{t('Ölçümde tekrarlanan yanıt kesintileri var.','Repeated timeouts during this run.')}</span>{/if}
    {:else}
      <span>{t('Bağımsız yanıt kaydı yok. Kare aralığı tek başına donmayı doğrulamaz.','No independent response data. Frame gaps alone cannot confirm a freeze.')}</span>
    {/if}
  </div>
  <button class="resource" aria-expanded={detail} on:click={()=>detail=!detail}><Cpu size={16}/>{t('Kaynak kullanımı','Resource use')}<ChevronDown size={15}/></button>
  {#if detail}<table class:summary={!showRepeat} aria-label={t('Kaynak kullanımı','Resource use')}><thead><tr>{#if showRepeat}<th>{t('Tekrar','Repeat')}</th>{/if}<th>CPU</th><th>GPU 3D</th><th>RAM</th></tr></thead><tbody>
    {#each stats as s,i}<tr>{#if showRepeat}<td>{traces[i].repetition?.repetition}</td>{/if}<td>{percent(s.cpu)}</td><td>{percent(s.gpu)}</td><td>{number(s.ram,' MiB')}</td></tr>{/each}
  </tbody></table>{/if}
</section>
{#if run.frameTimeline}<small class="note">{t('P95 için en az 20 tam aralık gerekir. Tablo kesit sınırlarını aşan uzun aralıkları da sayar. Süre payı yalnızca kesişen süreyi içerir.','P95 requires at least 20 complete frame intervals. The table also counts long gaps crossing a boundary. Time share uses only the overlap.')}</small>{/if}
<style>
  .graph{--selection:#91ceff}
  .guide{margin:16px 0 10px;font-size:13px;color:#d5deea;gap:6px 20px}
  .guide p,#trace-help,.range-info,.range label{display:flex;align-items:center;gap:8px}
  .guide p :global(svg),#trace-help :global(svg){color:var(--sub)}
  #gap-legend{gap:6px 16px}
  .scales{font-size:11.5px;line-height:1;color:var(--sub);text-align:right;white-space:nowrap}
  .scales div{display:flex;flex-direction:column;justify-content:space-between;height:var(--h)}
  .response{display:flex;flex-wrap:wrap;gap:4px 16px;padding:12px 21px;color:var(--sub);font-size:12.5px;border-top:1px solid var(--line)}
  .tracknames button{display:flex;padding:0 7px;height:var(--h);font-size:13px;color:var(--sub);background:none;border:1px solid transparent}
  .tracknames button[aria-pressed=true]{color:var(--lime);background:#b6ed840e}
  .tracknames button:enabled:hover{border-color:#48604b}
  .trace:focus-visible{outline:2px solid var(--lime);outline-offset:3px;border-radius:4px}
  .cursor-label b{display:flex;align-items:center;gap:5px}
  .peak{color:var(--sub);font-weight:500;background:#141e29;font-size:13px;padding:8px 12px;gap:7px}
  .peak :global(svg){color:var(--lime)}
  .peak span{font-size:12px;border-left:1px solid #425164;padding-left:10px;margin-left:3px}
  .insight{font-size:12.5px;gap:4px 14px}
  .range{display:flex;align-items:center;gap:16px;margin-top:12px;padding:10px 12px;background:#111a24;border:1px solid #2e3c4c;border-radius:11px;font-size:13px;color:var(--sub)}
  .range.selected{background:#142335;border-color:#41688a}
  .range-info{margin-right:auto;flex-wrap:wrap;gap:3px 8px}
  .selected .range-info,.selected strong{color:var(--selection)}
  .range label{white-space:nowrap}
  .range input{width:94px;padding:6px 8px;font-size:13px}
  .reset-range{height:35px;padding:0 14px}
  .reset-range:enabled{background:var(--lime);color:#182414;border-color:transparent;font-weight:650}
  .reset-range:hover:enabled{background:#c9f69e}
  .reset-range:disabled{opacity:1;color:#98a8b9}
  .summary th,.summary td{text-align:left;padding:13px 0 0 22px;background:#141e29}
  .summary td{font-size:17px;font-weight:600;padding-block:3px 14px;border:0}
  .summary th:last-child,.summary td:last-child{padding-right:18px}
  @media(max-width:930px){
    .peak span{display:none}
    .range{gap:10px;padding:9px}
    .range-info{display:grid;grid-template-columns:auto 1fr}
    .range-info span{grid-column:2;font-size:12px}
    .range input{width:85px}
    .range label{gap:5px}
    .reset-range{padding-inline:10px}
    .summary th,.summary td{padding-left:16px}
  }
  @media(max-width:800px){
    .range label{flex-direction:column;align-items:flex-start;gap:3px;font-size:12px}
    .range-info span{grid-column:1/-1}
  }
  @media(max-width:660px){.range{flex-wrap:wrap}.range-info{width:100%}}
  @media(max-height:900px){.guide{margin:11px 0 8px}.range{margin-top:8px;padding-block:8px}}
  @media(max-height:600px) and (min-width:661px){
    .graph{display:flex;flex-direction:column;padding-block:9px}
    .guide{margin:6px 0;row-gap:2px}
    .insight{order:1;margin-top:6px}
    .range{margin-top:6px;padding-block:5px}
    .range label{flex-direction:row;align-items:center;gap:4px}
  }
</style>
