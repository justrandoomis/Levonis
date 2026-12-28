/** Real production JS, local Worker, D1/R2, CPU and real browser camera API (fake hardware). */
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { ean13Modules } from '../../tests/fixtures/barcodeImages.ts';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const base='http://127.0.0.1:8787';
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
    await page.screenshot({path:out+'/'+tag+'-'+name+'.png', animations:'disabled'});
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
    } else {
      await page.waitForTimeout(1000);
      await screenshot('permission');
      assert.equal(await page.evaluate(()=>window.__camera.length),0);
    }
    await mode('scan').click();
    await page.waitForFunction(()=>window.__camera.every(s=>s.getTracks().every(t=>t.readyState==='ended')));
    await mode('photo').click();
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
