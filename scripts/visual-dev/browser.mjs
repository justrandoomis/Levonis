/** Real production JS, local Worker, D1/R2, CPU and real browser camera API (fake hardware). */
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { ean13Modules } from '../../tests/fixtures/barcodeImages.ts';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const port=Number(process.env.VISUAL_LOCAL_PORT || 8787);
assert.ok(Number.isInteger(port) && port>0 && port<=65535,'VISUAL_LOCAL_PORT must be a local TCP port');
const base='http://127.0.0.1:'+port;
const out='scratchpad/visual';
mkdirSync(out,{recursive:true});
const browser = await chromium.launch({
  executablePath:process.env.CHROME_PATH,headless:true,
  args:['--use-fake-device-for-media-stream','--disable-background-networking','--disable-component-update'],
});
const a1 = readFileSync('visual-engine/.measurements/sample/08.webp');
async function exercise(mobile, fallback) {
  const tag=mobile?'mobile':'desktop';
  const ctx=await browser.newContext({viewport:mobile?{width:360,height:740}:{width:1366,height:900},
    isMobile:mobile,hasTouch:mobile,reducedMotion:'reduce',permissions:mobile?[]:['camera'],serviceWorkers:'block'});
  const page=await ctx.newPage();
  const requests=[], visual=[], csp=[];
  page.setDefaultTimeout(65000);
  page.on('pageerror',e=>console.warn('pageerror',e.message.slice(0,140)));
  page.on('console',m=>{if (/content.security.policy|wasm-unsafe-eval/i.test(m.text())) csp.push(m.text().slice(0,150));});
  await ctx.route('**/*', route=>{
    const url=new URL(route.request().url());
    if (url.origin!==base) return route.abort();
    requests.push(url.pathname);
    if (url.pathname.startsWith('/api/search/visual/') && route.request().method()==='POST') {
      visual.push({path:url.pathname,bytes:route.request().postDataBuffer()?.length,mime:route.request().headers()['content-type']});
    }
    if (fallback && url.pathname.endsWith('.wasm')) return route.abort();
    return route.continue();
  });
  await page.addInitScript(()=>{
    window.__camera=[];
    window.__kernels=[];
    window.Worker=class extends Worker {
      constructor(...args){
        super(...args);
        this.addEventListener('message',e=>{ if (e.data?.kernel) window.__kernels.push(e.data.kernel); });
      }
    };
    const media=navigator.mediaDevices;
    if (!media) return;
    const get=media.getUserMedia.bind(media);
    media.getUserMedia=async args=>{
      const stream=await get(args);
      window.__camera.push(stream);
      return stream;
    };
  });
  const id=name=>page.locator('[data-testid="'+name+'"]:visible').first();
  const mode=name=>id('visual-search-'+name);
  async function upload(buffer,type='image/png') {
    await page.locator('[data-overlay="visual-search"] input[type=file]').first().setInputFiles({name:'sample.'+type.split('/')[1],mimeType:type,buffer});
    await mode('editor').waitFor();
  }
  async function screenshot(name) {
    if(name==='match'||name==='colour'){
      // Wait for the thumbnail and the built-in fade, not only the card.
      const thumb=mode('results').locator('img').first();
      await thumb.waitFor({state:'attached',timeout:20000});
      await thumb.evaluate(async image=>{
        await image.decode();
        if(!image.naturalWidth || !image.complete) throw Error('Empty product thumbnail');
      });
      await page.waitForFunction(()=>Array.from(document.querySelectorAll('[data-testid=visual-search-results] img'))
        .some(img=>img.naturalWidth>0 && Number(getComputedStyle(img).opacity)>0.95));
      console.log(tag,name,'thumbnail decoded');
    }
    await page.screenshot({path:out+'/'+tag+'-'+name+'.png', animations:'disabled'});
  }
  async function checkSuggestedCrop() {
    // A generated app screenshot with blank margins, two bars and a single
    // solid object. No file name, metadata or catalogue identity participates.
    const png=await page.evaluate(()=>{
      const c=document.createElement('canvas'); c.width=480; c.height=880;
      const g=c.getContext('2d');
      g.fillStyle='#f7f6f2'; g.fillRect(0,0,480,880);
      g.fillStyle='#18212b'; g.fillRect(0,0,480,64); g.fillRect(0,784,480,96);
      g.fillStyle='#197064'; g.fillRect(108,184,264,304);
      g.fillStyle='#e5ede9'; g.fillRect(148,226,184,164);
      g.fillStyle='#434a4e'; g.fillRect(76,580,276,14); g.fillRect(76,612,188,10);
      return c.toDataURL('image/png').split(',')[1];
    });
    await upload(Buffer.from(png,'base64'));
    const editor=mode('editor');
    const suggested=mode('suggestion');
    const full=mode('full');
    const activate=button=>mobile ? button.tap() : button.press('Enter');
    const crop=()=>editor.evaluate(c=>{
      const help=document.getElementById(c.getAttribute('aria-describedby'));
      return help.querySelector('[aria-live]').textContent.match(/\d+/g).map(Number);
    });
    const shape=()=>editor.evaluate(c=>[c.width,c.height]);
    await suggested.waitFor();
    const original=await shape();
    assert.deepEqual(await crop(),[0,0,480,880]);
    assert.equal(await full.getAttribute('aria-pressed'),'true');
    await activate(suggested);
    assert.equal(await suggested.getAttribute('aria-pressed'),'true');
    assert.equal(await full.getAttribute('aria-pressed'),'false');
    const [x,y,w,h]=await crop();
    assert.ok(x>0 && y>64 && x<108 && y<184 && x+w>372 && y+h>488 && y+h<580);
    const fitted=await shape();
    assert.ok(fitted[0]/fitted[1]>original[0]/original[1]);
    await screenshot('suggested-crop');
    if (mobile) {
      // Playwright's tap has no drag. Synthesize a real touch sequence on
      // Chromium so pointer capture and the small-screen scroll container run.
      await editor.scrollIntoViewIfNeeded();
      const box=await editor.boundingBox();
      const client=await ctx.newCDPSession(page);
      const move=(type,dx)=>client.send('Input.dispatchTouchEvent',{type,touchPoints:
        type==='touchEnd'?[]:[{x:box.x+box.width*(0.5+dx),y:box.y+box.height*0.5,id:1}]});
      try {
        await move('touchStart',0);
        await move('touchMove',0.04);
        await move('touchMove',0.08);
        await move('touchEnd',0);
      } finally { await client.detach(); }
    } else {
      await editor.press('Alt+ArrowRight');
    }
    const moved=await crop();
    assert.ok(moved[0]>x, 'moving the selection changes its source position');
    assert.deepEqual(moved.slice(2),[w,h]);
    if (!mobile) {
      await editor.press('Shift+ArrowRight');
      assert.ok((await crop())[2]<w, 'Shift + arrow resizes the upper corner');
    }
    await screenshot('adjusted-crop');
    const panel=page.locator('[data-overlay="visual-search"]');
    const reset=panel.getByRole('button',{name:/^(إعادة ضبط|Reset|گەڕاندنەوە)$/});
    await activate(reset);
    assert.deepEqual(await shape(),original);
    assert.deepEqual(await crop(),[0,0,480,880]);
    const zoom=panel.getByRole('button',{name:/^(تكبير|Zoom in|گەورەکردن)$/});
    await activate(zoom);
    await activate(mode('visible'));
    assert.deepEqual(await crop(),[120,220,240,440]);
    await activate(full);
    assert.deepEqual(await crop(),[0,0,480,880]);
    assert.equal(await panel.locator('[data-camera-mode]').evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
    assert.equal(visual.length,0,'framing operations must stay local');
  }
  try {
    await page.goto(base+'/products?search=lamp',{waitUntil:'domcontentloaded',timeout:90000});
    const input=page.locator('input[type=search]:visible').first();
    await input.fill('Bambu');
    await page.waitForTimeout(550);
    await input.fill('');
    await input.press('Escape');
    await id('search-camera').waitFor();
    assert.deepEqual(requests.filter(u=>/visualBarcode|VisualSearch-|\.wasm|visualPixels|\/v1\//.test(u)),[]);
    await id('search-camera').click();
    await mode('camera').waitFor();
    await screenshot('open');
    if (!mobile) {
      const alert=page.locator('[data-overlay="visual-search"] [role="alert"]');
      const bad=page.locator('[data-overlay="visual-search"] input[type=file]').first();
      await bad.setInputFiles({name:'bad.jpg',mimeType:'image/jpeg',buffer:Buffer.from('<svg/>')});
      await alert.waitFor();
      assert.equal(visual.length,0);
      await page.keyboard.press('Escape');
      await mode('photo').waitFor({state:'hidden'});
      await page.waitForFunction(()=>document.activeElement?.getAttribute('data-testid')==='search-camera');
      await id('search-camera').press('Enter');
      await mode('camera').waitFor();
      // Optional private regression pictures stay on the test device. Check
      // only the kit header on the intercepted request, then abort it.
      for (const kit of ['ZS024','ZH019']) {
        const file=process.env['VISUAL_TEST_'+kit];
        if (!file) continue;
        await upload(readFileSync(file),'image/jpeg');
        const endpoint='**/api/search/visual/product';
        const pending=page.waitForRequest(r=>r.url().endsWith('/api/search/visual/product'));
        await page.route(endpoint,route=>route.abort('connectionfailed'),{times:1});
        await mode('submit').click();
        const req=await pending;
        assert.equal(req.headers()['x-product-code'],kit);
        await alert.waitFor();
        console.log('intercepted kit label',kit,'PASS');
        await page.keyboard.press('Escape');
        await mode('camera').waitFor({state:'hidden'});
        await id('search-camera').click();
        await mode('camera').waitFor();
      }
      await upload(a1,'image/webp');
      const fail='**/api/search/visual/product';
      await page.route(fail,route=>route.abort('connectionfailed'),{times:1});
      await mode('submit').click();
      await alert.waitFor();
      assert.equal(await page.locator('[data-visual-verdict=none]').count(),0);
      await page.keyboard.press('Escape');
      await mode('camera').waitFor({state:'hidden'});
      await input.fill('A1');
      assert.equal(await input.inputValue(),'A1');
      await input.fill('');
      await input.press('Escape');
      await id('search-camera').click();
      await mode('camera').waitFor();
    }
    assert.equal(await page.locator('[data-overlay="visual-search"]').evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
    assert.equal(await page.evaluate(()=>window.__camera.length),0);
    const start=performance.now();
    await mode('camera').click();
    if (!mobile) {
      await page.waitForFunction(()=>Array.from(document.querySelectorAll('video')).some(v=>v.srcObject && v.readyState>=2));
      console.log('fake-camera-ms',Math.round(performance.now()-start));
      const zoom=mode('camera-zoom');
      const streams=await page.evaluate(()=>window.__camera.length);
      await zoom.press('End');
      assert.equal(await zoom.inputValue(),'3');
      const video=page.locator('[data-overlay="visual-search"] video');
      const scale=()=>video.evaluate(v=>Math.abs(new DOMMatrix(getComputedStyle(v).transform).a));
      assert.equal(await scale(),3);
      await screenshot('camera-zoom');
      await zoom.press('Home');
      assert.equal(await scale(),1);
      assert.equal(await page.evaluate(()=>window.__camera.length),streams,'zoom reuses the active camera');
      assert.equal(visual.length,0);
    } else {
      await page.waitForTimeout(1000);
      await screenshot('permission');
      assert.equal(await page.evaluate(()=>window.__camera.length),0);
    }
    await mode('scan').click();
    await page.waitForFunction(()=>window.__camera.every(s=>s.getTracks().every(t=>t.readyState==='ended')));
    await mode('photo').click();
    await checkSuggestedCrop();
    await upload(a1,'image/webp');
    assert.equal(visual.length,0);
    await screenshot('crop');
    const pending=page.waitForResponse(r=>r.url().endsWith('/api/search/visual/product'));
    const time=performance.now();
    await mode('submit').click();
    const response=await pending;
    const result=await response.json();
    console.log(tag,'first-search-ms',Math.round(performance.now()-time), response.status(),result.status,result.code);
    assert.equal(result.items?.[0]?.product.id,'local-a1');
    await mode('results').waitFor();
    await screenshot('match');
    assert.ok(requests.some(p=>p.endsWith('.wasm')));
    assert.equal(await page.evaluate(()=>window.__kernels[0]),fallback?'js':'wasm');
    assert.equal(visual[0].mime,'image/jpeg');
    assert.ok(visual[0].bytes<=2097152);
    await mode('colour').click();
    const png=await page.evaluate(()=>{
      const c=document.createElement('canvas'); c.width=300; c.height=240;
      const g=c.getContext('2d'); g.fillStyle='#ff0000';g.fillRect(0,0,300,240);
      return c.toDataURL().split(',')[1];
    });
    await upload(Buffer.from(png,'base64'));
    await mode('editor').click();
    await mode('sample').waitFor();
    assert.match(await mode('sample').innerText(),/#ff0000/i);
    await mode('submit').click();
    await mode('filters').waitFor();
    await mode('results').waitFor();
    await screenshot('colour');
    assert.equal(visual.at(-1).mime,'application/json');
    assert.ok(visual.at(-1).bytes<512);
    // A result that finishes after a mode switch cannot reopen the old UI.
    let release;
    const gate = new Promise(resolve => { release=resolve; });
    const filterUrl='**/api/search/visual/colour';
    const before=page.waitForRequest(filterUrl);
    await page.route(filterUrl,async route=>{
      await gate;
      await route.continue().catch(()=>{});
    });
    await mode('filters').locator('input[type=checkbox]').check();
    await before;
    await mode('scan').click();
    release();
    await page.unroute(filterUrl);
    await page.waitForTimeout(250);
    assert.equal(await mode('results').count(),0);
    assert.equal(await mode('scan').getAttribute('aria-pressed'),'true');
    const barcode=await page.evaluate(bars=>{
      const c=document.createElement('canvas');c.width=bars.length*5+120;c.height=220;
      const g=c.getContext('2d');g.fillStyle='white';g.fillRect(0,0,c.width,c.height);g.fillStyle='black';
      bars.forEach((on,i)=>{if(on)g.fillRect(60+5*i,10,5,200);});
      return c.toDataURL().split(',')[1];
    },ean13Modules('0036000291452'));
    await upload(Buffer.from(barcode,'base64'));
    await mode('submit').click();
    await page.getByText('036000291452',{exact:true}).first().click();
    await page.waitForURL(/\/product\//);
    assert.match(decodeURIComponent(page.url()),/local-red/);
    assert.equal(visual.at(-1).mime,'application/json');
    assert.ok(visual.at(-1).bytes<512);
    console.log(tag, 'PASS', page.url(), visual, 'CSP', csp);
  } catch(e) {
    await screenshot('failed').catch(()=>{});
    console.error(tag, String(e).slice(0,450), (await page.locator('body').innerText()).slice(-550), visual, csp);
    process.exitCode=1;
  } finally { await ctx.close(); }
}
try {
  if (!process.argv.includes('--mobile')) await exercise(false,false);
  if (!process.argv.includes('--desktop')) await exercise(true,true);
} finally { await browser.close(); }
