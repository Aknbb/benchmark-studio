<script lang="ts">
  import {onMount,onDestroy} from 'svelte';
  import {publishedRun,recordDelivery,rememberWait,secondsLeft,saveOutcome} from './deliveryState';
  import {CloudUpload, CircleAlert, CircleCheck, RefreshCw} from '@lucide/svelte';
  import type {Session, Lang, Delivery, Trace} from './model';
  import {invoke} from '@tauri-apps/api/core';
  export let session:Session;
  export let lang:Lang;
  export let sending:boolean;
  export let configurePanel:()=>void;
  export let panelAddress:string;
  export let open:(v:string,runId?:string)=>void;
  export let snapshot:Promise<{runs:Trace[]}>|undefined;
  let firstRun='',refreshing=false,refreshError=false,refreshed=false;
  let remaining=0,waitTimer:ReturnType<typeof setInterval>|undefined;
  let disposed=false;
  const waitKey=()=>session.suiteId+'|'+destination;
  function watchWait(){
    if(disposed)return;
    clearInterval(waitTimer);
    remaining=secondsLeft(waitKey());
    if(!remaining)return;
    error='upload_cooldown';
    waitTimer=setInterval(()=>{
      remaining=secondsLeft(waitKey());
      if(!remaining){clearInterval(waitTimer);error='retry_ready'}
    },1000);
  }
  onDestroy(()=>{disposed=true;clearInterval(waitTimer)});
  $: if(snapshot) snapshot.then(data=>firstRun=data.runs.find(r=>r.status==='complete')?.id||data.runs[0]?.id||'').catch(()=>{firstRun=''});
  let destination='',error='',checking=false;
  $: t=lang==='tr'?(tr:string,_en:string)=>tr:(_tr:string,en:string)=>en;
  $: receipt=session.delivery;
  $: visibleRun=publishedRun(receipt,firstRun);
  $: message=explain(error,lang);
  function explain(error:string,lang:Lang){
    const [code]=error.split(':');
    const tr=lang==='tr';
    switch(code){
      case 'connection_failed':case 'upload_timeout':
        return tr?'Panele ulaşılamadı. Adresi ve ağ bağlantısını kontrol edin.':'Could not reach the dashboard. Check the address and connection.';
      case 'upload_configuration_invalid':case 'machine_enrollment_invalid_url':
        return tr?'Dashboard bağlantısını ayarlayın veya sonucu bu bilgisayarda saklayın.':'Connect a dashboard or keep the result on this computer.';
      case 'upload_destination_changed':
        return tr?'Hedef değişti. Yeni adresi kontrol edip yeniden gönderin.':'The destination changed. Check the new address before retrying.';
      case 'machine_enrollment_unavailable':case 'pairing_requires_https':
        return tr?'Panel bu ağdan otomatik kayda izin vermiyor. Panel güncellemesini ve izin verilen ağları kontrol edin.':'Automatic registration is unavailable on this network. Check the dashboard update and allowed networks.';
      case 'machine_authorization_required':case 'authorization_changed':case 'enrollment_conflict':
        return tr?'Panel bu bilgisayarın gönderim yetkisini reddetti. Yöneticiye başvurun.':'The dashboard rejected this computer’s upload permission. Contact the administrator.';
      case 'machine_credential_unreadable':case 'machine_credential_save_failed':
        return tr?'Windows bu kullanıcı için gönderim yetkisini okuyamadı veya kaydedemedi.':'Windows could not read or save upload credentials for this user.';
      case 'upload_cooldown':return tr?'Gönderim sınırına ulaşıldı.':'Upload limit reached.';
      case 'retry_ready':return tr?'Bekleme süresi doldu. Yeniden gönderebilirsiniz.':'Wait complete. You can retry now.';
      case 'uploads_closed':
        return tr?'Yönetici sonuç alımını durdurdu.':'The administrator has paused uploads.';
      case 'outside_upload_window':case 'sprint_upload_expired':case 'sprint_not_started':
        return tr?'Bu test dönemi şu anda sonuç kabul etmiyor.':'This benchmark period is not accepting results right now.';
      case 'sprint_context_required':case 'sprint_unknown':case 'sprint_package_mismatch':case 'sprint_catalog_mismatch':case 'sprint_inputs_mismatch':
        return tr?'Paket paneldeki test dönemiyle eşleşmiyor.':'The package does not match the benchmark period on this dashboard.';
      case 'enrollment_rate_limited':case 'machine_credential_busy':case 'upload_busy':
        return tr?'Gönderim şu anda meşgul. Biraz sonra yeniden deneyin.':'Upload is busy. Try again shortly.';
      case 'too_large':
        return tr?'Sonuç ZIP’i 256 MiB gönderim sınırını aşıyor.':'The results ZIP exceeds the 256 MiB upload limit.';
      case 'invalid_result_path':case 'result_unreadable':
        return tr?'Sonuç ZIP’ini ve Geçmiş’teki gönderim durumunu kontrol edin.':'Check the results ZIP and refresh the upload status in History.';
      default:
        return tr?'Teslim doğrulanamadı. Paneli ve istemci güncellemesini kontrol edin.':'Delivery could not be confirmed. Check the dashboard and client update.';
    }
  }
  async function readTarget(){
    checking=true;
    destination='';
    try{destination=await invoke<string>('upload_target');watchWait()}
    catch(e){error=String(e)}
    finally{checking=false}
  }
  onMount(()=>{if(!session.sent)void readTarget()});
  async function refreshPublication(){
    if(!receipt||refreshing||receipt.destination!==panelAddress)return;
    refreshing=true;refreshError=false;refreshed=false;
    try{
      const status=await invoke<Pick<Delivery,'publishedCount'|'firstPublishedRunId'>>('refresh_publication',
        {suite:session.suiteId,destination:receipt.destination});
      const n=status.publishedCount;
      if(n===null||!Number.isInteger(n)||n<0||n>receipt.count)throw Error();
      session=recordDelivery(session,{...receipt,publishedCount:n,firstPublishedRunId:status.firstPublishedRunId||null});
      refreshed=true;
    }catch{refreshError=true}
    finally{refreshing=false}
  }
  async function send(){
    if(sending||checking||remaining||session.sent)return;
    if(!destination){error='';await readTarget();return}
    sending=true;error='';
    try{
      const delivered=await invoke<Omit<Delivery,'destination'>>('upload_suite',{suite:session.suiteId,destination});
      session=recordDelivery(session,{...delivered,destination});
    }catch(e){
      error=String(e);
      saveOutcome(session.suiteId,error);
      if(error.startsWith('upload_cooldown:'))rememberWait(waitKey(),Number(error.split(':')[1]));
      await readTarget();
    }finally{sending=false}
  }
</script>
<section class="panel row delivery" class:failed={!!error} class:delivered={session.sent} aria-busy={sending}>
  {#if session.sent}<CircleCheck class="accent" size={24}/>
  {:else if error}<CircleAlert class="amber" size={24}/>
  {:else}<CloudUpload class="accent" size={24}/>{/if}
  <div class="grow" role="status">
    {#if session.sent}
      <h2>{receipt?.duplicate?t('Panel bu sonucu daha önce aldı','Already received by the dashboard'):t('Dashboard’a gönderildi','Sent to dashboard')}</h2>
      {#if receipt}
        <small>{receipt.count} {t('ölçüm alındı',receipt.count===1?'measurement received':'measurements received')}{#if receipt.publishedCount!=null}{' · '}{receipt.publishedCount} {t('ölçüm yayında','published')}{/if}</small>
        {#if !receipt.receiptSaved}<small class="amber">{t('Panel teslimi doğruladı. Yerel makbuz dosyası kaydedilemedi.','Delivery confirmed. Could not save the local receipt file.')}</small>{/if}
        {#if receipt.publishedCount===0}<small>{t('Panel sonucu aldı. Henüz yayımlanmadı.','Received by the dashboard. Not yet published.')}</small>{/if}
        {#if receipt.publishedCount===null}<small>{t('Yayın durumu bilinmiyor.','Publication status unknown.')}</small>{/if}
        {#if refreshError}<small class="amber">{t('Yayın durumu yenilenemedi. Son bilinen durum gösteriliyor.','Could not refresh publication. Showing the last known status.')}</small>
        {:else if refreshed}<small>{t('Yayın durumu güncellendi.','Publication status updated.')}</small>
        {:else if receipt.publishedCount!=null}<small>{t('Yayın bilgisi son kontrole aittir.','Publication reflects the last check.')}</small>{/if}
      {/if}
    {:else if error}
      <h2>{t('Sonuç bu bilgisayarda kayıtlı','Result saved on this computer')}</h2>
      <small>{message}</small>
      {#if remaining}<small role="timer" aria-live="off">{t('Kalan süre','Time remaining')} · {Math.floor(remaining/60)}:{String(remaining%60).padStart(2,'0')}</small>{/if}
    {:else}
      <h2>{sending?t('Sonuç gönderiliyor','Sending result'):t('Sonuç paketi hazır','Results archive ready')}</h2>
      <small>{t('Bu bilgisayar ilk gönderimde otomatik kaydolur.','This computer registers automatically on the first upload.')}</small>
    {/if}
    {#if receipt?.destination||destination}<span class="code">{receipt?.destination||destination}</span>{/if}
  </div>
  {#if session.sent && receipt && panelAddress && receipt.destination===panelAddress}
    <div class="publication-actions">
      {#if receipt.publishedCount}
        <button disabled={refreshing} on:click={()=>open('measurement',visibleRun||undefined)}>{visibleRun?t('Yayımlanan ölçümü aç','Open published measurement'):t('Ölçümleri aç','Open measurements')}</button>
      {/if}
      <button class="plain" disabled={refreshing} on:click={refreshPublication}><RefreshCw size={14}/>{refreshing?t('Denetleniyor…','Checking…'):t('Yayın durumunu yenile','Refresh publication')}</button>
    </div>
  {:else if !session.sent && !destination && error && !checking}
    <button on:click={configurePanel}>{t('Panel bağla','Connect dashboard')}</button>
  {:else if !session.sent}
    <button class="primary" disabled={checking||sending||remaining>0} on:click={send}>
      {#if error}<RefreshCw size={16}/>{/if}
      {sending?t('Gönderiliyor…','Sending…'):checking?t('Adres okunuyor…','Checking address…'):
        error?(destination?t('Yeniden gönder','Retry upload'):t('Adresi yenile','Refresh address')):t('Dashboard’a gönder','Send to dashboard')}
    </button>
  {/if}
</section>
<style>
  .delivery{gap:15px;padding:15px 19px;margin-bottom:16px}
  .publication-actions{display:grid;gap:4px}
  .delivery .grow{min-width:0}
  @media(max-width:800px){.delivery{flex-wrap:wrap}.delivery .grow{flex:1 1 260px}}
  .delivered{background:#1c2d27;border-color:#374f40}
  .failed{background:#30291f;border-color:#675039}
  .code{display:block;margin-top:4px;color:var(--sub)}
</style>
