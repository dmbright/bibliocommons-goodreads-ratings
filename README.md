# BiblioCommons Goodreads Ratings

A lightweight Manifest V3 Chrome extension that displays Goodreads ratings and direct book links inline while browsing **San Francisco Public Library (SFPL)** and other **BiblioCommons** library catalogs.

## Features

- **Inline Goodreads Ratings:** Adds a `g ★ <rating>` badge beneath each book's library rating (or author/title) that links directly to that book's Goodreads page.
- **Smart Matching:** Filters out study guides, summaries, multi-book bundles, and foreign-language editions, and disambiguates titles using the author's name.
- **Fast & Polite:** Uses `IntersectionObserver` to lazy-load ratings only as titles enter your viewport, caches hits locally in `chrome.storage.local` for 7 days, and paces requests to avoid rate-limiting.
- **Timing Dashboard:** Click the extension icon in Chrome's toolbar to inspect lookup latency (`queueWaitMs`, `fetchMs`, `totalMs`) and clear or copy logs.

## Install Locally (Load Unpacked)

1. Download or clone this repository to a folder on your computer.
2. Open Chrome and navigate to `chrome://extensions`.
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select the folder containing `manifest.json`.
5. Visit `https://sfpl.bibliocommons.com` (or any `*.bibliocommons.com` catalog) and search for a book or author.

## Supported Sites

- `*.bibliocommons.com/*` (SFPL, Seattle, Boston, Chicago, and other BiblioCommons libraries)
- `*.sfpl.org/*`

## Privacy

See [PRIVACY.md](PRIVACY.md). No personal data is collected or sent to any third-party backend; all Goodreads lookups happen directly from your browser.

## License

MIT — see [LICENSE](LICENSE).
