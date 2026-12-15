# Chalkbook brand refresh and marketing site — short design

Approved by Cameron on 2026-12-15.

## Intent
Chalkbook still looks like "Sprig" (flower mark, Sprig naming). Make it read as one
Chalkbook brand, and give chalkbook.ca a public front page that explains the app and gets
trades and studio owners to sign up. Success: an owner lands on chalkbook.ca, understands
"free, Canadian, does your HST, works with Claude" in a few seconds, and clicks Start free.

## Goals
- New Chalkbook logo (mark + wordmark), favicon, app icons, social share image.
- Keep the existing green design system (pine, ink, gold, DM Sans). No re-theme of app screens.
- One-page marketing site at `/`; the app's sign-in moves to `/signin`.

## Non-goals
- No new colours or fonts across the app, no app screen redesign.
- No blog, pricing page, CMS or analytics.

## Anti-goals
- Generic SaaS look ("AI-slop" gradients, stock illustrations).
- Claims the app can't back up (no "files your taxes for you"; it prepares, the owner files).
- Slower app: the landing page must not pull the app bundle.

## Approaches
1. **Keep the green system, new logo (picked).** Cheapest, already in every screen; only the mark changes.
2. Fresh look (chalk line / blueprint). Stronger name tie-in but means re-skinning every screen.
3. Logo only, no site. Doesn't solve "no front page".

## Site content (one page)
- Hero: "Free bookkeeping for Canadian trades and studios. Does your HST. Works with Claude." + Start free / Sign in.
- Three steps (add a job, send invoice, snap receipts → HST ready).
- Real app screenshots.
- Claude / ChatGPT section (run the books from a chat; AI entries wait for your OK).
- What it does / doesn't do; short FAQ (free? data in Canada? who files?); footer with Privacy, Terms.

## Decisions after the mockup (2026-12-15)
- Logo: **A · Tally marks** (rounded pine tile #008364, four white strokes, gold #fac55a diagonal).
  Wordmark: "chalkbook", lowercase, DM Sans 700, tight tracking. Source: docs/design/chalkbook-logo-directions.dc.html.
- Home page copy and layout: docs/design/chalkbook-home-mockup.dc.html.
- Serving (my call): the home page is a static HTML page with no script, built by Vite as a second
  entry. The worker serves it at `/` when there is no `cb_session` cookie; with the cookie, `/`
  is the app as today. Light theme only for the home page.

## Process
Mockups first on a Design canvas: 2–3 logo directions + the site. Cameron picks, then
agents build it into the repo and push (auto-deploys).

## Left to the builder
Exact copy polish, section spacing, screenshot crops, SEO meta and OG tags.
