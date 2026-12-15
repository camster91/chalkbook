# Deploy Chalkbook

Step by step, from an empty Cloudflare account to a live app. Run every command from the repo folder (`chalkbook`). The app runs at `https://chalkbook.ca`. If you deploy a copy elsewhere, swap in your own domain wherever `chalkbook.ca` appears.

## Email: read this first

Sign-in links and monthly backups go out through Cloudflare **Email Service** (the `send_email` binding named `EMAIL` in `wrangler.jsonc`). From Cloudflare's docs, read 2026-12-14:

- **Sending to anyone needs Workers Paid and an onboarded sending domain.** On Workers Paid, with a domain onboarded to Email Service, the binding can send to any recipient. On Workers Free it can only send to verified destination addresses in your account, which would stop public sign-up. Sources: [Limits](https://developers.cloudflare.com/email-service/platform/limits/), [Pricing](https://developers.cloudflare.com/email-service/platform/pricing/).
- **The binding adds no recipient limit of its own.** Chalkbook's binding is `"send_email": [{ "name": "EMAIL" }]`, with no `destination_address` or `allowed_destination_addresses`, so leave it like that. Source: [Send bindings](https://developers.cloudflare.com/email-service/configuration/send-bindings/).
- **The domain must use Cloudflare DNS and be onboarded** (dashboard: Compute > Email Service > Email Sending > Onboard Domain). Cloudflare adds an MX and an SPF record on `cf-bounce.chalkbook.ca`, a DKIM record on `cf-bounce._domainkey.chalkbook.ca`, and a DMARC record on `_dmarc.chalkbook.ca` (`p=reject`), but only if you have no DMARC record already. Source: [Send emails, get started](https://developers.cloudflare.com/email-service/get-started/send-emails/).
- **Cost:** 3,000 emails a month are included with Workers Paid, then $0.35 USD per 1,000. Source: [Pricing](https://developers.cloudflare.com/email-service/platform/pricing/).
- **Limits:** 25 MiB per email including attachments (Chalkbook attaches backups only up to 5 MB, larger ones get a link), 50 recipients per email. New accounts start with a small daily quota that grows over time; when it is hit the send fails with `E_DAILY_LIMIT_EXCEEDED`. Source: [Limits](https://developers.cloudflare.com/email-service/platform/limits/).
- **It is marked Beta** in Cloudflare's docs. Source: [Workers API](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/).

So it is **not a blocker** on Workers Paid. If sending ever fails, the error (with its code, like `E_RECIPIENT_PLAN_RESTRICTED` or `E_SENDER_DOMAIN_NOT_AVAILABLE`) shows under "Last email error" on the Admin page, and the sign-in page tells the person the email could not be sent. If Email Service ever stops fitting, the alternative is an email API (for example Postmark or Resend) whose key goes on the Admin page; that is not built.

## 1. Before you start

- A Cloudflare account on **Workers Paid** ($5 USD a month).
- `chalkbook.ca` added to the account as a zone on Cloudflare DNS.
- Node 22 or newer, then in the repo folder:

```sh
npm ci
npx wrangler login
npx wrangler whoami
```

## 2. Create the database, receipt storage and OAuth store

Cloudflare has no Canada region for D1 or R2. Use the eastern North America hint (`enam`). Do not say anywhere that data is hosted in Canada.

```sh
npx wrangler d1 create chalkbook --location enam
npx wrangler r2 bucket create chalkbook-receipts --location enam
npx wrangler kv namespace create OAUTH_KV
```

Each command prints an id. Paste them into `wrangler.jsonc`, replacing each `TO_BE_SET_AT_DEPLOY`:

- `d1_databases[0].database_id` (near the top): the id from `d1 create`.
- `env.cron-check.d1_databases[0].database_id` (near the bottom): the same id from `d1 create`.
- `kv_namespaces[0].id`: the id from `kv namespace create`.

The `cron-check` environment at the bottom of `wrangler.jsonc` is only for running the crons by hand (see "Run a cron now"). It is never deployed. Because it exists, Wrangler prints "Multiple environments are defined ... but no target environment was specified" on `deploy` and similar commands. That warning is expected: without `--env`, Wrangler uses the main settings.

The R2 bucket needs no id (it is found by its name, `chalkbook-receipts`).

## 3. Add the domain to the Worker

In `wrangler.jsonc`, add this line at the top level (next to `"triggers"`):

```jsonc
"routes": [{ "pattern": "chalkbook.ca", "custom_domain": true }],
```

Wrangler creates the DNS record and certificate on deploy. (Or attach it later in the dashboard: Workers & Pages > chalkbook > Settings > Domains & Routes > Add > Custom domain.)

## 4. Set up email sending

1. Dashboard: Compute > Email Service > Email Sending > **Onboard Domain**, pick the zone for `chalkbook.ca`, Done.
2. Wait until it shows as ready (the DNS records above are added for you).
3. Pick the "from" address, for example `noreply@chalkbook.ca`. Its domain (everything after the @) must be exactly the domain you onboarded. If you onboard `chalkbook.ca`, send from `noreply@chalkbook.ca`; if the app were at a subdomain like `app.chalkbook.ca` and you wanted to send from `noreply@app.chalkbook.ca`, onboard `app.chalkbook.ca` itself.

## 5. Create the tables and the first settings

```sh
npx wrangler d1 migrations apply chalkbook --remote
```

Sign-in by email needs the "from" address before anyone can sign in, and the Admin page needs a sign-in. So set the first settings straight in the database. `admin_email` is your own email (lower case): only someone who signs in with it becomes the admin, so a stranger who signs in first does not.

```sh
npx wrangler d1 execute chalkbook --remote --command "INSERT OR REPLACE INTO settings (key, value) VALUES ('email_from', 'noreply@chalkbook.ca'), ('app_url', 'https://chalkbook.ca'), ('admin_email', 'you@example.com');"
```

## 6. Check and deploy

```sh
npx tsc --noEmit
npx vitest run
npx vite build
npx wrangler deploy --dry-run --outdir /tmp/wcheck
npx wrangler deploy
```

`npx vite build` must run before `wrangler deploy`: the Worker serves the built app from `dist/web`.

## 7. Become the admin

Only the person who signs in with the `admin_email` from step 5 becomes the admin (an admin already set stays one). Without `admin_email`, the first person to sign in becomes the admin, so set it before the address is public. Then check: `npx wrangler d1 execute chalkbook --remote --command "SELECT email, is_admin FROM users;"`.

1. Open `https://chalkbook.ca`, enter your email, open the link, press Sign in.
2. Set up your company. (The app sends anyone without a company to Setup first.) Then open `https://chalkbook.ca/admin`.
3. On the Admin page, fill in and save:
   - **Send email from** (`email_from`): already set in step 5, check it.
   - **App address** (`app_url`): `https://chalkbook.ca`, already set, check it.
   - **Support email** (`support_email`): shown on sign-in, Settings, Privacy and Terms.
   - **Privacy contact email** (`privacy_contact_email`): shown on the Privacy page.
   - Optional **Google client ID and secret**: in Google Cloud Console make an OAuth client (Web application) with the redirect address `https://chalkbook.ca/api/auth/google/callback`.
   - Optional **Turnstile site key and secret**: from Cloudflare Turnstile, with `chalkbook.ca` as the hostname.
   - **Admin email** (`admin_email`): set in step 5, check it.
   - **Changes per company per hour** (`write_limit_per_hour`): blank means 300.
4. Fill in the names in `docs/breach-plan.md` ("Decides" and "Backup").

## 8. Live check (do all of it)

Use a real phone or browser on `https://chalkbook.ca`.

- [ ] Sign in by email link (check that the email arrives, and its spam score looks normal).
- [ ] Create a company.
- [ ] Create an invoice, mark it sent, record a payment; it shows Paid.
- [ ] Add an expense with a receipt photo, open the photo again.
- [ ] Reports: the GST/HST summary for this period shows the numbers and the notice.
- [ ] Reports: download the bookkeeper pack and open the zip.
- [ ] Overpayment race: open the same sent invoice in two tabs and record a payment for the full balance in both at once. One saves; the other says the payment is more than the balance (`over_balance`), not a server error. Also create two invoices quickly one after the other: they get different numbers. (This proves the live D1 error text matches what the code expects.)
- [ ] Monthly backup: have one company with under 5 MB of receipts and one with over 5 MB. Run the backup now with "Run a cron now" below (the backup line). The small company gets the zip attached; the large one gets a download link. Check both emails arrive, and that "Last email error" on Admin says None recorded. (A company already backed up this month is skipped, so a second run sends nothing. One run backs up at most 24 companies.)
- [ ] Daily receipt erase: run it with "Run a cron now" (the erase line) and check the terminal shows `receipts purged` with a number and no error.
- [ ] AI connection: in Claude, add a custom connector with the address `https://chalkbook.ca/mcp`, sign in, Approve. Then ask: "Add a $56.50 Home Depot receipt for materials dated today, then show my HST summary for this quarter". Expect the expense in Chalkbook with the "Added by AI" badge, and the summary saying 1 unconfirmed entry. Connections are tied to the address they were made on: if the domain changes, reconnect.
- [ ] Open `https://chalkbook.ca/privacy` and `/terms` signed out. On a phone, "Add to Home Screen" shows the Chalkbook icon and opens without the browser bar.

## Before public launch

Do these before anyone outside your own test companies signs up.

- [x] Fill in the Turnstile site key and secret on the Admin page (a Turnstile widget with `chalkbook.ca` as the hostname). Without them, anyone can make the sign-in form email up to 5 links an hour to any address, from `chalkbook.ca`. Done 2026-12-15: widget "Chalkbook sign-in", keys saved on Admin.
- [x] Once `https://chalkbook.ca` works (it loads, sign-in works and the AI connection works on it), turn off the second address the app is served on: add `"workers_dev": false` and `"preview_urls": false` to `wrangler.jsonc` and deploy. Until then the `*.workers.dev` address also serves the app, with its own sign-in cookie and its own AI connections; Google sign-in only works on the address whose redirect is registered. Do not do this before the domain works, or the app has no address at all. Done 2026-12-15.
- [ ] Fill in the "Decides" and "Backup" names in `docs/breach-plan.md`.
- [ ] Have a lawyer read and approve the Privacy and Terms pages (`src/web/pages/Privacy.tsx`, `src/web/pages/Terms.tsx`), then remove the "draft, to be reviewed by a lawyer" notes.
- [ ] Ask an accountant these questions and change the app if any answer is no:
  - A deposit carries no GST/HST until it is applied to an invoice. Is that right for these businesses?
  - Tax paid on a receipt of $100 or more with no seller GST/HST number is still counted as tax claimed back; the app only flags it (`needs_gst_number`). Should it be left out until the number is added?
  - Sales and tax are counted by invoice date (accrual), not when the money comes in. Is that right for every company using the app?
  - An AI app connected to a company can mark draft invoices as sent, including ones it created itself (it does not email anyone). Is that acceptable, or should only a person send invoices?

## Run a cron now

The crons only run at their set times. To run one now against the live data:

```sh
npx wrangler dev --env cron-check
```

This runs the Worker on your computer, but its database, receipt storage and email sending are the real ones (the `cron-check` environment in `wrangler.jsonc` marks them `"remote": true`). Anything it does is real: real emails go out. Wait until it says it is ready, then in a second terminal run one of these:

```sh
# Monthly backup email
curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=0+*+1-3+*+*"

# Daily erase of receipt photos removed more than 30 days ago
curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=0+8+*+*+*"
```

Each prints `ok`. Watch the first terminal for what happened, then stop it with Ctrl+C. The `cron=` value must be exactly one of the two schedules in `wrangler.jsonc` (spaces written as `+`); any other value only logs `unknown cron` and does nothing.

Why not the other ways: changing the schedule in `wrangler.jsonc` and deploying does not work, because the Worker only acts on the two exact schedule strings. `wrangler dev --remote` would need separate preview copies of the bucket and OAuth store. And `--test-scheduled` with `/__scheduled` does not reach the Worker here, because the app's page handling answers that address first.

## Undo a bad deploy

```sh
npx wrangler deployments list
npx wrangler rollback            # back to the previous version
npx wrangler rollback VERSION_ID # or a chosen one from the list
```

A rollback changes the code only. It does not undo database migrations or data. To get the database back to an earlier time, use D1 Time Travel (keeps 30 days on Workers Paid):

```sh
npx wrangler d1 time-travel info chalkbook
npx wrangler d1 time-travel restore chalkbook --timestamp=2026-12-14T12:00:00Z
```

## Logs

- Live: `npx wrangler tail chalkbook`
- Saved: dashboard, Workers & Pages > chalkbook > Observability (logs are on in `wrangler.jsonc`).
- Failed emails also show on the Admin page under "Last email error".

## Scheduled jobs (crons)

Set in `wrangler.jsonc`, `triggers.crons`, times in UTC:

- `0 * 1-3 * *`: monthly backup email to every company, every hour on the 1st, 2nd and 3rd. D1 allows 1,000 queries per run, and one company takes about 17, so each run backs up at most 24 companies that are not done yet this month (`BACKUPS_PER_RUN` in `src/worker/backup.ts`). The 72 runs cover about 1,700 companies a month; past that, raise the cap only after measuring, or move the backup to a queue. A company whose backup failed 3 times in a month is left until next month; check the logs for `monthly backup failed`.
- `0 8 * * *`: daily, erases receipt photos of expenses removed more than 30 days ago (at most about 500 a day; the rest wait for the next day), then clears expired sessions, old sign-in tokens, old rate-limit counters and upload links 30 days past expiry.

## Costs

- Workers Paid: $5 USD a month. It includes Email Service sending (3,000 emails a month, then $0.35 USD per 1,000).
- D1, R2 and KV: the included amounts on Workers Paid and R2's free tier are likely enough at the start (a few companies with receipt photos). Check Billing in the dashboard after the first month.
- Sign-in emails count: about one email per sign-in, plus one backup email per company each month.
