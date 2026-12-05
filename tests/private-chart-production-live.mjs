import assert from 'node:assert/strict';
const origin='https://www.pipsepaisa.com',api='https://pipsepaisa-api.vercel.app/api/private-chart';
for(const [method,headers,body,expected] of [['GET',{},undefined,405],['POST',{'Content-Type':'application/json'},'{"mode":"workspace"}',401],['POST',{'Content-Type':'application/json',Authorization:'Bearer invalid.jwt.token'},'{"mode":"workspace"}',403]]){
 const r=await fetch(api,{method,headers,...(body?{body}:{}),cache:'no-store',signal:AbortSignal.timeout(20000)});assert.equal(r.status,expected,method+' protected API denial');assert.match(r.headers.get('cache-control')||'',/no-store/);const json=await r.json();assert.equal(json.html,undefined);console.log('PASS actual protected API',method,expected);
}
const cors=await fetch(api,{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'authorization,content-type'},signal:AbortSignal.timeout(20000)});assert.equal(cors.status,204);assert.equal(cors.headers.get('access-control-allow-origin'),origin);
const hostile=await fetch(api,{method:'OPTIONS',headers:{Origin:'https://untrusted.example','Access-Control-Request-Method':'POST'},signal:AbortSignal.timeout(20000)});assert.equal(hostile.status,403);assert.equal(hostile.headers.get('access-control-allow-origin'),null);
console.log('PASS live CORS allowlist and hostile-origin denial');
if(process.env.EXPECT_SITE==='1'){
 const shell=await fetch(origin+'/advancedcharts/',{cache:'no-store',signal:AbortSignal.timeout(20000)});assert.ok(shell.ok);const html=await shell.text();assert.match(html,/owner-workspace/);assert.doesNotMatch(html,/<iframe|biquote\.io/i);assert.doesNotMatch(html,/<header>/i);assert.match(html,/id="editor-bar"/);assert.match(html,/owner-chart\.mjs\?v=3-gated-action/);assert.match(html,/owner-chart\.css\?v=2-premium/);console.log('PASS actual production compact shell and bottom Pine panel revision');
 const old=await fetch(origin+'/advanced-chart-preview/',{cache:'no-store',signal:AbortSignal.timeout(20000)});assert.ok(old.ok);const former=await old.text();assert.match(former,/url=\/advancedcharts\//);assert.doesNotMatch(former,/<script|<iframe/i);
 const alt=await fetch('https://hassan-87psp.github.io/PipSePaisa/advanced-chart-preview/',{cache:'no-store',signal:AbortSignal.timeout(20000)});const altBody=await alt.text();assert.ok(alt.status===404||alt.status===403||/url=\/advancedcharts\//.test(altBody)||alt.url.startsWith(origin+'/advancedcharts/'),'Former alternate GitHub Pages route still serves chart');
 const original=await fetch(origin+'/live-charts/',{signal:AbortSignal.timeout(20000)});assert.ok(original.ok);const oldCharts=await original.text();assert.match(oldCharts,/Live Charts|TradingView/i);
 const {chromium}=await import('playwright');const browser=await chromium.launch({headless:true});
 try{
  for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
   const page=await browser.newPage({viewport});const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.goto(origin+'/advancedcharts/',{waitUntil:'domcontentloaded',timeout:30000});
   await page.locator('#access-state').filter({hasText:/Sign in required/}).waitFor({timeout:30000});
   assert.equal(await page.locator('iframe').count(),0);assert.equal(await page.locator('#owner-workspace').isVisible(),false);
   await page.goto(origin+'/advanced-chart-preview/',{waitUntil:'domcontentloaded',timeout:30000});
   await page.waitForURL('**/advancedcharts/',{timeout:30000});await page.locator('#access-state').filter({hasText:/Sign in required/}).waitFor({timeout:30000});
   assert.equal(await page.locator('iframe').count(),0);assert.deepEqual(errors,[]);
   console.log('PASS actual production guest and former direct route denied in Chromium',viewport.width);await page.close();
  }
 }finally{await browser.close();}
 console.log('PASS actual production secure shell, old route redirect and original public Live Charts');
}
