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
const expectedForm={
 proofgate:{tool:'verify_claim_grounding',toolField:'Verification Tool',argsField:'Tool Arguments',defaultTool:'verify_claim_grounding'},
 citepulse:{tool:'verify_doi_and_citation',toolField:'Tool',argsField:'Arguments',defaultTool:'verify_doi_and_citation'},
 edgarpulse:{tool:'lookup_company_filings',toolField:'Tool',argsField:'Tool Arguments',defaultTool:'lookup_company_filings'},
 pkgguard:{tool:'audit_package',toolField:'Audit Tool',argsField:'Tool Arguments',defaultTool:'audit_package'},
 stacklens:{tool:'audit_ai_readiness',toolField:'Audit Tool',argsField:'Tool Arguments',defaultTool:'detect_tech_stack'}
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
  assert.equal(await page.locator('#ref-review').isVisible(),false);
  let example=['citepulse','proofgate','edgarpulse','pkgguard','stacklens'].includes(key);
  assert.equal(await page.locator('#ticket-sample').isVisible(),example);
  assert.equal(await page.textContent('#input-heading'),example?'Example Apify input':'Your Apify input');
  if(key==='proofgate'){
   await page.fill('#input-source','🌿 Open');await page.fill('#input-quote','Open'); example=false;
   assert.match(await page.locator('#hint').getByRole('status').textContent(),/Free local check.*offset 3 /);
   assert.equal(await page.locator('#free-route a').getAttribute('href'),'../#free-checks');
  }
  const text=await page.textContent('#json');
  const meta=expectedForm[key];
  const guide=await page.textContent('#handoff-guide');
  assert.ok(guide.includes('JSON')&&guide.includes('replace the whole input')&&guide.includes(meta.argsField));
  assert.equal(await page.evaluate(()=>document.querySelector('#form-route').open),false);
  await page.locator('#fields input, #fields textarea, #fields select').last().focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>document.activeElement.tagName),'SUMMARY');
  await tabTo('json');
  await tabTo('copy');
  await tabTo('save');
  await tabTo('form-route-summary');
  await tabTo('listing');
  await tabTo('form-route-summary','Shift+Tab');
  await tabTo('save','Shift+Tab');
  if(example){
   await page.keyboard.press('Enter');
   assert.match(await page.textContent('#message'),/Save example file again/);
  }
  const [download]=await Promise.all([page.waitForEvent('download'),page.keyboard.press('Enter')]);
  assert.equal(download.suggestedFilename(),key+'-input.json');
  assert.equal(fs.readFileSync(await download.path(),'utf8'),text);
  await download.delete();
  await tabTo('copy','Shift+Tab');
  if(example){
   await page.keyboard.press('Enter');
   assert.match(await page.textContent('#message'),/Copy example JSON again/);
  }
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#message').textContent.includes('Clipboard unavailable'));
  assert.equal(await page.evaluate(()=>window.getSelection().toString()),text);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'json');
  // Open optional Form route by keyboard, verify dropdown mapping, inner-arguments roundtrip, and copy denial fallback.
  await page.locator('#form-route-summary').focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(()=>document.querySelector('#form-route').open),true);
  assert.equal(await page.textContent('#form-tool'),meta.tool);
  const stepsText=await page.textContent('#form-route-steps');
  assert.ok(stepsText.includes('replace everything in '+meta.argsField));
  assert.ok((await page.locator('#form-route-summary').boundingBox()).height>=44);
  for (const id of ['message','args-message']) {
   const region=page.locator('#'+id);
   assert.equal(await region.getAttribute('role'),'status');
   assert.notEqual(await region.evaluate(el=>getComputedStyle(el).display),'none');
  }
  assert.ok(stepsText.includes(meta.toolField)&&stepsText.includes(meta.tool)&&stepsText.includes(meta.argsField));
  if(meta.tool!==meta.defaultTool)assert.ok(stepsText.includes(meta.defaultTool));
  const argsText=await page.textContent('#args-json');
  assert.equal(JSON.stringify({tool:meta.tool,arguments:JSON.parse(argsText)},null,2),text);
  await tabTo('args-json');
  await tabTo('copy-args');
  if(example){
   await page.keyboard.press('Enter');
   assert.match(await page.textContent('#args-message'),/Copy example arguments again/);
  }
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#args-message').textContent.includes('Clipboard unavailable'));
  assert.equal(await page.evaluate(()=>window.getSelection().toString()),argsText);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'args-json');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const [field,value]=badFields[key];
  const target=page.locator('#input-'+field);
  const initial=await target.inputValue();
  await target.fill(value);
  assert.equal(await target.getAttribute('aria-invalid'),'true');
  assert.equal(await target.getAttribute('aria-describedby'),'error-'+field);
  assert.ok((await page.textContent('#error-'+field)).trim());
  assert.ok(await page.isDisabled('#save')&&await page.isDisabled('#copy')&&await page.isDisabled('#copy-args'));
  assert.notEqual(await page.textContent('#json'),text);
  assert.notEqual(await page.textContent('#args-json'),argsText);
  await target.fill(initial);
  assert.equal(await target.getAttribute('aria-invalid'),'false');
  assert.equal(await page.textContent('#json'),text);
  assert.equal(await page.textContent('#args-json'),argsText);
  assert.ok(await page.isEnabled('#save')&&await page.isEnabled('#copy')&&await page.isEnabled('#copy-args'));
  const input=page.locator('#fields input, #fields textarea').first();
  await input.fill('');
  assert.ok(await page.isDisabled('#save')&&await page.isDisabled('#copy')&&await page.isDisabled('#copy-args'));
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  // Blurring an invalid field must not move Reset between pointer down and up.
  await page.click('#reset');
  assert.ok(await page.isEnabled('#save')&&await page.isEnabled('#copy-args'), key+' at '+width+'px: Reset missed after blur');
  assert.equal(await page.textContent('#message'),'Example loaded.');
 }
 // Check the direct bibliography link, sample export guard, local review, and a full paste from a spreadsheet.
 await page.goto("https://local.invalid/tools/#references");
 const list=page.locator('#input-references');
 await list.waitFor();
 assert.equal(await page.locator('#ref-count').getAttribute('aria-live'),null);
 assert.equal(await page.locator('#ref-review').getAttribute('aria-live'),null);
 assert.equal(await page.textContent('#input-heading'),'Example Apify input');
 assert.equal(await page.locator('#ref-sample-banner').isVisible(),true);
 assert.equal(await page.locator('#ticket-sample').isVisible(),true);
 assert.equal(await page.textContent('#copy-label'),'Copy example JSON');
 assert.equal(await page.textContent('#save-label'),'Save example file');
 assert.equal(await page.textContent('#copy-args-label'),'Copy example arguments');
 assert.ok((await page.textContent('#handoff-guide')).includes('Arguments'));
 assert.equal(await page.evaluate(()=>document.querySelector('#form-route').open),false);
 assert.match(await page.textContent('#ref-count'),/2 of 25 references ready \(2 distinct\)/);
 assert.match(await page.textContent('#ref-review-list'),/Optional titles missing:.*line 2/);
 assert.match(await page.textContent('#ref-scope-note'),/does not verify whether DOIs exist/i);
 const sampleBatch=await page.textContent('#json');
 const sampleArgs=await page.textContent('#args-json');
 assert.equal(JSON.stringify({tool:'check_reference_list',arguments:JSON.parse(sampleArgs)},null,2),sampleBatch);
 let accidentalSampleDownload=false;
 const watchDownload=()=>{accidentalSampleDownload=true;};
 page.on('download',watchDownload);
 await page.click('#save');
 await page.waitForFunction(()=>document.querySelector('#message').textContent.includes('Built-in example is loaded'));
 assert.equal(accidentalSampleDownload,false);
 page.off('download',watchDownload);
 const [sampleFile]=await Promise.all([page.waitForEvent('download'),page.click('#save')]);
 assert.equal(sampleFile.suggestedFilename(),'citepulse-references-input.json');
 assert.equal(fs.readFileSync(await sampleFile.path(),'utf8'),sampleBatch);
 await sampleFile.delete();
 await page.click('#copy');
 await page.waitForFunction(()=>document.querySelector('#message').textContent.includes('Copy example JSON again'));
 await page.click('#copy');
 await page.waitForFunction(()=>document.querySelector('#message').textContent.includes('Clipboard unavailable'));
 assert.equal(await page.evaluate(()=>window.getSelection().toString()),sampleBatch);
 assert.equal(await page.evaluate(()=>document.activeElement.id),'json');
 // Optional Form route on #references: verify non-default tool warning and same-action sample guard.
 await page.click('#form-route-summary');
 assert.equal(await page.evaluate(()=>document.querySelector('#form-route').open),true);
 assert.equal(await page.textContent('#form-tool'),'check_reference_list');
 const refSteps=await page.textContent('#form-route-steps');
 assert.ok(refSteps.includes('Tool')&&refSteps.includes('check_reference_list')&&refSteps.includes('verify_doi_and_citation')&&refSteps.includes('Arguments'));
 await page.click('#copy-args');
 await page.waitForFunction(()=>document.querySelector('#args-message').textContent.includes('Copy example arguments again'));
 await page.click('#copy');
 await page.waitForFunction(()=>document.querySelector('#message').textContent.includes('Copy example JSON again'));
 assert.equal(await page.textContent('#args-message'),'');
 await page.click('#copy-args');
 await page.waitForFunction(()=>document.querySelector('#args-message').textContent.includes('Copy example arguments again'));
 await page.click('#copy-args');
 await page.waitForFunction(()=>document.querySelector('#args-message').textContent.includes('Clipboard unavailable'));
 assert.equal(await page.evaluate(()=>window.getSelection().toString()),sampleArgs);
 assert.equal(await page.evaluate(()=>document.activeElement.id),'args-json');
 await page.locator('#reset').focus();
 await tabTo('mode-single');
 await tabTo('mode-references');
 await tabTo('input-references');
 assert.equal(await list.getAttribute('aria-describedby'),'error-references ref-count');
 assert.equal(await page.textContent('#price'),'$0.020');
 assert.match(await page.textContent('#event'),/reference-list-audit/);
 assert.equal(await page.locator('#listing').getAttribute('href'),'https://apify.com/m1vj/citepulse-mcp');
 // Blur announces concise status without shifting controls.
 await page.keyboard.press('Tab');
 assert.match(await page.textContent('#field-notice'),/2 of 25 references ready \(2 distinct\)/);
 // Check normalized duplicates with blank lines, conflicting titles, missing title and exact unchanged output.
 const reviewInput='10.1038/NATURE14539\tDeep learning\n\nhttps://doi.org/10.1038/nature14539.\tDifferent title\nDOI: 10.1038/nature12373';
 await list.fill(reviewInput);
 assert.equal(await page.locator('#ref-sample-banner').isVisible(),false);
 assert.equal(await page.locator('#ticket-sample').isVisible(),false);
 assert.equal(await page.textContent('#input-heading'),'Your Apify input');
 assert.equal(await page.textContent('#copy-label'),'Copy JSON');
 assert.equal(await page.textContent('#save-label'),'Save file');
 assert.equal(await page.textContent('#copy-args-label'),'Copy arguments JSON');
 assert.equal(await page.locator('#ref-count').getAttribute('data-state'),'warn');
 assert.match(await page.textContent('#ref-count'),/3 of 25 references ready \(2 distinct/);
 const reviewText=await page.textContent('#ref-review-list');
 assert.match(reviewText,/10\.1038\/nature14539 \(lines 1, 3 · conflicting titles\)/);
 assert.match(reviewText,/Optional titles missing:.*line 4/);
 const dupFull=await page.textContent('#json');
 const dupArgs=await page.textContent('#args-json');
 assert.deepEqual(JSON.parse(dupFull),{
  tool:'check_reference_list',
  arguments:{
   references:[
    {doi:'10.1038/nature14539',title:'Deep learning'},
    {doi:'10.1038/nature14539',title:'Different title'},
    {doi:'10.1038/nature12373'}
   ]
  }
 });
 assert.equal(JSON.stringify({tool:'check_reference_list',arguments:JSON.parse(dupArgs)},null,2),dupFull);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 const refs=Array.from({length:25},(_,i)=>({doi:'10.1234/paper'+i,title:'Café & research '+i}));
 const lines=refs.map(r=>'https://doi.org/'+r.doi+'\t'+r.title).join('\n');
 await list.fill(lines);
 const batch=await page.textContent('#json');
 const batchArgs=await page.textContent('#args-json');
 assert.deepEqual(JSON.parse(batch),{tool:'check_reference_list',arguments:{references:refs}});
 assert.equal(JSON.stringify({tool:'check_reference_list',arguments:JSON.parse(batchArgs)},null,2),batch);
 assert.match(await page.textContent('#ref-count'),/25 of 25 references ready \(25 distinct\)/);
 await page.click('#copy');
 await page.waitForFunction(()=>document.querySelector('#message').textContent.includes('Clipboard unavailable'));
 assert.equal(await page.evaluate(()=>window.getSelection().toString()),batch);
 assert.equal(await page.evaluate(()=>document.activeElement.id),'json');
 await page.click('#copy-args');
 await page.waitForFunction(()=>document.querySelector('#args-message').textContent.includes('Clipboard unavailable'));
 assert.equal(await page.evaluate(()=>window.getSelection().toString()),batchArgs);
 assert.equal(await page.evaluate(()=>document.activeElement.id),'args-json');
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
   assert.ok(await page.isDisabled('#save')&&await page.isDisabled('#copy')&&await page.isDisabled('#copy-args'));
   assert.ok(!(await page.textContent('#json')).includes('paper24'));
   assert.ok(!(await page.textContent('#args-json')).includes('paper24'));
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }
 await list.fill(lines);
 await page.click('#mode-single');
 await page.locator('#input-doi').waitFor();
 assert.equal(await page.evaluate(()=>document.querySelector('#form-route').open),false);
 assert.equal(await page.textContent('#form-tool'),'verify_doi_and_citation');
 assert.equal(await page.textContent('#args-message'),'');
 assert.equal(await page.locator('#ref-review').isVisible(),false);
 assert.equal(await page.locator('#ref-count').isVisible(),false);
 assert.equal(await page.textContent('#field-notice'),'');
 assert.equal(await page.textContent('#input-heading'),'Your Apify input');
 assert.equal(await page.textContent('#price'),'$0.010');
 assert.equal(JSON.parse(await page.textContent('#json')).tool,'verify_doi_and_citation');
 await page.click('#mode-references');
 await list.waitFor();
 assert.equal(await list.inputValue(),lines);
 await list.fill('bad');
 await page.click('#reset');
 assert.ok(await page.isEnabled('#save'));
 assert.equal(await page.locator('#ref-sample-banner').isVisible(),true);
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 console.log('PASS width',width,'5 destinations, sample guard, local review, batch export and recovery, drafts, quote, keyboard focus, download, copy denial, malformed and empty input, stale-state clearing, recovery, fit');
}
assert.deepEqual(errors,[]);
console.log('PASS no CSP, JS or network errors');
} finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
