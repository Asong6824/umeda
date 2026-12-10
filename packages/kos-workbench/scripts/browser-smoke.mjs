import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(path.join(repo, 'apps/desktop/package.json'));
const origin = process.env.KOS_QA_ORIGIN ?? 'http://127.0.0.1:55482';
const output = process.env.KOS_QA_OUTPUT ?? path.join(os.tmpdir(), 'umeda-kos-qa'); await fs.mkdir(output, { recursive: true });
const { _electron } = require('playwright-core');
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'umeda-kos-browser-'));
const main = directory + '/main.cjs';
await fs.writeFile(main, `const {app,BrowserWindow}=require('electron');app.setPath('userData',${JSON.stringify(directory+'/profile')});app.whenReady().then(()=>{const win=new BrowserWindow({width:1440,height:1000,webPreferences:{contextIsolation:true,nodeIntegration:false}});win.loadURL(${JSON.stringify(origin)});});`);
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({executablePath:require('electron'),args:[main],env});
try {
 await fetch(origin+'/__offline',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({offline:false})});
 const page=await app.firstWindow(),errors=[];
 page.on('pageerror',error=>{errors.push(error.message);console.error(error.stack);});
 await page.addInitScript(()=>{window.__UMEDA_BOOT__={platform:'desktop',theme:'light',locale:'zh-CN'};});
 await page.reload();
 if (process.env.KOS_QA_SCREEN === 'reading-layout') {
  // E2E: production embedded entry, synthetic files. Covers the prior blank-reader
  // / cramped auxiliary-panel regression and list continuity across width changes.
  // Chromium geometry is not iPadOS multitasking or touch/VoiceOver evidence.
  for (const viewport of [{width:946,height:834},{width:768,height:1024},{width:580,height:820},{width:390,height:844},{width:320,height:640}]) for (const theme of ['light','dark']) {
   await page.setViewportSize(viewport); await page.goto(`${origin}/?platform=mobile&theme=${theme}`);
   await page.locator('.library-file').first().waitFor();
   assert.equal(await page.locator('.knowledge-shell').getAttribute('data-view'),'files');
   await page.locator('.document-row').filter({hasText:'Reading PDF'}).click();
   await page.locator('.kos-reader-pdf-canvas').first().waitFor();
   await page.locator('.reader-loading').waitFor({state:'detached'});
   const list=await page.locator('.knowledge-main').boundingBox(), reader=await page.locator('.knowledge-reader').boundingBox();
   if(viewport.width>=760) assert(list.x+list.width<=reader.x+1, 'List and content must be separate panes');
   else assert(reader.width<=viewport.width && reader.x===0, 'Narrow reading must fit the host viewport');
   const controls=await page.locator('.document-reader button').evaluateAll(nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return {label:node.getAttribute('aria-label')||node.textContent,width:r.width,height:r.height};}).filter(r=>r.width>0&&r.height>0));
   assert.deepEqual(controls.filter(r=>r.width<44||r.height<44),[],'Reader touch targets');
   await page.locator('.reader-toolbar').getByRole('button',{name:'目录',exact:true}).click();
   const panel=await page.locator('.reader-panel').boundingBox(), body=await page.locator('.reader-body').boundingBox();
   assert(Math.abs(panel.y-body.y)<1 && panel.y+panel.height<=body.y+body.height+1,'Auxiliary panel belongs to the body, not a fixed header offset');
   await page.locator('.reader-toolbar').getByRole('button',{name:'目录',exact:true}).click();
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'No page overflow');
   await page.screenshot({path:path.join(output,`reading-${viewport.width}x${viewport.height}-${theme}.png`)});
   await page.locator('.document-reader').getByRole('button',{name:'返回',exact:true}).click();
   await page.locator('.document-row').filter({hasText:'阅读资料'}).click();
   await page.locator('.markdown-content').getByText('知识来自持续阅读与实践。',{exact:true}).waitFor();
   await page.screenshot({path:path.join(output,`text-reading-${viewport.width}x${viewport.height}-${theme}.png`)});
  }
  await page.setViewportSize({width:946,height:834}); await page.goto(`${origin}/?platform=mobile`);
  await page.locator('.library-file').first().waitFor();
  await page.locator('.knowledge-main').evaluate(node=>{node.scrollTop=80;});
  await page.locator('.document-row').filter({hasText:'Reading PDF'}).click(); await page.locator('.kos-reader-pdf-canvas').first().waitFor();
  const selectedRow=page.locator('.document-row').filter({hasText:'Reading PDF'});
  await page.locator('.knowledge-main').evaluate(node=>{node.dataset.continuity='same-list';});
  await page.locator('.reader-adapter-host').evaluate(node=>{node.dataset.continuity='same-reader';});
  await page.setViewportSize({width:580,height:820}); await page.setViewportSize({width:946,height:834});
  assert.equal(await page.locator('.reader-adapter-host').getAttribute('data-continuity'),'same-reader');
  await page.locator('.document-reader').getByRole('button',{name:'返回',exact:true}).click();
  // Toolbar/row heights reflow when the pane closes. The same list stays
  // scrolled, with the selected document still visible, rather than restarting.
  assert.equal(await page.locator('.knowledge-main').getAttribute('data-continuity'),'same-list');
  const row=await selectedRow.boundingBox();
  assert(row.y>=0 && row.y+row.height<=834 && await page.locator('.knowledge-main').evaluate(node=>node.scrollTop)>0,'Return to the selected document in the scrolled list');
  assert.deepEqual(errors,[]); console.log(JSON.stringify({mobileLibraryLanding:true,listReaderSplit:true,widthContinuity:true,pdfAndText:true,readerTargets44:true,bodyRelativePanels:true,bothThemes:true,errors,output}));
 } else if (process.env.KOS_QA_SCREEN === 'content-polish') {
  // E2E / DESIGN §1 and mobile-adaptive-layout: readable summaries, bounded
  // tag discovery and missing-cover titles through the production embedded entry.
  // Use a fresh preview with KOS_QA_FIXTURE=content-polish; no owner files/accounts.
  for (const viewport of [{width:320,height:640},{width:390,height:844},{width:580,height:820},{width:768,height:1024},{width:946,height:834}]) for (const theme of ['light','dark']) {
   await page.setViewportSize(viewport); await page.goto(`${origin}/?platform=mobile&theme=${theme}`);
   await page.locator('.knowledge-sidebar').getByRole('button',{name:'卡片库',exact:true}).click();
   const card=page.locator('.knowledge-card-open').filter({hasText:'摘要格式验收'});
   await card.waitFor(); const summary=await card.locator('p').textContent();
   assert(summary.includes('核心观点：参考 原始文档') && summary.includes('example.org…') && summary.includes('来源卡片'));
   assert(!/https:\/\/|\*\*|\[\[/.test(summary),'No raw Markdown or long URLs in the summary');
   await page.getByRole('textbox',{name:'搜索卡片和标签',exact:true}).fill('source=polish');
   assert.equal(await page.locator('.knowledge-card-open').count(),1,'Search still uses the original excerpt');
   await page.getByRole('textbox',{name:'搜索卡片和标签',exact:true}).fill('');
   await card.scrollIntoViewIfNeeded();
   await page.screenshot({path:path.join(output,`cards-${viewport.width}-${theme}.png`)});
   await page.locator('.knowledge-sidebar').getByRole('button',{name:'标签',exact:true}).click();
   assert.equal(await page.locator('.knowledge-tags-options button').count(),12,'Bounded initial tag choices');
   await page.getByRole('button',{name:'加载更多标签',exact:true}).click();
   assert.equal(await page.locator('.knowledge-tags-options button').count(),24);
   await page.getByRole('searchbox',{name:'搜索标签',exact:true}).fill('标签29');
   await page.locator('.knowledge-tags-options').getByRole('button',{name:'标签29',exact:true}).click();
   assert.equal(await page.locator('.knowledge-card-open').count(),1);
   assert.equal(await page.evaluate(()=>document.activeElement.textContent),'标签29','Keyboard focus follows the selected control');
   await page.getByRole('searchbox',{name:'搜索标签',exact:true}).fill('标签00');
   assert.equal(await page.locator('.knowledge-tags-selection [aria-pressed=true]').textContent(),'标签29');
   assert.equal(await page.locator('.knowledge-tags-options button').count(),1);
   assert(await page.locator('.knowledge-card-open').textContent().then(text=>text.includes('标签卡片 29')),'Tag discovery does not change the current content filter');
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Tags fit a narrow window');
   const targets=await page.locator('.knowledge-tags button,.knowledge-tags input').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect()).filter(r=>r.width>0&&r.height>0).map(r=>({width:r.width,height:r.height})));
   assert.deepEqual(targets.filter(r=>r.width<44||r.height<44),[],'44pt tag controls even with a fine pointer');
   await page.screenshot({path:path.join(output,`tags-${viewport.width}-${theme}.png`)});
   await page.locator('.knowledge-tags-selection').getByRole('button',{name:'全部',exact:true}).click();
   assert(await page.locator('.knowledge-card-open').count()>1,'Removing the filter restores cards');
   await page.goto(`${origin}/bookshelf?platform=mobile&theme=${theme}`);
   const book=page.locator('.bookshelf-open').filter({hasText:'用于验证窄屏的很长书籍名称'});
   await book.waitFor(); await page.locator('.bookshelf-book-reading').first().waitFor();
   assert.equal((await book.textContent()).match(/用于验证窄屏的很长书籍名称/g).length,1,'One source of book title text');
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Bookshelf fits a narrow window');
   await book.scrollIntoViewIfNeeded();
   await page.screenshot({path:path.join(output,`books-${viewport.width}-${theme}.png`)});
  }
  for (const width of [320,946]) {
   await page.setViewportSize({width,height:834}); await page.goto(`${origin}/?platform=mobile&theme=dark`);
   await page.locator('.knowledge-sidebar').getByRole('button',{name:'标签',exact:true}).click();
   await page.evaluate(()=>window.dispatchEvent(new CustomEvent('umeda-locale-change',{detail:'en'})));
   await page.getByRole('searchbox',{name:'Search tags',exact:true}).fill('not-a-real-tag');
   await page.getByText('No matching tags',{exact:true}).waitFor();
   await page.getByRole('button',{name:'Clear tag search',exact:true}).click();
   assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'Search tags');
   await page.getByRole('textbox',{name:'Search card content',exact:true}).waitFor();
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'English tag controls fit');
   await page.screenshot({path:path.join(output,`tags-${width}-english-dark.png`)});
  }
  await page.setViewportSize({width:946,height:834}); await page.goto(`${origin}/?platform=desktop&theme=dark`);
  await page.locator('.knowledge-sidebar').getByRole('button',{name:'卡片库',exact:true}).click();
  await page.screenshot({path:path.join(output,'cards-desktop-dark.png')});
  assert.deepEqual(errors,[]);console.log(JSON.stringify({plainSummaries:true,originalSearch:true,boundedTags:true,selectedFilterKept:true,keyboardFocus:true,tagTargets44:true,longBookTitles:true,bothThemes:true,englishLabels:true,errors,output}));
 } else if (process.env.KOS_QA_SCREEN === 'mobile-targets') {
  // E2E / ios-native-design §5: the production embedded entry must keep 44pt
  // controls on a wide iPad even with a fine pointer. Existing smoke coverage
  // only checked phone overflow/reordering, not tappable bounds. Minimal failure:
  // mobile host at 768×1024; use the same entry with Desktop boot as a control.
  const targets = async selector => page.locator(selector).evaluateAll(nodes => nodes.map(node => {
   const {width,height}=node.getBoundingClientRect();return {label:node.getAttribute('aria-label')||node.textContent.trim(),width,height};
  }).filter(bounds=>bounds.width>0&&bounds.height>0));
  const checkTargets = async selector => {
   const bounds=await targets(selector);assert(bounds.length>0);
   assert.deepEqual(bounds.filter(({width,height})=>width<44||height<44),[], 'Mobile controls must have at least 44×44pt hit targets');
  };
  assert(await page.evaluate(()=>matchMedia('(pointer: fine)').matches), 'Exercise the iPad trackpad case, not only coarse-pointer CSS');
  const touch = await page.context().newCDPSession(page);
  const swipe = async (x,y,dx,dy) => {
   await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]});
   for(let step=1;step<=5;step++) await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*step/5,y:y+dy*step/5,id:1}]});
   await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  };
  let touchDrag=false,touchScroll=false;
  for (const screen of ['workbench','bookshelf']) {
   const selector=screen==='workbench'?'.dashboard-toolbar button,.dashboard-toolbar select,.dashboard-layout-toolbar button,.dashboard-grip':'.bookshelf-browser button:not(.bookshelf-open),.bookshelf-browser select,.bookshelf-search input';
   await page.setViewportSize({width:1024,height:768});await page.goto(`${origin}/${screen}?platform=desktop`);
   await page.locator(screen==='workbench'?'.dashboard-grid':'.bookshelf-book').first().waitFor();
   assert((await targets(selector)).some(({height})=>height<44),'Desktop compact control sizing stays unchanged');
   if(screen==='bookshelf') for(let index=0;index<6;index++) {
    const result=await (await page.request.post(origin+'/bridge',{data:{operation:'library',payload:{command:'editBookshelf',args:{edit:{action:'create',id:`qa-touch-${index}`,name:`触控分类 ${index+1}`,vaultId:'notes'}}}}})).json();
    assert(!result.error||result.error==='BOOKSHELF_TAB_EXISTS',result.error);
   }
   for (const viewport of [{width:320,height:640},{width:390,height:844},{width:580,height:820},{width:768,height:1024},{width:1024,height:768},{width:852,height:393}]) for (const theme of ['light','dark']) {
    await page.setViewportSize(viewport);await page.goto(`${origin}/${screen}?platform=mobile&theme=${theme}`);
    await page.locator(screen==='workbench'?'.dashboard-grid':'.bookshelf-book').first().waitFor();
    assert(await page.evaluate(()=>matchMedia('(pointer: fine)').matches));
    // The embedded entry has no Desktop flex parent. Keep its own scroll region
    // inside the host viewport rather than growing an unbounded document.
    const shell=screen==='workbench'?'.dashboard-shell':'.bookshelf-shell';
    assert(await page.locator(shell).evaluate(node=>Math.abs(node.getBoundingClientRect().height-innerHeight)<1));
    if(screen==='workbench') await page.locator('.dashboard-toolbar button[aria-pressed]').click();
    await checkTargets(selector);
    if(screen==='workbench'&&viewport.width===768&&theme==='light') {
     await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
     const card=page.locator('.dashboard-schedule'),original=await card.getAttribute('style'),box=await page.locator('.dashboard-schedule .dashboard-grip').boundingBox();
     await swipe(box.x+box.width/2,box.y+box.height/2,100,48);
     await page.waitForFunction(value=>document.querySelector('.dashboard-schedule').getAttribute('style')!==value,original);
     touchDrag=true;
     await page.getByRole('button',{name:'恢复默认布局',exact:true}).click();
     const scroller=page.locator('.dashboard-scroll'),scrollBox=await scroller.boundingBox();
     await touch.send('Input.synthesizeScrollGesture',{x:scrollBox.x+scrollBox.width-60,y:scrollBox.y+scrollBox.height-100,yDistance:-150,gestureSourceType:'touch',speed:600});
     await page.waitForFunction(()=>document.querySelector('.dashboard-scroll').scrollTop>0);touchScroll=true;
     await scroller.evaluate(node=>node.scrollTop=0);
     await touch.send('Emulation.setTouchEmulationEnabled',{enabled:false});
    }
    if(screen==='bookshelf') {
     await page.locator('.bookshelf-new-category').click();
     await checkTargets('.bookshelf-category-form button,.bookshelf-category-form input');
     await page.locator('.bookshelf-category-form').getByRole('button',{name:'关闭',exact:true}).click();
     await page.locator('.bookshelf-book-categories>button').first().click();
     await page.locator('.bookshelf-category-editor').waitFor();
     await checkTargets('.bookshelf-category-editor button,.bookshelf-category-editor input:not([type=checkbox]),.bookshelf-category-options label');
     assert.equal(await page.locator('.bookshelf-category-options label').count(),6);
     const option=page.locator('.bookshelf-category-options label').first(),optionBox=await option.boundingBox();
     await page.mouse.click(optionBox.x+optionBox.width-8,optionBox.y+optionBox.height/2);
     assert(await option.locator('input').isChecked(),'Category row whitespace is part of the target');
     await page.locator('.bookshelf-category-new').click();
     await checkTargets('.bookshelf-category-create-form button,.bookshelf-category-create-form input');
    }
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:path.join(output,`${screen}-${viewport.width}x${viewport.height}-${theme}.png`)});
   }
  }
  assert(touchDrag&&touchScroll);await touch.detach();
  assert.deepEqual(errors,[]);console.log(JSON.stringify({mobileHitTargets:true,desktopCompactTargetsUnchanged:true,padPortrait:true,padLandscape:true,phonePortrait:true,phoneLandscape:true,splitView:true,bothThemes:true,chromiumSynthesizedTouchDrag:touchDrag,chromiumSynthesizedTouchScroll:touchScroll,errors,output}));
 } else if (process.env.KOS_QA_SCREEN === 'dashboard') {
  await page.goto(origin+'/workbench');
  await page.locator('.dashboard-grid').waitFor();
  await page.setViewportSize({width:1280,height:900});
  await page.evaluate(()=>document.fonts.ready);
  assert.equal(await page.locator('.dashboard-card').count(),10);
  const preference = async () => (await (await page.request.post(origin+'/bridge',{data:{operation:'library',payload:{command:'preference',args:{key:'native-dashboard-layout:v1',fallback:null}}}})).json()).result;
  await page.getByRole('button',{name:'编辑布局',exact:true}).click();
  await page.getByRole('button',{name:'恢复默认布局',exact:true}).click();
  await page.waitForFunction(async()=>await window.__UMEDA_PREVIEW_HOST__.call('library',{command:'preference',args:{key:'native-dashboard-layout:v1',fallback:null}})===null);
  const card=page.locator('.dashboard-schedule'), original=await card.getAttribute('style'), grip=page.locator('.dashboard-schedule .dashboard-grip');
  const box=await grip.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+110,box.y+box.height/2+58);await page.mouse.up();
  assert.notEqual(await card.getAttribute('style'),original);
  const edge=await page.locator('.dashboard-schedule .dashboard-resize.e').boundingBox(), dragged=await card.getAttribute('style');
  await page.mouse.move(edge.x+5,edge.y+20);await page.mouse.down();await page.mouse.move(edge.x+115,edge.y+20);await page.mouse.up();
  assert.notEqual(await card.getAttribute('style'),dragged);
  await page.getByRole('button',{name:'撤销',exact:true}).click();assert.equal(await card.getAttribute('style'),dragged);
  await page.getByRole('button',{name:'撤销',exact:true}).click();assert.equal(await card.getAttribute('style'),original);
  await grip.focus();await page.keyboard.press('Shift+ArrowRight');
  await page.waitForFunction(async()=>{const value=await window.__UMEDA_PREVIEW_HOST__.call('library',{command:'preference',args:{key:'native-dashboard-layout:v1',fallback:null}});return value?.find(item=>item.id==='schedule')?.w===8;});
  await page.reload();await page.locator('.dashboard-grid').waitFor();assert.equal((await preference()).find(item=>item.id==='schedule').w,8);
  await page.getByRole('button',{name:'编辑布局',exact:true}).click();
  let rejectSave=true;
  await page.route('**/bridge',async route=>{const input=route.request().postDataJSON();if(rejectSave && input.operation==='library' && input.payload?.command==='savePreference'){rejectSave=false;await route.fulfill({json:{error:'SYNTHETIC_SAVE_FAILURE'}});}else await route.continue();});
  await page.locator('.dashboard-schedule .dashboard-grip').focus();await page.keyboard.press('ArrowRight');
  await page.getByRole('button',{name:'重试保存',exact:true}).waitFor();await page.getByRole('button',{name:'重试保存',exact:true}).click();
  await page.locator('.dashboard-alert').waitFor({state:'hidden'});await page.unroute('**/bridge');
  await page.getByRole('button',{name:'恢复默认布局',exact:true}).click();
  await page.waitForFunction(async()=>await window.__UMEDA_PREVIEW_HOST__.call('library',{command:'preference',args:{key:'native-dashboard-layout:v1',fallback:null}})===null);
  await page.getByRole('button',{name:'完成编辑',exact:true}).click();
  await page.locator('.dashboard-schedule').getByRole('button',{name:'读取更多',exact:true}).click();
  await page.locator('.dashboard-schedule .dashboard-pagination').waitFor({state:'hidden'});
  await page.screenshot({path:path.join(output,'desktop-light.png'),fullPage:true});
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');await page.screenshot({path:path.join(output,'desktop-dark.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});await page.getByRole('button',{name:'编辑布局',exact:true}).click();
  await page.locator('.dashboard-goals').getByRole('button',{name:'向前移 · 目标概览',exact:true}).click();
  assert.equal(await page.locator('.dashboard-card').first().getAttribute('aria-label'),'目标概览');
  await page.getByRole('button',{name:'恢复默认布局',exact:true}).click();await page.getByRole('button',{name:'完成编辑',exact:true}).click();
  await page.evaluate(()=>document.documentElement.dataset.theme='light');await page.screenshot({path:path.join(output,'mobile-light.png'),fullPage:true});
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');await page.screenshot({path:path.join(output,'mobile-dark.png'),fullPage:true});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[]);
  console.log(JSON.stringify({tenCards:true,gridDrag:true,edgeResize:true,keyboardResize:true,undo:true,layoutReopened:true,saveFailureAndRetry:true,defaultOverrideCleared:true,boundedPagination:true,mobileReorder:true,bothThemes:true,errors}));
 } else {
 await page.locator('.knowledge-sidebar').getByRole('button',{name:'卡片库',exact:true}).waitFor({timeout:20000});
 assert.equal(await page.locator('.knowledge-sidebar nav button').count(),7);
 await page.screenshot({path:path.join(output, 'desktop-light.png'),fullPage:true});
 await page.evaluate(()=>document.documentElement.dataset.theme='dark');
 await page.screenshot({path:path.join(output, 'desktop-dark.png'),fullPage:true});
 await page.getByRole('button',{name:'资料库',exact:true}).click();
 await page.getByRole('button',{name:/阅读资料/}).click();
 await page.locator('.markdown-content').getByText('知识来自持续阅读与实践。',{exact:true}).waitFor();
 await page.getByRole('button',{name:'编辑',exact:true}).click();
 await page.getByRole('button',{name:'原文编辑',exact:true}).click();
 const editor=page.getByRole('textbox',{name:'原文编辑',exact:true});
 const original=await editor.inputValue();
 await page.request.post(origin+'/__offline',{data:{offline:true}});
 await editor.fill(original+'\n\n离线编辑验收记录');
 await page.getByRole('button',{name:'保存',exact:true}).click();
 await page.locator('.markdown-content').getByText('离线编辑验收记录',{exact:true}).first().waitFor();
 await page.reload();
 await page.getByRole('button',{name:'资料库',exact:true}).click();
 await page.getByRole('button',{name:/阅读资料/}).click();
 await page.locator('.markdown-content').getByText('离线编辑验收记录',{exact:true}).first().waitFor();
 await page.request.post(origin+'/__offline',{data:{offline:false}});
 await page.locator('.document-reader').getByRole('button',{name:'返回',exact:true}).click();
 await page.getByRole('button',{name:'同步',exact:true}).click();
 await page.waitForFunction(()=>!document.querySelector('.knowledge-sidebar footer').textContent.includes('待同步'));
 // The view uses the host domain bridge. Restoring history/trash must preserve the old bytes.
 await page.getByRole('button',{name:/阅读资料/}).click();
 await page.getByRole('button',{name:'历史版本',exact:true}).click();
 await page.locator('.version-history>button').last().click();
 await page.waitForFunction(()=>document.querySelector('.version-history textarea')?.value.includes('这是一份可以离线查看和编辑的示例文档。'));
 await page.evaluate(()=>document.documentElement.dataset.theme='light');
 await page.screenshot({path:path.join(output,'history-light.png')});
 await page.evaluate(()=>document.documentElement.dataset.theme='dark');
 await page.screenshot({path:path.join(output,'history-dark.png')});
 await page.getByRole('button',{name:'恢复此版本',exact:true}).click();
 await page.waitForFunction(()=>!document.querySelector('.version-history'));
 await page.locator('.markdown-content').getByText('这是一份可以离线查看和编辑的示例文档。',{exact:true}).waitFor();
 assert.equal(await page.locator('.markdown-content').getByText('离线编辑验收记录',{exact:true}).count(),0);
 await page.locator('.document-reader').getByRole('button',{name:'返回',exact:true}).click();
 const sourcePath='11_原材料/阅读资料.md', stat=await (await page.request.post(origin+'/bridge',{data:{operation:'http',payload:{path:'/api/vaults/notes/stat?path='+encodeURIComponent(sourcePath),method:'GET'}}})).json();
 const version=JSON.parse(stat.result.body);
 const deleted=await (await page.request.post(origin+'/bridge',{data:{operation:'http',payload:{path:'/api/vaults/notes/file?path='+encodeURIComponent(sourcePath),method:'DELETE',headers:{'x-vault-base-revision':String(version.revision)}}}})).json();
 assert.equal(deleted.result.status,200);
 await page.getByRole('button',{name:'同步',exact:true}).click();
 await page.locator('.file-toolbar select').selectOption('deleted');
 await page.getByRole('button',{name:/阅读资料/}).click();
 await page.locator('.version-history>button').last().click();
 await page.getByRole('button',{name:'恢复此版本',exact:true}).click();
 await page.waitForFunction(()=>!document.querySelector('.trash-history'));
 await page.locator('.file-toolbar select').selectOption('all');
 await page.getByRole('button',{name:/阅读资料/}).waitFor();
 // U04/U06 e2e: the same UI stores an offline move, reopens it and extracts real
 // PDF/EPUB text into host indexes. Search results must include a page/chapter locator.
 const noteRow=page.locator('.library-file').filter({has:page.getByRole('button',{name:/上下文连续性/})});
 await page.request.post(origin+'/__offline',{data:{offline:true}});
 await noteRow.locator('summary').click();
 await noteRow.getByRole('button',{name:'移动或重命名',exact:true}).click();
 await page.getByRole('textbox',{name:'目标路径',exact:true}).fill('22_知识/已整理的笔记.md');
 await page.getByRole('dialog').getByRole('button',{name:'移动或重命名',exact:true}).click();
 await page.locator('.library-operation').getByText('22_知识/上下文连续性.md → 22_知识/已整理的笔记.md',{exact:true}).waitFor();
 await page.reload(); await page.getByRole('button',{name:'资料库',exact:true}).click();
 await page.getByRole('button',{name:/已整理的笔记/}).click();
 // This file was never cached: the old path remains recoverable after reconnection.
 await page.locator('.document-reader').getByRole('button',{name:'返回',exact:true}).click();
 await page.request.post(origin+'/__offline',{data:{offline:false}});
 await page.getByRole('button',{name:'同步',exact:true}).click();
 await page.waitForFunction(async()=>!(await window.__UMEDA_PREVIEW_HOST__.call('library',{command:'snapshot'})).moves.length);
 for (const name of ['Reading PDF','Reading EPUB']) {
   const row=page.locator('.library-file').filter({has:page.getByRole('button',{name:new RegExp(name)})});
   await row.locator('summary').click();
   await row.getByRole('button',{name:'建立全文索引',exact:true}).click();
   await row.getByText('全文已索引',{exact:true}).waitFor({timeout:30000});
 }
 await page.request.post(origin+'/__offline',{data:{offline:true}});
 const bookSearch=page.getByRole('textbox',{name:'搜索名称和已索引正文',exact:true});
 await bookSearch.fill('Highlight this EPUB');
 await page.getByRole('button',{name:/Reading EPUB/}).waitFor();
 await page.getByRole('button',{name:/Reading EPUB/}).click();
 await page.frameLocator('.epub-view iframe').first().getByText('Highlight this EPUB sentence and keep the note.',{exact:true}).waitFor({timeout:20000});
 await page.locator('.document-reader').getByRole('button',{name:'返回',exact:true}).click(); await bookSearch.fill('');
 await page.request.post(origin+'/__offline',{data:{offline:false}});
 // Exercise the actual PDF text layer, EPUB iframe and live theme updates.
 await page.getByRole('button',{name:/Reading PDF/}).click();
 await page.locator('.kos-reader-pdf-text-layer span').first().waitFor({timeout:20000});
 await page.locator('.kos-reader-pdf-text-layer').evaluate(layer=>{const range=document.createRange();range.selectNodeContents(layer);const selection=getSelection();selection.removeAllRanges();selection.addRange(range);document.dispatchEvent(new Event('selectionchange'));});
 await page.getByPlaceholder('批注内容',{exact:true}).fill('PDF 跨端批注');
 await page.getByRole('button',{name:'批注',exact:true}).click();
 await page.getByRole('button',{name:/划线与批注/}).click();
 await page.locator('.annotation').getByText('PDF 跨端批注',{exact:true}).first().waitFor();
 await page.screenshot({path:path.join(output,'pdf-reader.png')});
 await page.locator('.document-reader').getByRole('button',{name:'返回',exact:true}).click();
 await page.getByRole('button',{name:/Reading EPUB/}).click();
 const epub = page.frameLocator('.epub-view iframe').first();
 await epub.getByText('Highlight this EPUB sentence and keep the note.',{exact:true}).waitFor({timeout:20000});
 const prior = await epub.locator('body').evaluate(body=>getComputedStyle(body).fontSize);
 await page.getByRole('button',{name:'字号 +',exact:true}).click();
 await page.waitForFunction(()=>true);
 await page.locator('.epub-view iframe').evaluate(async iframe=>{for(let i=0;i<20;i++){if(parseFloat(iframe.contentWindow.getComputedStyle(iframe.contentDocument.body).fontSize)>=18)return;await new Promise(resolve=>requestAnimationFrame(resolve));}throw Error('EPUB font did not update');});
 assert.notEqual(await epub.locator('body').evaluate(body=>getComputedStyle(body).fontSize),prior);
 await page.screenshot({path:path.join(output,'epub-reader.png')});
 await page.locator('.document-reader').getByRole('button',{name:'返回',exact:true}).click();
 await page.getByRole('button',{name:/figure.svg/}).click();
 await page.locator('.reader-image').waitFor();
 await page.waitForFunction(()=>document.querySelector('.reader-image')?.naturalWidth>0);
 await page.locator('.document-reader').getByRole('button',{name:'返回',exact:true}).click();
 // U06/U07 e2e: explicitly download text, search past the index excerpt, then read offline.
 await page.getByRole('button',{name:'下载文档正文',exact:true}).click();
 await page.waitForFunction(async()=>{
   const snapshot=await window.__UMEDA_PREVIEW_HOST__.call('library',{command:'snapshot'});
   return snapshot.downloads?.length && snapshot.downloads.every(job=>job.status==='ready');
 });
 await page.getByRole('textbox',{name:'搜索名称和已索引正文',exact:true}).fill('全文验收');
 await page.getByRole('button',{name:/搜索测试/}).waitFor();
 assert.equal(await page.locator('.library-file').count(),1);
 await page.request.post(origin+'/__offline',{data:{offline:true}});
 await page.getByRole('button',{name:/搜索测试/}).click();
 await page.locator('.markdown-content').getByText('超出摘要的全文验收标记。',{exact:true}).waitFor();
 await page.locator('.document-reader').getByRole('button',{name:'返回',exact:true}).click();
 await page.getByRole('textbox',{name:'搜索名称和已索引正文',exact:true}).fill('');
 await page.request.post(origin+'/__offline',{data:{offline:false}});
 // U03 e2e: closing before a delayed draft read must not replace the original with an empty form.
 const savedDraft={title:'原有草稿',body:'不要覆盖'};
 await page.request.post(origin+'/bridge',{data:{operation:'library',payload:{command:'savePreference',args:{key:'card-composer:notes',value:savedDraft}}}});
 let resumeDraft;const draftGate=new Promise(resolve=>{resumeDraft=resolve;});
 await page.route('**/bridge',async route=>{const p=route.request().postDataJSON();if(p.operation==='library' && p.payload?.command==='preference' && p.payload.args?.key==='card-composer:notes')await draftGate;await route.continue().catch(()=>{});});
 await page.getByRole('button',{name:'新建',exact:true}).click();
 await page.locator('.floating-capture').waitFor();
 assert.equal(await page.locator('.floating-capture').getByRole('textbox',{name:'标题',exact:true}).isDisabled(),true);
 await page.locator('.floating-capture').getByRole('button',{name:'关闭',exact:true}).click();
 resumeDraft();await page.unroute('**/bridge');
 const draftReply=await (await page.request.post(origin+'/bridge',{data:{operation:'library',payload:{command:'preference',args:{key:'card-composer:notes',fallback:null}}}})).json();
 assert.deepEqual(draftReply.result,savedDraft);
 await page.evaluate(()=>document.documentElement.dataset.theme='dark');
 assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),'dark');
 assert(await page.evaluate(()=>Number(getComputedStyle(document.body).backgroundColor.match(/\d+/)[0])<80));
 await page.getByRole('button',{name:'本机空间',exact:true}).click();
 await page.getByRole('dialog',{name:'本机空间',exact:true}).waitFor();
 await page.screenshot({path:path.join(output,'space-desktop-dark.png')});
 await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();
 await page.screenshot({path:path.join(output,'library-desktop-dark.png'),fullPage:true});
 await page.setViewportSize({width:390,height:844});
 await page.evaluate(()=>document.documentElement.dataset.theme='light');
 await page.screenshot({path:path.join(output,'library-mobile-light.png'),fullPage:true});
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.locator('.knowledge-sidebar nav').getByRole('button',{name:'白板',exact:true}).click();
 await page.screenshot({path:path.join(output, 'mobile-light.png'),fullPage:true});
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.evaluate(()=>document.documentElement.dataset.theme='dark');
 await page.screenshot({path:path.join(output, 'mobile-dark.png'),fullPage:true});
 console.log(JSON.stringify({navigationEntries:7,hostDomainBridge:true,historyRestored:true,trashRestored:true,offlineEditSurvivedReload:true,offlineDownloadAndFullBodySearch:true,desktopAndMobileLayouts:true,offlineMove:true,bookFullTextSearch:true,pdfHighlight:true,epubRendered:true,epubFontUpdated:true,imageAttachment:true,horizontalOverflow:false,errors}));
 assert.deepEqual(errors,[]);
 }
}catch(error){const page=await app.firstWindow();await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});console.error(await page.locator('.error-notice').allTextContents());console.error(await page.locator('.reader-document').evaluateAll(nodes=>nodes.map(node=>({html:node.innerHTML.slice(0,1000),bounds:node.getBoundingClientRect().toJSON()}))));throw error;}finally{await app.close();await fs.rm(directory,{recursive:true,force:true});}
