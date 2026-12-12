<script lang="ts">
  import {onMount} from 'svelte';
  import {invoke} from '@tauri-apps/api/core';
  import {Globe, X} from '@lucide/svelte';
  import type {Lang} from './model';
  export let lang:Lang;
  export let current:string;
  export let close:()=>void;
  export let saved:(url:string)=>void;
  let dialog:HTMLDialogElement;
  let address=current, working=false, tested='', error='';
  $: t=lang==='tr'?(tr:string,_en:string)=>tr:(_tr:string,en:string)=>en;
  let overridden=false,confirmReset=false;
  type PanelState={destination:string;overridden:boolean};
  onMount(()=>{
    dialog.showModal();
    void invoke<PanelState>('panel_state',{reset:false}).then(state=>overridden=state.overridden).catch(()=>{});
  });
  async function resetAddress(){
    if(working)return;
    if(!confirmReset){confirmReset=true;return}
    working=true;error='';
    try{
      const state=await invoke<PanelState>('panel_state',{reset:true});
      saved(state.destination);
      dialog.close();
    }catch{error=t('Kayıtlı adres kaldırılamadı.','Could not remove the saved address.')}
    finally{working=false}
  }
  async function verify(save:boolean){
    if(working||confirmReset||!address.trim())return;
    error='';working=true;tested='';
    try{
      const url=await invoke<string>('panel_connection',{address:address.trim(),save});
      if(save){saved(url);dialog.close()}
      else tested=url;
    }catch(e){
      error=String(e)==='panel_address'?t('Kullanıcı bilgisi, sorgu veya # içermeyen bir HTTP ya da HTTPS adresi girin.','Enter an HTTP or HTTPS address without credentials, a query or a fragment.'):
        String(e)==='panel_preference'?t('Adres bu kullanıcı için kaydedilemedi.','Could not save the address for this user.'):
        t('Dashboard doğrulanamadı. Adresi ve ağ bağlantısını kontrol edin.','Could not verify the dashboard. Check the address and network connection.');
    }finally{working=false}
  }
</script>
<dialog bind:this={dialog} aria-labelledby="connect-title" on:close={close} on:cancel={e=>{if(working)e.preventDefault()}}>
  <form on:submit|preventDefault={()=>verify(true)}>
    <div class="row"><Globe class="accent" size={20}/><h2 id="connect-title" class="grow">{t('Dashboard bağlantısı','Dashboard connection')}</h2>
      <button type="button" class="icon" disabled={working} aria-label={t('Kapat','Close')} on:click={()=>dialog.close()}><X size={16}/></button>
    </div>
    <p>{t('İsteğe bağlı. Adres bu Windows kullanıcısı ve istemci için kaydedilir. Sonuçları göndermek için ayrıca onay vermeniz gerekir.','Optional. The address is saved for this Windows user and client. Results stay local until you choose to send them.')}</p>
    <label>{t('Dashboard adresi','Dashboard address')}
      <input type="url" required maxlength="2048" placeholder="https://example.org/studio/" spellcheck="false" autocomplete="off"
        bind:value={address} disabled={working} on:input={()=>{tested='';error='';confirmReset=false}} aria-describedby="connection-status"/>
    </label>
    <div id="connection-status" class:amber={!!error} class:accent={!!tested} role="status">
      {working?t('Bağlantı denetleniyor…','Checking connection…'):error|| (tested?t('Dashboard yanıt verdi. Kaydetmek için adresi onaylayın.','Dashboard responded. Confirm the address to save it.'):t('Bağlantı testi ölçüm veya kimlik bilgisi göndermez.','The test sends no results or credentials.'))}
    </div>
    {#if overridden}
      {#if confirmReset}
        <p role="status">{t('Kayıtlı adres kaldırılacak. Varsa paket adresi kullanılacak. Yerel sonuçlar korunacak.','Remove the saved address and use the package default if available? Local results will be kept.')}</p>
      {/if}
      <div class="row">
        <button type="button" class="plain" disabled={working} on:click={resetAddress}>{confirmReset?t('Kaldırmayı onayla','Confirm removal'):t('Kayıtlı adresi kaldır','Remove saved address')}</button>
        {#if confirmReset}<button type="button" disabled={working} on:click={()=>confirmReset=false}>{t('İptal','Cancel')}</button>{/if}
      </div>
    {/if}
    <div class="row actions" hidden={confirmReset}>
      <button type="button" disabled={working||!address.trim()} on:click={()=>verify(false)}>{t('Bağlantıyı test et','Test connection')}</button>
      <button class="primary" type="submit" disabled={working||!address.trim()}>{t('Doğrula ve kaydet','Verify and save')}</button>
    </div>
  </form>
</dialog>
<style>
  dialog{margin:auto;width:min(480px,92vw);padding:0;border:1px solid var(--line);border-radius:16px;color:var(--fg);background:var(--surface)}
  dialog::backdrop{background:rgb(3 9 15 / .76)}
  form{display:grid;gap:16px;padding:22px}
  label{display:grid;gap:7px;font-weight:600}
  input{min-width:0;width:100%;padding:11px;background:var(--bg);color:inherit;border:1px solid var(--line);border-radius:8px;font:inherit}
  p,#connection-status{font-size:13px;line-height:1.45}
  p{color:var(--sub)}
  .actions{justify-content:flex-end;flex-wrap:wrap}
  .actions[hidden]{display:none}
</style>
