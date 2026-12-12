<script lang="ts">
  import {description,fmt,type Flow} from './smoothness';
  import type {Lang} from './model';
  export let flow:Flow;
  export let lang:Lang;
  export let target:number;
  export let threshold:number;
  $: t=lang==='tr'?(a:string,_b:string)=>a:(_a:string,b:string)=>b;
</script>
<div class="flow">
  <div class="row wrap justify-between">
    <h2>{t('Akıcılık ve kesintiler','Smoothness and gaps')}</h2>
    <span class="muted">{fmt(flow.observed,lang,' ms')} · {flow.gaps} {t('tam aralık','complete gaps')}</span>
  </div>
  <div class="metrics">
    <div>{t(target+' FPS ve üstü','At least '+target+' FPS')}<b class:accent={flow.smooth===100}>{fmt(flow.smooth,lang,'%')}</b></div>
    <div>{t(target+' FPS altı','Below '+target+' FPS')}<b>{fmt(flow.below,lang,t(' sn',' s'))}</b></div>
    <div>{t('En uzun karesiz süre','Longest time without frames')}<b class:amber={flow.maxSilence>threshold}>{fmt(flow.maxSilence,lang,' ms')}</b></div>
    <div>{t('Uzun aralık','Long gaps')}<b>{fmt(flow.stutters,lang)}</b></div>
    <div>1% Low
      {#if flow.gaps<100}<span>{t('100 aralık gerekli','Needs 100 gaps')}</span>{:else}<b>{fmt(flow.low1,lang,' FPS')}</b>{/if}
    </div>
    <div>0.1% Low
      {#if flow.gaps<1000}<span>{t('1.000 aralık gerekli','Needs 1,000 gaps')}</span>{:else}<b>{fmt(flow.low01,lang,' FPS')}</b>{/if}
    </div>
  </div>
  <p>{description(flow,target,threshold,lang)}</p>
  <details>
    <summary>{t('Nasıl hesaplanır?','How is this calculated?')}</summary>
    <small>{t('Kayıtlı kesitin başından itibaren tam birer saniye sayılır. En az hedef kadar kare içeren saniyeler akıcı kabul edilir. Dönüş süresi, hedef altına ilk düşüşten hedefi karşılayan ilk saniyeye kadardır. Son eksik saniye bu hesaba girmez.',
    'Full one-second windows start at the observed selection. A second meets the target if its frame count reaches the target. Recovery counts consecutive slow seconds up to the first successful second. A partial final second is excluded.')}</small>
    <small>{t('Low FPS, en yavaş %1 ve %0,1 kare aralıklarının ortalama süresinden hesaplanır. En az 100 ve 1.000 tam aralık gerekir. En uzun karesiz süre gözlem sınırlarını içerir. Uzun aralık sayısı yalnızca kesitteki tam kare çiftlerini kapsar. Bir kesinti tek başına uygulamanın donduğunu kanıtlamaz.',
    'Low FPS uses the mean duration of the slowest 1% and 0.1% of frame intervals. At least 100 and 1,000 complete intervals are required. Time without frames includes observed edges. Long gaps count only full pairs in range. Gaps alone cannot confirm a frozen app.')}</small>
  </details>
</div>
<style>
  .flow{padding:16px 21px;border-top:1px solid var(--line);font-size:13px}
  .flow .row span{font-size:12px}
  .metrics{display:grid;grid-template-columns:repeat(2,1fr) 1.45fr repeat(3,1fr);margin:14px 0;gap:10px}
  .metrics div{font-size:12px;color:var(--sub);display:flex;flex-direction:column;justify-content:space-between}
  .metrics span{line-height:22px}
  b{display:block;font-size:17px;margin-top:3px}
  summary{color:var(--sub);cursor:pointer;width:fit-content;margin-top:5px}
  @media(max-width:920px){.metrics{grid-template-columns:repeat(3,1fr)}}
</style>
