// Run with Node, Playwright and Chrome. Never navigate to a real Actor or send inputs.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
(async()=>{
const file=path.join(__dirname,'../site/tools/index.html');
const browser=await chromium.launch({channel:'chrome',headless:true});
console.log("Browser",browser.version(),"sha256",crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"));
try {
const page=await browser.newPage();
page.setDefaultTimeout(4000);
const errors=[];
page.on("pageerror",e=>errors.push(e.message));
page.on("console",m=>{if(m.type()==='error')errors.push(m.text())});
await page.route("**/*",route=>{
 if(route.request().url()==="https://local.invalid/tools/")return route.fulfill({path:file});
 errors.push("unexpected request");return route.abort();
});
await page.addInitScript(()=>{
 Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw Error('Denied')}}});
});
await page.goto("https://local.invalid/tools/#proofgate");
const badFields={
 proofgate:['quote','x'.repeat(2001)],
 citepulse:['doi','https://doi.org/10.1234/../foo'],
 edgarpulse:['company','CIK0000'],
 pkgguard:['version','^3.0.0'],
 stacklens:['html','https://example.org/']
};
async function tabTo(selector, key='Tab'){
 await page.keyboard.press(key);
 const focused=await page.evaluate(()=>{
  const el=document.activeElement;
  return {id:el.id,outline:parseFloat(getComputedStyle(el).outlineWidth),visible:el.matches(':focus-visible')};
 });
 assert.equal(focused.id,selector);
 assert.ok(focused.visible && focused.outline>0,'No keyboard focus indicator on '+selector);
}
for(const width of [1120,800,375,360]){
 await page.setViewportSize({width,height:800});
 for(const key of ['proofgate','citepulse','edgarpulse','pkgguard','stacklens']){
  if(width>760)await page.locator('#tasks button[value="'+key+'"]').click();
  else await page.selectOption('#picker',key);
  await page.waitForFunction(k=>document.querySelector('#listing').href==='https://apify.com/m1vj/'+k+'-mcp',key);
  await page.click('#reset');
  assert.equal(await page.locator('#free-route').isVisible(),key==='proofgate');
  if(key==='proofgate'){
   await page.fill('#input-source','🌿 Open');await page.fill('#input-quote','Open');
   assert.match(await page.textContent('#hint'),/Free local check.*offset 3 /);
   assert.equal(await page.locator('#free-route a').getAttribute('href'),'../#workbench');
  }
  const text=await page.textContent('#json');
  await page.locator('#fields input, #fields textarea, #fields select').last().focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>document.activeElement.tagName),'SUMMARY');
  await tabTo('json');
  await tabTo('copy');
  await tabTo('save');
  await tabTo('listing');
  await tabTo('save','Shift+Tab');
  const [download]=await Promise.all([page.waitForEvent('download'),page.keyboard.press('Enter')]);
  assert.equal(download.suggestedFilename(),key+'-input.json');
  assert.equal(fs.readFileSync(await download.path(),'utf8'),text);
  await download.delete();
  await tabTo('copy','Shift+Tab');
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#message').textContent.includes('Clipboard unavailable'));
  assert.equal(await page.evaluate(()=>window.getSelection().toString()),text);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'json');
  const [field,value]=badFields[key];
  const target=page.locator('#input-'+field);
  const initial=await target.inputValue();
  await target.fill(value);
  assert.equal(await target.getAttribute('aria-invalid'),'true');
  assert.equal(await target.getAttribute('aria-describedby'),'error-'+field);
  assert.ok((await page.textContent('#error-'+field)).trim());
  assert.ok(await page.isDisabled('#save')&&await page.isDisabled('#copy'));
  assert.notEqual(await page.textContent('#json'),text);
  await target.fill(initial);
  assert.equal(await target.getAttribute('aria-invalid'),'false');
  assert.equal(await page.textContent('#json'),text);
  assert.ok(await page.isEnabled('#save')&&await page.isEnabled('#copy'));
  const input=page.locator('#fields input, #fields textarea').first();
  await input.fill('');
  assert.ok(await page.isDisabled('#save')&&await page.isDisabled('#copy'));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  // Blurring an invalid field must not move Reset between pointer down and up.
  await page.click('#reset');
  assert.ok(await page.isEnabled('#save'), key+' at '+width+'px: Reset missed after blur');
  assert.equal(await page.textContent('#message'),'Example loaded.');
 }
 // Check the direct bibliography link and a full paste from a spreadsheet.
 await page.goto("https://local.invalid/tools/#references");
 const list=page.locator('#input-references');
 await list.waitFor();
 await page.locator('#reset').focus();
 await tabTo('mode-single');
 await tabTo('mode-references');
 await tabTo('input-references');
 assert.equal(await list.getAttribute('aria-describedby'),'error-references ref-count');
 assert.equal(await page.textContent('#price'),'$0.020');
 assert.match(await page.textContent('#event'),/reference-list-audit/);
 assert.equal(await page.locator('#listing').getAttribute('href'),'https://apify.com/m1vj/citepulse-mcp');
 const refs=Array.from({length:25},(_,i)=>({doi:'10.1234/paper'+i,title:'Café & research '+i}));
 const lines=refs.map(r=>'https://doi.org/'+r.doi+'\t'+r.title).join('\n');
 await list.fill(lines);
 const batch=await page.textContent('#json');
 assert.deepEqual(JSON.parse(batch),{tool:'check_reference_list',arguments:{references:refs}});
 assert.match(await page.textContent('#ref-count'),/25 of 25 references ready/);
 await page.click('#copy');
 await page.waitForFunction(()=>document.querySelector('#message').textContent.includes('Clipboard unavailable'));
 assert.equal(await page.evaluate(()=>window.getSelection().toString()),batch);
 assert.equal(await page.evaluate(()=>document.activeElement.id),'json');
 await page.locator('#save').focus();
 const [file25]=await Promise.all([page.waitForEvent('download'),page.keyboard.press('Enter')]);
 assert.equal(file25.suggestedFilename(),'citepulse-references-input.json');
 assert.equal(fs.readFileSync(await file25.path(),'utf8'),batch);
 await file25.delete();
 for(const invalid of [lines+'\n10.1234/extra','10.1234/a\nnot-a-doi','']){
   await list.fill(invalid);
   assert.equal(await list.getAttribute('aria-invalid'),'true');
   assert.match(await page.textContent('#error-references'),invalid=== '' ? /Paste 1 to 25/ : invalid===lines+'\n10.1234/extra' ? /line 26/ : /Line 2:/);
   assert.equal(await page.locator('#ref-count').getAttribute('data-state'),'error');
   assert.ok(await page.isDisabled('#save')&&await page.isDisabled('#copy'));
   assert.ok(!(await page.textContent('#json')).includes('paper24'));
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }
 await list.fill(lines);
 await page.click('#mode-single');
 await page.locator('#input-doi').waitFor();
 assert.equal(await page.textContent('#price'),'$0.010');
 assert.equal(JSON.parse(await page.textContent('#json')).tool,'verify_doi_and_citation');
 await page.click('#mode-references');
 await list.waitFor();
 assert.equal(await list.inputValue(),lines);
 await list.fill('bad');
 await page.click('#reset');
 assert.ok(await page.isEnabled('#save'));
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 console.log('PASS width',width,'5 destinations, batch export and recovery, drafts, quote, keyboard focus, download, copy denial, malformed and empty input, recovery, fit');
}
assert.deepEqual(errors,[]);
console.log('PASS no CSP, JS or network errors');
} finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
