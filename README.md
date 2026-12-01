# Family Transitions, Inc. (familytransitionsinc.com)

Static website, hosted on Cloudflare Workers (Worker name: `familytransitionsinc`). Replaces the WordPress site.

- All site files live in `public/`.
- Every push to `main` deploys automatically through Cloudflare Workers Builds.
- `public/_redirects` holds the 301 map from the old WordPress URLs (Phase 1 audit).

## Dev vs. launch
The site is currently a **dev site**, hidden from search engines by `public/_headers` (X-Robots-Tag) and `public/robots.txt`.
At launch:
1. Remove the dev block in `public/_headers`.
2. Copy `launch/robots.txt` over `public/robots.txt` (allows search engines and AI crawlers, points to the sitemap).
3. Turn on Google Analytics: in `tools/build.py` set `ANALYTICS = {"ga4": "G-XXXXXXXXXX"}` (or `{"gtm": "GTM-XXXXXXX"}` if using
   Tag Manager), run `python3 tools/build.py`, and push. The tag goes on every public page but never `/crm/`; Google signals and
   ad personalization are off, and forms only send a "lead submitted" event. Get Franko's sign-off first (Google doesn't sign a
   BAA for Analytics). If using GTM, don't add tags that capture form fields or URLs with query strings.
4. Point the domain at the Worker, then submit `https://familytransitionsinc.com/sitemap.xml` in Google Search Console and Bing Webmaster Tools.

`tools/build.py` regenerates every page, `sitemap.xml` and `llms.txt` (the plain-language summary AI assistants read). Run `python3 tools/build.py` after editing content.

## Forms
All forms post to the built-in CRM on AWS (see `crm/README.md`). Do not wire them to third-party form services: they may carry health information (HIPAA).
