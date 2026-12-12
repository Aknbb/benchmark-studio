<script lang="ts">
  import {ChevronRight} from '@lucide/svelte';
  import {breakdown,median,type Clock} from './forecast';
  import {smoothness,fmt} from './smoothness';
  import {scenarioLabel,type Trace,type Session,type Catalog,type Lang} from './model';
  export let clock:Clock|undefined;
  export let snapshot:Promise<{runs:Trace[],skipped:number}>|undefined;
  export let lang:Lang;
  export let session:Session;
  export let catalog:Catalog|undefined;
  export let fpsGoal:number;
  export let gapLimit:number;
  export let inspect:(suite:string,run:string)=>void;
  $: t=lang==='tr'?(a:string,_b:string)=>a:(_a:string,b:string)=>b;
  $: seconds=(ms:number|null)=>fmt(ms==null?null:ms/1000,lang,t(' sn',' s'));
  $: totals=clock?.end!=null?breakdown(clock):null;
  $: phases=totals?[
    [t('Hazırlık','Preparation'),totals.opening,'#80b9ec'],
    [t('Isınma','Warm-up'),totals.warm,'#c1a0ec'],
    [t('Ölçüm','Measurement'),totals.measure,'var(--lime)'],
    [t('Kayıt ve diğer','Saving and other'),totals.other,'#efbc7f']
  ] as const:[];
  function readyByTarget(runs:Trace[]){
    const groups=new Map<string,{name:string;times:number[]}>();
    for(const r of runs){
      if(r.status!=='complete'||r.readyMs==null||!Number.isFinite(r.readyMs)||r.readyMs<0)continue;
      const entry=groups.get(r.target)??{name:r.targetName||r.target,times:[]};
      entry.times.push(r.readyMs);
      groups.set(r.target,entry);
    }
    return [...groups.values()];
  }
  function summarize(runs:Trace[],goal:number,gap:number){
    return runs.map(r=>({r,flow:smoothness(r,0,r.configuredDurationMs,goal,gap)}))
      .sort((a,b)=>(a.r.slot??0)-(b.r.slot??0));
  }
</script>
{#if totals||snapshot}
  <section class="panel outcome">
    {#if totals}
      <div class="budget">
        <div class="row justify-between">
          <h2>{clock?.request.mode==='bench'?t('Test süresi','Elapsed time'):t('Bu işlemde geçen süre','Time for this operation')}</h2>
          <b>{seconds(totals.total)}</b>
        </div>
        <div class="ribbon" aria-hidden="true">
          {#each phases as p}<span style:background={p[2]} style:width={100*p[1]/(totals.total||1)+'%'}></span>{/each}
        </div>
        <div class="row wrap labels">{#each phases as p}
          <span><i style:background={p[2]}></i>{p[0]} <b>{seconds(p[1])}</b></span>
        {/each}</div>
      </div>
    {/if}
    {#if snapshot}
      {#await snapshot}
        <small class="message" role="status">{t('Kare kayıtları doğrulanıyor…','Verifying frame data…')}</small>
      {:then data}
        {@const apps=readyByTarget(data.runs)}
        {@const rows=summarize(data.runs,fpsGoal,gapLimit)}
        {#if apps.length}
          <div class="readiness row wrap">
            <span>{t('Hazır olma ortancası','Median time to ready')}</span>
            {#each apps as app}<span>{app.name} <b>{seconds(median(app.times))}</b> · n={app.times.length}</span>{/each}
          </div>
        {/if}
        {#if rows.some(x=>x.flow||x.r.targetLiveness?.status==='unresponsive')}
          <div class="overview">
            {#if rows.some(x=>!x.flow)}
              <small>{t('Kare zamanı eksik koşularda akıcılık hesaplanamadı.','Smoothness unavailable for runs without frame timestamps.')}</small>
            {/if}
            <div class="row wrap justify-between">
              <h2>{t('Akıcılık','Smoothness')} · {fpsGoal} FPS</h2>
              <span class="muted">{t('Her koşu kendi kare kaynağıyla değerlendirilir.','Each run uses its own frame source.')}</span>
            </div>
            <div class="records">
              <div class="line titles"><span>{t('Koşu','Run')}</span><span>{t('Hedefte','At target')}</span><span>{t('Altında','Below')}</span><span>&gt; {gapLimit} ms</span><span>{t('Karesiz süre¹','No frames¹')}</span></div>
              {#each rows as {r,flow}}
                {@const slot=session.slots.find(s=>s.number===r.slot)}
                <button class="line" on:click={()=>inspect(session.suiteId,r.id)}>
                  <span class="name">
                    <b>{r.slot?'#'+r.slot+' · ':''}{r.targetName||r.target}</b>
                    {#if r.targetLiveness?.status==='unresponsive'}<span class="amber"> · {t('Yanıt kesintisi','Response timeout')}</span>{/if}
                    {#if slot?.status==='failed'||r.status==='failed'}<span class="bad"> · {t('Başarısız','Failed')}</span>
                    {:else if slot?.status==='cancelled'||r.status==='cancelled'}<span class="amber"> · {t('Durduruldu','Stopped')}</span>
                    {:else if flow?.partial||r.status==='partial'}<span class="amber"> · {t('Kısmi','Partial')}</span>{/if}
                    <small>{slot?scenarioLabel(slot,catalog,lang):r.scenario}{r.repetition?t(' · Tekrar ',' · Repeat ')+r.repetition.repetition:''}{r.rendererGpu||r.gpu?' · '+(r.rendererGpu||r.gpu):''}</small>
                  </span>
                  <span>{fmt(flow?.smooth??null,lang,'%')}</span>
                  <span>{fmt(flow?.below??null,lang,t(' sn',' s'))}</span>
                  <span>{fmt(flow?.stutters??null,lang)}</span>
                  <span class:amber={flow&&flow.maxSilence>gapLimit}>{fmt(flow?.maxSilence??null,lang,' ms')}</span>
                  <ChevronRight size={14}/>
                </button>
              {/each}
            </div>
            <small>{t('¹ En uzun karesiz süre gözlem sınırlarını içerir. Yalnız tam saniyeler hedefle karşılaştırılır. Ayrıntılar için koşuya tıklayın.','¹ Longest time without frames includes observed edges. Only full seconds are compared with the target. Select a run for details.')}</small>
          </div>
        {:else}
          <small class="message">{t('Akıcılık için kullanılabilir kare zamanları yok.','No usable frame timestamps for smoothness.')}</small>
        {/if}
      {:catch}
        <small class="message amber">{t('Yerel akıcılık özeti okunamadı.','Could not load the local smoothness summary.')}</small>
      {/await}
    {/if}
  </section>
{/if}
<style>
  .outcome{margin-bottom:16px;font-size:13px}
  .budget,.overview{padding:15px 20px}
  .message{padding:10px 20px;margin:0}
  .ribbon{display:flex;border-radius:5px;overflow:hidden;height:6px;margin:12px 0}
  .labels,.readiness{color:var(--sub);gap:4px 19px}
  .labels i{display:inline-block;width:8px;height:8px;border-radius:3px;margin-right:6px}
  .labels b,.readiness b{margin-left:3px}
  .readiness{padding:10px 20px;background:#202c38;font-size:12px}
  .records{max-height:220px;overflow:auto;margin:8px -4px 0}
  .line{display:grid;grid-template-columns:minmax(0,1fr) 13% 13% 13% 16% 16px;align-items:center;gap:4px;text-align:right;width:100%;font-size:13px;padding:8px;background:none;border:none;border-radius:6px}
  .line>:first-child{text-align:left;min-width:0}
  .line:focus-visible{outline-offset:-2px}
  .name small,.name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin:0}
  .titles{font-size:12px;color:var(--sub);background:var(--surface);position:sticky;top:0;border-radius:0}
  @media(max-width:760px){.overview,.budget{padding:12px}.line{font-size:12px;grid-template-columns:minmax(0,1fr) 13% 13% 13% 17% 14px}}
</style>
