<script lang="ts">
  import {SlidersHorizontal,Gpu,Hourglass,Gauge,Layers,Copy,Timer,RefreshCw,X} from '@lucide/svelte';
  import {customTiming,type Lang,type Profile,type Timing} from './model';
  export let lang:Lang;
  export let profile:Profile;
  export let gpu:string;
  export let options:{id:string,label:string,full:string}[];
  export let scanning:boolean;
  export let scan:()=>void;
  export let initial:Timing;
  export let apply:(p:Profile,adapter:string,custom?:Timing)=>void;
  let dialog:HTMLDialogElement;
  let choice:Profile='quick',adapter='',warm='',measure='',capture='';
  $: t=lang==='tr'?(a:string,_b:string)=>a:(_a:string,b:string)=>b;
  $: title=t('Test ayarları','Run settings');
  $: profiles=[
    {id:'quick' as const,title:t('Hızlı','Quick'),icon:Gauge,description:t('Her senaryo için kısa bir ölçüm yapar.','Run a short measurement for each scenario.')},
    {id:'standard' as const,title:t('Standart','Standard'),icon:Layers,description:t('Her senaryoyu kendi standart süresiyle çalıştırır.','Use the standard duration for each scenario.')},
    {id:'comparison' as const,title:t('3 tekrar','3 repeats'),icon:Copy,description:t('Her uygulama ve senaryo çiftini kart başına üç kez çalıştırır.','Run each app and scenario pair three times per graphics card.')},
    {id:'custom' as const,title:t('Özel süre','Custom timing'),icon:Timer,description:''}
  ];
  $: selected=profiles.find(p=>p.id===profile)!;
  $: gpuLabel=scanning?t('Taranıyor…','Scanning…'):!options.length?t('Kart bulunamadı','No GPU found'):gpu==='all'?t('Tüm kartlar','All GPUs'):options.find(o=>o.id===gpu)?.label;
  $: parsed=customTiming(warm,measure,capture);
  $: invalid=choice==='custom'&&typeof parsed==='string'?parsed:'';
  $: message=invalid==='warmup'?t('Isınma süresi 0–120 saniye olmalı.','Warm-up must be 0–120 seconds.'):
    invalid==='duration'?t('Ölçüm süresi 1–600 saniye olmalı.','Duration must be 1–600 seconds.'):
    invalid==='capture'?t('Görüntü anı sıfır veya daha büyük ve ölçüm süresinden kısa olmalı.',`Screenshot time must be at least 0 s and less than ${measure.replace(',','.')} s.`):'';
  function show(){
    choice=profile;adapter=gpu;
    const seconds=(v:number)=>(v/1000).toLocaleString(lang,{maximumFractionDigits:3,useGrouping:false});
    warm=seconds(initial.warmupMs);measure=seconds(initial.durationMs);capture=seconds(initial.captureMs);
    dialog.showModal();
  }
  function save(){
    if(invalid||scanning||!options.length)return;
    apply(choice,adapter,choice==='custom'&&typeof parsed==='object'?parsed:undefined);
    dialog.close();
  }
</script>

<button class="settings-trigger" aria-label={title} aria-haspopup="dialog" aria-describedby="current-plan" on:click={show}>
  <span id="current-plan">
    <span><svelte:component this={selected.icon} size={15}/>{selected.title}</span>
    <span title={gpuLabel}><Gpu size={16}/><span class="gpu-label">{gpuLabel}</span></span>
  </span>
  <span class="edit"><SlidersHorizontal size={16}/>{title}</span>
</button>

<dialog bind:this={dialog} aria-labelledby="settings-title">
  <form on:submit|preventDefault={save}>
    <div class="row">
      <h2 id="settings-title">{title}</h2>
      <button class="icon" type="button" aria-label={t('Kapat','Close')} on:click={()=>dialog.close()}><X size={18}/></button>
    </div>
    <fieldset>
      <legend><Hourglass size={16}/>{t('Zamanlama','Timing')}</legend>
      <div class="segments">
        {#each profiles as p}
          <button type="button" aria-pressed={p.id===choice} on:click={()=>choice=p.id}><svelte:component this={p.icon} size={15}/>{p.title}</button>
        {/each}
      </div>
      {#if choice==='custom'}
        <div class="custom">
          <label>{t('Isınma (sn)','Warm-up (s)')}<input inputmode="decimal" autocomplete="off" aria-invalid={invalid==='warmup'} aria-describedby={invalid==='warmup'?'timing-error':undefined} bind:value={warm}/></label>
          <label>{t('Ölçüm (sn)','Duration (s)')}<input inputmode="decimal" autocomplete="off" aria-invalid={invalid==='duration'} aria-describedby={invalid==='duration'?'timing-error':undefined} bind:value={measure}/></label>
          <label>{t('Görüntü anı (sn)','Screenshot at (s)')}<input inputmode="decimal" autocomplete="off" aria-invalid={invalid==='capture'} aria-describedby={invalid==='capture'?'timing-error':undefined} bind:value={capture}/></label>
        </div>
        <small class:amber={!!message} id="timing-error" aria-live="polite">{message||t('Görüntü anı ölçümün başlangıcına göredir.','Screenshot time is relative to the start of measurement.')}</small>
      {:else}
        <small>{profiles.find(p=>p.id===choice)?.description}</small>
      {/if}
    </fieldset>
    <div class="gpu">
      <label for="adapter"><Gpu size={16}/>{t('Grafik kartı','Graphics card')}</label>
      {#if !scanning&&!options.length}
        <button type="button" on:click={scan}><RefreshCw size={15}/>{t('Tekrar tara','Scan again')}</button>
      {:else}
        <select id="adapter" disabled={scanning} value={adapter} on:change={e=>adapter=e.currentTarget.value}>
          <option value="all">{scanning?t('Taranıyor…','Scanning…'):t('Tümü','All')}</option>
          {#each options as option}<option value={option.id} title={option.full}>{option.label}</option>{/each}
        </select>
      {/if}
    </div>
    <div class="actions row">
      <button type="button" class="plain" on:click={()=>dialog.close()}>{t('Vazgeç','Cancel')}</button>
      <button class="primary" disabled={!!invalid||scanning||!options.length}>{t('Uygula','Apply')}</button>
    </div>
  </form>
</dialog>

<style>
  .settings-trigger,.settings-trigger span,legend,.gpu label{display:flex;align-items:center;gap:8px;min-width:0}
  .settings-trigger{padding:0;background:transparent;border:0;gap:18px;min-width:0}
  #current-plan{gap:16px;font-size:13.5px;font-weight:450;color:var(--sub)}
  #current-plan>span:first-child{flex:none}
  .settings-trigger .gpu-label{display:block;max-width:200px;text-overflow:ellipsis;overflow:hidden}
  .edit{padding:8px 13px;flex:none;border:1px solid #374656;background:var(--surface);border-radius:9px}
  .settings-trigger:hover:enabled{background:none}
  .settings-trigger:hover .edit{background:#2a394a;border-color:#586c80}
  .edit :global(svg){color:var(--lime)}
  dialog{margin:auto;background:var(--surface);color:var(--fg);border-radius:16px;border:1px solid #405163;box-shadow:0 24px 80px #0008;width:min(520px,95vw);max-height:94dvh}
  dialog::backdrop{background:#050a11af}
  form{padding:20px 24px;display:grid;gap:20px}
  .row{justify-content:space-between}
  h2{font-size:21px;letter-spacing:-.025em}
  fieldset,.gpu{min-width:0}
  legend,.gpu label{font-weight:550;margin-bottom:8px}
  .segments button{flex:auto;font-size:13px;padding:8px 9px;gap:6px}
  small{margin-top:8px;font-size:13px}
  .gpu select,.gpu button{width:100%}
  .custom{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-top:14px}
  .custom label{display:flex;flex-direction:column;gap:5px;color:var(--sub);font-weight:500;font-size:13px}
  .custom input{min-width:0;background:var(--field);color:var(--fg);padding:8px 10px;border:1px solid #37485a;border-radius:8px;font-size:14px}
  .custom input[aria-invalid=true]{border-color:var(--amber)}
  .actions{justify-content:flex-end;border-top:1px solid var(--line);padding-top:16px}
  .actions button{padding:8px 20px}
  @media(max-height:560px){form{gap:12px;padding:14px 20px}.actions{padding-top:10px}}
  @media(max-width:920px){
    .settings-trigger,#current-plan{gap:10px}
    #current-plan{font-size:12.5px}
    .settings-trigger .gpu-label{max-width:108px}
    .edit{padding:7px 10px;font-size:13px}
  }
  @media(max-width:815px){#current-plan :global(svg){display:none}.settings-trigger .gpu-label{max-width:94px}}
  @media(max-width:540px){.segments{flex-wrap:wrap}.segments button{flex-basis:44%}}
</style>
