// Run after 'pnpm build'. No network or actual measurement is required.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { checkParcelLab } from './parcel-lab.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.MAPBENCH_TEST_PLAYWRIGHT || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.MAPBENCH_TEST_CHROME || undefined });
const page = await browser.newPage({viewport:{width:1160,height:840},deviceScaleFactor:Number(process.env.STUDIO_SCALE||1.75),locale:'tr-TR'});
const errors = [];
page.setDefaultTimeout(4000);
page.on('pageerror', e => errors.push(e.message));
page.on('console', msg => { if(msg.type()==='error')errors.push(msg.text()) });
const button = name => page.getByRole('button',{name, exact:true});
const shot = async name => {
  await page.mouse.move(0,0);
  await page.evaluate(()=>document.fonts.ready);
  await page.evaluate(()=>Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{}))));
  if (process.env.STUDIO_SHOTS) await page.screenshot({path:path.join(process.env.STUDIO_SHOTS,'Studio-'+name+'.png')});
};
const fit = async()=>assert.ok(await page.evaluate(()=>[document.documentElement,document.querySelector('main')].every(e=>e.scrollWidth<=e.clientWidth+1)),'Content wider than window');
const data = process.env.STUDIO_SNAPSHOT ? JSON.parse(fs.readFileSync(process.env.STUDIO_SNAPSHOT,'utf8')) : null;
try {
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    const file=path.resolve('dist','.'+(url.pathname==='/'?'/index.html':url.pathname));
    if(url.hostname!=='studio.local'||!file.startsWith(path.resolve('dist')+path.sep))return route.abort();
    await route.fulfill({path:file});
  });
  await page.addInitScript(({snapshot})=>{
    const scenes=['Hafif konveyör yükü','Paket ayrıştırma','Yoğun konveyör yükü'].map((name,i)=>({
      name,translations:{en:{name:['Light conveyor load','Parcel sorting','Heavy conveyor load'][i]}},warmupMs:5000,durationMs:12000,captureMs:6000,id:['parcel-lab-light','parcel-lab-sorting','parcel-lab-stress'][i],description:'Konveyör üzerindeki paketler hedeflerine göre ayrıştırılır.',workload:'timed'
    }));
    const targets=['Conveyor Monitor (Java)','Parcel Sorter (Three.js)'].map((name,i)=>({id:'app-'+i,version:'1',name,kind:i?'web':'java',capabilities:['timed']}));
    const wide=location.search==='?wide';
    const appCount=wide?4:Number(new URLSearchParams(location.search).get('apps'));
    if(appCount>=3)targets.push({id:'app-2',name:'Route Planner',kind:'native',capabilities:['timed']});
    if(appCount===4)targets.push({id:'app-3',name:'Package Viewer (Web)',kind:'web',capabilities:['timed']});
    if(wide)targets[0].name='ConveyorDiagnosticsAndPerformanceMonitor (Java)';
    scenes.push(...targets.map((app,i)=>({...scenes[0],name:'Test '+i,id:'special-'+i,applicationId:app.id})));
    if(location.search==='?artwork'){
      scenes[0].details={Symbol:'duplicate',Other:'keep'};
      scenes[0].previewAssets=[
        {label:'Bus',detailKey:'Symbol',description:'Ground',translations:{tr:{label:'Otobüs',description:'Kara'}}},
        ...Array.from({length:11},(_,i)=>({label:'PNG '+i})),
        {label:'Missing',detailKey:'Other'}
      ];
      scenes[1].previewAssets=[{label:'One symbol'}];
    }
    const suiteId='af046970-b9cf-4a56-9644-10a89108ddf9';
    const slots=Array.from({length:6},(_,i)=>({
      number:i+1,scenarioId:scenes[i<3?0:2].id,targetId:'app-1',targetName:targets[1].name,
      gpuName:'Intel UHD Graphics',repetition:i%3+1,status:['complete','failed','complete','partial','complete','failed'][i],
      reason:[null,'target_exited_early',null,'one_or_more_measurements_unavailable',null,'target_window_not_foreground'][i]
    }));
    const runs=[1,2,3].map(n=>({id:'run'+n,status:'complete',slot:n,readyMs:1000*n,scenario:scenes[0].id,target:'app-1',targetName:targets[1].name,
      recordedUtc:'2026-02-01T12:00:0'+n+'Z',configuredDurationMs:20000,repetition:{eligible:true,repetitions:3,group:'group',repetition:n},
      targetLiveness:{status:'unresponsive',samples:2,unresponsiveSamples:2,source:'win32_window_message_pump'},
      probeChecks:[{startMs:500,endMs:550,outcome:'timeout'},{startMs:700,endMs:750,outcome:'timeout'}],
      frameTimeline:{complete:true,source:'custom',startMs:0,endMs:20000,frameMs:Array.from({length:900},(_,i)=>20*i+Math.floor(i/100)*180)}}));
    const initial=structuredClone(slots);
    window.__TAURI_INTERNALS__={transformCallback:()=>1,unregisterCallback(){},async invoke(cmd,args){
      if(location.search==='?required'){
        if(cmd==='inventory'){
          scenes[2].targetFiles={'app-0':{}};
          window.requiredIds=scenes.slice(0,3).map(s=>s.id);
          return {custom:false,requireAllScenarios:true,targets,scenarios:scenes,sets:{normal:[scenes[0].id],stress:[scenes[2].id]}};
        }
        if(cmd==='history')return {sessions:[{suiteId,startedUtc:'2026-02-01T12:01:00Z',slots,requireAllScenarios:true}]};
      }
      if(cmd==='inventory')return {custom:location.search==='?report',targets:location.search==='?report'?targets.map((app,i)=>i===0?{...app,frameReportSource:'frame'}:app):targets,scenarios:scenes,sets:{normal:scenes.slice(0,2).map(s=>s.id),stress:[scenes[2].id]}};
      if(cmd==='open_view'){
        (window.opened??=[]).push(args);
        if(window.openError)throw window.openError;
        return;
      }
      if(cmd==='artwork'){
        if(args.index===12)throw Error('missing_reference');
        if(args.id==='parcel-lab-sorting')await new Promise(resolve=>window.finishIcon=resolve);
        const png=document.createElement('canvas').toDataURL().split(',')[1];
        return Uint8Array.from(atob(png),c=>c.charCodeAt(0)).buffer;
      }
      if(cmd==='reference')throw Error('missing_reference');
      if(cmd==='graphics')return [{name:'NVIDIA GeForce GTX 1650',luid:'0x00000000_0x00000001',integrated:false},{name:'Intel(R) UHD Graphics 630',luid:'0x00000000_0x00000002',integrated:true}];
      if(cmd==='timing_history')return window.requested?targets.map(({id,version},i)=>({
        target:id,targetVersion:version,scenario:scenes[0].id,fpsMethod:'presentmon',readyMs:5000,
        runId:'previous-'+i,recordedUtc:'2026-02-01T12:00:00Z'
      })):[];
      if(cmd==='readings'&&location.search==='?single')return {runs:[{...runs[0],repetition:undefined}],skipped:0};
      if(cmd==='readings'&&slots.length===8&&slots[1].status==='failed'){
        return {runs:[runs[0],{...runs[1],status:'failed',frameTimeline:null}],skipped:0};
      }
      if(cmd==='readings')return snapshot||{runs,skipped:0};
      if(cmd==='check_system'){
        if(window.preflightError)throw window.preflightError;
        return;
      }
      if(cmd==='panel_connection'){
        if(args.address.includes('bad.test'))throw 'connection_failed';
        if(args.save)window.savedAddress=args.address;
        return args.address;
      }
      if(cmd==='upload_target')return 'http://panel.test:1234/test/';
      if(cmd==='panel_state')return {overridden:!args.reset,destination:args.reset?'':'http://panel.test:1234/test/'};
      if(cmd==='refresh_publication')return {publishedCount:1,firstPublishedRunId:'00000000-0000-0000-0000-000000000002'};
      if(cmd==='upload_suite'){
        (window.sent??=[]).push(args);
        if(window.archiveRun){
          if(window.sent.length===1)throw 'machine_enrollment_unavailable';
          return {count:6,publishedCount:0,duplicate:true,receiptSaved:true};
        }
        if(window.sent.length===1)throw 'connection_failed';
        await new Promise(resolve=>window.confirmDelivery=resolve);
        window.delivered=true;
        return {count:6,publishedCount:4,duplicate:false,receiptSaved:true};
      }
      if(cmd==='history')return {sessions:[
        {suiteId:'done',startedUtc:'2026-01-31T09:05:00Z',archived:true,sent:!!window.delivered,slots:slots.map(s=>({...s,targetName:targets[0].name,status:'complete'}))},
        {suiteId,startedUtc:'2026-02-01T12:01:00Z',slots},
        {suiteId:'locked',startedUtc:'2026-01-29T08:20:00Z',readOnly:true,slots:initial}
      ]};
      if(cmd==='start'){
        if(args.request.mode==='bench')slots.splice(0,slots.length,...structuredClone(initial));
        window.requested=args.request;
        const send=args.events.onmessage;
        window.emitRun=send;window.discard=false;
        send({type:'controls',hotkey:true});
        send({type:'plan',pairs:slots,sessionPath:'120000Z-'+suiteId});
        if(args.request.mode==='bench'){
          send({type:'saved',number:1,status:'complete',fps:61.8});
          send({type:'saved',number:2,status:'failed'});
          send({type:'saved',number:3,status:'complete',fps:59.6});
        }else if(args.request.mode==='resume'){
          for(const slot of slots)if(slot.status==='complete')send({type:'restored',...slot});
        }else{
          for(const slot of slots)if(!args.request.slots.includes(slot.number))send({type:'restored',...slot});
        }
        send({type:'step',number:args.request.mode==='resume'?2:args.request.slots?.[0]||4});
        send({type:'measure',durationMs:12000});
        await new Promise(resolve=>window.finish=resolve);
        if(window.discard)return {code:1,message:'',cancelled:true,discarded:true};
        if(window.keep){
          window.keep=false;
          slots.splice(0,slots.length,...Array.from({length:8},(_,i)=>({
            ...initial[i%initial.length],number:i+1,status:i===0?'complete':i===1?'failed':'pending',
            reason:i===1?'target_window_not_foreground':null,retryable:true,
          })));
          return {code:1,message:'',cancelled:true};
        }
        if(args.request.mode==='resume'){
          for(const slot of slots)if(slot.status!=='complete'){
            slot.status='complete';send({type:'saved',...slot});
          }
          send({type:'suiteSaved',id:suiteId,count:slots.length});
          return {code:0,message:'',cancelled:false};
        }
        if(window.archiveRun){
          for(const s of slots)send({type:'saved',...s,status:'complete'});
          send({type:'suiteSaved',id:suiteId,count:slots.length});
          return {code:0,message:'',cancelled:false};
        }
        for(const s of slots)send({type:'saved',...s,status:args.request.slots?.includes(s.number)?'complete':s.status});
        for(const slot of slots)if(args.request.slots?.includes(slot.number))slot.status='complete';
        return {code:0,message:'',cancelled:false};
      }
      if(cmd==='pause'){
        window.emitRun({type:'pauseRequest',manual:args.paused});
        window.manual=args.paused;
        return;
      }
      if(cmd==='cancel'){window.discard=args.discard;window.keep=!args.discard;window.finish();return}
      throw Error(cmd);
    }};
  },{snapshot:data});
  await page.goto('http://studio.local/');
  await page.locator('.bench').waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'),'en');
  assert.ok(await button('Start benchmark').isVisible());
  assert.equal(await button('Results folder').count(),0);
  assert.equal(await button('Custom timing').count(),0);
  assert.equal(await page.getByLabel('Graphics card').isVisible(),false);
  const previews=page.locator('.scene button');
  const currentPreview=page.locator('.scene button[aria-current="true"]');
  const summaryName=page.locator('.summary h3');
  assert.ok(await currentPreview.isDisabled(),'The displayed summary must not offer a redundant action');
  await currentPreview.hover();
  assert.equal(await currentPreview.evaluate(el=>getComputedStyle(el).cursor),'default');
  async function checkPreviewText(){
    assert.equal(await previews.locator('svg').count(),0);
    assert.ok(await previews.evaluateAll(buttons=>buttons.every(button=>
      button.innerText.trim()===button.querySelector('strong').innerText+'\n'+button.querySelector('small').innerText
    )),'Each scenario should show only its name and timing');
  }
  await checkPreviewText();
  await previews.last().hover();
  await checkPreviewText();
  assert.equal(await previews.last().evaluate(el=>getComputedStyle(el).cursor),'pointer');
  await previews.last().locator('strong').click();
  assert.equal(await summaryName.innerText(),'Heavy conveyor load');
  assert.ok(await currentPreview.isDisabled());
  assert.equal(await page.locator('.scene input').last().isChecked(),false);
  assert.equal(await page.locator('.scene input:checked').count(),2);
  assert.equal(await page.locator('.plan b').innerText(),'8');
  await page.locator('.scene input').first().focus();
  await page.keyboard.press('Tab');
  assert.ok(await previews.first().evaluate(el=>el.matches(':focus-visible')));
  await page.keyboard.press('Enter');
  assert.equal(await summaryName.innerText(),'Light conveyor load');
  assert.ok(await currentPreview.evaluate(el=>el===document.activeElement));
  await page.keyboard.press('Tab');
  assert.ok(await page.locator('.scene input').nth(1).evaluate(el=>el===document.activeElement));
  await button('More actions').click();
  await button('Türkçeye geç').click();
  await page.reload();
  await button('Testi başlat').waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'),'tr');
  await fit();
  await page.getByRole('heading',{name:'Senaryo özeti',exact:true}).waitFor();
  const cards=page.locator('.app-choice');
  async function checkApplicationLayout(){
    const [first,second]=await cards.evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().toJSON()));
    assert.equal(first.y,second.y,'The first two applications should share a row');
    assert.ok(first.right<=second.left&&first.height>=44);
    assert.ok(await page.locator('.apps,.choices,.app-choice,.scope,.toolbar').evaluateAll(nodes=>
      nodes.every(el=>el.scrollWidth<=el.clientWidth+1)));
  }
  await checkApplicationLayout();
  assert.equal(await button('Ortak senaryolar').getAttribute('aria-pressed'),'true');
  assert.equal(await button('Uygulamaya özel').getAttribute('aria-pressed'),'false');
  const monitor=page.getByRole('checkbox',{name:'Conveyor Monitor (Java)',exact:true});
  await cards.first().getByText('Conveyor Monitor',{exact:true}).click();
  assert.ok(!await monitor.isChecked());
  assert.equal(await page.locator('.plan b').innerText(),'4');
  await monitor.focus();
  await page.keyboard.press('Space');
  assert.ok(await monitor.isChecked());
  assert.equal(await page.locator('.plan b').innerText(),'8');
  assert.equal(await page.getByText('FPS ölçümü').count(),0);
  assert.equal(await button('Sonuç klasörü').count(),0);
  assert.equal(await button('Klasik arayüzü aç').count(),0);
  for(const [lang,labels,folder] of [
    ['tr',['Dashboard’a git','Yerel rapor','Diğer işlemler'],'Sonuç klasörü'],
    ['en',['Go to dashboard','Local report','More actions'],'Results folder']
  ]){
    await page.setViewportSize({width:720,height:490});
    await fit();
    await checkApplicationLayout();
    const titles=await cards.locator('strong').evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().y));
    assert.equal(titles[0],titles[1],'Both sample titles should align in a narrow window');
    for(const name of labels){
      const rect=await button(name).boundingBox();
      assert.ok(rect&&rect.x>=0&&rect.x+rect.width<=720&&rect.y>=0&&rect.y+rect.height<=490,name);
      await button(name).click();
    }
    const more=button(labels[2]);
    const item=button(folder);
    const bounds=await item.boundingBox();
    assert.ok(bounds&&bounds.x>=0&&bounds.x+bounds.width<=720&&bounds.y+bounds.height<=490);
    assert.equal(await page.getByRole('button',{name:/Klasik arayüz|classic interface/i}).count(),0);
    await page.keyboard.press('Tab');
    assert.ok(await item.evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Escape');
    assert.equal(await item.count(),0);
    assert.ok(await more.evaluate(el=>el===document.activeElement));
    await more.click();
    await page.locator('.brand').click();
    assert.equal(await item.count(),0);
    await more.click();
    // WebView2 accessibility tools can briefly clear focus before invoking the item.
    await more.evaluate(el=>el.blur());
    assert.ok(await item.isVisible());
    await item.click();
    assert.equal(await item.count(),0);
    assert.deepEqual(await page.evaluate(()=>window.opened.splice(0)),['dashboard','report','results'].map(view=>({view,lang})));
    await more.click();
    await button(lang==='tr'?'Switch to English':'Türkçeye geç').click();
  }
  await page.setViewportSize({width:1160,height:840});
  const selectScenes=page.getByRole('checkbox',{name:'Tüm senaryoları seç'});
  assert.ok(await selectScenes.evaluate(el=>el.indeterminate));
  await selectScenes.click();
  assert.equal(await page.locator('.plan b').innerText(),'12');
  await selectScenes.click();
  assert.ok(await button('Testi başlat').isDisabled());
  await page.getByLabel('Senaryo seti').selectOption('normal');
  assert.equal(await page.locator('.plan b').innerText(),'8');
  const geometry=()=>page.evaluate(()=>['header','.workspace','.scene','.summary','.run-bar','.plan button'].map(s=>{
    const r=document.querySelector(s).getBoundingClientRect();
    return [r.x,r.y,r.width,r.height,document.querySelector('main').scrollTop];
  }));
  const layout=await geometry();
  await page.evaluate(()=>window.openError='empty');
  await button('Diğer işlemler').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const notice=page.getByRole('status').filter({hasText:'Henüz yerel sonuç yok.'});
  await notice.waitFor();
  assert.deepEqual(await geometry(),layout);
  await notice.hover();
  await page.waitForTimeout(7200);
  assert.ok(await notice.isVisible());
  await page.mouse.move(1,1);
  await notice.waitFor({state:'hidden',timeout:8500});
  assert.deepEqual(await geometry(),layout);
  await button('Yerel rapor').click();
  await notice.waitFor();
  await button('Yerel rapor').click();
  assert.equal(await notice.count(),1);
  assert.ok(await button('Yerel rapor').evaluate(el=>el===document.activeElement));
  await button('Bildirimi kapat').click();
  assert.deepEqual(await geometry(),layout);
  await page.setViewportSize({width:720,height:490});
  const compactLayout=await geometry();
  await button('Yerel rapor').click();
  await notice.waitFor();
  assert.deepEqual(await geometry(),compactLayout);
  const toastBox=await page.locator('.snackbar').boundingBox();
  assert.ok(toastBox.y+toastBox.height<=(await button('Testi başlat').boundingBox()).y);
  await page.keyboard.press('Escape');
  assert.deepEqual(await geometry(),compactLayout);
  await page.setViewportSize({width:1160,height:840});
  assert.equal(await button('Sonuç klasörü').count(),0);
  await page.evaluate(()=>window.openError='panel_address');
  await button('Dashboard’a git').click();
  const panelDialog=page.getByRole('dialog',{name:'Dashboard bağlantısı'});
  await panelDialog.waitFor();
  await panelDialog.locator('input').fill('http://bad.test/');
  await button('Bağlantıyı test et').click();
  await panelDialog.getByText(/Dashboard doğrulanamadı/).waitFor();
  await panelDialog.locator('input').fill('http://panel.test:1234/test/');
  await button('Bağlantıyı test et').click();
  await panelDialog.getByText(/Dashboard yanıt verdi/).waitFor();
  assert.equal(await page.evaluate(()=>window.savedAddress),undefined);
  await shot('Connection');
  await button('Doğrula ve kaydet').click();
  await panelDialog.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.savedAddress),'http://panel.test:1234/test/');
  assert.deepEqual(await geometry(),layout);
  await page.evaluate(()=>window.openError='');
  await button('Dashboard’a git').click();
  assert.equal(await page.getByRole('alert').count(),0);
  await page.evaluate(()=>window.preflightError='missing_chrome');
  await button('Testi başlat').click();
  await page.getByRole('alert').filter({hasText:'Chrome eksik'}).waitFor();
  await page.evaluate(()=>window.preflightError='');
  await page.keyboard.press('Escape');
  await button('Test ayarları').click();
  const gpu=page.getByLabel('Grafik kartı');
  assert.ok(await page.getByRole('group',{name:'Zamanlama'}).locator('legend svg').isVisible());
  assert.ok(await page.locator('label[for="adapter"] svg').isVisible());
  assert.deepEqual(await gpu.locator('option').allTextContents(),['Tümü','GTX 1650','UHD 630']);
  assert.equal(await page.locator('.plan b').innerText(),'8');
  await gpu.selectOption({label:'UHD 630'});
  await button('Standart').click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.plan b').innerText(),'8');
  await button('Test ayarları').click();
  assert.equal(await gpu.inputValue(),'all');
  assert.equal(await button('Hızlı').getAttribute('aria-pressed'),'true');
  await gpu.selectOption({label:'UHD 630'});
  await button('Uygula').click();
  await button('Uygulamaya özel').click();
  assert.equal(await page.locator('.scene').count(),1);
  assert.equal(await page.getByRole('radio',{checked:true}).count(),1);
  assert.equal(await button('Uygulamaya özel').getAttribute('aria-pressed'),'true');
  await checkApplicationLayout();
  await page.getByRole('radio',{name:/Parcel Sorter/}).check();
  assert.equal(await page.locator('.summary h3').innerText(),'Test 1');
  await button('Test ayarları').click();
  await button('Özel süre').click();
  await page.getByLabel('Isınma (sn)').fill('2,5');
  await page.getByLabel('Ölçüm (sn)').fill('15');
  await page.getByLabel('Görüntü anı (sn)').fill('15');
  assert.equal(await button('Uygula').isEnabled(),false);
  await page.setViewportSize({width:720,height:490});
  await fit();
  const modal=await page.getByRole('dialog').boundingBox();
  assert.ok(modal.y>=0&&modal.y+modal.height<=490);
  await page.setViewportSize({width:1160,height:840});
  await page.getByLabel('Görüntü anı (sn)').fill('7.25');
  await button('Uygula').click();
  assert.deepEqual(await page.locator('.times strong').allTextContents(),['2,5 s','15 s','7,25 s']);
  assert.equal(await page.locator('.time-note strong').innerText(),'17,5 sn');
  await button('Testi başlat').click();
  await button('Durdur').waitFor();
  assert.ok(await button('Dashboard’a git').isDisabled());
  assert.ok(await button('Diğer işlemler').isDisabled());
  assert.deepEqual(await page.evaluate(()=>window.requested),{mode:'bench',targets:['app-1'],scenarios:['special-1'],profile:'custom',timing:{warmupMs:2500,durationMs:15000,captureMs:7250},gpu:'adapter:0x00000000_0x00000002'});
  await page.evaluate(()=>window.finish());
  await button('Sonuç klasörü').waitFor();
  await button('Testlere dön').click();
  assert.equal(await button('Sonuç klasörü').count(),0);
  await button('Ortak senaryolar').click();
  await button('Test ayarları').click();await button('Hızlı').click();await button('Uygula').click();
  assert.equal(await page.locator('.scene').count(),3);
  await page.getByText('Bu senaryo için örnek görüntü bulunamadı.').waitFor();
  await page.locator('.time-note .accent').waitFor();
  assert.match(await page.locator('.time-note').innerText(),/Tahmini toplam/);
  await shot('Tahmin');
  await previews.nth(2).click();
  await checkPreviewText();
  assert.equal(await page.locator('.summary h3').innerText(),'Yoğun konveyör yükü');
  assert.equal(await page.locator('.plan b').innerText(),'4');
  await button('Ayrıntılar').click();
  await page.getByRole('dialog').waitFor();
  await button('Kapat').click();
  await button('Test ayarları').click();await button('3 tekrar').click();await button('Uygula').click();
  await page.getByRole('checkbox',{name:/Conveyor Monitor/}).uncheck();
  await page.getByRole('checkbox',{name:/Paket ayrıştırma/}).uncheck();
  await page.getByRole('checkbox',{name:/Yoğun konveyör/}).check();
  assert.equal(await page.locator('.plan b').innerText(),'6');
  await button('Uygulamaya özel').click();
  assert.equal(await page.locator('.summary h3').innerText(),'Test 1');
  assert.equal(await page.locator('.plan b').innerText(),'3');
  await button('Ortak senaryolar').click();
  assert.equal(await page.locator('.plan b').innerText(),'6');
  await button('Testi başlat').click();
  await button('Durdur').waitFor();
  assert.equal(await page.evaluate(()=>window.requested.profile),'comparison');
  await page.locator('.elapsed .accent').waitFor();
  assert.match(await page.locator('.elapsed').innerText(),/Tahmini bitiş.+\d\d:\d\d:\d\d/s);
  assert.equal(await page.evaluate(()=>('method' in window.requested)||('timing' in window.requested)),false);
  await page.locator('.queue [aria-current="step"]').waitFor();
  assert.equal(await page.locator('.running progress').getAttribute('value'),'3');
  await shot('Ilerleme');
  await button('Duraklat').click();
  await button('Duraklatmaktan vazgeç').waitFor();
  assert.equal(await page.evaluate(()=>window.manual),true);
  await page.evaluate(()=>{
    window.emitRun({type:'saved',number:4,status:'complete',fps:54});
    window.emitRun({type:'paused',number:5,manual:true,locked:false});
  });
  await button('Devam et').waitFor();
  assert.equal(await page.locator('.running progress').getAttribute('value'),'4');
  await shot('Duraklatildi');
  await button('Durdur').click();
  await shot('Iptal');
  await button('Vazgeç').click();
  await button('Devam et').click();
  await page.evaluate(()=>{
    window.emitRun({type:'resumed',number:5});
    window.emitRun({type:'step',number:5});
    window.emitRun({type:'interrupted',number:5});
    window.emitRun({type:'paused',number:5,manual:false,locked:true,retry:true});
  });
  await page.getByText('Oturum kilitli',{exact:true}).waitFor();
  assert.equal(await button('Duraklat').isDisabled(),true);
  await page.evaluate(()=>{
    window.emitRun({type:'resumed',number:5});
    window.emitRun({type:'step',number:5});
  });
  await page.evaluate(()=>window.finish());
  const all=page.getByRole('checkbox',{name:'Tümünü seç'});
  await button('Kaldığın yerden devam et').waitFor();
  await button('Koşuları seç').click();
  await all.waitFor();
  assert.equal(await button('Seçilenleri çalıştır').isEnabled(),false);
  await all.check();
  await page.locator('.problem input').nth(1).uncheck();
  assert.ok(await page.locator('.budget').isVisible());
  await page.locator('.readiness').waitFor();
  await page.locator('.overview').waitFor();
  await page.locator('main').evaluate(e=>e.scrollTop=0);
  await shot('Sureler');
  if(!data){
    await page.locator('.records button').first().click();
    await page.locator('.flow').waitFor();
    assert.match(await page.locator('.response').innerText(),/2 \/ 2/);
    assert.equal(await button('Tekrar 1').getAttribute('aria-pressed'),'true');
    await page.getByLabel('Hedef FPS').selectOption({label:'60'});
    assert.equal(await page.locator('.metrics b').first().innerText(),'%0');
    await page.getByLabel('Uzun aralık eşiği').selectOption({label:'> 500 ms'});
    assert.equal(await page.locator('.metrics b').nth(3).innerText(),'0');
    assert.deepEqual(await page.locator('#gap-legend span').allTextContents(),['Eşik içinde ≤ 500 ms','Uzun aralık > 500 ms']);
    await button('Test sonucuna dön').click();
    assert.match(await page.locator('.overview h2').innerText(),/60 FPS/);
    await page.locator('.records button').last().click();
    await page.getByLabel('Hedef FPS').selectOption({label:'30'});
    await page.getByLabel('Uzun aralık eşiği').selectOption({label:'> 100 ms'});
    await button('Test sonucuna dön').click();
  }
  assert.equal(await all.evaluate(e=>e.indeterminate),true);
  await fit();await shot('Sonuc');
  await page.locator('.result-tools').getByText('Kare analizi').click();
  await button('Test sonucuna dön').click();
  assert.deepEqual(await page.locator('.problem input').evaluateAll(items=>items.map(x=>x.checked)),[true,false,true]);
  await page.setViewportSize({width:720,height:490});
  const retry=button('2 koşuyu çalıştır');
  await fit();
  const retryPos=await retry.boundingBox();
  assert.ok(retryPos.y+retryPos.height<=490,'Retry button not visible '+JSON.stringify(retryPos));
  await shot('Dar-Sonuc');
  await page.setViewportSize({width:1160,height:840});
  await retry.click();
  await button('Durdur').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.requested.slots),[2,6]);
  assert.deepEqual(await page.locator('.queue .run-id').allTextContents(),['2','6']);
  assert.equal(await page.locator('.running progress').getAttribute('max'),'2');
  assert.equal(await page.locator('.running progress').getAttribute('value'),'0');
  await shot('Tekrar');
  await page.evaluate(()=>window.finish());
  await page.getByText('1 koşu eksik kaldı').waitFor();
  await button('Geçmiş').click();
  await page.locator('.history-row').first().waitFor();
  assert.equal(await page.locator('.history-row').count(),3);
  await shot('Gecmis');
  await page.locator('.history-row').last().click();
  await button('Geçmişe dön').waitFor();
  assert.equal(await button('Dashboard’a gönder').count(),0);
  assert.equal(await page.getByRole('checkbox').count(),0);
  await button('Geçmişe dön').click();
  await page.locator('.history-row').nth(1).click();
  await page.locator('.completed-row').first().waitFor();
  assert.equal(await page.locator('.completed-row').count(),6);
  await button('Dashboard’a gönder').waitFor();
  await page.getByText('http://panel.test:1234/test/').waitFor();
  await shot('Tamamlandi');
  await button('Dashboard’a gönder').click();
  await page.getByText(/Panele ulaşılamadı/).waitFor();
  await button('Geçmişe dön').click();
  await page.locator('.history-row').nth(1).getByText(/Gönderilemedi/).waitFor();
  await page.locator('.history-row').nth(1).click();
  await button('Dashboard’a gönder').click();
  await page.waitForFunction(()=>!!window.confirmDelivery);
  assert.ok(await button('Gönderiliyor…').isDisabled());
  assert.ok(await button('Geçmiş').isDisabled());
  await page.evaluate(()=>window.confirmDelivery());
  await page.getByText(/4 .*yayında/).waitFor();
  await button('Ölçümleri aç').click();
  assert.deepEqual(await page.evaluate(()=>window.opened.at(-1)),{view:'measurement',lang:'tr'});
  await button('Yayın durumunu yenile').click();
  await button('Yayımlanan ölçümü aç').click();
  assert.deepEqual(await page.evaluate(()=>window.opened.at(-1)),{view:'measurement',lang:'tr',suite:'00000000-0000-0000-0000-000000000002'});
  assert.deepEqual(await page.evaluate(()=>window.sent),Array(2).fill({suite:'done',destination:'http://panel.test:1234/test/'}));
  await fit();
  await shot('Teslim');
  await button('Sonuç klasörü').click();
  assert.deepEqual(await page.evaluate(()=>window.opened.at(-1)),{view:'results',lang:'tr',suite:'done'});
  await button('Geçmişe dön').click();
  await page.locator('.history-row').nth(1).getByText('Gönderildi').waitFor();
  await page.getByRole('button',{name:/Yarım kalanlar/}).click();
  await page.locator('.history-row').click();
  await all.waitFor();
  await button('Geçmişe dön').click();
  await page.locator('.history-row').first().waitFor();
  assert.equal(await page.locator('.history-row').count(),1);
  await page.locator('nav').getByText('Kare analizi').click();
  await page.locator('canvas').first().waitFor();
  assert.equal(await page.locator('canvas').count(),3);
  const resetRange=button('Aralığı sıfırla');
  assert.ok(await resetRange.isDisabled());
  assert.match(await page.locator('#gap-guide').innerText(),/kareler arası süre uzar/);
  assert.ok(await page.locator('#gap-guide svg').isVisible());
  await fit();await shot('Analiz');
  await page.locator('button.peak').click();
  await page.locator('.cursor-label').waitFor();
  assert.ok(await resetRange.isEnabled());
  await shot('En-Uzun-Aralik');
  const axis=page.getByRole('slider');
  const now=Number(await axis.getAttribute('aria-valuenow'));
  await page.keyboard.press('ArrowLeft');
  assert.equal(Number(await axis.getAttribute('aria-valuenow')),now-1);
  await page.keyboard.press('Escape');
  await button('Tekrar 1').click();
  assert.equal(await button('Tekrar 1').getAttribute('aria-pressed'),'true');
  console.log(await page.locator('tbody').first().innerText());
  const box=await page.locator('.trace').boundingBox();
  await page.mouse.move(box.x+box.width*0.36,box.y+12);
  await page.mouse.click(box.x+box.width*0.35,box.y+12);
  await page.locator('.cursor-label').waitFor();
  await page.mouse.down();await page.mouse.move(box.x+box.width*0.6,box.y+12);await page.mouse.up();
  await page.locator('.band').waitFor();
  assert.match(await page.locator('.flow').innerText(),/0.1% Low/);
  assert.ok(await resetRange.isEnabled());
  assert.match(await page.locator('.range-info').innerText(),/Seçili aralık/);
  await shot('Aralik');
  await resetRange.click();
  assert.equal(await page.locator('.band,.cursor-label').count(),0);
  assert.equal(await page.getByLabel('Başlangıç (sn)').inputValue(),'0');
  assert.equal(Number(await page.getByLabel('Bitiş (sn)').inputValue()),Number(await axis.getAttribute('aria-valuemax'))/1000);
  assert.ok(await resetRange.isDisabled());
  await button('Kaynak kullanımı').click();
  await button('Diğer işlemler').click();await button('Switch to English').click();
  await button('Resource use').waitFor();
  assert.match(await page.locator('#gap-guide').innerText(),/Taller bars/);
  await page.getByLabel('Start (s)').fill('0.001');
  await page.getByLabel('Start (s)').press('Tab');
  await button('Reset range').press('Enter');
  assert.equal(await page.getByLabel('Start (s)').inputValue(),'0');
  assert.ok(await button('Reset range').isDisabled());
  await page.getByText('How is this calculated?').click();
  await page.locator('.flow').scrollIntoViewIfNeeded();
  await shot('Smoothness');
  if(!data){
    const selectedRun=await page.locator('.filters select').first().locator('option:checked').innerText();
    assert.ok(selectedRun.includes('Light conveyor load'));
    assert.ok(!selectedRun.includes('parcel-lab-light'));
    assert.ok((await page.locator('canvas').first().getAttribute('aria-label')).includes('Light conveyor load'));
  }
  await page.setViewportSize({width:720,height:510});
  await fit();await button('Tests').click();await fit();
  const pos=await button('Start benchmark').boundingBox();
  assert.ok(pos.y+pos.height<=510);
  await button('Start benchmark').click();
  await button('Stop').click();
  await fit();
  await page.getByRole('button',{name:/^Cancel and discard results/}).click();
  await page.getByText('Benchmark cancelled. Results from this run were discarded.').waitFor();
  await button('Start benchmark').click();
  await button('Stop').click();
  await page.getByRole('button',{name:/^Stop and keep results/}).click();
  await page.getByText('7 unfinished runs').waitFor();
  const resume=button('Resume benchmark');
  await resume.waitFor();
  assert.ok(await resume.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight));
  await fit();await shot('Kept');
  await button('Back to tests').click();
  await button('History').click();
  await page.locator('.history-row').getByText('Can resume').waitFor();
  await fit();await shot('History');
  await page.locator('.history-row').first().press('Enter');
  await resume.waitFor();
  assert.ok(await page.getByText(/The app lost focus/).isVisible());
  await page.locator('.records button').nth(1).getByText(/Failed/).waitFor();
  assert.equal(await page.locator('.records').getByText(/Partial/).count(),0);
  await button('Choose runs').click();
  assert.ok(await page.getByRole('checkbox',{name:'Select all'}).evaluate(el=>el===document.activeElement));
  assert.equal(await page.locator('.problem input').count(),7);
  assert.equal(await page.getByText('Not started',{exact:true}).count(),6);
  await button('Cancel selection').click();
  assert.ok(await button('Choose runs').evaluate(el=>el===document.activeElement));
  await resume.press('Enter');
  await button('Stop').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.requested),{mode:'resume',suite:'af046970-b9cf-4a56-9644-10a89108ddf9'});
  assert.equal(await page.locator('.running progress').getAttribute('value'),'1');
  assert.equal(await page.locator('.running progress').getAttribute('max'),'8');
  assert.equal(await page.locator('.queue [aria-current=step] .run-id').innerText(),'2');
  await page.evaluate(()=>window.finish());
  await page.getByText('Benchmark complete').waitFor();
  assert.equal(await resume.count(),0);
  await button('Back to history').click();
  await button('Tests').click();
  await page.evaluate(()=>{window.archiveRun=true;window.sent=[]});
  await button('Start benchmark').click();
  await button('Stop').waitFor();
  await page.evaluate(()=>window.finish());
  await button('Send to dashboard').waitFor();
  assert.equal(await page.evaluate(()=>window.sent.length),0);
  await fit();
  await button('Send to dashboard').click();
  await page.getByText(/Automatic registration is unavailable/).waitFor();
  await fit();
  await button('Retry upload').click();
  await page.getByText('Already received by the dashboard').waitFor();
  await page.getByText(/6 measurements received · 0 published/).waitFor();
  assert.equal(await button('Send to dashboard').count(),0);
  await fit();
  await page.setViewportSize({width:720,height:490});
  await page.goto('http://studio.local/?single');
  await button('Start benchmark').waitFor();
  await button('Frame analysis').click();
  await page.getByLabel('End (s)').fill('0.751');
  await page.getByLabel('End (s)').press('Tab');
  await page.locator('.band').waitFor();
  await page.locator('main').evaluate(e=>e.scrollTop=0);
  const resetBox=await button('Reset range').boundingBox();
  assert.ok(resetBox.y>=0&&resetBox.y+resetBox.height<=490);
  assert.equal(await page.getByRole('columnheader',{name:'Repeat'}).count(),0);
  assert.match(await page.locator('.flow').innerText(),/at least 1 second/);
  await button('Reset range').click();
  assert.equal(await page.getByLabel('End (s)').inputValue(),'20');
  await fit();
  await page.setViewportSize({width:720,height:510});
  await page.goto('http://studio.local/?report');
  await button('Start benchmark').waitFor();
  assert.equal(await page.locator('html').getAttribute('lang'),'en');
  assert.equal(await page.getByRole('checkbox',{name:/Parcel Sorter/}).isDisabled(),true);
  assert.equal(await page.getByRole('checkbox',{name:/Conveyor Monitor/}).isChecked(),true);
  await button('App-specific').click();
  assert.equal(await page.getByRole('radio',{name:/Parcel Sorter/}).isDisabled(),true);
  assert.equal(await page.getByRole('radio',{name:/Conveyor Monitor/}).isChecked(),true);
  await button('Run settings').click();await button('Custom timing').click();
  await page.getByLabel('Duration (s)').fill('10');
  await page.getByLabel('Screenshot at (s)').fill('10');
  await page.getByText('Screenshot time must be at least 0 s and less than 10 s.').waitFor();
  await page.getByLabel('Duration (s)').fill('0');
  assert.equal(await button('Apply').isEnabled(),false);
  await button('Cancel').click();
  assert.ok(await button('Start benchmark').isEnabled());
  await fit();
  await page.goto('http://studio.local/?required');
  await page.getByText('All required').waitFor();
  assert.equal(await page.locator('.list input,.list select').count(),0);
  assert.equal(await page.locator('.plan b').innerText(),'10');
  const requiredRows=await page.locator('.scene button').evaluateAll(items=>items.map(el=>el.getBoundingClientRect().toJSON()));
  assert.equal(requiredRows.length,3);
  assert.ok(requiredRows.every((r,i)=>r.width>=245&&r.height>=42&&(!i||r.top>=requiredRows[i-1].bottom)));
  await page.locator('.scene button').nth(2).press('Enter');
  assert.equal(await page.locator('.scene button').nth(2).getAttribute('aria-current'),'true');
  await fit();await shot('Required');
  await page.locator('.app-choice input').first().uncheck();
  assert.equal(await page.locator('.plan b').innerText(),'4');
  assert.equal(await page.locator('.list-top .count').innerText(),'2 / 3');
  await page.locator('.app-choice input').first().check();
  await button('App-specific').click();
  assert.equal(await page.locator('.list input,.list select').count(),0);
  assert.equal(await page.locator('.plan b').innerText(),'2');
  await button('Shared scenarios').click();
  await button('Run settings').click();await button('3 repeats').click();await button('Apply').click();
  assert.equal(await page.locator('.plan b').innerText(),'30');
  await button('History').click();
  await page.getByRole('button',{name:/Unfinished/}).click();
  await page.locator('.history-row').click();
  await button('Resume benchmark').waitFor();
  assert.equal(await button('Choose runs').count(),0);
  await button('Tests').click();
  await button('More actions').click();await button('Türkçeye geç').click();
  await page.getByText('Tümü zorunlu').waitFor();
  await fit();await shot('Zorunlu');
  await button('Diğer işlemler').click();await button('Switch to English').click();
  await button('Start benchmark').click();await button('Stop').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.requested.scenarios),await page.evaluate(()=>window.requiredIds));
  await button('Stop').click();
  await page.getByRole('button',{name:/^Cancel and discard results/}).click();
  await button('Start benchmark').waitFor();
  // Check the real grid, including its own scroll area, before clicking anything.
  // Playwright can otherwise silently scroll a clipped card into view.
  async function checkCatalog(count,width,height,longName=false){
    await page.setViewportSize({width,height});
    await fit();await checkApplicationLayout();
    const columns=count===3&&width>=1160?3:2;
    const layout=await cards.evaluateAll(nodes=>nodes.map(el=>{
      const box=el.getBoundingClientRect(), title=el.querySelector('strong');
      return {x:box.left,y:box.top,height:box.height,truncated:title.scrollWidth>title.clientWidth+1,
        lines:Math.round(title.offsetHeight/parseFloat(getComputedStyle(title).lineHeight))};
    }));
    assert.equal(layout.length,count);
    for(const [i,card] of layout.entries()){
      assert.equal(card.x,layout[i%columns].x,'Unexpected application column');
      assert.equal(card.y,layout[i-i%columns].y,'Uneven application row');
      assert.ok(card.height>=44&&card.height<=52,'Application card height '+card.height);
      assert.equal(card.lines,1,'Application titles should stay on one line');
      assert.equal(card.truncated,longName&&i===0,'Unexpected application name truncation');
    }
    for(const area of ['.choices','.scene-scroll']){
      assert.ok(await page.locator(area).evaluate(el=>el.scrollHeight<=el.clientHeight+1),
        count+' apps at '+width+' × '+height+' clipped in '+area);
    }
    const pos=await button('Start benchmark').boundingBox();
    assert.ok(pos&&pos.y+pos.height<=height);
  }
  for(const count of [2,3,4]){
    await page.goto('http://studio.local/?apps='+count);
    await button('Start benchmark').waitFor();
    await page.locator('.plan b').filter({hasText:String(count*4)}).waitFor();
    for(const [w,h] of [[1160,840],[960,680],[720,490]])await checkCatalog(count,w,h);
    await cards.last().click();
    assert.equal(await page.locator('.app-heading .count').innerText(),(count-1)+' / '+count);
    assert.equal(await page.locator('.plan b').innerText(),String((count-1)*4));
    await button('App-specific').click();
    await checkCatalog(count,720,490);
    await cards.last().click();
    assert.equal(await page.getByRole('radio',{checked:true}).count(),1);
    assert.ok(await cards.last().getByRole('radio').isChecked());
    assert.equal(await page.locator('.plan b').innerText(),'2');
    await checkCatalog(count,1160,840);
    await button('Shared scenarios').click();
    assert.equal(await cards.getByRole('checkbox',{checked:true}).count(),count-1);
    assert.ok(!await cards.last().getByRole('checkbox').isChecked());
    await cards.last().click();
    assert.equal(await page.locator('.plan b').innerText(),String(count*4));
  }
  await page.goto('http://studio.local/?wide');
  await button('Start benchmark').waitFor();
  const fullName='ConveyorDiagnosticsAndPerformanceMonitor (Java)';
  assert.equal(await cards.first().getAttribute('title'),fullName);
  assert.ok(await page.getByRole('checkbox',{name:fullName,exact:true}).isChecked());
  await checkCatalog(4,720,490,true);
  await cards.last().click();
  assert.ok(!await page.getByRole('checkbox',{name:'Package Viewer (Web)',exact:true}).isChecked());
  await checkCatalog(4,1160,840,true);
  await page.goto('http://studio.local/?artwork');
  const symbols=page.locator('.summary .artwork img');
  await symbols.first().waitFor();
  assert.equal(await symbols.count(),10);
  assert.ok(await page.locator('.summary .artwork').getByText('+2').isVisible());
  assert.equal(await page.getByAltText('Bus',{exact:true}).getAttribute('title'),'Bus');
  await button('Details').click();
  const detailView=page.getByRole('dialog');
  assert.equal(await detailView.locator('img').count(),12);
  assert.ok((await detailView.innerText()).includes('Ground'));
  assert.ok(!(await detailView.innerText()).includes('duplicate'));
  assert.ok((await detailView.innerText()).includes('keep'));
  await page.keyboard.press('Escape');
  await previews.nth(1).click();
  await page.waitForFunction(()=>!!window.finishIcon);
  await previews.last().click();
  await page.evaluate(()=>window.finishIcon());
  await shot('NoArtwork');
  assert.equal(await page.locator('.summary .artwork').count(),0);
  await previews.first().click();
  await symbols.first().waitFor();
  await button('More actions').click();
  await button('Türkçeye geç').click();
  await page.getByAltText('Otobüs',{exact:true}).waitFor();
  await page.setViewportSize({width:720,height:490});
  await fit();
  assert.ok(await page.locator('.summary').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await button('Ayrıntılar').click();
  assert.ok((await detailView.innerText()).includes('Kara'));
  await page.keyboard.press('Escape');
  assert.deepEqual(errors,[]);
  await checkParcelLab(browser);
  console.log('Desktop flow passed');
} catch(e) {
  console.error(errors, (await page.locator('body').innerText()).slice(0,660));
  throw e;
} finally {
  await browser.close();
}
