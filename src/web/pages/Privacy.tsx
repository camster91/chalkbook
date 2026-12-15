import { APP_NAME } from '../../shared/brand';
import { usePublicInfo } from '../publicInfo';
import { LegalPage } from './Legal';

// Plain-language privacy page. A draft until a lawyer has read it.
export function Privacy() {
  const { supportEmail, privacyContactEmail } = usePublicInfo();
  return (
    <LegalPage title="Privacy" updated="December 14, 2026">
      <h2>What {APP_NAME} keeps</h2>
      <ul>
        <li>Your sign-in email address, and your session while you are signed in.</li>
        <li>
          Your business details: name, address, phone, email, province, GST/HST number, logo and payment note.
        </li>
        <li>
          Your records: clients and their contact details, jobs, quotes, invoices, payments, deposits, expenses, receipt photos and
          trips.
        </li>
        <li>A history of changes to your records (what changed and when), and the AI apps you have connected.</li>
        <li>
          For a short time, counts of sign-in requests by email and network address, to stop abuse. Cloudflare also keeps
          technical logs of requests for a short time, to run and protect the service.
        </li>
      </ul>
      <p>
        {APP_NAME} never stores social insurance numbers. For clients and subcontractors it keeps a business number only. Do not
        type a social insurance number into any field.
      </p>

      <h2>Each company is separate</h2>
      <p>
        Every record belongs to one company. One company can never see another company’s records. There is one sign-in per
        company.
      </p>

      <h2>Where your records are kept</h2>
      <p>
        {APP_NAME} runs on Cloudflare. Your records are kept in Cloudflare’s database and your receipt photos in Cloudflare R2
        storage. They may be stored and processed in the United States, and Cloudflare may handle them in other countries where
        it runs its network. Emails, like sign-in links and the monthly backup, are sent through Cloudflare.
      </p>

      <h2>Signing in</h2>
      <p>
        If the person who runs this {APP_NAME} site turns on Google sign-in and you use it, Google receives the sign-in and
        tells {APP_NAME} your email address. If they turn on the Cloudflare Turnstile check, the sign-in form runs it to stop
        bots, and Cloudflare receives details about your browser for that check.
      </p>

      <h2>Who runs this site</h2>
      <p>
        The person who runs this {APP_NAME} site can see company names and how many records each one has (Admin usage), to
        run the service. They do not see your records there.
      </p>

      <h2>AI apps you connect</h2>
      <p>
        If you connect an AI app, like Claude or ChatGPT, that app can read and add records for your company. What it receives is
        handled under your own account with that AI company and its privacy terms, not this page. You can disconnect an AI app at
        any time in Settings.
      </p>

      <h2>Keep your records in Canada</h2>
      <p>
        CRA expects business records to be kept in Canada. Each month {APP_NAME} emails you a copy of all your records, or a
        sign-in link to download it when your records are larger. Save it on a computer or drive you keep in Canada.
      </p>

      <h2>Get a copy, or delete everything</h2>
      <p>
        Download all your data at any time from Settings, under Your data: one zip with every record as CSV and every receipt
        photo. To delete everything, use Delete account in the same place. It erases your company, all its records, receipt
        photos and your sign-in, and disconnects AI apps. Copies may stay in Cloudflare’s automatic database backups for up to 30
        days before they are gone.
      </p>
      <p>Receipt photos of expenses you remove are erased 30 days after you remove them.</p>

      <h2>Questions</h2>
      {privacyContactEmail || supportEmail ? (
        <p>
          For questions about your data, or to ask what we hold about you, email{' '}
          <a href={`mailto:${privacyContactEmail ?? supportEmail}`}>{privacyContactEmail ?? supportEmail}</a>.
        </p>
      ) : (
        <p>For questions about your data, or to ask what we hold about you: Use the Help link in the app.</p>
      )}
      {supportEmail && (
        <p>
          For help using {APP_NAME}, email <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.
        </p>
      )}
    </LegalPage>
  );
}
