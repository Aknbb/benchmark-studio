<script lang="ts">
  import {tick} from 'svelte';
  import { ArrowLeft, RotateCw, CheckCircle2, ShieldCheck, CircleX, CircleDashed, FolderOpen, ChartNoAxesColumn, ListChecks, Play } from '@lucide/svelte';
  import { canResume, dateLabel, scenarioLabel, slotLabel, repairable, isLocked, type Catalog, type Lang, type Session, type Request, type Slot } from './model';
  import Outcome from './Outcome.svelte';
  import Delivery from './Delivery.svelte';
  import type {Clock} from './forecast';
  import type {Trace} from './model';
  export let clock:Clock|undefined;
  export let snapshot:Promise<{runs:Trace[],skipped:number}>|undefined;
  export let fpsGoal:number;
  export let gapLimit:number;
  export let catalog:Catalog|undefined;
  export let fromHistory:boolean;
  export let selected:number[];
  export let lang:Lang;
  export let session:Session;
  export let sending:boolean;
  export let start:(r:Request)=>void;
  export let open:(v:string,suiteId?:string)=>void;
  export let configurePanel:()=>void;
  export let connectionRevision:number;
  export let panelAddress:string;
  export let inspect:(suite:string,run?:string)=>void;
  export let back:()=>void;
  $: t=lang==='tr'?(tr:string,_en:string)=>tr:(_tr:string,en:string)=>en;
  $: errors=session.slots.filter(x=>x.status!=='complete');
  $: locked=isLocked(session);
  $: choices=repairable(session);
  $: resumable=canResume(session);
  let selecting=selected.length>0;
  let chooseButton:HTMLButtonElement;
  let selectAll:HTMLInputElement;
  async function toggleSelection(){
    selecting=!selecting;
    selected=[];
    await tick();
    (selecting?selectAll:chooseButton)?.focus();
  }
  $: next=errors[0];
  $: apps=[...new Set(session.slots.map(s=>s.targetName||s.targetId))];
  $: scenes=new Set(session.slots.map(s=>s.scenarioId)).size;
  $: partial=errors.filter(x=>x.status==='partial').length;
  $: complete=session.slots.length-errors.length;
  function help(s:Slot,loc:Lang){
    const causes:Record<string,[string,string]>={
      target_exited_early:['Uygulama ölçüm bitmeden kapandı.','The target closed before the run ended.'],
      target_window_not_foreground:['Uygulama ön plandan ayrıldı. Ölçüm sırasında pencere değiştirmeyin.','The app lost focus. Keep it in front during measurement.'],
      one_or_more_measurements_unavailable:['Bazı ölçümler kaydedilemedi.','Some readings could not be saved.'],
      requested_gpu_adapter_mismatch:['Uygulama farklı bir grafik kartı kullandı.','The target used a different GPU.'],
      custom_frame_report_missing:['Uygulama kare raporunu göndermedi.','The application did not send a frame report.'],
      cancel_requested:['Koşu iptal edildi.','Run cancelled.'],
    };
    if(s.reason)return causes[s.reason]?.[loc==='tr'?0:1]||s.reason;
    return loc==='tr'?'Geçerli ölçüm alınamadı.':'No valid measurement.';
  }
</script>
<div class="result-tools row justify-between">
  <button class="plain" disabled={sending} on:click={back}><ArrowLeft size={16}/>{fromHistory?t('Geçmişe dön','Back to history'):t('Testlere dön','Back to tests')}</button>
  <div class="row">
    <button disabled={sending} on:click={()=>open('results',session.archived?session.suiteId:undefined)}><FolderOpen size={16}/>{t('Sonuç klasörü','Results folder')}</button>
    {#if (complete||partial)&&session.suiteId}<button disabled={sending} on:click={()=>inspect(session.suiteId)}><ChartNoAxesColumn size={16}/>{t('Kare analizi','Frame analysis')}</button>{/if}
  </div>
</div>
<div class="heading">
  <div>
    <h1>{errors.length?(lang==='tr'?errors.length+' koşu eksik kaldı':errors.length+(errors.length===1?' unfinished run':' unfinished runs')):t('Test tamamlandı','Benchmark complete')}</h1>
    <p class="muted">{dateLabel(session.startedUtc,lang)} · {scenes} {t('senaryo',scenes===1?'scenario':'scenarios')} · {apps.length} {t('uygulama',apps.length===1?'app':'apps')}</p>
  </div>
  <div class="score"><span>{complete} / {session.slots.length} {t('tamamlandı','complete')}</span><progress aria-label={t('Tamamlanan koşular','Completed runs')} value={complete} max={session.slots.length||1}></progress></div>
</div>
{#if session.archived && session.suiteId && !session.hasDeletedMeasurement}
  {#key session.suiteId+':'+connectionRevision}
    <Delivery bind:session bind:sending {lang} {configurePanel} {panelAddress} {open} {snapshot}/>
  {/key}
{/if}
<div inert={sending}>
{#if session.resumeBlockReason==='scenario_policy'}
  <p class="policy-note amber">{t('Bu kayıt zorunlu senaryoların tümünü içermiyor. Testler sekmesinden yeni bir test başlatın.','This session does not include all required scenarios. Start a new benchmark from Tests.')}</p>
{/if}
{#if resumable && !selecting}
  <section class="panel resume-panel">
    <div class="resume-copy">
      {#if next.status==='partial'}
        <h2>{t('Kayıtlı test planı','Saved benchmark plan')}</h2>
        <small>{t('Geçerli kısmi ölçümler korunur.','Usable partial measurements are kept.')}</small>
      {:else}
        <h2>{t('Sıradaki koşu','Next run')} · {scenarioLabel(next,catalog,lang)}</h2>
        <small>{slotLabel(next,lang)}</small>
      {/if}
      <p>{t('Tamamlanan koşular korunur. Yarım kalan koşu aynı ayarlarla baştan ölçülür.','Completed runs are kept. An interrupted run restarts with the saved settings.')}</p>
      {#if next.status==='failed'}<p class="amber">{help(next,lang)}</p>{/if}
    </div>
    <div class="resume-actions">
      <button class="primary" on:click={()=>start({mode:'resume',suite:session.suiteId})}><Play size={16} fill="currentColor"/>{t('Kaldığın yerden devam et','Resume benchmark')}</button>
      {#if choices.length}<button class="plain" bind:this={chooseButton} on:click={toggleSelection}><ListChecks size={16}/>{t('Koşuları seç','Choose runs')}</button>{/if}
    </div>
  </section>
{/if}
{#if errors.length && (!resumable || selecting)}
  <div class="panel">
    <div class="section-head result-top">
      {#if choices.length}
        <label class="choice"><input bind:this={selectAll} type="checkbox" checked={selected.length===choices.length} indeterminate={!!selected.length&&selected.length<choices.length} on:change={()=>selected=selected.length===choices.length?[]:[...choices]}/>{t('Tümünü seç','Select all')}</label>
        <span class="muted" aria-live="polite">{selected.length} / {choices.length} {t('seçildi','selected')}</span>
        {#if resumable}
          <button class="plain" on:click={toggleSelection}><ArrowLeft size={16}/>{t('Seçimden vazgeç','Cancel selection')}</button>
        {/if}
      {:else}<div class="row"><ListChecks size={18}/>{t('Eksik koşular','Unfinished runs')}</div>{/if}
    </div>
    {#each errors as s (s.number)}
      {@const eligible=choices.includes(s.number)}
      <label class="problem choice" class:locked={!eligible} class:picked={selected.includes(s.number)}>
        {#if choices.length}<input type="checkbox" disabled={!eligible} value={s.number} bind:group={selected}/>{/if}
        <span class="grow">
          <strong>{scenarioLabel(s,catalog,lang)}</strong>
          <small>{slotLabel(s,lang)}</small>
          {#if s.completedOnRetry}<span class="reason">{t('Bağlı oturumda tamamlandı.','Completed in a linked session.')}</span>
          {:else if s.status==='deleted'}<span class="reason">{t('Ölçüm bu bilgisayardan silindi.','This measurement was deleted locally.')}</span>
          {:else if s.status!=='pending' && s.status!=='cancelled'}<span class="reason">{help(s,lang)}</span>{/if}
        </span>
        {#if s.status==='partial'}<span class="tag amber"><CircleDashed size={14}/>{t('Kısmi','Partial')}</span>
        {:else if s.status==='pending'}<span class="tag muted">{t('Başlamadı','Not started')}</span>
        {:else if s.status==='cancelled'}<span class="tag amber">{t('Durduruldu','Stopped')}</span>
        {:else if s.status==='deleted'}<span class="tag muted">{t('Silindi','Deleted')}</span>
        {:else}<span class="tag bad"><CircleX size={14}/>{t('Başarısız','Failed')}</span>{/if}
      </label>
    {/each}
  </div>
  <div class="foot repair-bar">
    <div class="row muted text-sm"><ShieldCheck size={17}/>{session.sent?t('Gönderilmiş sonuç korunur.','Submitted results are protected.'):locked||!choices.length?t('Bu kayıt yalnızca okunabilir.','This session is read-only.'):session.archived?t('ZIP korunur. Seçilenler yeni bir oturumda kaydedilir.','The ZIP is preserved. Selected runs are saved in a new session.'):t('Yalnızca seçilen koşular bu testte güncellenir.','Only the selected runs will be updated.')}</div>
    {#if choices.length}<button class="primary" disabled={!selected.length} on:click={()=>start({mode:'repair',suite:session.suiteId,slots:selected})}><RotateCw size={16}/>{selected.length?(lang==='tr'?selected.length+' koşuyu çalıştır':'Run selected ('+selected.length+')'):t('Seçilenleri çalıştır','Run selected')}</button>{/if}
  </div>
{/if}
<Outcome {clock} {snapshot} {lang} {session} {catalog} {fpsGoal} {gapLimit} {inspect}/>
{#if !errors.length}
  {#if !session.archived}
    <div class="panel success-box"><CheckCircle2 class="accent" size={34}/><div>
      <h2>{t('Ölçümler kaydedildi','Measurements saved')}</h2>
      {#if !locked}<button on:click={()=>start({mode:'resume',suite:session.suiteId})}>{t('ZIP oluşturmayı tekrar dene','Retry saving ZIP')}</button>{/if}
    </div></div>
  {/if}
  <section class="panel completed">
    <div class="section-head">
      <h2>{t('Tamamlanan koşular','Completed runs')}</h2>
      <span class="muted">{complete} {t('koşu',complete===1?'run':'runs')}</span>
    </div>
    {#each session.slots as slot (slot.number)}
      <div class="row completed-row">
        <span class="run-id">{slot.number}</span>
        <div class="grow"><strong>{scenarioLabel(slot,catalog,lang)}</strong><small>{slotLabel(slot,lang)}</small></div>
        {#if Number.isFinite(slot.fps)}<strong>{slot.fps?.toLocaleString(lang,{maximumFractionDigits:1})} FPS</strong>{/if}
        <CheckCircle2 class="accent" size={16}/>
      </div>
    {/each}
  </section>
{/if}
</div>
<style>
  .policy-note{margin-bottom:16px;font-size:14px}
  .resume-panel{display:flex;align-items:center;flex-wrap:wrap;gap:14px 22px;padding:18px 20px;background:#1c2d27;border-color:#3e5943;margin-bottom:16px}
  .resume-copy{flex:1 1 280px;min-width:0;overflow-wrap:anywhere}
  .resume-copy small{display:block;margin-top:3px}
  .resume-copy p{font-size:13px;color:var(--sub);margin-top:8px}
  .resume-copy p.amber{color:var(--amber)}
  .resume-actions{display:grid;gap:4px}
  .completed-row{padding:11px 20px;gap:15px}
  .completed-row+.completed-row{border-top:1px solid var(--line)}
  .completed-row small{margin-top:2px}
  .completed-row strong{font-size:14px;font-weight:550}
  .success-box{display:flex;flex-direction:row;text-align:left;justify-content:flex-start;min-height:0;padding:19px 20px;margin-bottom:16px;background:#1c2d27;border-color:#374f40;gap:14px}
  .success-box h2{margin-bottom:4px}
  .success-box button{margin-top:6px}
  .success-box div{min-width:0}
  .result-tools{margin-bottom:22px}
  .result-tools .plain{margin-left:-10px}
  .problem.picked{box-shadow:inset 3px 0 var(--lime);background:#21332c}
  .problem.locked{cursor:default}
  .problem:not(.locked):hover{background:#273644}
  .problem.picked:hover{background:#293d33}
  .problem:has(input:focus-visible){outline:2px solid var(--lime);outline-offset:-2px}
  .result-top{background:#1c2835}
  .repair-bar{position:sticky;bottom:-30px;gap:12px;margin:0;padding:16px 0 22px;background:var(--bg)}
  .problem{scroll-margin-bottom:92px}
  .repair-bar .row{flex:1;min-width:170px}
  .score{color:var(--sub);font-weight:500}
  @media(max-height:650px){
    .resume-panel{padding:13px 16px}
    .result-tools{margin-bottom:12px}
    .problem{padding:13px 16px}
    .repair-bar{padding-block:11px}
    .heading{margin-bottom:12px}
  }
</style>
