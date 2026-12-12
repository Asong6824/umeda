import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { capturePage } from '../../../apps/desktop/extensions/umeda-web-clipper/extract.mjs';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const clipperReader = path.join(repo, 'apps/desktop/extensions/umeda-web-clipper/generated/reader.js');
const require = createRequire(path.join(repo, 'apps/desktop/package.json'));
const origin = process.env.KOS_QA_ORIGIN ?? 'http://127.0.0.1:55482';
const output = process.env.KOS_QA_OUTPUT ?? path.join(os.tmpdir(), 'umeda-kos-qa'); await fs.mkdir(output, { recursive: true });
const { _electron } = require('playwright-core');
const qaImage = 'https://example.org/synthetic-clip.svg';
const imageFixture = route => route.fulfill({ contentType: 'image/svg+xml',
 headers: { 'access-control-allow-origin': '*' },
 body: '<svg xmlns="http://www.w3.org/2000/svg" width="840" height="260" viewBox="0 0 840 260"><rect width="840" height="260" fill="#eee"/><path d="M88 168L245 120 356 144 530 75 752 42" fill="none" stroke="#444" stroke-width="8"/><text x="88" y="226" font-size="28" font-family="sans-serif">Synthetic figure</text></svg>' });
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
 if (process.env.KOS_QA_SCREEN === 'web-clip') {
  // Synthetic pages run the production extension extractor in real Chromium;
  // the preview drives the same paste/reader code used by the packaged hosts.
  const post = (handle, id, text, rest = '') => '<article data-testid="tweet"><a href="/' + handle + '/status/' + id + '"><time datetime="2026-12-10T01:00:00Z">now</time></a><div data-testid="tweetText">' + text + '</div>' + rest + '</article>';
  const postId = String(Date.now()), postText = '只保存当前帖子 ' + postId + '。';
  const postPhoto = (href, alt) => '<a href="' + href + '" role="link"><div data-testid="tweetPhoto"><img alt="' + alt + '" src="https://pbs.twimg.com/media/' + alt + '?name=small" width="100" height="60"></div></a>';
  await page.route('https://pbs.twimg.com/**', route => route.abort());
  const timeline = '<title>Timeline</title><main>' + post('author', postId, postText,
   postPhoto('/author/status/' + postId + '/photo/1', 'PostPhoto') + postPhoto('/other/status/43/photo/1', 'OtherPhoto') + '<div role="link"><div data-testid="tweetText">引用内容</div></div>') + post('other', '43', '另一条帖子') + '</main>';
  await page.route('https://x.com/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: timeline }));
  await page.goto('https://x.com/home');
  assert.equal((await page.evaluate(capturePage, 'page')).kind, 'link');
  await page.evaluate(source => { window.runClip = (0, eval)('(' + source + ')'); }, capturePage.toString());
  const clicked = await page.evaluate(() => window.runClip('post', 'https://x.com/other/status/43'));
  assert.equal(clicked.text, '另一条帖子');
  await page.goto('https://x.com/author/status/' + postId);
  const clip = await page.evaluate(capturePage, 'page');
  assert.equal(clip.text, postText); assert.equal(clip.author, '@author');
  assert.deepEqual(clip.images?.map(image => image.alt), ['PostPhoto']);
  await page.locator('[data-testid="tweetText"]').first().evaluate(node => window.getSelection().selectAllChildren(node));
  assert.equal((await page.evaluate(capturePage, 'selection')).kind, 'excerpt');
  await page.route('https://x.com/i/article/123', route => route.fulfill({ contentType: 'text/html', body: '<main data-testid="twitterArticleReadView"><h1 data-testid="twitter-article-title">X Article</h1><div data-testid="twitterArticleRichTextView"><p>Long-form text.</p></div><aside>Ignore</aside></main>' }));
  await page.goto('https://x.com/i/article/123');
  const article = await page.evaluate(capturePage, 'page');
  assert.equal(article.title, 'X Article'); assert.equal(article.text, 'Long-form text.');
  // Browser integration: the live status URL uses a read-only Draft.js wrapper
  // and marks its own timestamp anchor role="link", just like its quote cards.
  // A bare reading view missed both causes of the false "link only" capture.
  const articleStatus = 'https://x.com/author/status/119';
  // Actual X shape: a cover and a linked tweetPhoto embedded between blocks.
  // No real image requests are needed to verify the captured URLs and order.
  const photo = (name, attr = '') => '<div data-testid="tweetPhoto" ' + attr + '><img style="opacity:0" width="100" height="60" alt="' + name + '" src="https://pbs.twimg.com/media/' + name + '?format=png&amp;name=small"></div>';
  await page.route(articleStatus, route => route.fulfill({ contentType: 'text/html', body: '<main><article data-testid="tweet"><article data-testid="twitterArticleReadView">' + photo('Cover') + '<h1 data-testid="twitter-article-title">Long writing on X</h1><div data-testid="twitterArticleRichTextView"><div contenteditable="false" data-testid="longformRichTextComponent"><p>First paragraph.</p><a role="link" href="/author/article/119/media/1">' + photo('Inline') + '</a><p>Second paragraph.</p><p hidden>Hidden text.</p>' + photo('Hidden', 'hidden') + '<div contenteditable="true"><p>Unpublished draft.</p>' + photo('Draft') + '</div><div role="link">' + photo('Quote') + '</div></div></div></article><a role="link" href="/author/status/119"><time>Published</time></a></article>' + post('other', '43', 'Unrelated reply') + '</main>' }));
  await page.goto(articleStatus);
  const statusArticle = await page.evaluate(capturePage, 'page');
  assert.equal(statusArticle.kind, 'text'); assert.equal(statusArticle.url, articleStatus);
  assert.equal(statusArticle.title, 'Long writing on X');
  assert.equal(statusArticle.text, 'First paragraph.\n\nSecond paragraph.');
  assert.deepEqual(statusArticle.images?.map(({ alt, url, at }) => [alt, new URL(url).searchParams.get('name'), at]), [
   ['Cover', 'large', 0], ['Inline', 'large', 'First paragraph.'.length],
  ]);
  await page.locator('[data-testid="twitterArticleRichTextView"] p').first().evaluate(node => window.getSelection().selectAllChildren(node));
  const selected = await page.evaluate(capturePage, 'selection');
  assert.equal(selected.text, 'First paragraph.'); assert.equal(selected.images, undefined);
  await page.evaluate(source => { window.runClip = (0, eval)('(' + source + ')'); }, capturePage.toString());
  assert.equal((await page.evaluate(() => window.runClip('post', 'https://x.com/other/status/43'))).text, 'Unrelated reply');
  await page.route('https://x.com/author/status/120', route => route.fulfill({ contentType: 'text/html', body: '<main>' + post('other', '43', 'Unrelated reply', '<div data-testid="twitterArticleReadView"><h1 data-testid="twitter-article-title">Other article</h1><div data-testid="twitterArticleRichTextView"><p>Unrelated article body.</p></div></div>') + '</main>' }));
  await page.goto('https://x.com/author/status/120');
  assert.equal((await page.evaluate(capturePage, 'page')).kind, 'link');
  await page.route('https://example.org/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Article</title><main><article><p>Real article.</p><form><textarea>Do not copy</textarea></form><aside><p>Also skip.</p></aside></article></main>' }));
  await page.goto('https://example.org/article');
  assert.equal((await page.evaluate(capturePage, 'page')).text, 'Real article.');
  await page.locator('textarea').focus(); assert.equal(await page.evaluate(capturePage, 'page'), null);
  const prose = 'A long conventional paragraph without a semantic main or article tag. The clipper should recover this text when a publisher uses a generic page wrapper. The fixture contains no personal content and no external requests. ';
  await page.route('https://example.org/legacy', route => route.fulfill({ contentType: 'text/html', body: '<title>Legacy article</title><div class="entry-content"><h1>Legacy article</h1><p>' + prose.repeat(3) + '</p><figure><img src="/small.png" srcset="/small.png 320w, /large.png 900w" alt="Legacy figure" width="320" height="200"></figure><p>' + prose.repeat(2) + '</p><p style="display:none">Hidden fixture must not be saved.</p></div>' }));
  await page.goto('https://example.org/legacy');
  assert.equal((await page.evaluate(capturePage, 'page')).kind, 'link');
  await page.addScriptTag({ path: clipperReader });
  const legacy = await page.evaluate(capturePage, 'page');
  assert.equal(legacy.kind, 'text'); assert(legacy.text.includes(prose.trim())); assert(!legacy.text.includes('Hidden fixture'));
  assert.equal(legacy.images?.[0]?.url, 'https://example.org/large.png');
  // E2E: the real Inbox reader previously left a broken image after a CDN
  // request failed. Existing coverage only served successful images. One
  // transient connection failure must leave the text readable and allow the
  // original anonymous request to recover without re-importing the clip.
  let failNextImage = false;
  await page.route(qaImage, route => {
   if (failNextImage) { failNextImage = false; return route.abort('connectionreset'); }
   return imageFixture(route);
  });
  const initialErrors = errors.length;
  for (const theme of ['light', 'dark']) {
   await page.setViewportSize({width:390,height:844}); await page.goto(origin+'/?platform=mobile&theme='+theme);
   await page.locator('.library-file').first().waitFor();
   await page.getByRole('button',{name:'导入网页',exact:true}).click();
   await page.locator('.web-clip-import textarea').evaluate((node, value) => {
    const data = new DataTransfer(); data.setData('text/plain', 'UMEDA_WEB_CLIP_V1\n'+JSON.stringify(value));
    node.dispatchEvent(new ClipboardEvent('paste', { bubbles:true, cancelable:true, clipboardData:data }));
   }, { ...clip, images: [{ url: qaImage, alt: 'Synthetic figure', at: postText.length }] });
   await page.locator('.web-clip-preview').getByText(postText,{exact:true}).waitFor();
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Import fits a narrow window');
   await page.screenshot({path:path.join(output,'web-clip-'+theme+'.png')});
   await page.getByRole('button',{name:'保存到收件箱',exact:true}).click();
   await page.getByText(theme==='light'?'已在本机保存正文':'这条网页已在卡片库中',{exact:true}).waitFor();
   await page.getByRole('button',{name:'打开收件箱',exact:true}).click();
   const captured = page.locator('.library-file').filter({hasText:postText});
   await captured.waitFor(); assert.equal(await captured.count(),1);
   await page.screenshot({path:path.join(output,'web-clip-inbox-'+theme+'.png')});
   failNextImage = true;
   await captured.locator('.document-row').click();
   await page.locator('.markdown-content').getByText(postText,{exact:true}).waitFor();
   const retry = page.getByRole('button', { name: '重新加载图片', exact: true });
   await retry.waitFor({ timeout: 3000 });
   await page.screenshot({path:path.join(output,'web-clip-image-error-'+theme+'.png')});
   await retry.click();
   const figure = page.locator('.markdown-content').getByRole('img', { name: 'Synthetic figure' });
   await figure.scrollIntoViewIfNeeded();
   await page.waitForFunction(() => document.querySelector('.markdown-content img[alt="Synthetic figure"]')?.naturalWidth > 0);
   const source = await page.getByRole('button',{name:'查看原网页',exact:true}).boundingBox();
   assert(source && source.width>=44 && source.height>=44,'Source button is a mobile touch target');
  }
  assert.deepEqual(errors.slice(initialErrors),[]); console.log(JSON.stringify({webClip:true,xPostScope:true,xArticle:true,defuddleArticle:true,hiddenTextExcluded:true,editableExcluded:true,localImport:true,bothThemes:true,output}));
 } else if (process.env.KOS_QA_SCREEN === 'clipper-preview') {
  // Browser integration: the previous action auto-saved. Exercise the real
  // popup and worker with one capture, one confirmation, and a failed receipt.
  // Route the extension's source locally and stub only Chrome API boundaries.
  const root = path.dirname(path.dirname(clipperReader));
  await page.route(qaImage, imageFixture);
  await page.route('https://preview.invalid/**', async route => {
   const file = new URL(route.request().url()).pathname.slice(1);
   const served = /^(preview\.html|preview\.css|preview\.mjs|capture-tab\.mjs|extract\.mjs|strings\.mjs|background\.js|protocol\.mjs|icons\/32\.png)$/;
   if (!served.test(file)) return route.abort();
   await route.fulfill({ path: path.join(root, file), ...(file.endsWith('.mjs') ? { contentType: 'text/javascript' } : {}) });
  });
  await page.addInitScript(() => {
   if (location.origin !== 'https://preview.invalid') return;
   const fixture = new URL(location.href).searchParams.get('fixture');
   const clip = { url: 'https://x.com/sample/status/42', title: 'Synthetic article', kind: fixture === 'link' ? 'link' : 'text',
    text: fixture === 'link' ? '' : 'The first paragraph.\n\n<img src=x onerror=alert(1)>\n\n' + 'Another line.\n'.repeat(45) };
   if (fixture === 'image') clip.images = [{ url: 'https://example.org/synthetic-clip.svg', alt: 'Preview figure', at: 'The first paragraph.'.length }];
   if (fixture === 'long') {
    clip.title += ' about reviewing a capture before saving it to the library'.repeat(8);
    clip.url += '?source=' + 'x'.repeat(420);
   }
   const api = { calls: [], closed: false, fail: true, popupURL: null };
   window.previewQA = api;
   window.close = () => { api.closed = true; };
   const listeners = [];
   let contextListener;
   const error = { protocol: 'umeda-web-clipper/1', ok: false, error: 'LIBRARY_UNAVAILABLE' };
   const receipt = { protocol: 'umeda-web-clipper/1', ok: true, kind: clip.kind, outcome: 'saved' };
   window.chrome = {
    i18n: { getUILanguage: () => 'zh-CN' },
    tabs: { query: async () => [{ id: 1, url: clip.url }] },
    scripting: { executeScript: async () => [{ result: clip }] },
    runtime: {
     id: 'fixture', getURL: file => 'https://preview.invalid/' + file,
     onMessage: { addListener: fn => listeners.push(fn) }, onInstalled: { addListener() {} },
     sendMessage: async message => {
      // Seed the one handoff this separate test window would receive from Chrome.
      if (message.op === 'take' && message.token === 'layout-fixture') return { clip, tabId: 1 };
      await import('https://preview.invalid/background.js');
      return new Promise(resolve => listeners[0](message, { id: 'fixture', url: location.href }, resolve));
     },
     sendNativeMessage: async (_host, data) => { api.calls.push(data.clip); return api.fail ? error : receipt; },
    },
    action: { setBadgeText: async () => {}, setTitle: async () => {} },
    contextMenus: { onClicked: { addListener: fn => { contextListener = fn; } } },
    windows: { create: async options => { api.popupURL = options.url; } },
   };
   api.contextPreview = async () => {
    await import('https://preview.invalid/background.js');
    const tab = { id: 1, url: clip.url };
    contextListener({ menuItemId: 'post', pageUrl: clip.url, linkUrl: clip.url }, tab);
    const popup = new URL(api.popupURL);
    const sender = { id: 'fixture', url: popup.href };
    const ask = () => new Promise(resolve => listeners[0]({ op: 'take', token: popup.searchParams.get('capture') }, sender, resolve));
    return { first: await ask(), second: await ask(), privateURL: [...popup.searchParams.keys()].join() === 'capture' && !popup.href.includes(clip.url) };
   };
  });
  // E2E layout regression: Chrome can measure the toolbar file with only a
  // sliver of viewport before it fits the content. The old 400px fixture hid
  // the viewport-width feedback loop. Even a link-only load must size itself.
  await page.setViewportSize({ width: 64, height: 120 });
  await page.goto('https://preview.invalid/preview.html?fixture=link');
  await page.getByText('仅链接', { exact: true }).waitFor();
  assert((await page.locator('body').boundingBox()).width >= 400, 'The toolbar popup must establish a readable width independently of its initial viewport');
  for (const theme of ['light', 'dark']) {
   await page.emulateMedia({ colorScheme: theme }); await page.setViewportSize({ width: 460, height: 590 });
   await page.goto('https://preview.invalid/preview.html?fixture=long');
   await page.getByRole('heading', { name: /^Synthetic article/ }).waitFor();
   assert.equal(await page.locator('#body img').count(), 0);
   assert((await page.locator('#body').textContent()).includes('<img src=x'));
   assert.equal(await page.evaluate(() => window.previewQA.calls.length), 0);
   assert(await page.evaluate(() => {
    const review = document.querySelector('#review');
    const save = document.querySelector('#save');
    return document.documentElement.scrollWidth <= innerWidth && review.scrollHeight > review.clientHeight &&
      document.querySelector('#body').getBoundingClientRect().top < review.getBoundingClientRect().bottom &&
      save.getBoundingClientRect().bottom <= innerHeight;
   }), 'Long metadata must wrap without pushing the text or confirmation offscreen');
   await page.screenshot({ path: path.join(output, 'clipper-preview-' + theme + '.png') });
   await page.getByRole('button', { name: '取消剪藏' }).click();
   assert(await page.evaluate(() => window.previewQA.closed && !window.previewQA.calls.length));
   await page.goto('https://preview.invalid/preview.html?fixture=image');
   await page.getByRole('img', { name: 'Preview figure' }).scrollIntoViewIfNeeded();
   await page.waitForFunction(() => document.querySelector('#body img')?.naturalWidth > 0);
   assert(await page.locator('#body img').evaluate(img => img.previousSibling.textContent === 'The first paragraph.' &&
     img.nextSibling.textContent.startsWith('<img src=x') && img.crossOrigin === 'anonymous' && img.referrerPolicy === 'no-referrer' &&
     img.width < img.naturalWidth && img.width / img.height > 3 && document.querySelector('#save').getBoundingClientRect().bottom <= innerHeight));
   assert.equal(await page.evaluate(() => window.previewQA.calls.length), 0);
   await page.screenshot({ path: path.join(output, 'clipper-image-' + theme + '.png') });
  }
  // The same production page in the resizable context-menu window must fit
  // a narrower viewport instead of inheriting the toolbar's fixed width.
  await page.setViewportSize({ width: 340, height: 440 });
  await page.goto('https://preview.invalid/preview.html?capture=layout-fixture');
  await page.getByRole('heading', { name: 'Synthetic article' }).waitFor();
  await page.locator('#review').focus();
  await page.keyboard.press('End');
  await page.waitForFunction(() => document.activeElement.scrollTop > 0);
  assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth &&
    document.querySelector('#save').getBoundingClientRect().bottom <= innerHeight));
  await page.setViewportSize({ width: 460, height: 590 });
  await page.goto('https://preview.invalid/preview.html?fixture=link');
  await page.getByText('仅链接', { exact: true }).waitFor();
  assert(!(await page.locator('#body').isVisible()));
  const handoff = await page.evaluate(() => window.previewQA.contextPreview());
  assert.equal(handoff.first.clip.url, 'https://x.com/sample/status/42');
  assert.equal(handoff.second, null); assert.equal(handoff.privateURL, true);
  assert.equal(await page.evaluate(() => window.previewQA.calls.length), 0);
  const saveLink = page.getByRole('button', { name: '保存链接到 Umeda' });
  await saveLink.click();
  await page.getByRole('status').getByText('未保存。请在 Umeda 确认资料库可用。').waitFor();
  await page.evaluate(() => { window.previewQA.fail = false; });
  await saveLink.click();
  await page.getByRole('status').getByText('链接已保存到 Umeda').waitFor();
  assert.deepEqual(await page.evaluate(() => window.previewQA.calls.map(clip => [clip.kind, clip.url])), [
   ['link', 'https://x.com/sample/status/42'], ['link', 'https://x.com/sample/status/42'],
  ]);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ previewBeforeWrite: true, cancelWithoutWrite: true, retryKeepsCapture: true, linkOnly: true, bothThemes: true, output }));
 } else if (process.env.KOS_QA_SCREEN === 'pdf-navigation') {
  // A multipage PDF with a short final page exercises actual scrolling, not just footer state.
  const reader = page.locator('.document-reader'), viewport = reader.locator('.reader-document');
  const expectPage = async number => {
   const heading = viewport.getByText('PDF navigation fixture - Page ' + number, { exact: true });
   await heading.waitFor({ timeout: 5000 });
   await page.waitForFunction(number => {
    const view = document.querySelector('.reader-document');
    const shell = view?.querySelector('.kos-reader-pdf-page[data-page="' + number + '"]');
    const title = shell?.querySelector('.kos-reader-pdf-text-layer span')?.getBoundingClientRect();
    const frame = view?.getBoundingClientRect();
    return document.querySelector('.reader-footer span')?.textContent === number + ' / 3'
     && title && frame && title.top >= frame.top - 1 && title.bottom <= frame.bottom + 1;
   }, number, { timeout: 5000 });
  };
  for (const [platform, theme] of [['desktop', 'light'], ['mobile', 'dark']]) {
   await page.setViewportSize({ width: 946, height: 834 });
   await page.goto(origin + '/?platform=' + platform + '&theme=' + theme);
   if (platform === 'desktop') await page.getByRole('button', { name: '卡片库', exact: true }).click();
   const file = page.locator('.document-row').filter({ hasText: 'PDF Navigation' });
   await file.click();
   await expectPage(1);
   await reader.getByRole('button', { name: '下一页' }).click();
   await expectPage(2);
   await reader.getByRole('button', { name: '下一页' }).click();
   await expectPage(3);
   await reader.getByRole('button', { name: '上一页' }).click();
   await expectPage(2);
   await page.setViewportSize({ width: 390, height: 844 });
   await expectPage(2);
   await viewport.hover();
   await page.mouse.wheel(0, 1500);
   await expectPage(3);
   await reader.getByRole('button', { name: '返回', exact: true }).click();
   await reader.waitFor({ state: 'detached' });
   await file.click();
   await expectPage(3);
   await page.screenshot({ path: path.join(output, 'pdf-navigation-' + platform + '-' + theme + '.png') });
   await reader.getByRole('button', { name: '上一页' }).click();
   await reader.getByRole('button', { name: '上一页' }).click();
   await expectPage(1);
   await reader.getByRole('button', { name: '返回', exact: true }).click();
   await reader.waitFor({ state: 'detached' });
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ pdfNavigation: true, platforms: ['desktop','mobile'], output }));
 } else if (process.env.KOS_QA_SCREEN === 'reading-layout') {
  // E2E: production embedded entry, synthetic files. Covers the prior blank-reader
  // / cramped auxiliary-panel regression and list continuity across width changes.
  // Chromium geometry is not iPadOS multitasking or touch/VoiceOver evidence.
  for (const viewport of [{width:946,height:834},{width:768,height:1024},{width:580,height:820},{width:390,height:844},{width:320,height:640}]) for (const theme of ['light','dark']) {
   await page.setViewportSize(viewport); await page.goto(`${origin}/?platform=mobile&theme=${theme}`);
   await page.locator('.library-file').first().waitFor();
   assert.equal(await page.locator('.knowledge-shell').getAttribute('data-view'),'cardLibrary');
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
  let touchScroll=false;
  for (const screen of ['workbench','bookshelf']) {
   const selector=screen==='workbench'?'.dashboard-toolbar button,.dashboard-toolbar select,.dashboard-card button,.dashboard-update-picker input':'.bookshelf-browser button:not(.bookshelf-open),.bookshelf-browser select,.bookshelf-search input';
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
    await checkTargets(selector);
    if(screen==='workbench'&&viewport.width===768&&theme==='light') {
     await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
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
  assert(touchScroll);await touch.detach();
  assert.deepEqual(errors,[]);console.log(JSON.stringify({mobileHitTargets:true,desktopCompactTargetsUnchanged:true,padPortrait:true,padLandscape:true,phonePortrait:true,phoneLandscape:true,splitView:true,bothThemes:true,chromiumSynthesizedTouchScroll:touchScroll,errors,output}));
 } else if (process.env.KOS_QA_SCREEN === 'dashboard') {
  // E2E: the production dashboard used to overflow nested scroll areas when
  // a populated work list exceeded its card. Check reflow and navigation in the actual browser.
  const workOpens = [];
  page.on('request', request => {
    if (request.url() !== origin + '/bridge' || request.method() !== 'POST') return;
    const body = request.postDataJSON();
    if (body.operation === 'workOpen') workOpens.push(body.payload);
  });
  // E2E: sparse records used to leave invisible weeks, and a cancellation-only
  // week was painted as completed. Exercise the rendered chart with both inputs.
  const pulseNow = Date.now();
  const previousDay = offset => {
    const date = new Date(pulseNow);
    date.setHours(12, 0, 0, 0);
    date.setDate(date.getDate() - offset);
    return date;
  };
  const isoDay = date => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(value => String(value).padStart(2, '0')).join('-');
  await page.route('**/bridge', async route => {
    if (route.request().postDataJSON()?.operation !== 'workActivity') {
      // Exercise every band plus the oldest date through the actual dashboard's library snapshot.
      const response = await route.fetch();
      const result = await response.json();
      const patchSnapshot = snapshot => {
        const files = snapshot?.catalog?.files?.notes;
        if (!files?.length) return;
        const source = files.find(file => file.path === '11_原材料/阅读资料.md');
        const fixture = [[1, 9], [2, 5], [3, 3], [4, 1], [364, 1], ...[8, 10, 13, 17, 23, 30, 38, 55, 81, 94, 131, 167, 211, 275].map(offset => [offset, 1 + offset % 5])];
        for (const [offset, count] of fixture) for (let index = 0; index < count; index++) {
          files.push({ ...source, path: '11_原材料/日历样本-' + offset + '-' + index + '.md', modifiedAt: +previousDay(offset) });
        }
      };
      patchSnapshot(result.snapshot);
      patchSnapshot(result.result);
      return route.fulfill({ response, json: result });
    }
    const records = [
      { created_items: 2, completed: 0, cancelled: 0, changed_items: 3 },
      { created_items: 0, completed: 1, cancelled: 0, changed_items: 1 },
      { created_items: 0, completed: 0, cancelled: 4, changed_items: 4 },
    ].map((entry, index) => ({ ...entry, sequence: index + 1, created_at: pulseNow - (21 - 7 * index) * 86400e3,
      operation: 'update', actor: 'user', verification: { reported_passed: 0, reported_failed: 0, not_run: 0, unknown: 0 } }));
    await route.fulfill({ json: { result: { activity: { records, truncated: false, stagnation: [
      { id: 'preview-0', kind: 'task', title: '核对离线修改是否保留', status: 'doing', updated_at: pulseNow - 21 * 86400e3 },
    ] } } } });
  });
  for (const [width, columns] of [[390, 1], [850, 2], [1280, 6]]) for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 780 });
    await page.goto(origin + '/workbench?theme=' + theme + (columns === 1 ? '&platform=mobile' : ''));
    await page.locator('.dashboard-pulse-bars').waitFor();
    await page.locator('.dashboard-input .dashboard-rows button').first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    const layout = await page.locator('.dashboard-grid').evaluate(grid => ({
      columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
      overflowing: [...grid.querySelectorAll('.dashboard-card-body')].filter(body =>
        body.scrollHeight > body.clientHeight + 1 || body.scrollWidth > body.clientWidth + 1 || getComputedStyle(body).overflowY !== 'visible').length,
      width: document.documentElement.scrollWidth,
    }));
    assert.deepEqual(layout, { columns, overflowing: 0, width });
    // The clock and the populated to-do preview have different intrinsic heights;
    // a shared row must have aligned card edges instead of holes under shorter cards.
    if (columns > 1) {
      const [clock, todos] = await page.locator('.dashboard-schedule, .dashboard-today').evaluateAll(cards => cards.map(card => {
        const { top, bottom } = card.getBoundingClientRect(); return { top, bottom };
      }));
      assert.deepEqual(clock, todos);
    }
    assert.equal(await page.locator('.dashboard-card').count(), 11);
    assert.equal(await page.locator('.dashboard-today .dashboard-rows button').count(), 3);
    assert((await page.locator('.dashboard-input .dashboard-rows button').count()) <= 3);
    assert.equal(await page.locator('.dashboard-pulse .dashboard-rows button').count(), 1);
    assert.deepEqual(await page.locator('.dashboard-pulse-counts dd').allTextContents(), ['2', '1', '1']);
    assert.equal(await page.locator('.dashboard-pulse-zero').count(), 10);
    assert.deepEqual(await page.locator('.dashboard-pulse-bar .completed').evaluateAll(bars => bars.map(bar => Math.round(parseFloat(bar.style.height)))), [33]);
    assert.equal(await page.locator('.dashboard-pulse-axis time:visible').count(), 3);
    // E2E: the first partial week previously appeared full and the narrow view
    // aggregated away dates. Keep 365 real dates with the same week/weekday coordinates.
    const heatmap = page.locator('.dashboard-heatmap');
    const cell = date => heatmap.locator('[data-date="' + date + '"]');
    const earliest = isoDay(previousDay(364)), today = isoDay(previousDay(0)), yesterday = isoDay(previousDay(1));
    const picker = heatmap.getByLabel('选择日期');
    const dateOnDisplay = () => heatmap.locator('.dashboard-update-detail time').getAttribute('datetime');
    const countOnDisplay = () => heatmap.locator('.dashboard-update-detail strong').textContent();
    const viewport = heatmap.locator('.dashboard-update-viewport');
    await cell(today).waitFor();
    assert.equal(await heatmap.getByRole('gridcell').count(), 365);
    assert.equal(await cell(earliest).evaluate(node => [...node.parentElement.parentElement.children].indexOf(node.parentElement)), (previousDay(364).getDay() + 6) % 7);
    assert.equal(await dateOnDisplay(), today);
    const scroll = await viewport.evaluate(el => ({ end: el.scrollWidth - el.clientWidth, left: el.scrollLeft }));
    if (columns === 1) {
      assert(scroll.end > 0 && Math.abs(scroll.left - scroll.end) <= 1, 'Start with the latest dates visible');
      assert((await picker.boundingBox()).height >= 44);
    }
    const scale = await heatmap.evaluate(card => {
      const key = [...card.querySelectorAll('.dashboard-update-legend > span')];
      const fill = element => getComputedStyle(element).backgroundColor;
      return { labels: key.map(item => item.textContent), distinct: new Set(key.map(item => fill(item.firstElementChild))).size,
        populatedBands: [...new Set([...card.querySelectorAll('.dashboard-update-map [data-level]')].map(cell => +cell.dataset.level))].sort(),
        cellsMatchKey: [...card.querySelectorAll('.dashboard-update-map [data-level]')]
          .every(cell => fill(cell) === fill(key[Number(cell.dataset.level)].firstElementChild)) };
    });
    assert.deepEqual(scale, { labels: ['0', '1', '2–3', '4–7', '8+'], distinct: 5, populatedBands: [0, 1, 2, 3, 4], cellsMatchKey: true });
    await picker.fill(earliest);
    assert.equal(await dateOnDisplay(), earliest);
    assert.equal(await countOnDisplay(), '1');
    assert.equal(await viewport.evaluate(el => el.scrollLeft), 0);
    await cell(earliest).press('ArrowRight');
    assert.equal(await dateOnDisplay(), isoDay(previousDay(357)));
    await picker.fill(today);
    if (columns === 1 && theme === 'light') {
      // A horizontal gesture on the plot scrolls the 365-day calendar, not the dashboard.
      await viewport.scrollIntoViewIfNeeded();
      const box = await viewport.boundingBox(), touch = await page.context().newCDPSession(page);
      await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      await touch.send('Input.synthesizeScrollGesture', { x: box.x + box.width / 3, y: box.y + box.height / 2,
        xDistance: 100, gestureSourceType: 'touch', speed: 600 });
      await page.waitForFunction(() => {
        const plot = document.querySelector('.dashboard-update-viewport');
        return plot.scrollWidth - plot.clientWidth - plot.scrollLeft > 25;
      });
      await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await touch.detach();
      assert.equal(await dateOnDisplay(), today, 'Scrolling does not change the inspected date');
      await picker.fill(yesterday);
      await picker.fill(today);
    }
    if (columns > 1) {
      await cell(yesterday).hover();
      assert.equal(await dateOnDisplay(), yesterday);
      assert.equal(await countOnDisplay(), '9', 'The readout gives the exact count above the top band');
      await heatmap.locator('h2').hover();
      assert.equal(await dateOnDisplay(), today);
    }
    if (width === 1280 && theme === 'light') {
      const card = page.locator('.dashboard-today');
      await card.getByRole('button', { name: '查看全部' }).click();
      assert.deepEqual(workOpens.at(-1), {});
      await card.locator('.dashboard-rows button').first().click();
      assert.equal(workOpens.at(-1)?.id, 'preview-0');
      await card.hover(); await page.mouse.wheel(0, 500);
      await page.waitForFunction(() => document.querySelector('.dashboard-scroll').scrollTop > 0);
      await page.locator('.dashboard-scroll').evaluate(scroller => scroller.scrollTop = 0);
    }
    await page.screenshot({ path: path.join(output, 'dashboard-' + width + '-' + theme + '.png') });
    await page.locator('.dashboard-pulse').screenshot({ path: path.join(output, 'pulse-' + width + '-' + theme + '.png') });
    await page.locator('.dashboard-heatmap').screenshot({ path: path.join(output, 'heatmap-' + width + '-' + theme + '.png') });
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ automaticLayout: true, nestedOverflow: false, boundedPreviews: true, detailNavigation: true, dailyCalendar: true, horizontalTouchScroll: true, bothThemes: true, errors, output }));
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
