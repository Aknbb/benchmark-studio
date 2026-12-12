<script lang="ts">
  import {onMount,tick} from 'svelte';
  import {invoke, Channel} from '@tauri-apps/api/core';
  import {LayoutGrid, History, ChartNoAxesColumn, ArrowUpRight, Ellipsis, FolderOpen, Languages, CircleAlert, ArrowLeft, X, RefreshCw} from '@lucide/svelte';
  import icon from '../../dashboard/benchmark-studio.ico?url';
  import Snackbar from './Snackbar.svelte';
  import Connection from './Connection.svelte';
  import {restoreDelivery} from './deliveryState';
  import Setup from './Setup.svelte';
  import Live from './Live.svelte';
  import TestHistory from './History.svelte';
  import Results from './Results.svelte';
  import Analysis from './Analysis.svelte';
  import {statusOf,type Catalog,type Adapter,type Session,type Slot,type Trace,type RunEvent,type Request,type Lang} from './model';
  import {learn,advance,newClock,finish,type History as TimingHistory,type HistoryRow,type Clock} from './forecast';
  import {defaultTarget,defaultGap} from './smoothness';
  import {initialControls} from './model';
  let controls=initialControls(),changingPause=false,discarding=false;
  let initialRun='',fpsGoal=defaultTarget,gapLimit=defaultGap;
  let historyData:TimingHistory=new Map(),clock:Clock|undefined;
  let forecastGeneration=0;
  async function refreshTimings(source:Catalog){
    const generation=++forecastGeneration;
    try{
      const rows=await invoke<HistoryRow[]>('timing_history');
      if(generation===forecastGeneration)historyData=learn(rows,source);
    }catch{/* Historical times are optional on a new or older installation. */}
  }
  type Page='setup'|'history'|'analysis'|'running'|'result';
  let page:Page='setup',lang:Lang=localStorage.getItem('studio-language')==='tr'?'tr':'en';
  $: t=lang==='tr'?(tr:string,_en:string)=>tr:(_tr:string,en:string)=>en;
  $: nav=[{key:'setup' as const,text:t('Testler','Tests'),icon:LayoutGrid},{key:'history' as const,text:t('Geçmiş','History'),icon:History},{key:'analysis' as const,text:t('Kare analizi','Frame analysis'),icon:ChartNoAxesColumn}];
  let catalog:Catalog|undefined, adapters:Adapter[]=[], sessions:Session[]=[],runs:Trace[]=[],result:Session|undefined;
  let loading=false,scanning=true,busy=false,opening=false,problem='',closing=false,phase='prepare',index=0,suite='',archived=false;
  let bootError='',noticeId=0;
  let moreOpen=false,moreButton:HTMLButtonElement,moreArea:HTMLDivElement;
  let panelAddress='',connecting=false,missingPanel=false,connectionRevision=0;
  function configurePanel(){
    moreOpen=false;problem='';connecting=true;
  }
  function panelSaved(url:string){
    panelAddress=url;missingPanel=!url;connectionRevision++;
  }
  let stages:Slot[]=[],pickedSuite='',skipped=0,area:HTMLElement;
  let fromHistory=false,repairOnly=false,historyOffset=0,phaseMs=0;
  let selected:number[]=[], repairs:Set<number>|null=null;
  let phaseLabels:Record<string,string>;
  $: phaseLabels={prepare:t('Test hazırlanıyor','Preparing benchmark'),step:t('Uygulama açılıyor','Opening application'),warmup:t('Isınma','Warming up'),measure:t('Ölçüm sürüyor','Measuring'),finalizing:t('Kaydediliyor','Saving'),cancel:t('Durduruluyor','Stopping')};
  $: queue=repairs?stages.filter(s=>repairs?.has(s.number)):stages;
  $: active=stages[index-1];
  $: messages= new Map([['missing_engine',t('Benchmark Studio motoru bulunamadı. Bu uygulamayı benchmark-studio.exe yanına yerleştirin.','Place this application next to benchmark-studio.exe.')],
    ['invalid_fps_config',t('Paketin fps.json ayarı geçersiz. Yöneticiniz ayarı düzelttikten sonra uygulamayı yeniden açın.','Invalid fps.json setting. Restart the app once your administrator has corrected the setting.')],
    ['invalid_timing',t('Isınma, ölçüm ve görüntü alma sürelerini kontrol edin.','Check the warm-up, measurement and screenshot times.')],
    ['invalid_selection',t('Seçim artık geçerli değil. Geçmişi yenileyin.','Selection is no longer valid. Refresh history.')],
    ['invalid_scenario_policy',t('Senaryo ayarı okunamadı. scenario-policy.json dosyasını ve istemci sürümünü kontrol edin.','Could not load the scenario policy. Check scenario-policy.json and the client version.')],
    ['locked',t('Bu oturum değiştirilemez.','This session cannot be changed.')],
    ['busy',page==='result'?t('Gönderimin tamamlanmasını bekleyin.','Wait for the upload to finish.'):t('Önce devam eden testi durdurun.','Stop the current test first.')],
    ['panel_address',t('Dashboard bağlantı ayarlarını kontrol edin.','Check your dashboard connection settings.')],
    ['missing_chrome',t('Chrome eksik. Start Benchmark Studio.cmd ile kurulumu tamamlayın.','Chrome is missing. Run Start Benchmark Studio.cmd to finish setup.')],
    ['missing_java',t('Java eksik. Start Benchmark Studio.cmd ile kurulumu tamamlayın.','Java is missing. Run Start Benchmark Studio.cmd to finish setup.')],
    ['results_read_only',t('Sonuç klasörüne yazılamıyor. İstemciyi yazılabilir bir klasöre çıkarın.','Cannot write results. Extract the client to a writable folder.')],
    ['panel_preference',t('Bu istemci için kaydedilen Dashboard adresi geçersiz. Kayıtlı adresi kontrol edin.','The saved dashboard address for this client is invalid. Check the saved address.')],
    ['panel_failed',t('Dashboard açılamadı. Tarayıcıyı ve istemci dosyalarını kontrol edin.','Could not open the dashboard. Check your browser and client files.')],
    ['empty',t('Henüz yerel sonuç yok.','No local results yet.')],
    ['unsupported_report',t('Rapor biçimi desteklenmiyor.','Unsupported report format.')]]);
  function fail(e:unknown){noticeId++;problem=String(e)||'Error'}
  function switchLanguage(){
    lang=lang==='tr'?'en':'tr';
    localStorage.setItem('studio-language',lang);
    moreOpen=false;
    moreButton.focus();
  }
  async function scan(){
    scanning=true;
    try{adapters=await invoke<Adapter[]>('graphics')}catch{adapters=[]}finally{scanning=false}
  }
  async function boot(){
    problem='';bootError='';loading=true;void scan();
    try{catalog=await invoke<Catalog>('inventory');void refreshTimings(catalog)}catch(e){bootError=String(e)||'Error'}finally{loading=false}
  }
  async function go(next:Page,id='',runId=''){
    if(busy||loading)return;
    problem='';page=next;pickedSuite=id;initialRun=runId;if(area)area.scrollTop=0;
    if(next!=='analysis')runs=[];
    if(next==='setup'&&!catalog){await boot();return}
    loading=true;
    try{
      if(next==='history'){
        sessions=[];
        sessions=(await invoke<{sessions:Session[]}>('history')).sessions.map(restoreDelivery);
      }
      if(next==='analysis'){
        runs=[];
        const data=await ((id&&snapshot?.catch(()=>invoke<Snapshot>('readings',{suite:id})))||invoke<Snapshot>('readings',{suite:id||null}));
        runs=data.runs;skipped=data.skipped;
      }
    }catch(e){fail(e)}finally{loading=false}
  }
  function dismissOutside(event:Event){
    if(moreOpen && event.target instanceof Node && !moreArea.contains(event.target))moreOpen=false;
  }
  async function open(view:string, suiteId?:string){
    if(moreOpen)moreButton.focus();
    moreOpen=false;
    if(busy||opening)return;
    if(problem.startsWith('panel_')||problem==='empty')problem='';
    opening=true;
    try{await invoke('open_view',{view,lang,...(suiteId?{suite:suiteId}:{})})}
    catch(e){
      if(['panel_address','panel_preference'].includes(String(e)))configurePanel();
      else fail(e);
    }
    finally{opening=false}
  }
  type Snapshot={runs:Trace[],skipped:number,timings?:HistoryRow[]};
  let snapshot:Promise<Snapshot>|undefined;
  function showResult(s:Session,elapsed?:Clock){
    clock=elapsed;
    snapshot=s.suiteId&&s.slots.some(x=>['complete','partial'].includes(x.status))?
      invoke<Snapshot>('readings',{suite:s.suiteId}):undefined;
    if(snapshot){
      const generation=++forecastGeneration;
      snapshot.then(data=>{
        if(!catalog||generation!==forecastGeneration)return;
        if(data.timings)historyData=learn(data.timings,catalog);
        else if(elapsed)void refreshTimings(catalog);
      }).catch(()=>{/* Outcome displays the read error. */});
    }else if(elapsed&&catalog)void refreshTimings(catalog);
    if(page==='history'){fromHistory=true;historyOffset=area.scrollTop}
    selected=[];result=s;page='result';area.scrollTop=0;
  }
  async function back(){
    await go(fromHistory?'history':'setup');
    if(fromHistory){await tick();area.scrollTop=historyOffset}
  }
  function returnToSession(){
    if(!result||loading)return;
    page='result';runs=[];problem='';area.scrollTop=0;
  }
  function update(e:RunEvent){
    if(clock){advance(clock,e,stages,performance.now());clock=clock}
    if(e.type==='controls')controls.hotkey=!!e.hotkey;
    else if(e.type==='controlWarning'){
      if(e.reason==='power')controls.powerWarning=true;
      else if(e.reason==='lock')controls.lockWarning=true;
      else fail(t('Kısayol işlenemedi. Duraklat düğmesini kullanın.','Shortcut failed. Use the Pause button.'));
    }else if(e.type==='pauseRequest')controls.manual=!!e.manual;
    else if(e.type==='interrupted'){
      if(e.number&&stages[e.number-1])stages[e.number-1].status='pending';
      controls.retry=true;phaseMs=0;
    }else if(e.type==='paused'){
      controls={...controls,paused:true,locked:!!e.locked,manual:!!e.manual,retry:!!e.retry};
      index=e.number||0;phaseMs=0;
    }else if(e.type==='resumed'){
      controls={...controls,paused:false,locked:false,manual:false,retry:false};
      phase='step';
    }else if(e.type==='plan'){
      stages=(e.pairs||[]).map((s,i)=>({...s,number:i+1,status:'pending',targetName:catalog?.targets.find(a=>a.id===s.targetId)?.name}));
      suite=e.sessionPath?.match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i)?.[0]||'';
    }else if(e.type==='suiteSaved'){archived=true;suite=e.id||suite}
    else if(e.type==='step'){index=e.number||0;phase='step';phaseMs=0;if(stages[index-1]) stages[index-1].status='running'}
    else if(['warmup','measure','finalizing'].includes(e.type)){phase=e.type;phaseMs=e.durationMs||0}
    else if(['saved','restored','deferred','stepFailed'].includes(e.type)){
      const i=(e.number||index)-1;
      if(stages[i]) stages[i]={...stages[i],status:statusOf(e),fps:e.fps,reason:e.reason};
    }
  }
  async function start(request:Request){
    if(busy||opening||loading||scanning)return;
    const ids=request.mode==='bench'?request.targets:result?.slots.filter(s=>request.mode==='resume'||request.slots.includes(s.number)).map(s=>s.targetId);
    const kinds=catalog?.targets.filter(target=>ids?.includes(target.id)).map(target=>target.kind)||[];
    busy=true;
    try{await invoke('check_system',{web:kinds.includes('web'),java:kinds.includes('java')})}
    catch(e){busy=false;fail(e);return}
    const previous=page,previousClock=clock;
    controls=initialControls();changingPause=false;discarding=false;
    if(request.mode==='bench')fromHistory=false;
    phaseMs=0;repairs=request.mode==='repair'&&!result?.archived?new Set(request.slots):null;
    area.scrollTop=0;
    busy=true;closing=false;problem='';page='running';phase='prepare';archived=false;index=0;suite='';stages=[];
    const began=new Date().toISOString();
    const timer=newClock(request,performance.now());
    clock=timer;
    const events=new Channel<RunEvent>();events.onmessage=update;
    try{
      const outcome=await invoke<{code:number;cancelled:boolean;message:string;discarded?:boolean;discardFailed?:boolean}>('start',{request,events});
      finish(timer,performance.now());
      if(outcome.discarded||(!stages.length&&discarding&&outcome.cancelled&&!outcome.discardFailed&&!outcome.message)){
        page=previous;clock=previousClock;
        fail('discarded');
        return;
      }
      if(outcome.discardFailed||discarding&&outcome.cancelled){
        fail(t('İptal edildi ancak tüm yeni kayıtların silindiği doğrulanamadı. Geçmişi kontrol edin.','Stopped, but not all new results could be discarded. Check History.'));
      }

      if(outcome.message)problem=outcome.message;
      if(stages.length){
        const slots=stages.map(s=>s.status==='running'?{...s,status:outcome.cancelled?'cancelled':'failed'}:s);
        // Recover the persisted plan after Stop, including unstarted runs and retry restrictions.
        let updated:Session|undefined;
        if(suite && (request.mode!=='bench'||outcome.cancelled)){
          try{
            const history=await invoke<{sessions:Session[]}>('history');
            updated=history.sessions.map(restoreDelivery).find(s=>s.suiteId===suite);
          }catch(e){fail(e)}
          if(updated){
            for(const slot of updated.slots){
              const measured=slots[slot.number-1];
              if(slot.status==='complete'&&measured?.status==='complete')slot.fps=measured.fps;
            }
          }
        }
        showResult(updated??{suiteId:suite,startedUtc:began,slots,archived,requireAllScenarios:catalog?.requireAllScenarios},timer);
      }else{
        page=previous;clock=previousClock;
        if(!outcome.cancelled&&!problem)problem=t('Test başlatılamadı.','The benchmark could not start.');
      }
    }catch(e){fail(e);page=previous;clock=previousClock}finally{busy=false;closing=false}
  }
  async function pause(){
    if(changingPause||closing||!busy)return;
    changingPause=true;
    const paused=!controls.manual;
    try{await invoke('pause',{paused});controls.manual=paused}
    catch(e){fail(e)}finally{changingPause=false}
  }
  async function cancel(discard:boolean){
    if(closing)return;closing=true;discarding=discard;
    try{await invoke('cancel',{discard})}catch(e){closing=false;discarding=false;fail(e)}
  }
  onMount(()=>{
    void boot();
    void invoke<string>('upload_target').then(url=>{
      if(!connectionRevision)panelAddress=url;
    }).catch(()=>{if(!connectionRevision)missingPanel=true});
    const onBusy=()=>fail('busy');
    const keys=(e:KeyboardEvent)=>{
      if(moreOpen&&e.key==='Escape'){
        moreOpen=false;
        moreButton.focus();
      }else if(problem&&e.key==='Escape'&&!document.querySelector('dialog[open]'))problem='';
      if(busy&&(e.key==='F5'||(e.ctrlKey&&e.key.toLowerCase()==='r')))e.preventDefault();
    };
    window.addEventListener('studio-busy',onBusy);
    window.addEventListener('keydown',keys);
    return ()=>{window.removeEventListener('studio-busy',onBusy);window.removeEventListener('keydown',keys)};
  });
  $: document.documentElement.lang=lang;
</script>

<svelte:window on:pointerdown={dismissOutside} on:focusin={dismissOutside}/>
<header>
  <div class="brand row"><img src={icon} alt="" width="34" height="34"/>Benchmark Studio</div>
  <nav aria-label={t('Ana menü','Main navigation')}>
    {#each nav as n}
      <button disabled={busy||loading} aria-current={(page===n.key||((n.key===(fromHistory?'history':'setup'))&&['running','result'].includes(page)))?'page':undefined} on:click={()=>go(n.key)}>
        <svelte:component this={n.icon} size={17}/>{n.text}
      </button>
    {/each}
  </nav>
  <div class="row tools">
    <button class="dashboard" disabled={busy||opening||loading} on:click={()=>missingPanel?configurePanel():open('dashboard')}>{missingPanel?t('Panel bağla','Connect dashboard'):t('Dashboard’a git','Go to dashboard')}<ArrowUpRight size={17}/></button>
    <div class="more" bind:this={moreArea}>
      <button class="icon" bind:this={moreButton} disabled={busy||opening||loading} aria-expanded={moreOpen}
        aria-label={t('Diğer işlemler','More actions')} title={t('Diğer işlemler','More actions')} on:click={()=>moreOpen=!moreOpen}>
        <Ellipsis size={19}/>
      </button>
      {#if moreOpen}
        <div class="more-actions">
          <button on:click={()=>open('results')}><FolderOpen size={16}/>{t('Sonuç klasörü','Results folder')}</button>
          <button on:click={configurePanel}><ArrowUpRight size={16}/>{t('Dashboard bağlantısı','Dashboard connection')}</button>
          <button on:click={switchLanguage}><Languages size={16}/>{t('Switch to English','Türkçeye geç')}</button>
        </div>
      {/if}
    </div>
  </div>
</header>
{#if connecting}
  <Connection {lang} current={panelAddress} saved={panelSaved} close={()=>{connecting=false;moreButton.focus()}}/>
{/if}
{#if problem}
  {#key noticeId}
    <Snackbar {lang} message={problem==='discarded'?t('Test iptal edildi. Bu çalıştırmanın sonuçları saklanmadı.','Benchmark cancelled. Results from this run were discarded.'):messages.get(problem)||problem} info={['empty','busy','discarded'].includes(problem)} dismiss={()=>problem=''}/>
  {/key}
{/if}
<main bind:this={area}>
  {#if loading}<div class="empty" role="status">{page==='analysis'?t('Yerel ölçümler doğrulanıyor…','Verifying local measurements…'):t('Yükleniyor…','Loading…')}</div>{/if}
  {#if catalog}
    <div hidden={page!=='setup'||loading}><Setup {historyData} {catalog} {lang} {adapters} {scanning} {scan} {start} {open} {opening}/></div>
  {:else if !loading&&page==='setup'&&bootError}
    <div class="empty" role="alert">
      <CircleAlert size={22}/>{messages.get(bootError)||bootError}
      {#if bootError!=='invalid_fps_config'}<button on:click={boot}><RefreshCw size={16}/>{t('Yeniden dene','Try again')}</button>{/if}
    </div>
  {/if}
  {#if !loading && page==='running'}
    <Live {clock} {historyData} stages={queue} {catalog} {lang} {active} {closing} {cancel} {controls} {pause} {changingPause} {phaseMs} repairing={!!repairs} title={phaseLabels[closing?'cancel':phase]}/>
  {:else if !loading && page==='history'}
    <TestHistory {sessions} {catalog} {lang} bind:repairOnly choose={showResult} refresh={()=>go('history')}/>
  {:else if !loading && page==='result'&&result}
    <div class="narrow"><Results {configurePanel} {connectionRevision} {panelAddress} {fpsGoal} {gapLimit} {snapshot} {clock} bind:session={result} bind:sending={busy} {catalog} {lang} bind:selected {fromHistory} {start} {open} inspect={(id,run)=>go('analysis',id,run)} {back}/></div>
  {:else if !loading && page==='analysis'}
    {#if pickedSuite&&result}<button class="plain return-link" on:click={returnToSession}><ArrowLeft size={16}/>{t('Test sonucuna dön','Back to test result')}</button>{/if}
    {#if runs.length}<Analysis {initialRun} bind:fpsGoal bind:threshold={gapLimit} {lang} {runs} {skipped} {catalog} {open} filtered={!!pickedSuite} reset={()=>go('analysis')}/>
    {:else}<div class="empty"><ChartNoAxesColumn/>{t('Bu görünümde ölçüm bulunamadı.','No measurements available here.')}
      {#if pickedSuite}<button on:click={()=>go('analysis')}>{t('Tüm yerel ölçümler','All local measurements')}</button>{/if}</div>{/if}
  {/if}
</main>
