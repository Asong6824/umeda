/** Serialized by chrome.scripting: only capture content in the opened, rendered tab. */
export function capturePage(mode, clickedUrl, expectedPage) {
  const limit = 45_000;
  const line = value => (value || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const meta = key => document.querySelector('meta[property="' + key + '"],meta[name="' + key + '"]')?.content;
  const xHost = /^(?:(?:www|mobile)\.)?(?:twitter|x)\.com$/i;
  const xPost = pathname => /^\/(?:\w+\/status|i\/web\/status|i\/status)\/(\d+)(?:\/|$)/i.exec(pathname)?.[1];
  const xArticle = pathname => /^\/\w+\/article\/(\d+)(?:\/|$)/i.test(pathname);
  const getUrl = value => { try { if (!value) return null; const url = new URL(value, location.href); return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null; } catch { return null; } };
  const here = getUrl(location.href);
  if (!here || (expectedPage && getUrl(expectedPage)?.href !== here.href)) return null;
  const selected = window.getSelection();
  const elementOf = node => node?.nodeType === 1 ? node : node?.parentElement;
  const anchor = elementOf(selected?.anchorNode);
  const edit = 'input, textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
  if (mode !== 'post' && (anchor?.closest(edit) || document.activeElement?.closest(edit))) return null;
  const range = selected?.rangeCount ? selected.getRangeAt(0) : null;
  const selectionRoot = range?.commonAncestorContainer;
  const selectionElement = elementOf(selectionRoot);
  const unsafeSelection = range && selectionElement && [...selectionElement.querySelectorAll(edit)].some(node => range.intersectsNode(node));
  const quote = mode === 'post' || unsafeSelection ? '' : String(selected ?? '').trim();
  if (mode === 'selection' && !quote) return null;
  const read = node => (node?.innerText || '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const sensitive = /^(access[-_]?token|refresh[-_]?token|id[-_]?token|auth[-_]?token|token|api[-_]?key|signature|x-amz-.+|x-goog-.+)$/i;
  const make = (url, title, text, author, publishedAt, excerpt = false, images = []) => {
    if ([...url.searchParams.keys()].some(key => sensitive.test(key))) return null;
    url.hash = '';
    if (url.href.length > 2048) return null;
    const retained = images.filter(image => image.at <= limit);
    return { url: url.href, title: line(title), text: text.slice(0, limit), author: line(author), publishedAt,
      ...(retained.length ? { images: retained } : {}),
      kind: text || retained.length ? (excerpt || text.length > limit ? 'excerpt' : 'text') : 'link' };
  };
  const visible = node => node.getClientRects().length > 0
    && node.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) !== false;
  const imageRef = (node, at, x = false) => {
    // Defuddle's Markdown converter prefers the widest srcset candidate. X's
    // extractor instead upgrades the original photo CDN URL to name=large.
    let best, width = 0;
    if (!x) for (const entry of (node.getAttribute('srcset') ?? '').matchAll(/([^\s]+)\s+(\d+)w(?:\s*,|\s*$)/g)) {
      if (+entry[2] > width) { best = entry[1]; width = +entry[2]; }
    }
    const url = getUrl(best || node.currentSrc || node.getAttribute('src'));
    if (!url || url.protocol !== 'https:' || url.port || !/\.[a-z][a-z0-9-]*$/i.test(url.hostname)
      || /\.(?:localhost|local|internal|lan|home|test|invalid)$/i.test(url.hostname)
      || [...url.searchParams.keys()].some(key => sensitive.test(key) || /^(sign|sig|auth|authorization|key-pair-id|policy)$/i.test(key))) return null;
    if (x && url.hostname === 'pbs.twimg.com' && url.pathname.startsWith('/media/')) url.searchParams.set('name', 'large');
    url.hash = '';
    return url.href.length <= 1200 ? { url: url.href, alt: line(node.getAttribute('alt')).replace(/[\x00-\x1f\x7f]/g, ''), at } : null;
  };
  const collect = (root, blocks, acceptBlock, readBlock, photoSelector, acceptImage, cover = null, x = false) => {
    let text = '';
    const images = [], seen = new Set();
    const add = node => {
      if (images.length >= 12 || text.length > limit) return;
      const image = imageRef(node, text.length, x);
      if (image && !seen.has(image.url)) { seen.add(image.url); images.push(image); }
    };
    if (cover) add(cover);
    for (const node of root.querySelectorAll(blocks + ', ' + photoSelector)) {
      if (node.matches(photoSelector)) { if (acceptImage(node)) add(node); }
      else if (acceptBlock(node)) {
        const part = readBlock(node);
        if (part) text += (text ? '\n\n' : '') + part;
      }
      if (text.length > limit) break;
    }
    return { text, images };
  };

  const link = mode === 'post' ? getUrl(clickedUrl) : null;
  const clickedId = link && xHost.test(link.hostname) ? xPost(link.pathname) : undefined;
  if (mode === 'post' && !clickedId) return null;
  if (clickedId && !xHost.test(here.hostname)) return make(link, 'X · ' + clickedId, '');
  if (xHost.test(here.hostname)) {
    const statusId = clickedId ?? xPost(here.pathname);
    const tweet = 'article[data-testid="tweet"]';
    const postIdFor = href => { const url = getUrl(href); return url && xHost.test(url.hostname) ? xPost(url.pathname) : undefined; };
    // X also puts role="link" on its own timestamp anchor. Only reject a
    // surrounding link card, not the anchor being checked.
    const timeLinkFor = node => [...node.querySelectorAll('a[href]')].find(a => a.querySelector('time')
      && a.closest('article') === node && !a.parentElement?.closest('[role="link"]') && postIdFor(a.href));
    const selectedPost = anchor?.closest(tweet);
    const target = statusId
      ? [...document.querySelectorAll(tweet)].find(node => postIdFor(timeLinkFor(node)?.href) === statusId)
      : quote && selectedPost && elementOf(selected?.focusNode)?.closest(tweet) === selectedPost ? selectedPost : null;
    const postLink = target && timeLinkFor(target);
    // Like Defuddle, identify X's reading view by the rendered DOM. Retain the
    // original status URL so a new clip can enrich the link-only record.
    const articlePage = xArticle(here.pathname);
    const standalone = !link && (articlePage || xPost(here.pathname));
    if (standalone || target) {
      const rich = '[data-testid="twitterArticleRichTextView"]';
      const readView = '[data-testid="twitterArticleReadView"]';
      // X renders published articles in a read-only Draft.js editor. Keep
      // excluding editable fields, not their contenteditable="false" renderer.
      const excluded = 'nav, aside, footer, form, [hidden], [aria-hidden="true"], ' + edit + ', [data-testid="simpleTweet"]';
      const ignored = excluded + ', [role="link"]';
      const rendered = node => !!node && !node.closest(ignored) && visible(node);
      const candidates = [...(standalone ? document : target).querySelectorAll(rich + ', ' + readView + ' [data-testid="longformRichTextComponent"]')]
        .filter(node => {
          if (!rendered(node)) return false;
          const legacyPost = node.closest(tweet);
          if (legacyPost) return legacyPost === target;
          // X can also omit data-testid on the enclosing post; never take a
          // reply's longform body just because it is the only reading view.
          for (let owner = node.closest('article'); owner; owner = owner.parentElement?.closest('article')) {
            const ownerId = postIdFor(timeLinkFor(owner)?.href);
            if (ownerId) return ownerId === statusId;
          }
          return standalone;
        }).filter((node, _, all) => !all.some(other => other !== node && other.contains(node)));
      const content = candidates.length === 1 ? candidates[0] : null;
      if (content) {
        const focus = elementOf(selected?.focusNode);
        const useQuote = !!quote && content.contains(anchor) && content.contains(focus) && rendered(anchor) && rendered(focus)
          && ![...content.querySelectorAll(ignored)].some(node => node.getClientRects().length && range?.intersectsNode(node));
        const blocks = 'p, h2, h3, h4, h5, h6, pre, li, blockquote, .longform-unstyled, .public-DraftStyleDefault-block';
        const titleScope = content.closest(readView) ?? content.closest(tweet) ?? content.parentElement;
        const photoView = '[data-testid="tweetPhoto"]';
        const photo = photoView + ' img';
        const articleId = statusId ?? /^\/\w+\/article\/(\d+)/i.exec(here.pathname)?.[1];
        const ownPhoto = node => {
          // X uses a visible photo wrapper and CSS background; its img can
          // be transparent but still supplies the original URL and alt text.
          if (node.closest(excluded) || !visible(node.closest(photoView))) return false;
          const card = node.closest('[role="link"]');
          if (!card) return true;
          // Allow X's own media permalink, not an embedded post/link card.
          const media = card.matches('a[href]') && getUrl(card.href);
          return !!media && xHost.test(media.hostname) && !!articleId
            && /^\/\w+\/article\/(\d+)\/media\/\d+\/?$/i.exec(media.pathname)?.[1] === articleId
            && !card.parentElement?.closest('[role="link"]');
        };
        const articleView = content.closest(readView);
        const cover = !useQuote && articleView && [...articleView.querySelectorAll(photo)]
          .find(node => !content.contains(node) && node.closest(readView) === articleView && ownPhoto(node));
        const prose = collect(content, blocks, node => {
          const parentBlock = node.parentElement?.closest(blocks);
          return rendered(node) && !(parentBlock && content.contains(parentBlock)) && !node.querySelector(ignored);
        }, read, photo, ownPhoto, cover, true);
        const text = useQuote ? quote : prose.text || (!content.querySelector(ignored) ? read(content) : '');
        const title = titleScope?.querySelector('[data-testid="twitter-article-title"]')?.textContent || meta('og:title') || document.title;
        const address = link ?? here;
        const handle = address.pathname.split('/')[1];
        if (mode === 'selection' && !useQuote) return null;
        return make(address, title, text, handle && handle !== 'i' ? '@' + handle : '', postLink?.querySelector('time')?.dateTime, useQuote, useQuote ? [] : prose.images);
      }
      if (!link && articlePage) return mode === 'selection' ? null : make(here, meta('og:title') || document.title, '');
    }
    if (!target || !postLink) {
      if (mode === 'selection') return null;
      const fallback = link && xHost.test(link.hostname) && xPost(link.pathname) ? link : here;
      return make(fallback, statusId ? 'X · ' + statusId : document.title, '');
    }
    const ownText = [...target.querySelectorAll('[data-testid="tweetText"]')].find(node => node.closest(tweet) === target && !node.closest('[role="link"]'));
    const useQuote = !!quote && !!ownText && ownText.contains(anchor) && ownText.contains(selected?.focusNode);
    if (mode === 'selection' && !useQuote) return null;
    const text = useQuote ? quote : read(ownText);
    const images = [], seen = new Set();
    if (!useQuote) for (const node of target.querySelectorAll('[data-testid="tweetPhoto"] img')) {
      if (images.length >= 12) break;
      const wrapper = node.closest('[data-testid="tweetPhoto"]');
      const card = node.closest('[role="link"]');
      const photoLink = card?.matches('a[href]') && getUrl(card.href);
      if (node.closest(tweet) !== target || node.closest('[data-testid="simpleTweet"], [hidden], [aria-hidden="true"], ' + edit) || !visible(wrapper)
        || (card && (!photoLink || !xHost.test(photoLink.hostname)
          || !/\/photo\/\d+\/?$/.test(photoLink.pathname) || xPost(photoLink.pathname) !== statusId
          || card.parentElement?.closest('[role="link"]')))) continue;
      const photo = imageRef(node, text.length, true);
      if (photo && !seen.has(photo.url)) { seen.add(photo.url); images.push(photo); }
    }
    const handle = getUrl(postLink.href)?.pathname.split('/')[1];
    return make(getUrl(postLink.href), text || document.title, text, handle && handle !== 'i' ? '@' + handle : '', postLink.querySelector('time')?.dateTime, useQuote, images);
  }

  const canonical = getUrl(document.querySelector('link[rel="canonical"]')?.getAttribute('href') || location.href);
  const url = canonical?.origin === here.origin ? canonical : here;
  const region = document.querySelector('main, [role="main"]');
  const article = region?.querySelector('article, [itemprop="articleBody"]') ?? document.querySelector('article, [itemprop="articleBody"]');
  const root = article ?? region;
  const title = meta('og:title') || root?.querySelector('h1')?.textContent || document.title;
  const author = meta('author') || document.querySelector('[rel="author"]')?.textContent;
  const published = meta('article:published_time') || root?.querySelector('time[datetime]')?.dateTime;
  if (quote) return make(url, title, quote, author, published, true);
  // Populated by the local bundle in Chrome's isolated world. Claim only
  // recognizable prose; browsing a feed or dashboard still clips a link.
  // Copy rendered prose blocks, never forms, navigation, comments, or hidden templates.
  const exclusions = 'nav, aside, footer, form, [hidden], [aria-hidden="true"], ' + edit + ', [role="dialog"], [data-comments], #comments';
  const blocks = 'p, h2, h3, h4, pre, li, blockquote';
  const topBlock = node => !node.parentElement?.closest('p, li, pre, blockquote');
  const parsed = globalThis.__umedaReadArticle?.();
  if (parsed?.root) {
    const prose = collect(parsed.root, blocks, topBlock,
      node => node.matches('pre') ? node.textContent.trim() : node.textContent.replace(/\s+/g, ' ').trim(),
      'img', () => true);
    if (article || prose.text.length >= 200) return make(url, parsed.title || title, prose.text, parsed.author || author, parsed.published || published, false, prose.images);
  }
  const allowed = node => !node.closest(exclusions) && visible(node);
  const prose = root ? collect(root, blocks, node => topBlock(node) && allowed(node), read, 'img', allowed) : null;
  return prose && (article || prose.text.length >= 200)
    ? make(url, title, prose.text, author, published, false, prose.images)
    : make(url, title, '', author, published);
}
