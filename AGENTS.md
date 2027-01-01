## Imported Claude Cowork project instructions

## Sitemap and IndexNow (rule)

Every commit that changes what a page shows must also set that page's `<lastmod>` in `sitemap.xml` to the day of the change. After each push to main, `.github/workflows/indexnow.yml` waits for Vercel and sends IndexNow (Bing / Copilot / ChatGPT search) every URL dated today plus every HTML page changed in the push (`scripts/indexnow.py`, key file `0b03b1d948dd9cfa47e969b4fecda6fa.txt`).
