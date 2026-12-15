# Breach plan

What to do if Chalkbook's records may have been seen, taken, lost or changed by someone who should not have them. Draft, to be reviewed by a lawyer. Based on Canada's private-sector privacy law (PIPEDA) breach rules.

## Who decides

The operator of Chalkbook (the person who owns the Cloudflare account and the admin sign-in) decides whether something is a breach, whether it must be reported, and who is told. Name a backup person who can act when the operator cannot be reached, and write both names here before launch:

- Decides: ____________________
- Backup: ____________________

Write down who decided and when in `docs/breach-log.md`.

## 1. Stop it and keep evidence (same day)

- Close the hole: roll back the deploy (`npx wrangler rollback`), turn off the affected feature, rotate keys on the admin page (Google, Turnstile), and sign everyone out if sessions may be exposed (delete rows from `sessions`).
- Save what shows what happened before it ages out: Workers logs (Cloudflare dashboard, Workers, chalkbook, Observability), the `audit_log` rows involved, and the D1 Time Travel bookmark from before the event (`npx wrangler d1 time-travel info chalkbook`).
- Do not erase anything that shows what happened.

## 2. Work out what happened

- Which data: sign-in emails, business details, clients' names and contact details, invoices, payments, expenses, receipt photos, trips.
- Whose data: which companies, and how many people (clients and subcontractors count too).
- How: a bug, a stolen login, a lost key, a mistake by us, or a problem at Cloudflare.
- Is it still going on?

## 3. The "real risk of significant harm" test

A breach must be reported and people told when it creates a real risk of significant harm (RROSH) to someone.

Significant harm includes humiliation, damage to reputation or relationships, loss of a job or business opportunity, financial loss, identity theft, a hit to a credit record, and damage to or loss of property.

Weigh two things:

- **How sensitive the data is.** Bank or payment details, GST/HST numbers with names and addresses, amounts owed and paid, and receipt photos are sensitive. Chalkbook never stores social insurance numbers.
- **How likely it is to be misused.** Was it taken on purpose? By whom? Was it encrypted? Has it been recovered? Has it already been misused? How long was it exposed?

If in doubt, treat it as a real risk of significant harm.

## 4. If there is a real risk of significant harm

Do all of these as soon as possible:

1. **Report to the Privacy Commissioner of Canada** (Office of the Privacy Commissioner, OPC) with its breach report form: https://www.priv.gc.ca/en/report-a-concern/report-a-privacy-breach-at-your-organization/
2. **Tell each affected person** directly (email to their sign-in address, or the client's address in the records), in plain words: what happened, when, what data, what we have done, what they can do to protect themselves, and who to contact (the privacy contact on the admin page).
3. **Tell other organizations** that can reduce the harm, for example Cloudflare, a bank, or the police, when that helps.

If people cannot be reached directly, or telling them one by one would cause more harm, a public notice in the app may be used instead.

## 5. Record every breach

Every breach goes in `docs/breach-log.md`, even ones that do not need a report. Keep each entry for at least 24 months after the day we decided it was a breach. The Commissioner can ask to see the log.

## 6. After

- Fix the cause, add a test that would have caught it, and note the fix in the log.
- Check the same weakness is not elsewhere.
