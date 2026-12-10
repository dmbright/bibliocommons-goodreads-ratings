console.log('content.js loaded');

const processedElements = new Set();
const pendingBadges = new Set(); // badges placed as a fallback, waiting for a rating row

// Only fetch ratings once a badge is near or inside the viewport
const visibilityObserver = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const badge = entry.target;
      visibilityObserver.unobserve(badge);
      if (badge._requestRating) {
        badge._requestRating();
        delete badge._requestRating;
      }
    }
  },
  { rootMargin: '60px 0px' }
);

// Formats that have no Goodreads equivalent. Anything else (including an
// unrecognized or missing format) is still looked up.
const NON_BOOK = /\b(dvd|blu-?ray|video ?game|video|film|music|vinyl|lp|sheet music|score|magazine|periodical|newspaper|map|kit|game|software|toy|poster|equipment|microform)\b/i;

// Matches the library's own rating count, e.g. "(1,244 ratings)" or "4 ratings"
const RATING_COUNT = /\b[\d,]+\s+ratings?\b/i;

function contextAlive() {
  try { return !!chrome.runtime?.id; } catch { return false; }
}

// Format is the text after the last comma of the hidden screen-reader label,
// e.g. "Atomic Habits, Book" -> "Book"
function getFormat(titleLink) {
  const msg = titleLink.querySelector('.cp-screen-reader-message');
  if (msg) {
    const t = msg.textContent.trim();
    const i = t.lastIndexOf(', ');
    if (i !== -1) return t.slice(i + 2).trim();
  }
  // Best-effort fallback; these selectors are guesses
  const card = titleLink.closest('.cp-search-result-item, .cp-bib-list-item, li, article');
  const el = card && card.querySelector(
    '.cp-format-indicator, [class*="format-indicator"], [data-key="bib-format"]'
  );
  return el ? el.textContent.trim() : '';
}

function isNonBook(titleLink, title) {
  const format = getFormat(titleLink);
  if (format && NON_BOOK.test(format)) {
    console.log('SFPL-GR skipped non-book:', title.trim(), '| format:', format);
    return true;
  }
  return false;
}

// Goodreads-style "g" icon (simple stand-in, not the official logo)
function createIcon() {
  const icon = document.createElement('span');
  icon.textContent = 'g';
  Object.assign(icon.style, {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '18px',
    height: '18px',
    boxSizing: 'border-box',
    borderRadius: '3px',
    background: '#F4F1EA',
    border: '1px solid #D6D0C4',
    color: '#382110',
    font: 'bold 14px/1 Georgia, "Times New Roman", serif',
    marginRight: '6px',
  });
  return icon;
}

function createBadge(title, subtitle, author) {
  const cleanTitle = title.split(/[:/]/)[0].trim();
  const q = [cleanTitle, subtitle].filter(Boolean).join(' ');
  const initialUrl = `https://www.goodreads.com/search?q=${encodeURIComponent(q)}`;

  // Wrapper keeps the badge on its own line
  const wrapper = document.createElement('div');
  wrapper.className = 'sfpl-gr-badge';
  wrapper.dataset.grTitle = title.trim();
  wrapper.style.margin = '4px 0';

  const link = document.createElement('a');
  link.href = initialUrl;
  link.target = '_blank';
  link.rel = 'noopener';
  link.title = 'Fetching Goodreads rating...';
  Object.assign(link.style, {
    display: 'inline-flex',
    alignItems: 'center',
    textDecoration: 'none',
    color: '#382110',
    fontSize: '13px',
    fontWeight: 'bold',
  });

  const text = document.createElement('span');
  text.textContent = '★ ...';

  link.appendChild(createIcon());
  link.appendChild(text);
  wrapper.appendChild(link);

  if (!contextAlive()) return wrapper;

  const requestRating = () => {
    if (!contextAlive()) return;
    const tReq = performance.now();
    try {
      chrome.runtime.sendMessage(
        { action: 'fetchGoodreadsData', title: title.trim(), subtitle, author },
        (data) => {
          if (chrome.runtime.lastError || !data) return;
          const totalMs = Math.round(performance.now() - tReq);
          chrome.runtime.sendMessage({
            action: 'recordPerf',
            entry: {
              title: title.trim(),
              rating: data.rating || (data.blocked ? 'BLOCKED' : 'N/A'),
              source: data.perf?.source || 'unknown',
              queueWaitMs: data.perf?.queueWaitMs ?? 0,
              fetchMs: data.perf?.fetchMs ?? 0,
              totalMs,
              ts: Date.now(),
            },
          });
          if (data.bookUrl) link.href = data.bookUrl;
          if (data.blocked) {
            text.textContent = '★ ?';
            link.title = 'Goodreads is rate-limiting; try again in a few minutes';
          } else if (data.rating) {
            text.textContent = `★ ${data.rating}`;
            const matched = data.matchedTitle ? `\nMatched: ${data.matchedTitle}` : '';
            link.title = `Goodreads: ${data.rating} / 5 (click to open)${matched}`;
          } else {
            text.textContent = '★ N/A';
            link.title = 'No rating found (click to search Goodreads)';
          }
        }
      );
    } catch (e) {
      // Extension was reloaded; this stale script should stop
      observer.disconnect();
      visibilityObserver.disconnect();
    }
  };

  wrapper._requestRating = requestRating;
  visibilityObserver.observe(wrapper);
  return wrapper;
}

// Find the library's rating row (stars + "(N ratings)") belonging to this
// heading, without relying on SFPL's class names.
function findRatingRow(heading) {
  let scope = heading.parentElement;
  while (scope && scope !== document.body) {
    // Stop before the scope grows to include a different book's card
    if (scope.querySelectorAll('h2.cp-title, h3.cp-title').length > 1) return null;

    const matches = [...scope.querySelectorAll('span, div, p, a')].filter(el =>
      !heading.contains(el) &&
      !el.closest('.sfpl-gr-badge') &&
      RATING_COUNT.test(el.textContent) &&
      el.textContent.length < 60
    );
    // Deepest match: no child element also matches
    const el = matches.find(m => ![...m.children].some(c => RATING_COUNT.test(c.textContent)));
    if (el) {
      // Climb to the row that holds the stars and the count together,
      // but not up to a container that also holds the title or author
      let row = el;
      while (
        row.parentElement &&
        row.parentElement !== scope &&
        !row.parentElement.contains(heading) &&
        !row.parentElement.querySelector('.cp-author-link, a[data-key="bib-author-link"]')
      ) {
        row = row.parentElement;
      }
      return row;
    }
    scope = scope.parentElement;
  }
  return null;
}

// Place the badge under the library rating; otherwise just under the title.
// Returns true if it ended up under the rating.
function placeBadge(badge, heading) {
  const row = findRatingRow(heading);
  if (row) {
    row.insertAdjacentElement('afterend', badge);
    return true;
  }
  // No library rating: put it under the author line if there is one,
  // otherwise directly under the title
  const parent = heading.parentElement;
  const authorEl = parent && parent.querySelector(
    'a[data-key="bib-author-link"], .cp-author-link a, a.author-link'
  );
  let anchor = heading;
  if (authorEl) {
    let el = authorEl;
    while (el.parentElement && el.parentElement !== parent) el = el.parentElement;
    if (el.parentElement === parent) anchor = el;
  }
  anchor.insertAdjacentElement('afterend', badge);
  return false;
}

function findAuthor(container) {
  const scope =
    container.closest('.cp-bib-list-item, .cp-search-result-item, li, article') ||
    container.parentElement;
  const a = scope && scope.querySelector(
    'a[data-key="bib-author-link"], .cp-author-link a, a.author-link'
  );
  return a ? a.textContent.trim() : '';
}

function findSubtitle(titleLink) {
  const heading = titleLink.closest('h2, h3');
  const el = heading && heading.querySelector('.cp-subtitle');
  return el ? el.textContent.trim() : '';
}

function addBadge(titleLink, titleText) {
  if (isNonBook(titleLink, titleText)) return;

  const heading = titleLink.closest('h2, h3');
  if (!heading) return;

  const scope =
    heading.closest('.cp-search-result-item, .cp-bib-list-item, li, article') ||
    heading.parentElement;
  const existing = scope && scope.querySelector('.sfpl-gr-badge');
  const trimmed = titleText.trim();
  if (existing) {
    if (existing.dataset.grTitle === trimmed) return;
    existing.remove();
  }

  const badge = createBadge(titleText, findSubtitle(titleLink), findAuthor(heading));
  if (!placeBadge(badge, heading)) {
    // The library's rating may load later; try again on later page changes
    badge._heading = heading;
    pendingBadges.add(badge);
  }
}

function retryPendingBadges() {
  pendingBadges.forEach(badge => {
    if (!badge.isConnected) { pendingBadges.delete(badge); return; }
    const row = findRatingRow(badge._heading);
    if (row) {
      row.insertAdjacentElement('afterend', badge);
      pendingBadges.delete(badge);
    }
  });
}

function addGoodreadsLinks() {
  if (!contextAlive()) {
    observer.disconnect();
    visibilityObserver.disconnect();
    clearInterval(urlPoll);
    return;
  }

  // H2 structure (Checked Out list)
  document.querySelectorAll('h2.cp-title a[data-key="bib-title"]').forEach(titleLink => {
    const titleSpan = titleLink.querySelector('span.title-content');
    if (titleSpan && titleSpan.textContent.trim()) {
      addBadge(titleLink, titleSpan.textContent);
    }
  });

  // H3 structure (Search Results)
  document.querySelectorAll('h3.cp-title').forEach(container => {
    const titleLink = container.querySelector('a[data-key="bib-title"]');
    const titleSpan = titleLink && titleLink.querySelector('span.title-content');
    if (titleSpan && titleSpan.textContent.trim()) {
      addBadge(titleLink, titleSpan.textContent);
    }
  });

  retryPendingBadges();
}

let timer = null;
let lastRun = 0;
function scheduleScan() {
  const now = Date.now();
  const elapsed = now - lastRun;
  if (elapsed >= 150 && !timer) {
    lastRun = now;
    addGoodreadsLinks();
    return;
  }
  if (!timer) {
    timer = setTimeout(() => {
      timer = null;
      lastRun = Date.now();
      addGoodreadsLinks();
    }, Math.max(50, 150 - elapsed));
  }
}

let lastHref = location.href;
const urlPoll = setInterval(() => {
  if (!contextAlive()) { clearInterval(urlPoll); return; }
  if (location.href !== lastHref) {
    lastHref = location.href;
    scheduleScan();
    setTimeout(scheduleScan, 400);
    setTimeout(scheduleScan, 1000);
  }
}, 300);

const observer = new MutationObserver(scheduleScan);
observer.observe(document.documentElement, { childList: true, subtree: true });
window.addEventListener('popstate', scheduleScan);
addGoodreadsLinks();