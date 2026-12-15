# Chalkbook brand and marketing site Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Sprig flower with the Chalkbook tally-mark logo everywhere, and serve a static marketing home page at `/` to signed-out visitors.

**Architecture:** The logo is one SVG plus generated PNG/ICO icons. The home page is a plain HTML + CSS file (no script) built by Vite as a second entry next to the app's `index.html`. The worker takes `/`: no `cb_session` cookie → the home page; cookie → the app's `index.html` as today.

**Tech Stack:** Vite 8 multi-page build, Hono worker on Cloudflare Workers static assets, Vitest (`@cloudflare/vitest-plugin`), playwright-core e2e (`npm run e2e`).

**Spec:** `docs/superpowers/specs/2026-12-15-brand-and-marketing-site-design.md`
(mockups: `docs/design/chalkbook-logo-directions.dc.html` — direction A only; `docs/design/chalkbook-home-mockup.dc.html`)

## Global Constraints

- Logo mark, exact geometry (viewBox `0 0 48 48`): `<rect width="48" height="48" rx="12" fill="#008364"/>`; white strokes `M14 13v22M20 13v22M26 13v22M32 13v22`, `stroke-width="3.5" stroke-linecap="round"`; gold diagonal `M10 31L38 17`, `stroke="#fac55a" stroke-width="3.5" stroke-linecap="round"`. 16 px favicon variant: rx 10, three strokes `M15 13v22M24 13v22M33 13v22` at width 5, diagonal width 5.
- Wordmark: `chalkbook`, lowercase, DM Sans 700, `letter-spacing: -0.03em`, colour `#132e29` (white on dark).
- Product name in app code always comes from `APP_NAME` in `src/shared/brand.ts`.
- Colours only from `src/web/styles/tokens.css` values; fonts only the local DM Sans files in `src/web/fonts/` (no Google Fonts, no network: the CSP is `default-src 'self'`).
- Home page has no JavaScript and no inline `<script>`. It must stay under 60 KB of HTML+CSS (images excluded) and must not load the app bundle.
- Home page copy: use the mockup's words verbatim (headings, buttons, FAQ). All "Start free" and "Sign in" links go to `/signin`.
- The CSP / security headers already applied to HTML (`HTML_SECURITY_HEADERS`, `src/web/public/_headers`) apply to the home page too.
- No secrets in the repo (public repo). Every file name: letters, digits, `-`, `_`, `.`.
- Done means: `npm run typecheck`, `npm test`, `npm run build:web`, `npx wrangler deploy --dry-run` and `npm run e2e` all pass.

## Review Focus

1. A signed-in person opening `/` (cookie present) gets the app overview, never the marketing page.
2. A first-time visitor opening `/` gets the marketing page with status 200 and the HTML security headers; `HEAD /` behaves the same.
3. At 375 px wide the home page has no horizontal scroll and every link/button is at least 44 px tall.
4. No file still references `sprig-mark.svg`; the browser tab, home-screen icon and sign-in page all show the tally mark.
5. Unknown paths (`/nope`) and app routes (`/invoices`) still return the app `index.html`, and missing files still 404 as text.

---

### Task 1: The new mark and icons

**Files:**
- Create: `src/web/assets/chalkbook-mark.svg`, `scripts/make-icons.mjs`
- Replace: `src/web/public/favicon.svg`, `src/web/public/favicon.ico`, `src/web/public/apple-touch-icon.png`, `src/web/public/icons/apple-touch-icon.png`, `src/web/public/icons/icon-192.png`, `src/web/public/icons/icon-512.png`, `src/web/public/icons/icon-maskable-512.png`
- Modify: `src/web/index.html` (icon link → `./assets/chalkbook-mark.svg`), `src/web/styles/sprig.css` (`.sp-mark` url), `src/web/manifest.test.ts` or a new `src/web/brand-assets.test.ts`
- Delete: `src/web/assets/sprig-mark.svg`

**Interfaces:** Produces `src/web/assets/chalkbook-mark.svg` (used by `.sp-mark`, index.html, Task 2's home page).

- [ ] **Step 1: Write failing test** `brand-assets.test.ts`: reads `src/web/index.html` and `src/web/styles/sprig.css` and asserts each contains `chalkbook-mark.svg` and neither contains `sprig-mark`; asserts `src/web/assets/chalkbook-mark.svg` contains `#008364`, `#fac55a` and `M10 31L38 17`; asserts `icon-192.png` is 192×192 and `icon-512.png` 512×512 (read PNG IHDR bytes 16–23).
- [ ] **Step 2: Run** `npx vitest run src/web/brand-assets.test.ts` → FAIL.
- [ ] **Step 3:** Write the SVG (Global Constraints geometry, `width="40" height="40"`). Write `scripts/make-icons.mjs` that renders the PNG/ICO icons from the SVG with headless Chrome via playwright-core (`/usr/bin/google-chrome`); maskable icon = full-bleed `#008364` square with the strokes scaled to the inner 80% safe zone; favicon.ico holds 16 (the 16 px variant) and 32. Run it once and commit the outputs. Update index.html, sprig.css, favicon.svg (copy of the mark). Delete sprig-mark.svg.
- [ ] **Step 4: Run** the test → PASS; `npm run build:web` → PASS.
- [ ] **Step 5: Commit** `brand: Chalkbook tally mark, favicon and app icons`.

### Task 2: The static home page

**Files:**
- Create: `src/web/home.html`, `src/web/styles/home.css`, `src/web/home.test.ts`
- Modify: `vite.config.ts` (`build.rollupOptions.input = { app: 'src/web/index.html', home: 'src/web/home.html' }`, resolved paths; the `%APP_NAME%` transform must apply to both)

**Interfaces:** Consumes the mark from Task 1. Produces `dist/web/home.html` (Task 3 serves it). Screenshot images are referenced as `/home/overview.png`, `/home/invoice.png`, `/home/receipt.png` and OG image `/home/og.png` (Task 4 creates them; until then reuse crops from the mockup is not possible — leave the `<img>` tags pointing at those paths).

- [ ] **Step 1: Write failing test** `home.test.ts` (reads `src/web/home.html` and `home.css` as text): contains `<h1>Free bookkeeping for Canadian trades and studios.</h1>`; contains no `<script`; every `href` of an `<a>` whose text is "Start free" or "Sign in" equals `/signin`; has `<meta name="description"`, `<link rel="canonical" href="https://chalkbook.ca/">`, `og:title`, `og:image` = `https://chalkbook.ca/home/og.png`; every `<img>` has non-empty `alt`, `width` and `height`; no `fonts.googleapis`; html+css under 60 KB.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3:** Build the page from `docs/design/chalkbook-home-mockup.dc.html`: same sections, order and words, inline styles moved into `home.css` classes (prefix `h-`), `@font-face` for the local DM Sans 400/700 woff files, tokens copied as CSS variables. Nav, hero, "Built for" strip, How it works (3 cards + invoice and receipt images), dark Claude/ChatGPT chat panel, does/doesn't, FAQ with `<details>`, CTA band, footer (Privacy `/privacy`, Terms `/terms`, Sign in). Logo = inline SVG mark + wordmark text. Title `Chalkbook · Free bookkeeping for Canadian trades and studios`. Phone layout: everything stacks at ≤ 720 px; nav links other than Sign in / Start free hide below 560 px.
- [ ] **Step 4: Run** test → PASS; `npm run build:web` → `dist/web/home.html` exists and loads no `/assets/index-*.js`.
- [ ] **Step 5: Commit** `site: static home page for chalkbook.ca`.

### Task 3: Serve the home page at `/`

**Files:**
- Modify: `wrangler.jsonc` (`run_worker_first` gains `"/"`), `src/worker/app.ts` (new `GET /` route, placed before `notFound`), `tests/` worker test file for routes (new `tests/home-route.test.ts`)

**Interfaces:** Consumes `dist/web/home.html` from Task 2 and `SESSION_COOKIE` (`'cb_session'`) from `src/worker/auth/session.ts`.

- [ ] **Step 1: Write failing tests** `tests/home-route.test.ts` using the existing worker test setup: `GET /` with no cookie → 200, body contains `Free bookkeeping for Canadian trades and studios.`, has the `content-security-policy` header from `HTML_SECURITY_HEADERS`; `GET /` with `cookie: cb_session=x` → body is the app shell (`<div id="root">`); `HEAD /` no cookie → 200; `GET /invoices` → app shell; `GET /nope.png` → 404 text.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3:** Implement `app.get('/', …)`: cookie present → `c.env.ASSETS.fetch(new Request(new URL('/', c.req.url), c.req.raw))`; else fetch the built home page (check what path Workers static assets serves `home.html` at with default `html_handling` — `/home` — and use that), returning it with `HTML_SECURITY_HEADERS` and `cache-control: no-store` merged. Add `"/"` to `run_worker_first`.
- [ ] **Step 4: Run** tests → PASS; `npx wrangler deploy --dry-run` → PASS.
- [ ] **Step 5: Commit** `worker: / shows the home page to signed-out visitors`.

### Task 4: Real screenshots, OG image, e2e

**Files:**
- Create: `scripts/home-screens.mjs`, `src/web/public/home/overview.png`, `invoice.png`, `receipt.png`, `og.png`
- Modify: `tests/e2e/smoke.mjs`

**Interfaces:** Consumes Tasks 1–3. Uses the e2e harness's demo company flow (`tests/e2e/smoke.mjs`).

- [ ] **Step 1:** Add e2e checks (failing first): signed-out `/` shows the home `<h1>` and a "Start free" link to `/signin`; clicking it reaches the sign-in page showing the tally mark (`.sp-mark` background url contains `chalkbook-mark`); after sign-in, `/` shows the overview; at 375 px `document.documentElement.scrollWidth <= 375` on `/`.
- [ ] **Step 2: Run** `npm run e2e` → FAIL on the new checks if Tasks 1–3 missing, else PASS.
- [ ] **Step 3:** Write `scripts/home-screens.mjs`: runs against `wrangler dev` like the e2e, seeds the demo painter company (client Sarah Thompson, job "Thompson living room", $1,200 invoice with HST 13%, an $800 subcontractor expense), and saves: overview crop (content area, no sidebar, 1180×680 at 2× scale), new-invoice dialog, phone snap-receipt (390 wide, 2×). Optimise PNGs (each < 300 KB). `og.png` 1200×630: `#f7f8f4` ground, mark + wordmark, the hero line, rendered from inline HTML in Chrome. Set the real `width`/`height` on the home page `<img>` tags.
- [ ] **Step 4: Run** `npm run e2e` → PASS; full gate (typecheck, test, build:web, dry-run) → PASS.
- [ ] **Step 5: Commit** `site: real screenshots, share image, e2e for the home page`.
