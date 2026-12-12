<script lang="ts">
  import {FileChartColumn,Play,ChevronDown,Boxes,Layers,AppWindow,Globe,Coffee,Monitor,LockKeyhole} from '@lucide/svelte';
  import RunSettings from './RunSettings.svelte';
  import Summary from './Summary.svelte';
  import {supports,preset,planTime,timeLabel,gpuOptions,scenariosFor,type Scenario,type Target,type Catalog,type Adapter,type Profile,type Request,type Lang,type Timing} from './model';
  import {estimatePlan,roundedTime,type History} from './forecast';
  export let historyData:History;
  export let catalog:Catalog;
  export let adapters:Adapter[];
  export let lang:Lang;
  export let start:(r:Request)=>void;
  export let scanning:boolean;
  export let scan:()=>void;
  export let open:(view:'report')=>void;
  export let opening:boolean;
  $: t=lang==='tr'?(tr:string,_en:string)=>tr:(_tr:string,en:string)=>en;

  const method=catalog.custom?'custom':'presentmon';
  const required=catalog.requireAllScenarios===true;
  const supported=(app:Target)=>!catalog.custom||!!app.frameReportSource;
  const specialApps=catalog.targets.filter(app=>catalog.scenarios.some(s=>s.applicationId===app.id));
  const defaults=catalog.embedded?.defaultTargets;
  const suggested=catalog.embedded?.quickScenarios??catalog.sets?.normal??scenariosFor(catalog,'').map(s=>s.id);
  const comparisons=catalog.embedded?.comparisonScenarios??suggested;
  let profile:Profile='quick',scope='',gpuChoice='';
  let sharedApps=catalog.targets.filter(app=>supported(app)&&(!defaults||defaults.includes(app.id))).map(o=>o.id);
  let lastApp=specialApps.find(supported)?.id??specialApps[0]?.id??'';
  let ids=scenariosFor(catalog,'').filter(s=>required||suggested.includes(s.id)).map(s=>s.id);
  let mode=required?'all':'normal',focused=ids[0]||'',priority=ids,list:HTMLDivElement;
  type Selection={ids:string[];priority:string[];mode:string;focused:string};
  const saved=new Map<string,Selection>();
  let custom:Timing|undefined;
  $: timing=profile==='custom'?custom:undefined;
  $: options=gpuOptions(adapters);
  $: integrated=catalog.embedded&&adapters.find(a=>a.integrated);
  $: gpu=options.some(o=>o.id===gpuChoice)||gpuChoice==='all'?gpuChoice:integrated?'adapter:'+integrated.luid:'all';
  $: available=scenariosFor(catalog,scope);
  $: ordered=[...available].sort((a,b)=>Number(priority.includes(b.id))-Number(priority.includes(a.id)));
  $: targets=scope?[scope]:sharedApps;
  $: allowed=catalog.targets.filter(x=>targets.includes(x.id));
  $: scenes=available.filter(s=>required?allowed.some(a=>supports(a,s,method)):ids.includes(s.id));
  $: pairs=scenes.map(s=>allowed.filter(o=>supports(o,s,method)).map(o=>({target:o.id,scenario:s.id}))).flat();
  $: incompatible=allowed.some(o=>!pairs.some(p=>p.target===o.id))||scenes.some(s=>!pairs.some(p=>p.scenario===s.id));
  $: cards=gpu==='all'?adapters.length:1;
  $: count=pairs.length*(profile==='comparison'?3:1)*cards;
  $: duration=planTime(pairs,catalog,profile,cards,timing);
  $: estimate=estimatePlan(duration,pairs,options.filter(o=>gpu==='all'||o.id===gpu).map(o=>o.full),profile==='comparison'?3:1,historyData);
  $: ready=count>0&&!scanning&&!incompatible;
  $: focus=available.find(s=>s.id===focused)??available[0];
  $: timedTargets=focus?allowed.filter(a=>supports(a,focus,method)).map(a=>a.id):[];

  function appDisplay(app:Target,loc:Lang){
    // Many catalogs include the runtime as a parenthetical suffix. Keep the full
    // catalog name on the input and use the suffix only for visual grouping.
    const parts=app.name.match(/^(.+?)\s+\(([^()]+)\)$/);
    const runtime=app.kind==='java'?'Java':app.kind==='web'?'Web':app.kind==='native'?(loc==='tr'?'Yerel':'Native'):'';
    return {name:parts?.[1]||app.name,detail:parts?.[2]||runtime,icon:app.kind==='web'?Globe:app.kind==='java'?Coffee:Monitor};
  }
  function selectGroup(group:string){
    if(required)group='all';
    mode=group;
    const pool=scenariosFor(catalog,scope);
    const keys=group==='normal'?(profile==='comparison'?comparisons:suggested):group==='stress'?catalog.sets?.stress:group==='all'?pool.map(s=>s.id):[];
    ids=pool.filter(s=>keys?.includes(s.id)).map(s=>s.id);
    priority=ids;
    if(list)list.scrollTop=0;
    if(ids.length)focused=ids[0];
  }
  function changeScope(next:string){
    if(next===scope)return;
    saved.set(scope,{ids:[...ids],priority:[...priority],mode,focused});
    scope=next;
    if(next)lastApp=next;
    const remembered=saved.get(next);
    if(remembered&&remembered.mode!=='normal'){
      ({ids,priority,mode,focused}=remembered);
    }else{
      selectGroup(next?'all':'normal');
      if(remembered)focused=remembered.focused;
    }
    if(list)list.scrollTop=0;
  }
  function applySettings(p:Profile,adapter:string,values?:Timing){
    gpuChoice=adapter;
    if(values)custom=values;
    if(p===profile)return;
    const current=focused;
    const changeSet=profile==='comparison'||p==='comparison';
    profile=p;
    if(!scope&&mode==='normal'&&changeSet){
      selectGroup(mode);
      if(ids.includes(current))focused=current;
    }
  }
  function describe(s:Scenario,apps:Target[],p:Profile,loc:Lang,custom:Timing|undefined){
    const compatible=apps.filter(a=>supports(a,s,method));
    if(!compatible.length)return loc==='tr'?'Uyumlu seçim yok':'No compatible selection';
    const values=compatible.map(a=>preset(s,a.id,p,catalog.embedded?.comparisonDurationMs,custom));
    const seconds=(key:'warmupMs'|'durationMs')=>[...new Set(values.map(x=>(x[key]/1000).toLocaleString(loc)))].join(' / ')+' s';
    return seconds('warmupMs')+(loc==='tr'?' ısınma · ':' warm-up · ')+seconds('durationMs')+(loc==='tr'?' ölçüm':' measurement');
  }
  function launch(){
    if(!ready)return;
    start({mode:'bench',targets,scenarios:required?scenes.map(s=>s.id):ids,profile,gpu,...(timing?{timing}:{})});
  }
</script>

<div class="bench">
  <div class="toolbar">
    <div class="scope segments" role="group" aria-label={t('Senaryo türü','Scenario type')}>
      <button aria-pressed={!scope} on:click={()=>changeScope('')}><Layers size={17}/>{t('Ortak senaryolar','Shared scenarios')}</button>
      <button aria-pressed={!!scope} disabled={!lastApp} title={!lastApp?t('Bu pakette uygulamaya özel senaryo yok.','No application-specific scenarios in this package.'):undefined} on:click={()=>changeScope(lastApp)}><AppWindow size={17}/>{t('Uygulamaya özel','App-specific')}</button>
    </div>
    <RunSettings {lang} {profile} {gpu} {options} {scanning} {scan} apply={applySettings}
      initial={custom??(focus?preset(focus,timedTargets[0]||'','standard'):{warmupMs:0,durationMs:10000,captureMs:5000})}/>
  </div>
  <div class="workspace">
    <div class="panel selection">
      <section class="apps">
        <div class="app-heading">
          <h2 id="apps-heading">{scope?t('Uygulama','Application'):t('Uygulamalar','Applications')}</h2>
          {#if !scope}<span class="count">{sharedApps.length} / {catalog.targets.length}</span>{/if}
        </div>
        <div class="choices" role="group" aria-labelledby="apps-heading">
          {#each scope?specialApps:catalog.targets as app (app.id)}
            {@const unavailable=!supported(app)}
            {@const display=appDisplay(app,lang)}
            <label class="app-choice" class:unavailable
              title={unavailable?t('Bu uygulama paketin ölçüm yöntemini desteklemiyor.','This app does not support the configured measurement method.'):app.name}>
              <span class="app-symbol" aria-hidden="true"><svelte:component this={display.icon} size={18} strokeWidth={1.7}/></span>
              <span class="app-copy">
                <strong>{display.name}</strong>
                {#if display.detail}<small>{display.detail}</small>{/if}
              </span>
              {#if scope}
                <input type="radio" name="scope-app" aria-label={app.name} value={app.id} checked={app.id===scope} disabled={unavailable} on:change={()=>changeScope(app.id)}/>
              {:else}
                <input type="checkbox" aria-label={app.name} value={app.id} bind:group={sharedApps} disabled={unavailable}/>
              {/if}
            </label>
          {/each}
        </div>
      </section>
      <section class="list">
        <div class="row list-top">
          {#if !required}
          <input type="checkbox" aria-label={t('Tüm senaryoları seç','Select all scenarios')} title={t('Tüm senaryoları seç','Select all scenarios')}
            checked={!!available.length&&ids.length===available.length} indeterminate={ids.length>0&&ids.length<available.length}
            disabled={!available.length} on:change={()=>selectGroup(ids.length===available.length?'none':'all')}/>
          {/if}
          <h2>{t('Senaryolar','Scenarios')}</h2><span class="count">{scenes.length} / {available.length}</span>
          {#if required}
            <span class="required"><LockKeyhole size={14}/>{t('Tümü zorunlu','All required')}</span>
          {:else if !scope}<div class="simple-select"><select aria-label={t('Senaryo seti','Scenario set')} value={mode} on:change={e=>selectGroup(e.currentTarget.value)}>
            <option value="normal">{profile==='comparison'&&catalog.embedded?t('Önerilen','Suggested'):t('Normal','Normal')}</option>
            {#if catalog.sets?.stress?.length}<option value="stress">{t('Stres','Stress')}</option>{/if}
            <option value="all">{t('Tümü','All')}</option><option value="custom" hidden>{t('Özel','Custom')}</option><option value="none" hidden>{t('Seçim yok','None')}</option>
          </select><ChevronDown size={14}/></div>{/if}
        </div>
        <span hidden id="scenario-action">{t('Senaryo özetini gösterir.','Shows the scenario summary.')}</span>
        <div class="scene-scroll" bind:this={list}>
          {#each ordered as s (s.id)}
            {@const title=s.translations?.[lang]?.name||s.name}
            {@const current=focus?.id===s.id}
            <div class="scene" class:current>
              {#if !required}
              <label>
                <input type="checkbox" aria-label={title} value={s.id} bind:group={ids} on:change={e=>{mode='custom';if(e.currentTarget.checked)focused=s.id}}/>
              </label>
              {/if}
              <button aria-controls="scenario-summary" aria-current={current?'true':undefined}
                aria-describedby={current?undefined:'scenario-action'}
                aria-disabled={current} tabindex={current?-1:0} on:click={()=>{if(!current)focused=s.id}}>
                <span><strong>{title}</strong><small>{describe(s,allowed,profile,lang,timing)}</small></span>
              </button>
            </div>
          {:else}<div class="empty"><Boxes/>{t('Ortak senaryo bulunamadı.','No shared scenarios installed.')}</div>{/each}
        </div>
      </section>
    </div>
    {#if focus}<Summary {catalog} scene={focus} {profile} {timing} {lang} targets={timedTargets}/>{/if}
  </div>
  <div class="run-bar">
    <button class="plain local-report" disabled={opening} on:click={()=>open('report')}><FileChartColumn size={16}/>{t('Yerel rapor','Local report')}</button>
    {#if !ready}<div class="issue" role="status">
      {#if scanning}{t('Kartlar taranıyor…','Checking adapters…')}
      {:else if !options.length}{t('Grafik kartı bulunamadı.','No graphics cards found.')}
      {:else if catalog.custom&&!catalog.targets.some(supported)}{t('Bu paketin ölçüm yöntemiyle uyumlu uygulama yok.','No app supports the configured measurement method.')}
      {:else if !targets.length}{t('Bir uygulama seçin','Select an application')}
      {:else if required&&!scenes.length}{t('Uyumlu senaryo yok.','No compatible scenarios.')}
      {:else if !scenes.length}{t('Bir senaryo seçin','Select a scenario')}
      {:else if incompatible}{t('Seçili senaryolar için uyumlu bir uygulama seçin.','Select an application compatible with the chosen scenarios.')}
      {/if}
    </div>{/if}
    <div class="row plan">
      {#if duration&&ready}
        <div class="time-note">
          {#if estimate.known}
            {t('Tahmini toplam','Estimated total')} <strong class="accent">{roundedTime(estimate.ms,lang)}</strong>
            <small>{t('Isınma + ölçüm','Warm-up + measurement')} · {timeLabel(duration,lang)}</small>
          {:else}
            {t('En az','At least')} <strong>{timeLabel(duration,lang)}</strong>
            <small>{t('Isınma + ölçüm · hazırlık hariç','Warm-up + measurement only')}</small>
          {/if}
        </div>
      {/if}
      <span><b>{count}</b> {t('koşu',count===1?'run':'runs')}</span>
      <button class="primary" disabled={!ready||opening} on:click={launch}><Play size={16} fill="currentColor"/>{t('Testi başlat','Start benchmark')}</button>
    </div>
  </div>
</div>
<style>
  .bench{display:grid;gap:18px;grid-template-rows:auto minmax(0,1fr) auto;height:calc(100dvh - 96px);min-height:470px}
  .toolbar{display:flex;align-items:center;justify-content:space-between;gap:20px}
  .scope{flex:none;padding:4px;gap:3px;border-radius:12px}
  .scope button{font-size:14px;gap:8px;padding:9px 17px;min-height:38px;font-weight:550}
  .scope button[aria-pressed=true]{background:#26392f;color:#e1f8d0;box-shadow:inset 0 0 0 1px #436045}
  .workspace{display:grid;grid-template-columns:minmax(0,44fr) minmax(0,56fr);gap:16px;min-height:0}
  .selection{display:flex;flex-direction:column;min-height:0;min-width:0}
  .apps{padding:14px 18px;max-height:46%;min-height:0;display:flex;flex-direction:column;flex:none;border-bottom:1px solid var(--line)}
  .app-heading{display:flex;align-items:baseline;gap:9px;margin:0 2px 8px}
  .choices{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(138px,100%),1fr));gap:8px;overflow:auto;overscroll-behavior:contain}
  /* Keep four targets in two equal rows instead of leaving a single target on the last row. */
  .choices:has(> :nth-child(4):last-child){grid-template-columns:repeat(2,minmax(0,1fr))}
  .app-choice{container-type:inline-size;display:flex;align-items:center;gap:7px;min-height:48px;min-width:0;padding:5px 8px;cursor:pointer;
    background:#141e29;border:1px solid #354454;border-radius:8px;color:var(--sub);transition:background-color .13s,border-color .13s}
  .app-choice:has(:checked){background:#1e302b;border-color:#425f48;color:#dcf4ca}
  .app-choice:not(.unavailable):hover{border-color:#7fa68a;background:#213238}
  .app-choice:has(:checked):hover{background:#293e33}
  .app-choice:has(:focus-visible){outline:2px solid var(--lime);outline-offset:-2px}
  .app-choice.unavailable{opacity:.58;cursor:not-allowed}
  .app-choice .app-symbol{display:flex;align-items:center;justify-content:center;color:#9dafbe;flex:none}
  .app-choice:has(:checked) .app-symbol{color:var(--lime)}
  .app-copy{min-width:0;flex:1}
  .app-copy strong,.app-copy small{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
  .app-copy strong{display:block;font-size:13.5px;line-height:1.25;color:var(--fg)}
  .app-copy small{margin-top:1px;font-size:12px;line-height:1.2}
  .app-choice:has(:checked) small{color:#b5cbbb}
  .app-choice input{margin:0;flex:none;outline:none}
  .app-choice input[type=radio]{appearance:none;display:grid;place-items:center;width:17px;height:17px;border:1.5px solid #78889b;border-radius:50%;cursor:pointer;background:#111a24}
  .app-choice input[type=radio]:checked{border-color:var(--lime)}
  .app-choice input[type=radio]:checked::before{content:"";width:9px;height:9px;border-radius:50%;background:var(--lime)}
  .app-choice input:disabled{cursor:not-allowed}
  @container (max-width:164px){
    .app-choice .app-symbol{display:none}
    .app-copy strong{font-size:13px}
  }
  @container (max-width:138px){
    .app-copy strong{font-size:12px}
  }
  @media(forced-colors:active){
    .app-choice input[type=radio]{appearance:auto}
    .app-choice:has(:checked){border-color:Highlight}
  }
  .list{display:flex;flex-direction:column;min-height:0;flex:1}
  .list-top{padding:12px 20px;gap:9px;min-height:58px}
  .list-top h2{font-size:16px}
  .required{display:inline-flex;align-items:center;gap:5px;margin-left:auto;font-size:12px;color:var(--sub);white-space:nowrap}
  .scene button:first-child{padding-left:14px}
  .selection input[type=checkbox]{width:17px;height:17px}
  .list-top input{margin-right:3px}
  .count{background:none;padding:0;font-size:13px;font-weight:400}
  .simple-select{margin-left:auto}
  .simple-select select{background:transparent;border-color:transparent;color:var(--sub);min-width:0}
  .simple-select select:hover{background:var(--field);color:var(--fg)}
  .simple-select option{background:var(--field);color:var(--fg)}
  .scene-scroll{min-height:0;overflow:auto;margin:0 4px 10px 8px;padding-right:4px;overscroll-behavior:contain}
  .scene{display:flex;border-radius:9px;margin-bottom:3px}
  .scene label{display:flex;align-items:center;padding:0 5px 0 12px;cursor:pointer}
  .scene label:hover input{border-color:var(--lime)}
  .scene.current{background:#243831;box-shadow:inset 3px 0 var(--lime)}
  .scene button{flex:1;min-width:0;text-align:left;justify-content:flex-start;white-space:normal;padding:13px 12px 13px 7px;font-size:14px;color:var(--sub);border:none;line-height:1.38;overflow-wrap:anywhere}
  .scene button,.scene button:hover:enabled{background:transparent}
  .scene.current button{cursor:default}
  .scene:not(.current):has(button:hover,button:focus-visible){background:#202e3c}
  .scene button:focus-visible{outline-offset:-2px}
  .scene small{margin-top:3px;font-size:12.5px;font-weight:400}
  .scene.current small{color:#c2d1c8}
  .run-bar{display:flex;align-items:center;gap:18px;justify-content:space-between;padding-top:14px;border-top:1px solid var(--line)}
  .local-report{padding:8px;color:var(--sub);font-size:13.5px;margin-left:-8px}
  .issue{color:var(--amber);font-size:13px;margin-left:auto}
  .plan{gap:18px;flex:none}
  .time-note{color:var(--sub);font-size:13px;border-right:1px solid var(--line);padding-right:17px;white-space:nowrap}
  .time-note{text-align:right;line-height:1.3}
  .time-note small{font-size:11.5px;margin-top:2px}
  .time-note strong{margin-left:3px;font-size:14px;font-weight:600}
  .plan span{white-space:nowrap;color:var(--sub);font-size:14px}
  .plan b{font-size:16px}
  .plan button{padding:11px 24px}
  @media(max-width:960px),(max-height:790px){
    .bench{gap:12px}
    .workspace{grid-template-columns:minmax(0,1fr) minmax(0,1.1fr);gap:12px}
    .toolbar{gap:12px}
    .scope button{font-size:13px;gap:6px;padding:7px 12px;min-height:34px}
    .plan button{padding:10px 16px}
    .run-bar,.plan{gap:12px}
    .issue{font-size:12px}
    .apps{padding:12px 14px}
    .app-choice{min-height:46px}
    .list-top{padding:8px 16px;min-height:48px}
    .scene label{padding-left:8px}
    .scene button{padding:9px 8px 9px 7px}
    .time-note{padding-right:11px}
  }
  @media(max-width:815px){
    .scope button{padding:6px 10px}
    .app-choice{gap:6px}
    .time-note{font-size:12px}
    .scene button{font-size:13px}
    .toolbar{gap:8px}
  }
  @media(min-width:661px) and (max-height:790px){
    .bench{min-height:0;height:calc(100dvh - 69px);grid-template-rows:auto minmax(265px,1fr) auto}
    .run-bar{position:sticky;bottom:0;background:var(--bg);z-index:2;padding:8px 0}
  }
  @media(min-width:661px) and (max-height:660px){
    .bench{gap:8px;height:calc(100dvh - 60px)}
    .apps{padding:8px 12px}
    .app-heading{margin-bottom:5px}
    .apps h2{font-size:14px}
    .choices{gap:6px}
    .app-choice{padding-block:4px;min-height:44px}
    .scope{padding:3px}
    .scope button{min-height:30px;padding-block:5px}
    .list-top{min-height:36px;padding-block:2px}
    .list-top h2{font-size:14px}
    .list-top select{padding-block:4px}
    .list-top :global(svg){top:8px}
    .scene-scroll{margin-bottom:4px}
    .scene button{padding-block:4px;font-size:13px;min-height:44px}
    .scene small{font-size:12px;margin-top:1px;line-height:1.3}
    .run-bar{padding-block:7px}
    .plan button{padding-block:8px}
  }
  @media(max-width:660px){
    .bench{display:flex;flex-direction:column;height:auto}
    .workspace{grid-template-columns:minmax(0,1fr)}
    .scene-scroll,.apps{max-height:245px}
    .run-bar,.toolbar{flex-wrap:wrap}
    .time-note{white-space:normal}
  }
</style>
