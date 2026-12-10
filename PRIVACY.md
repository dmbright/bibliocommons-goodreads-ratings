# Privacy Policy — BiblioCommons Goodreads Ratings

**Effective Date:** December 10, 2026

**BiblioCommons Goodreads Ratings** does not collect, store, sell, or transmit any personal user information, browsing history, or account credentials.

## What Data the Extension Accesses

- **Catalog Pages (`*.bibliocommons.com`, `*.sfpl.org`):** The content script reads book titles, subtitles, authors, and format labels visible on the library catalog page you are currently viewing in order to look up matching Goodreads ratings.
- **Goodreads Requests (`https://www.goodreads.com/*`):** Book titles and authors are sent directly from your browser to Goodreads' public web endpoints without cookies or user credentials (`credentials: omit` / default anonymous fetch). No intermediary server is used.
- **Local Storage (`chrome.storage.local`):** Matched ratings, Goodreads book URLs, and optional local timing telemetry are cached strictly on your device to speed up repeat lookups. You can clear this data at any time from the extension popup or by removing the extension.

## Contact

For questions or issues, please open an issue on the project's GitHub repository.
