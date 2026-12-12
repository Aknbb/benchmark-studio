import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';

async function checkSharedViews(page,scenes){
  for(const scene of scenes.filter(item=>!item.applicationId)){
    assert.equal(scene.targetFiles['conveyor-monitor'],scene.targetFiles['parcel-sorter']);
    const difference=await page.evaluate(async id=>{
      const canvas=document.createElement('canvas');
      canvas.width=960;
      canvas.height=600;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      async function pixels(target){
        const image=new Image();
        image.src='data:image/png;base64,'+await window.readImage(id,null,target);
        await image.decode();
        if(image.width!==canvas.width||image.height!==canvas.height)throw Error(id+' has a different viewport');
        ctx.drawImage(image,0,0);
        return ctx.getImageData(0,0,canvas.width,canvas.height).data;
      }
      const java=await pixels('conveyor-monitor'), web=await pixels('parcel-sorter');
      let delta=0;
      for(let i=0;i<java.length;i+=4){
        for(let c=i;c<i+3;c++)delta+=Math.abs(java[c]-web[c]);
      }
      return delta/(canvas.width*canvas.height*3);
    },scene.id);
    // The two renderers differ by 7–9 levels per RGB channel due to lighting and antialiasing.
    assert.ok(difference>0&&difference<15,`${scene.id} reference views differ by ${difference}`);
  }
}

// Use the shipped artwork, names and references alongside the synthetic edge cases.
export async function checkParcelLab(browser) {
  const root=path.resolve('../examples/parcel-lab/manifests');
  const read=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
  const load=dir=>fs.readdirSync(path.join(root,dir)).filter(name=>name.endsWith('.json')).sort().map(name=>read(path.join(dir,name)));
  const catalog={targets:load('targets'),scenarios:load('scenarios'),sets:read('scenario-sets.json')};
  const demo=catalog.scenarios.find(item=>item.id==='parcel-lab-billboards');
  assert.equal(demo.previewAssets.length,6);
  for(const lang of ['en','tr']){
    const page=await browser.newPage({viewport:{width:1160,height:840}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      const file=path.resolve('dist','.'+(url.pathname==='/'?'/index.html':url.pathname));
      if(url.hostname!=='studio.local'||!file.startsWith(path.resolve('dist')+path.sep))return route.abort();
      return route.fulfill({path:file});
    });
    await page.exposeFunction('readImage',(id,index,target)=>{
      const scene=catalog.scenarios.find(item=>item.id===id);
      const file=target===undefined?scene.previewAssets[index].path:scene.expectedImagesByTarget[target];
      assert.match(file,/^examples\/parcel-lab\/(markers|reference)\/[a-z0-9-]+\.png$/);
      return fs.readFileSync(path.join('..',file),'base64');
    });
    await page.addInitScript(({catalog,lang})=>{
      localStorage.setItem('studio-language',lang);
      window.__TAURI_INTERNALS__={async invoke(cmd,args){
        if(cmd==='inventory')return catalog;
        if(cmd==='timing_history')return [];
        if(cmd==='graphics')return [{name:'Intel UHD Graphics',luid:'0x1',integrated:true}];
        if(cmd==='artwork'||cmd==='reference'){
          const bytes=await window.readImage(args.id,args.index,args.target);
          return Uint8Array.from(atob(bytes),c=>c.charCodeAt(0)).buffer;
        }
        throw new Error(cmd);
      }};
    },{catalog,lang});
    await page.goto('https://studio.local/');
    if(lang==='en')await checkSharedViews(page,catalog.scenarios);
    const row=page.locator('.scene').filter({has:page.locator('input[value="parcel-lab-billboards"]')});
    await row.locator('button').click();
    const icons=page.locator('.summary .artwork img');
    await icons.nth(5).waitFor();
    const labels=demo.previewAssets.map(asset=>asset.translations[lang]?.label??asset.label);
    assert.deepEqual(await icons.evaluateAll(images=>images.map(img=>img.title)),labels);
    assert.ok(!(await row.locator('input').isChecked()));
    for(const id of [...catalog.sets.normal,demo.id])await page.locator(`.scene input[value="${id}"]`).click();
    assert.equal(await page.locator('.plan b').innerText(),'2');
    const source=page.locator('.summary select');
    const preview=page.locator('.summary .preview img');
    await preview.waitFor();
    assert.equal(await source.inputValue(),'parcel-sorter');
    for(const target of ['parcel-sorter','conveyor-monitor']){
      if(target==='conveyor-monitor')await source.selectOption(target);
      await preview.waitFor();
      const digest=await preview.evaluate(async img=>{
        await img.decode();
        const bytes=await (await fetch(img.src)).arrayBuffer();
        return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));
      });
      const expected=fs.readFileSync(path.join('..',demo.expectedImagesByTarget[target]));
      assert.deepEqual(digest,[...createHash('sha256').update(expected).digest()]);
      assert.equal(await source.inputValue(),target);
      if(process.env.STUDIO_SHOTS){
        await page.mouse.move(0,0);
        await page.evaluate(()=>document.fonts.ready);
        await page.locator('.summary').screenshot({path:path.join(process.env.STUDIO_SHOTS,`billboards-${target}-${lang}.png`)});
      }
    }
    assert.equal(await page.locator('.plan b').innerText(),'2');
    await page.locator('.summary .link').click();
    assert.deepEqual(await page.locator('dialog[open] .icon-detail strong').allTextContents(),labels);
    assert.deepEqual(errors,[]);
    await page.close();
  }
}
