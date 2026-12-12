<script lang="ts">
  import {tick,onMount} from 'svelte';
  import {Square,CircleCheck,CircleAlert,Play,Clock3,Pause,LockKeyhole} from '@lucide/svelte';
  import type {RunControls} from './model';
  import {scenarioLabel,slotLabel,type Lang,type Slot,type Catalog} from './model';
  export let stages:Slot[];
  export let catalog:Catalog|undefined;
  export let lang:Lang;
  export let title:string;
  export let active:Slot|undefined;
  export let closing:boolean;
  export let cancel:(discard:boolean)=>void;
  export let pause:()=>void;
  export let controls:RunControls;
  export let changingPause:boolean;
  let confirmStop:HTMLDialogElement;
  function stop(discard:boolean){confirmStop.close();cancel(discard)}
  export let repairing:boolean;
  export let phaseMs:number;
  import {remaining,finishTime,roundedTime,type Clock,type History} from './forecast';
  export let clock:Clock|undefined;
  export let historyData:History;
  let now=performance.now();
  onMount(()=>{
    const timer=setInterval(()=>now=performance.now(),1000);
    return ()=>clearInterval(timer);
  });
  $: forecast=clock?remaining(clock,stages,catalog,historyData,now):null;
  $: eta=forecast?.known?finishTime(new Date(),forecast.ms,lang):'';
  let queue:HTMLDivElement;
  $: t=lang==='tr'?(a:string,_b:string)=>a:(_a:string,b:string)=>b;
  $: finished=stages.filter(s=>s.status!=='pending'&&s.status!=='running').length;
  $: issues=stages.filter(s=>!['pending','running','complete'].includes(s.status)).length;
  $: current=stages.findIndex(s=>s.number===active?.number);
  $: canPause=controls.manual||stages.some(s=>s.status==='pending');
  $: stateTitle=closing?title:controls.paused?(controls.locked?t('Oturum kilitli','Session locked'):t('Duraklatıldı','Paused')):title;
  $: pauseLabel=controls.manual?(controls.paused?t('Devam et','Resume'):t('Duraklatmaktan vazgeç','Undo pause')):t('Duraklat','Pause');
  async function reveal(index:number){
    await tick();
    const row=queue?.children[index] as HTMLElement|undefined;
    if(!row)return;
    const offset=row.offsetTop-queue.scrollTop;
    if(offset<0||offset+row.offsetHeight>queue.clientHeight){
      queue.scrollTop=row.offsetTop-queue.clientHeight/2+row.offsetHeight/2;
    }
  }
  $: if(current>=0&&queue)void reveal(current);
</script>

<div class="narrow running">
  <div class="heading">
    <div>
      <h1>{repairing?t('Seçili koşular','Selected runs'):t('Test ilerlemesi','Test progress')}</h1>
    </div>
    <div class="row actions">
      <button on:click={pause} disabled={closing||changingPause||!canPause||controls.locked} class:primary={controls.paused} title={controls.hotkey?'Ctrl+Alt+P':pauseLabel}>
        {#if controls.manual}<Play size={15}/>{:else}<Pause size={15}/>{/if}{pauseLabel}
      </button>
      <button on:click={()=>confirmStop.showModal()} disabled={closing}><Square size={14}/>{t('Durdur','Stop')}</button>
    </div>
  </div>
  <div class="hint muted" role="status">
    {#if closing}
      {t('Ölçüm kapatılıyor. Lütfen bekleyin.','Closing the measurement. Please wait.')}
    {:else if controls.locked}
      {controls.manual?t('Kilit açılsa da Devam et seçilene kadar beklenir.','After unlocking, choose Resume to continue.'):t('Kilit açıldığında test otomatik devam eder.','The test resumes automatically after unlock.')}
    {:else if controls.paused}
      {t('Ara verebilirsiniz. Devam ettiğinizde sıradaki koşu başlar.','Take a break. Resume starts the next run.')}
    {:else if controls.manual}
      {t('Aktif koşu tamamlanınca sıradaki koşudan önce duraklatılacak.','The queue will pause after the current run finishes.')}
    {:else}
      {t('Ölçümde hedef pencere ön planda kalmalı.','Keep the target in front during measurement.')}
      {#if controls.hotkey&&canPause}<kbd>Ctrl+Alt+P</kbd> {t('koşu bitince duraklatır.','pauses after this run.')}{/if}
    {/if}
    {#if controls.powerWarning}<span class="amber">{t('Otomatik uyku engellenemedi.','Could not prevent automatic sleep.')}</span>{/if}
    {#if controls.lockWarning}<span class="amber">{t('Oturum kilidi doğrulanamadı.','Could not check the session lock.')}</span>{/if}
  </div>
  <section class="panel now" class:waiting={controls.paused}>
    <div class="row justify-between">
      <div class="row accent" role="status">
        {#if controls.locked}<LockKeyhole size={16}/>{:else if controls.paused}<Pause size={16}/>{:else}<Play size={15} fill="currentColor"/>{/if}
        {stateTitle}
        {#if phaseMs>0&&!closing}<span class="muted">· {(phaseMs/1000).toLocaleString(lang)} s</span>{/if}
      </div>
      <div class="meter">{finished} <span>/ {stages.length||'—'} {t('koşu',stages.length===1?'run':'runs')}</span></div>
    </div>
    <h2>{active?scenarioLabel(active,catalog,lang):t('Senaryolar denetleniyor','Validating scenarios')}</h2>
    <p class="muted">{active?slotLabel(active,lang):t('Test planı hazırlanıyor.','Preparing test plan.')}
      {#if controls.retry}<span class="amber">{t('Kilit nedeniyle bu koşu baştan başlayacak.','This run will restart after the lock.')}</span>{/if}
    </p>
    <progress aria-label={t('İşlenen koşular','Processed runs')} value={finished} max={stages.length||1}></progress>
  </section>
  {#if clock}
    <div class="elapsed">
      <span>{t('Geçen','Elapsed')} <b>{roundedTime(Math.max(0,(clock.pausedAt??now)-clock.start),lang)}</b></span>
      {#if !closing&&!controls.paused&&forecast&&finished<stages.length}
        {#if forecast.ms>0}
          <span>{forecast.known?t('Tahmini kalan','Est. remaining'):t('Kalan en az','Minimum remaining')} <b>{roundedTime(forecast.ms,lang)}</b></span>
        {/if}
        {#if controls.manual}<span class="amber">{t('Ara planlandı','Pause requested')}</span>
        {:else if eta}<span>{t('Tahmini bitiş','Est. finish')} <b class="accent">{eta}</b></span>
        {:else}<span>{t('Bitiş tahmini için veri bekleniyor','Waiting for timing data')}</span>{/if}
      {/if}
    </div>
  {/if}
  {#if stages.length}
    <section class="panel sequence">
      <div class="row justify-between caption">
        <h2>{t('Çalıştırma sırası','Run queue')}</h2>
        <div class="row muted text-sm">
          {#if issues}<span class="amber">{issues} {t('eksik','unfinished')}</span>{/if}
          {#if repairing}<span>{t('Diğer ölçümler korunur','Other measurements are preserved')}</span>{/if}
        </div>
      </div>
      <div class="queue" bind:this={queue}>
        {#each stages as s (s.number)}
          {@const live=s.status==='running'}
          <div class="run-row row" class:live aria-current={live?'step':undefined}>
            <span class="run-id">{s.number}</span>
            <span class="grow"><strong>{scenarioLabel(s,catalog,lang)}</strong><small>{slotLabel(s,lang)}</small></span>
            {#if s.status==='complete'}
              <span class="row accent">{Number.isFinite(s.fps)?s.fps!.toLocaleString(lang,{maximumFractionDigits:1})+' FPS':t('Tamamlandı','Complete')}<CircleCheck size={16}/></span>
            {:else if live}<span class="tag accent">{title}</span>
            {:else if s.status==='pending'}<span class="muted row">{t('Bekliyor','Waiting')}<Clock3 size={15}/></span>
            {:else}<span class="row amber">{s.status==='partial'?t('Kısmi','Partial'):t('Başarısız','Failed')}<CircleAlert size={16}/></span>{/if}
          </div>
        {/each}
      </div>
    </section>
  {/if}
</div>
<dialog bind:this={confirmStop} aria-labelledby="stop-heading" aria-describedby="stop-info">
  <h2 id="stop-heading">{t('Testi durdurmak istiyor musunuz?','Stop this benchmark?')}</h2>
  <p class="muted" id="stop-info">{t('Devam eden ölçüm durur. Önceki testlerin sonuçları korunur.','The active measurement stops. Results from previous tests are preserved.')}</p>
  <button class="choice" on:click={()=>stop(false)}>
    <strong>{t('Durdur ve sakla','Stop and keep results')}</strong>
    <span>{t('Tamamlanan koşular saklanır. Geçmiş’ten devam edebilirsiniz.','Keep completed runs and resume later from History.')}</span>
  </button>
  <button class="choice discard" on:click={()=>stop(true)}>
    <strong>{t('İptal et ve sonuçları sil','Cancel and discard results')}</strong>
    <span>{t('Bu çalıştırmada üretilen tüm ölçümler silinir.','Delete all measurements from this run.')}</span>
  </button>
  <button class="back" on:click={()=>confirmStop.close()}>{t('Vazgeç','Go back')}</button>
</dialog>
<style>
  dialog{margin:auto;width:min(460px,94vw);padding:24px;border:1px solid var(--line);border-radius:18px;color:var(--fg);background:var(--surface)}
  dialog::backdrop{background:#060a10b8}
  dialog h2{font-size:19px}
  dialog p{margin:8px 0 16px}
  .choice{width:100%;display:grid;justify-content:start;gap:3px;text-align:left;white-space:normal;padding:12px 16px;margin:9px 0;height:auto}
  .choice span{font-size:13px;color:var(--sub);font-weight:400}
  .discard strong{color:var(--red)}
  .back{margin:9px 0 0 auto;display:block}
  .hint{font-size:13px;margin:0 0 12px}
  .hint span{margin-left:5px}
  kbd{color:var(--fg);padding:1px 5px;border-radius:5px;background:var(--field);border:1px solid var(--line);font-size:12px}
  .actions{flex-wrap:wrap}
  .now.waiting{border-color:#8b653e;background:linear-gradient(112deg,#352c25,var(--surface) 65%)}
  .waiting .accent{color:var(--amber)}
  .running{display:flex;flex-direction:column;height:100%;min-height:340px}
  .heading{margin-bottom:8px}
  .now{flex:none;padding:17px 22px 21px;background:linear-gradient(112deg,#20322d 0%,var(--surface) 65%);border-color:#3c5245}
  .now .accent{font-weight:600}
  .now h2{font-size:20px;margin:10px 0 4px}
  progress{margin-top:18px;height:7px}
  .meter{font-size:18px;font-weight:600}
  .meter span{font-size:14px;color:var(--sub);font-weight:500}
  .elapsed{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 12px;padding:11px 4px 0;color:var(--sub);font-size:13px}
  .elapsed b{margin-left:5px}
  .sequence{display:flex;flex-direction:column;min-height:110px;margin-top:16px}
  .caption{padding:14px 20px;border-bottom:1px solid var(--line)}
  .queue{position:relative;overflow:auto}
  .run-row{padding:10px 20px;gap:16px;font-size:13px}
  .run-row strong{font-size:14px;font-weight:550}
  .run-row small{margin-top:2px}
  .run-row.live{box-shadow:inset 3px 0 var(--lime);background:#23332e}
  .run-row.live .run-id{color:var(--lime)}
  @media(max-height:640px){
    .now{padding:9px 15px 13px}
    .now h2{font-size:17px;margin-top:4px}
    .sequence,progress{margin-top:9px}
    .heading{margin-bottom:10px}
    .caption{padding:9px 15px}
  }
</style>
