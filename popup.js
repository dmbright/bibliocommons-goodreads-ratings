const PERF_KEY = 'perfLog';

function summarize(values) {
  if (!values.length) {
    return { count: 0, avg: 0, p50: 0, p90: 0, min: 0, max: 0 };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
  return {
    count: sorted.length,
    avg: Math.round(sum / sorted.length),
    p50: Math.round(pct(0.5)),
    p90: Math.round(pct(0.9)),
    min: Math.round(sorted[0]),
    max: Math.round(sorted[sorted.length - 1]),
  };
}

function fmtMs(ms) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}

function renderCard(title, stats) {
  return `
    <div class="card">
      <h2>${title} (n=${stats.count})</h2>
      <div class="metrics">
        <div><div class="metric-val">${fmtMs(stats.avg)}</div><div class="metric-lbl">Avg</div></div>
        <div><div class="metric-val">${fmtMs(stats.p50)}</div><div class="metric-lbl">Median</div></div>
        <div><div class="metric-val">${fmtMs(stats.p90)}</div><div class="metric-lbl">p90</div></div>
        <div><div class="metric-val">${fmtMs(stats.min)}</div><div class="metric-lbl">Min</div></div>
        <div><div class="metric-val">${fmtMs(stats.max)}</div><div class="metric-lbl">Max</div></div>
      </div>
    </div>
  `;
}

function renderDistribution(values) {
  const buckets = [
    { label: '< 100ms', test: v => v < 100, count: 0 },
    { label: '100–500ms', test: v => v >= 100 && v < 500, count: 0 },
    { label: '500ms–1s', test: v => v >= 500 && v < 1000, count: 0 },
    { label: '1s–2s', test: v => v >= 1000 && v < 2000, count: 0 },
    { label: '2s–5s', test: v => v >= 2000 && v < 5000, count: 0 },
    { label: '> 5s', test: v => v >= 5000, count: 0 },
  ];
  for (const v of values) {
    const b = buckets.find(x => x.test(v));
    if (b) b.count++;
  }
  const maxCount = Math.max(1, ...buckets.map(b => b.count));
  const rows = buckets.map(b => {
    const pct = Math.round((b.count / maxCount) * 100);
    return `
      <div class="bar-row">
        <span>${b.label}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
        <span class="bar-count">${b.count}</span>
      </div>
    `;
  }).join('');
  return `<h2>Total Latency Distribution (All Entries)</h2>${rows}`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

async function render() {
  const { [PERF_KEY]: log = [] } = await chrome.storage.local.get(PERF_KEY);
  const cardsEl = document.getElementById('summaryCards');
  const distEl = document.getElementById('distBox');
  const tableEl = document.getElementById('tableWrap');

  if (!log.length) {
    cardsEl.innerHTML = '';
    distEl.innerHTML = '';
    tableEl.innerHTML = '<div class="empty">No entries recorded yet. Browse an SFPL search or list page and click here again.</div>';
    return;
  }

  const allTotals = log.map(e => e.totalMs);
  const uncachedTotals = log.filter(e => e.source !== 'cache').map(e => e.totalMs);

  cardsEl.innerHTML =
    renderCard('Uncached Network', summarize(uncachedTotals)) +
    renderCard('All (Incl. Cache)', summarize(allTotals));

  distEl.innerHTML = renderDistribution(allTotals);

  const rows = [...log].reverse().map(e => `
    <tr>
      <td class="title" title="${esc(e.title)}">${esc(e.title)}</td>
      <td>${esc(e.source)}</td>
      <td class="num">${e.queueWaitMs}ms</td>
      <td class="num">${e.fetchMs}ms</td>
      <td class="num"><strong>${e.totalMs}ms</strong></td>
      <td class="num">${esc(e.rating)}</td>
    </tr>
  `).join('');

  tableEl.innerHTML = `
    <table>
      <thead>
        <tr>
          <th>Title</th>
          <th>Src</th>
          <th class="num">Queue</th>
          <th class="num">Fetch</th>
          <th class="num">Total</th>
          <th class="num">Rating</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

document.getElementById('clearBtn').addEventListener('click', async () => {
  await chrome.storage.local.remove(PERF_KEY);
  render();
});

document.getElementById('copyBtn').addEventListener('click', async () => {
  const { [PERF_KEY]: log = [] } = await chrome.storage.local.get(PERF_KEY);
  await navigator.clipboard.writeText(JSON.stringify(log, null, 2));
  const btn = document.getElementById('copyBtn');
  btn.textContent = 'Copied!';
  setTimeout(() => { btn.textContent = 'Copy JSON'; }, 1200);
});

render();
