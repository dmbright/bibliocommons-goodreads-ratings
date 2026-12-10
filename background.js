const CONCURRENCY = 3;
const START_GAP_MS = 180;
const RETRY_GAP_MS = 200;
const BACKOFF_STEPS_MS = [15e3, 60e3, 5 * 60e3];
const CACHE_PREFIX = 'gr6:';
const CACHE_TTL_HIT = 7 * 864e5;
const CACHE_TTL_MISS = 15 * 60e3;

const BAD_EDITION = /\b(study guide|box set|boxed set|collection|summary|workbook|bundle|analysis|key takeaways|takeaways|conversation starters|companion|trivia|lesson plan|novel unit|reading guide|resumen)\b|\bset\b/i;
const FOREIGN_EDITION = /\((?:hindi|spanish|french|german|italian|portuguese|russian|arabic|chinese|japanese|korean|vietnamese|turkish|polish|dutch)\s+edition\)|\bin\s+(?:vietnamese|hindi|spanish|french|german)\b/i;
const RATING_RE = /"(?:averageRating|avgRating|ratingValue)":\s*"?([0-5](?:\.\d+)?)/;

// Taglines that aren't real subtitles ("From the creator of...", "A novel", "Book 2")
const TAGLINE = /^(from|by|with|now a|a|an|the)\b.*\b(creator|author|novel|memoir|story|stories|bestsell\w*|series|edition)\b|^(#\s*1|new york times|international|book\s*\d|volume\s*\d|vol\.?\s*\d)|\b(creator of|author of|bestselling)\b/i;

const queue = [];
const inflight = new Map();
let activeWorkers = 0;
let nextStartAt = 0;
let pausedUntil = 0;
let consecutiveBlocks = 0;

const sleep = ms => new Promise(r => setTimeout(r, ms));

const PERF_KEY = 'perfLog';
const MAX_PERF_ENTRIES = 200;
let perfChain = Promise.resolve();

function appendPerf(entry) {
  perfChain = perfChain.then(async () => {
    const { [PERF_KEY]: list = [] } = await chrome.storage.local.get(PERF_KEY);
    list.push(entry);
    if (list.length > MAX_PERF_ENTRIES) list.splice(0, list.length - MAX_PERF_ENTRIES);
    await chrome.storage.local.set({ [PERF_KEY]: list });
  }).catch(() => {});
}

chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
  if (req.action === 'fetchGoodreadsData') {
    getData(req.title || '', req.subtitle || '', req.author || '').then(sendResponse);
    return true;
  }
  if (req.action === 'recordPerf' && req.entry) {
    appendPerf(req.entry);
  }
});

function cleanAuthor(raw) {
  if (!raw) return '';
  // Strip MARC birth/death dates like ", 1924-1987" or ", 1947-"
  let a = raw.replace(/,\s*\d{4}\s*-\s*(?:\d{4})?\s*/g, '').trim();
  if (a.includes(',')) {
    const parts = a.split(',').map(s => s.trim()).filter(Boolean);
    if (parts.length >= 2) {
      a = `${parts.slice(1).join(' ')} ${parts[0]}`.trim();
    }
  }
  return a;
}

async function readCache(key) {
  const cached = (await chrome.storage.local.get(key))[key];
  if (!cached) return null;
  const ttl = cached.data?.rating ? CACHE_TTL_HIT : CACHE_TTL_MISS;
  return Date.now() - cached.t < ttl ? cached.data : null;
}

function getData(title, subtitle, author) {
  author = cleanAuthor(author);

  let main = title.split('/')[0].trim();
  if (main.includes(':')) {
    const [m, ...rest] = main.split(':');
    main = m.trim();
    if (!subtitle) subtitle = rest.join(':').trim();
  }
  subtitle = subtitle.trim();
  if (TAGLINE.test(subtitle)) subtitle = '';

  const key = `${CACHE_PREFIX}${main}|${subtitle}|${author}`.toLowerCase();

  if (!inflight.has(key)) {
    const p = (async () => {
      // Cache-first fast path: bypass network queue completely on cache hit
      const cached = await readCache(key);
      if (cached) {
        return { ...cached, fetched: false, perf: { source: 'cache', queueWaitMs: 0, fetchMs: 0 } };
      }

      const enqueuedAt = Date.now();
      return new Promise(resolve => {
        queue.push({ clean: main, subtitle, author, key, enqueuedAt, resolve });
        pump();
      });
    })();
    inflight.set(key, p);
    p.finally(() => inflight.delete(key));
  }
  return inflight.get(key);
}

function pump() {
  while (activeWorkers < CONCURRENCY && queue.length) {
    activeWorkers++;
    runWorker();
  }
}

async function reserveStartSlot() {
  const now = Date.now();
  const wait = Math.max(0, nextStartAt - now);
  nextStartAt = Math.max(now, nextStartAt) + START_GAP_MS;
  if (wait > 0) await sleep(wait);
}

async function runWorker() {
  try {
    while (queue.length) {
      const job = queue.shift();
      await reserveStartSlot();
      const startedAt = Date.now();
      const queueWaitMs = job.enqueuedAt ? startedAt - job.enqueuedAt : 0;
      let result;
      try {
        result = await lookup(job);
      } catch (e) {
        console.error('lookup error', e);
        result = { rating: null, bookUrl: searchUrl(job), source: 'error' };
      }
      const fetchMs = Date.now() - startedAt;
      const source = result.perf?.source || result.source || (result.blocked ? 'blocked' : 'miss');
      job.resolve({ ...result, perf: { source, queueWaitMs, fetchMs } });
    }
  } finally {
    activeWorkers--;
    if (queue.length && activeWorkers < CONCURRENCY) pump();
  }
}

function searchUrl({ clean, subtitle, author }) {
  const sub = (subtitle || '').split(/\s+/).slice(0, 5).join(' ');
  const q = [clean, sub, author].filter(Boolean).join(' ');
  return `https://www.goodreads.com/search?q=${encodeURIComponent(q)}`;
}

function norm(s) {
  return (s || '').toLowerCase().replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function cleanTitleText(t) {
  return (t || '').split('|')[0].replace(/\(.*?\)/g, '').replace(/#\s*\d+/g, '').trim();
}

function isChallenged(res) {
  return (
    res.status === 202 ||
    res.status === 403 ||
    res.status === 429 ||
    !!res.headers.get('x-amzn-waf-action')
  );
}

async function fetchAutoComplete(query) {
  const url = `https://www.goodreads.com/book/auto_complete?format=json&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: { 'Accept': 'application/json, text/javascript, */*; q=0.01' },
  });
  if (isChallenged(res)) return { challenged: true, cands: [] };
  if (!res.ok) return { challenged: false, cands: [] };

  let items;
  try {
    items = await res.json();
  } catch {
    return { challenged: false, cands: [] };
  }
  if (!Array.isArray(items)) return { challenged: false, cands: [] };

  const cands = items
    .filter(it => it && it.bookUrl)
    .map(it => {
      const bookUrl = it.bookUrl.startsWith('http')
        ? it.bookUrl
        : `https://www.goodreads.com${it.bookUrl}`;
      const ratingNum = it.avgRating != null ? Number(it.avgRating) : null;
      return {
        url: bookUrl.split('?')[0],
        title: it.bookTitleBare || it.title || '',
        author: it.author?.name || '',
        rating: Number.isFinite(ratingNum) ? ratingNum : null,
        count: Number(it.ratingsCount) || 0,
        seg: it.author?.name || '',
      };
    });

  return { challenged: false, cands };
}

function parseCandidates(text) {
  const re = /"webUrl":"(https:\/\/www\.goodreads\.com\/book\/show\/[^"]+)"/g;
  const hits = [];
  let m;
  while ((m = re.exec(text))) hits.push({ url: m[1], idx: m.index });

  const seen = new Set();
  const out = [];
  hits.forEach((h, n) => {
    if (seen.has(h.url)) return;
    seen.add(h.url);

    const before = text.slice(Math.max(0, h.idx - 800), h.idx);
    const titles = [...before.matchAll(/"title":"([^"]*)"/g)];
    const title = titles.length ? titles[titles.length - 1][1] : '';

    const end = n + 1 < hits.length ? hits[n + 1].idx : h.idx + 8000;
    const seg = text.slice(h.idx, Math.min(end, h.idx + 8000));

    const r = seg.match(/"(?:averageRating|avgRating)":\s*"?([0-5](?:\.\d+)?)/);
    const c = seg.match(/"ratingsCount":\s*(\d+)/);
    out.push({
      url: h.url.split('?')[0],
      title,
      author: '',
      rating: r ? Number(r[1]) : null,
      count: c ? Number(c[1]) : 0,
      seg,
    });
  });
  return out;
}

function pickBest(cands, clean, subtitle, author) {
  if (!cands.length) return null;

  const wantMain = norm(clean);
  const wantSub = norm(subtitle).split(' ').filter(Boolean).slice(0, 4).join(' ');
  const wantAuthor = norm(author);
  const last = wantAuthor ? wantAuthor.split(' ').pop() : '';
  const wantsBad = BAD_EDITION.test(`${clean} ${subtitle}`);
  const wantsSlash = clean.includes('/');

  cands.forEach(c => {
    const full = cleanTitleText(c.title);
    const candMain = norm(full.split(':')[0]);
    const candFull = norm(full);
    const hasSub = full.includes(':');
    let s = 0;

    // 1. Title match
    if (candMain === wantMain) {
      s += 20;
      if (!hasSub) s += 3;
    } else if (candMain && (candMain.startsWith(wantMain) || wantMain.startsWith(candMain))) {
      s += 8;
    } else if (candFull.includes(wantMain)) {
      s += 3;
    }

    if (wantSub && (candFull.includes(wantSub) || candMain === wantSub)) {
      s += 8;
    }

    // 2. Author match
    if (last) {
      if (c.author) {
        const candAuthor = norm(c.author);
        if (candAuthor === wantAuthor) {
          s += 35;
        } else if (candAuthor.split(' ').includes(last)) {
          s += 25;
        } else {
          s -= 30;
        }
      } else if (c.seg.slice(0, 5000).toLowerCase().includes(last)) {
        s += 20;
      } else {
        s -= 15;
      }
    }

    // 3. Filter out summaries, study guides, multi-book bundles, and foreign editions
    const isMultiBundle = !wantsSlash && /\s\/\s/.test(c.title);
    if (!wantsBad && (BAD_EDITION.test(c.title) || isMultiBundle)) {
      s -= 60;
    }
    if (FOREIGN_EDITION.test(c.title) && !FOREIGN_EDITION.test(`${clean} ${subtitle}`)) {
      s -= 30;
    }

    // 4. Penalize unrated / zero-count entries
    if (c.count === 0 || c.rating === 0) {
      s -= 25;
    }

    // 5. Popularity tie-breaker (prefers canonical edition over obscure duplicates)
    if (c.count > 0) {
      s += Math.min(8, Math.log10(c.count + 1));
    }

    c.score = s;
  });

  const sorted = [...cands].sort((a, b) => b.score - a.score || b.count - a.count);
  return sorted[0].score > 0 ? sorted[0] : null;
}

async function ratingFromBookPage(url) {
  const res = await fetch(url);
  if (isChallenged(res)) {
    return { rating: null, blocked: true };
  }
  const text = (await res.text()).replace(/\\"/g, '"');
  const r = text.match(RATING_RE);
  return { rating: r ? Number(r[1]).toFixed(2) : null };
}

async function fetchSearch(url) {
  const res = await fetch(url);
  const html = await res.text();
  return { res, challenged: isChallenged(res), text: html.replace(/\\"/g, '"') };
}

async function pruneExpiredCache() {
  try {
    const all = await chrome.storage.local.get(null);
    const now = Date.now();
    const toRemove = [];
    for (const [k, v] of Object.entries(all)) {
      if (!k.startsWith('gr')) continue;
      if (!k.startsWith(CACHE_PREFIX)) {
        toRemove.push(k);
        continue;
      }
      const ttl = v?.data?.rating ? CACHE_TTL_HIT : CACHE_TTL_MISS;
      if (!v?.t || now - v.t > ttl) toRemove.push(k);
    }
    if (toRemove.length) await chrome.storage.local.remove(toRemove);
  } catch {
    // Non-fatal
  }
}

pruneExpiredCache();

async function lookup(job) {
  const { clean, subtitle, author, key } = job;
  const fallback = searchUrl(job);

  // Cache: successes last 7 days, misses 15 minutes
  const cached = (await chrome.storage.local.get(key))[key];
  if (cached) {
    const ttl = cached.data.rating ? CACHE_TTL_HIT : CACHE_TTL_MISS;
    if (Date.now() - cached.t < ttl) return { ...cached.data, fetched: false };
  }

  if (Date.now() < pausedUntil) {
    return { rating: null, blocked: true, bookUrl: fallback };
  }

  const blocked = (bookUrl) => {
    const pauseMs = BACKOFF_STEPS_MS[Math.min(consecutiveBlocks, BACKOFF_STEPS_MS.length - 1)];
    consecutiveBlocks++;
    pausedUntil = Date.now() + pauseMs;
    console.warn(clean, `CHALLENGED - pausing ${pauseMs / 1000}s`);
    return { rating: null, blocked: true, bookUrl, fetched: true };
  };

  let cands = [];
  const seenUrls = new Set();
  const addCands = (list) => {
    for (const c of list) {
      if (!seenUrls.has(c.url)) {
        seenUrls.add(c.url);
        cands.push(c);
      }
    }
  };

  // 1. Primary: Goodreads auto_complete JSON by title (avoids summary-spam ranking)
  let source = 'ac1';
  const ac1 = await fetchAutoComplete(clean);
  if (ac1.challenged) return blocked(fallback);
  addCands(ac1.cands);

  let best = pickBest(cands, clean, subtitle, author);

  // 2. If no confident match and author is known, try auto_complete with title + author
  if ((!best || best.score < 25) && author) {
    source = 'ac2';
    await sleep(RETRY_GAP_MS);
    const ac2 = await fetchAutoComplete(`${clean} ${author}`);
    if (ac2.challenged) return blocked(fallback);
    addCands(ac2.cands);
    best = pickBest(cands, clean, subtitle, author);
  }

  // 3. Fallback: full Goodreads HTML search if auto_complete missed
  if (!best) {
    source = 'search';
    await sleep(RETRY_GAP_MS);
    const page = await fetchSearch(fallback);
    if (page.challenged) return blocked(fallback);

    if (page.res.url.includes('/book/show/')) {
      const r = page.text.match(RATING_RE);
      const data = {
        rating: r ? Number(r[1]).toFixed(2) : null,
        bookUrl: page.res.url.split('?')[0],
        matchedTitle: clean,
        fetched: true,
      };
      await chrome.storage.local.set({ [key]: { t: Date.now(), data } });
      return { ...data, source: 'search' };
    }

    addCands(parseCandidates(page.text));
    best = pickBest(cands, clean, subtitle, author);
  }

  const data = { rating: null, bookUrl: fallback, matchedTitle: '', fetched: true };

  if (best) {
    data.bookUrl = best.url;
    data.matchedTitle = best.title.split('|')[0].trim();
    if (best.rating != null && best.rating > 0) {
      data.rating = best.rating.toFixed(2);
    } else {
      source = 'bookpage';
      await sleep(RETRY_GAP_MS);
      const b = await ratingFromBookPage(best.url);
      if (b.blocked) return blocked(data.bookUrl);
      data.rating = b.rating;
    }
  } else {
    source = 'miss';
  }

  consecutiveBlocks = 0;
  await chrome.storage.local.set({ [key]: { t: Date.now(), data } });
  return { ...data, source };
}
