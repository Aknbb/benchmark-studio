<script lang="ts">
  import {onMount} from 'svelte';
  import {Info,CircleAlert,X} from '@lucide/svelte';
  import type {Lang} from './model';

  export let lang:Lang;
  export let message:string;
  export let info:boolean;
  export let dismiss:()=>void;
  let timer:number|undefined;
  let hovered=false,focused=false;
  let remaining=7000,started=0;

  // Keep important errors available until dismissed. Time only the informational notices.
  function updateTimer(){
    if(!info)return;
    if(hovered||focused){
      if(timer!==undefined){
        window.clearTimeout(timer);
        remaining-=performance.now()-started;
        timer=undefined;
      }
    }else if(timer===undefined){
      started=performance.now();
      timer=window.setTimeout(dismiss,Math.max(remaining,1000));
    }
  }
  onMount(()=>{
    updateTimer();
    return ()=>window.clearTimeout(timer);
  });
</script>

<div class="snackbar" role="group" aria-label={lang==='tr'?'Bildirim':'Notification'} class:info
  on:pointerenter={()=>{hovered=true;updateTimer()}} on:pointerleave={()=>{hovered=false;updateTimer()}}
  on:focusin={()=>{focused=true;updateTimer()}} on:focusout={()=>{focused=false;updateTimer()}}>
  {#if info}<Info size={19}/>{:else}<CircleAlert size={19}/>{/if}
  <span role={info?'status':'alert'} aria-atomic="true">{message}</span>
  <button class="icon" on:click={dismiss} aria-label={lang==='tr'?'Bildirimi kapat':'Dismiss notification'}><X size={16}/></button>
</div>

<style>
  .snackbar{position:fixed;z-index:4;left:50%;transform:translateX(-50%);bottom:84px;width:max-content;max-width:min(480px,calc(100vw - 32px));display:flex;align-items:center;gap:11px;padding:8px 9px 8px 16px;border-radius:12px;background:#27323e;border:1px solid #526070;color:var(--amber);box-shadow:0 8px 26px #0006}
  .info{color:#9bccf4}
  span{color:var(--fg);font-size:14px;line-height:1.5;overflow-wrap:anywhere;max-height:32vh;overflow:auto;white-space:pre-line}
  @media(max-height:660px){.snackbar{bottom:64px}}
  @media(prefers-reduced-motion:no-preference){.snackbar{animation:appear .16s ease-out}}
  @keyframes appear{from{opacity:0;transform:translate(-50%,6px)}}
</style>
