<script lang="ts">
  import {uploadOutcome} from './deliveryState';
  import {RefreshCw,Archive,ChevronRight,LockKeyhole,Check,RotateCw,Clock3,Pause} from '@lucide/svelte';
  import {canResume,dateLabel,repairable,isLocked,scenarioLabel,type Lang,type Session,type Catalog} from './model';
  export let sessions:Session[];
  export let lang:Lang;
  export let catalog:Catalog|undefined;
  export let repairOnly:boolean;
  export let choose:(s:Session)=>void;
  export let refresh:()=>void;
  $: t=lang==='tr'?(a:string,_b:string)=>a:(_a:string,b:string)=>b;
  $: rows=[...sessions].sort((a,b)=>b.startedUtc.localeCompare(a.startedUtc)).map(s=>({
    s,resumable:canResume(s),finished:s.slots.filter(x=>x.status==='complete').length,missing:repairable(s).length,
    names:[...new Set(s.slots.map(x=>x.targetName||x.targetId))].join(' · '),
    scenes:[...new Set(s.slots.map(x=>scenarioLabel(x,catalog,lang)))]
  }));
  $: repairs=rows.filter(r=>r.resumable||r.missing);
</script>
<div class="narrow">
  <div class="heading">
    <div><h1>{t('Test geçmişi','Test history')}</h1>
      <p class="muted">{t('Bu bilgisayarda kayıtlı testler','Tests saved on this computer')}</p></div>
    <button on:click={refresh}><RefreshCw size={15}/>{t('Yenile','Refresh')}</button>
  </div>
  {#if rows.length}
    <div class="segments">
      <button aria-pressed={!repairOnly} on:click={()=>repairOnly=false}>{t('Tümü','All')}<span>{rows.length}</span></button>
      <button aria-pressed={repairOnly} on:click={()=>repairOnly=true}><Clock3 size={14}/>{t('Yarım kalanlar','Unfinished')}<span>{repairs.length}</span></button>
    </div>
  {/if}
  <section class="panel">
    {#each repairOnly?repairs:rows as row (row.s.suiteId)}
      {@const done=row.finished===row.s.slots.length}
      <button class="history-row" on:click={()=>choose(row.s)}>
        <span class="stamp" class:accent={done} class:amber={row.resumable||!!row.missing}>
          {#if done}<Check size={18}/>{:else if row.resumable}<Pause size={18}/>{:else if row.missing}<RotateCw size={18}/>{:else}<LockKeyhole size={18}/>{/if}
        </span>
        <div class="grow">
          <strong>{row.names}</strong>
          <small>{row.scenes.length===1?row.scenes[0]:row.scenes.length+t(' senaryo',' scenarios')} · {dateLabel(row.s.startedUtc,lang)}</small>
          {#if row.s.sent && row.s.delivery}
            {@const receipt=row.s.delivery}
            <small class:amber={!receipt.receiptSaved}>
              {receipt.count} {t('ölçüm alındı','received')}
              {#if receipt.publishedCount!=null} · {receipt.publishedCount} {t('yayında','published')}{/if}
              {#if !receipt.receiptSaved} · {t('Makbuz dosyası kaydedilemedi','Receipt file unavailable')}{/if}
            </small>
          {:else if row.s.archived && !row.s.sent && !row.s.hasDeletedMeasurement}
            {@const failed=uploadOutcome(row.s.suiteId)}
            <small class:amber={!!failed}>{failed==='unknown'?t('Teslim doğrulanamadı','Delivery unconfirmed'):failed?t('Gönderilemedi · Yeniden dene','Upload failed · Retry'):t('Bu bilgisayarda kayıtlı','Saved locally')}</small>
          {/if}
        </div>
        <div class="summary-count">
          <strong>{row.finished} / {row.s.slots.length}</strong>
          <progress value={row.finished} max={row.s.slots.length||1} aria-label={t('Tamamlanan koşular','Completed runs')}></progress>
        </div>
        <span class="tag" class:amber={row.resumable||!!row.missing} class:accent={done}>
          {#if row.resumable}{t('Devam edilebilir','Can resume')}
          {:else if row.missing}{t('Tekrar edilebilir','Retry available')}
          {:else if row.s.sent}{t('Gönderildi','Sent')}
          {:else if done}{t('Tamamlandı','Complete')}
          {:else if isLocked(row.s)}{t('Salt okunur','Read-only')}
          {:else}<Clock3 size={14}/>{t('Eksik','Incomplete')}{/if}
        </span>
        <ChevronRight size={16}/>
      </button>
    {:else}
      <div class="empty"><Archive/>{repairOnly&&rows.length?t('Devam edebileceğiniz veya tekrarlayabileceğiniz test yok.','No tests to resume or retry.'):t('Henüz kayıtlı bir test yok.','No sessions saved yet.')}</div>
    {/each}
  </section>
</div>
<style>
  .segments{width:fit-content;margin:0 0 14px}
  .segments span{color:var(--sub);font-size:12px}
  .history-row{display:grid;grid-template-columns:auto minmax(0,1fr) 87px 150px auto;padding-block:18px}
  .history-row strong{font-size:15px}
  .history-row small{font-weight:400}
  .tag{justify-self:end}
  .stamp.accent{background:#283b32;color:var(--lime)}
  .stamp.amber{background:#3b332d;color:var(--amber)}
  .summary-count{display:grid;gap:6px}
  .summary-count strong{font-size:13px}
  @media(max-width:800px){
    .history-row{gap:10px;grid-template-columns:auto minmax(0,1fr) 70px 126px auto;padding-inline:14px}
  }
</style>
