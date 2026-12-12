<script lang="ts">
  import {onDestroy} from 'svelte';
  import {invoke} from '@tauri-apps/api/core';
  import {Maximize2, FileText, X, ImageOff, Image as Picture, ChevronDown} from '@lucide/svelte';
  import {referenceTargets, preset, type Scenario, type PreviewAsset, type Catalog, type Profile, type Timing, type Lang} from './model';
  export let catalog:Catalog;
  export let scene:Scenario;
  export let targets:string[];
  export let profile:Profile;
  export let timing:Timing|undefined;
  export let lang:Lang;
  $: t=lang==='tr'?(a:string,_b:string)=>a:(_a:string,b:string)=>b;
  $: name=scene.translations?.[lang]?.name||scene.name;
  $: description=scene.translations?.[lang]?.description||scene.description;
  $: details=scene.translations?.[lang]?.details||scene.details||{};
  let artwork: (PreviewAsset & {src:string})[]=[];
  let artworkRevision=0;
  $: loadArtwork(scene.id,scene.previewAssets);
  $: icons=artwork.map(item=>({...item,...item.translations?.[lang]}));
  $: represented=new Set(icons.map(item=>item.detailKey));
  $: facts=Object.entries(details).filter(([key])=>!represented.has(key));
  $: options=referenceTargets(scene,targets);
  $: timings=(targets.length?targets:['']).map(id=>preset(scene,id,profile,catalog.embedded?.comparisonDurationMs,timing));
  $: titles=[t('Isınma','Warm-up'),t('Ölçüm','Measurement'),t('Görüntü alma anı','Screenshot at')];
  const fields=['warmupMs','durationMs','captureMs'] as const;
  let url='',pending=false,selected='',dialog:HTMLDialogElement,zoom=false,revision=0;
  const app=(key:string)=>catalog.targets.find(o=>o.id===key)?.name||key;
  function release(){
    if(url)URL.revokeObjectURL(url);
    url='';
  }
  function clearArtwork(){
    artworkRevision++;
    for(const item of artwork)URL.revokeObjectURL(item.src);
    artwork=[];
  }
  async function loadArtwork(id:string,assets:PreviewAsset[]=[]){
    clearArtwork();
    const task=artworkRevision;
    const loaded=await Promise.all(assets.slice(0,32).map(async (asset,index)=>{
      let src='';
      try{
        const bytes=await invoke<ArrayBuffer>('artwork',{id,index});
        if(task!==artworkRevision)return;
        src=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));
        const image=new Image();
        image.src=src;
        await image.decode();
        return {...asset,src};
      }catch{
        if(src)URL.revokeObjectURL(src);
      }
    }));
    // An older scene can finish decoding after the user has picked another one.
    const ready=loaded.filter(item=>item!==undefined);
    if(task===artworkRevision)artwork=ready;
    else for(const item of ready)URL.revokeObjectURL(item.src);
  }
  async function display(id:string,keys:string[]){
    const task=++revision;
    release();selected='';pending=true;
    for(const target of keys){
      try{
        const bytes=await invoke<ArrayBuffer>('reference',{id,target});
        if(task!==revision)return;
        url=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));
        selected=target;
        break;
      }catch{if(task!==revision)return}
    }
    pending=false;
  }
  function show(full:boolean){zoom=full;dialog.showModal();dialog.scrollTop=0}
  $: display(scene.id,options);
  onDestroy(()=>{revision++;release();clearArtwork()});
</script>
<section class="panel summary" id="scenario-summary">
  <div class="line">
    <h2>{t('Senaryo özeti','Scenario summary')}</h2>
    <button class="link" on:click={()=>show(false)}><FileText size={15}/>{t('Ayrıntılar','Details')}</button>
  </div>
  <h3 aria-live="polite">{name}</h3>
  {#if description}<p>{description}</p>{/if}
  <div class="times">
    {#each fields as field,i}
      {@const values=timings.map(item=>item[field]/1000)}
      <div><span>{titles[i]}</span><strong>{profile==='custom'&&!timing?'—':[...new Set([Math.min(...values),Math.max(...values)])].map(v=>v.toLocaleString(lang)).join(' – ')+' s'}</strong></div>
    {/each}
  </div>
  {#if icons.length}
    <div class="artwork">
      <div class="art-row" role="group" aria-label={t('Simgeler','Icons')}>
        <span>{t('Simgeler','Icons')}</span>
        <div class="strip">
          {#each icons.slice(0,10) as item}
            <img src={item.src} alt={item.label} title={item.label}/>
          {/each}
          {#if icons.length>10}<span>+{icons.length-10}</span>{/if}
        </div>
      </div>
    </div>
  {/if}
  <div class="line ref-head">
    <span class="row"><Picture size={15}/>{t('Örnek görüntü','Reference image')}</span>
    {#if options.length>2}
      <label class="source">
        <select aria-label={t('Görsel kaynağı','Image source')} value={selected} on:change={e=>display(scene.id,[e.currentTarget.value])}>
          {#each options.filter(k=>k||!selected) as key}<option value={key}>{key?app(key):t('Ortak','Shared')}</option>{/each}
        </select><ChevronDown size={14}/>
      </label>
    {:else if selected}<span class="ref-app" title={app(selected)}>{app(selected)}</span>{/if}
  </div>
  {#if url}
    <button class="preview" aria-label={t('Örnek görüntüyü büyüt','Expand screenshot')} on:click={()=>show(true)}>
      <img src={url} alt={name} on:error={release}/><span><Maximize2 size={16}/></span>
    </button>
  {:else}
    <div class="missing">{#if pending}{t('Görüntü yükleniyor…','Loading image…')}{:else}<ImageOff size={22}/>{t('Bu senaryo için örnek görüntü bulunamadı.','No reference image for this scenario.')}{/if}</div>
  {/if}
</section>
<dialog bind:this={dialog} class:zoom aria-label={name}>
  <div class="line"><h2>{name}</h2><button class="icon" aria-label={t('Kapat','Close')} on:click={()=>dialog.close()}><X size={18}/></button></div>
  {#if zoom&&url}<img src={url} alt={name}/>
  {:else}
    <small class="code">{scene.id}{scene.version?' · v'+scene.version:''}</small>
    {#if description}<p>{description}</p>{/if}
    {#if icons.length}
      <div class="icon-list">
        {#each icons as item}
          <div class="icon-detail">
            <img src={item.src} alt=""/>
            <div>
              <strong>{item.label}</strong>
              {#if item.description}<small>{item.description}</small>{/if}
            </div>
          </div>
        {/each}
      </div>
    {/if}
    {#each facts as [key,value]}<div class="fact"><span>{key}</span><strong>{value}</strong></div>{/each}
    {#if url}<button class="link" on:click={()=>zoom=true}><Maximize2 size={16}/>{t('Örnek görüntüyü büyüt','Expand screenshot')}</button>{/if}
  {/if}
</dialog>
<style>
  .summary{display:flex;flex-direction:column;padding:13px 18px 17px;min-width:0;min-height:0;overflow:auto}
  .line{display:flex;align-items:center;justify-content:space-between;gap:12px}
  .line button.link{padding:5px 2px}
  h3{font-size:17px;color:var(--fg);margin:7px 0 5px;letter-spacing:-.016em}
  p{font-size:13.5px;color:var(--sub);line-height:1.55}
  .times{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;padding:10px 0;margin-top:10px;border-block:1px solid var(--line)}
  .times div+div{padding-left:15px;border-left:1px solid var(--line)}
  .times span,.ref-head{font-size:12.5px;color:var(--sub)}
  strong{display:block;font-weight:600;font-size:15px;margin-top:3px}
  .artwork{container-type:inline-size;display:grid;gap:7px;padding:10px 0;border-bottom:1px solid var(--line);flex:none}
  .art-row{display:grid;grid-template-columns:clamp(72px,18cqw,100px) minmax(0,1fr);align-items:center;color:var(--sub);font-size:12.5px;overflow-wrap:anywhere}
  .strip{display:flex;align-items:center;gap:clamp(2px,1.4cqw,9px);min-width:0}
  .strip img{width:28px;min-width:0;aspect-ratio:1;object-fit:contain}
  .strip span{font-size:11px}
  .icon-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(255px,100%),1fr));column-gap:20px;margin-bottom:10px}
  .icon-detail{display:flex;align-items:center;gap:12px;padding:10px 0;border-top:1px solid var(--line);overflow-wrap:anywhere}
  .icon-detail img{width:32px;height:32px;object-fit:contain;flex:none}
  .icon-detail strong{font-size:13px;margin:0}
  .icon-detail small{margin-top:2px;font-size:12px}
  .ref-head{padding:11px 0 9px;flex-wrap:wrap;gap:5px}
  .source{position:relative;max-width:62%;min-width:0}
  .source select{padding:2px 18px 2px 4px;appearance:none;color:var(--fg);font-size:12.5px;background:var(--surface);border-color:transparent;text-overflow:ellipsis}
  .source select:hover{border-color:var(--line)}
  .source :global(svg){position:absolute;right:1px;top:6px;color:var(--lime);pointer-events:none}
  .preview,.missing{background:#0c131b;padding:0;position:relative;flex:1;min-height:167px;overflow:hidden;border:1px solid #344454;border-radius:9px}
  .preview:hover{border-color:var(--lime);background:#0c131b}
  .preview img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
  .preview span{position:absolute;right:9px;top:9px;border:1px solid #ffffff30;background:#0e1721dd;padding:7px;border-radius:8px}
  .missing{color:var(--sub);font-size:13px;display:flex;align-items:center;justify-content:center;gap:8px;padding:20px}
  dialog{margin:auto;width:min(660px,93vw);max-height:90vh;background:var(--surface);color:var(--fg);padding:18px 22px;border:1px solid #47576a;border-radius:15px;box-shadow:0 20px 70px #0006;overflow:auto}
  dialog::backdrop{background:#05090edb}
  dialog:not(.zoom) .line{position:sticky;top:-18px;margin-top:-18px;padding:18px 0 6px;background:var(--surface)}
  dialog.zoom{width:fit-content;max-width:95vw;padding:10px 16px 16px}
  dialog.zoom img{display:block;max-width:90vw;max-height:calc(90vh - 82px);margin:8px auto 0;border-radius:6px;object-fit:contain}
  dialog p{margin:14px 0}
  .fact{display:grid;grid-template-columns:1fr 1.5fr;gap:15px;padding:11px 0;border-top:1px solid var(--line);color:var(--sub);overflow-wrap:anywhere}
  .fact strong{font-size:14px;line-height:1.5;margin:0}
  @media(max-height:775px),(max-width:900px){
    .summary{padding:10px 14px 12px}
    .times{margin-top:9px;padding:8px 0;gap:4px}
    h3{margin-top:7px;font-size:15px}
    p{font-size:13px}
    .ref-head{padding-block:7px}
  }
  @media(min-width:661px) and (max-height:710px){
    .summary{display:grid;grid-template-columns:107px minmax(0,1fr);grid-template-rows:auto auto auto auto minmax(85px,1fr);gap:4px 9px;padding:8px 11px 10px}
    .summary>.line:first-child,.summary>h3,.summary>p{grid-column:1/-1}
    .summary>h3{margin:0;font-size:14px}
    .summary>p{font-size:12.5px;line-height:1.38;display:-webkit-box;-webkit-line-clamp:2;line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    .summary .line button.link{padding:2px}
    .summary .times{grid-column:1;grid-row:4/6;display:flex;flex-direction:column;justify-content:space-around;gap:3px;border:0;border-right:1px solid var(--line);padding:0;margin:3px 0 0}
    .summary .times div+div{border:0;padding-left:0}
    .summary .times span{font-size:12px}
    .summary .times strong{font-size:13px;margin-top:0}
    .artwork{grid-column:1/-1;grid-row:6;padding:5px 0 0;gap:4px;border-top:1px solid var(--line);border-bottom:0}
    .strip img{width:22px}
    .ref-head{grid-area:4/2/5/3;padding:2px 0 0;flex-wrap:nowrap}
    .preview,.missing{grid-area:5/2/6/3;min-height:85px}
    .preview span{top:5px;right:5px;padding:4px}
    .ref-head:has(.source,.ref-app) .row{display:none}
    .ref-app{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--fg)}
    .source{max-width:100%}
    .source select{padding:0 16px 0 2px}
    .source :global(svg){top:4px}
  }
</style>
