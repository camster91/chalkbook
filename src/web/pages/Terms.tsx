import { APP_NAME } from '../../shared/brand';
import { CHECK_NOTICE } from '../../shared/notices';
import { usePublicInfo } from '../publicInfo';
import { LegalPage } from './Legal';

// Plain-language terms of use. A draft until a lawyer has read it.
export function Terms() {
  const { supportEmail } = usePublicInfo();
  return (
    <LegalPage title="Terms of use" updated="December 14, 2026">
      <h2>What {APP_NAME} is</h2>
      <p>
        {APP_NAME} is a free bookkeeping tool for Canadian businesses. It helps you track clients, jobs, quotes, invoices,
        payments, expenses, receipts and trips, and works out the GST/HST on them.
      </p>
      <p>
        <b>{CHECK_NOTICE}</b> It does not give tax, legal or financial advice. You are responsible for your records, your
        returns and what you file with CRA.
      </p>

      <h2>Your account</h2>
      <ul>
        <li>One sign-in per company. Keep access to your email safe, since sign-in links are sent there.</li>
        <li>Your records are yours. You can download all of them or delete your account at any time in Settings.</li>
        <li>
          {APP_NAME} works out GST only in BC, Manitoba, Saskatchewan and Quebec. It does not handle PST or QST. Companies based in
          Quebec cannot sign up yet.
        </li>
      </ul>

      <h2>AI apps</h2>
      <p>
        If you connect an AI app, entries it adds show “Added by AI” until you OK them. They still count in every total. Check
        them. The AI app is run by another company under your own account with it.
      </p>

      <h2>Fair use</h2>
      <ul>
        <li>Use {APP_NAME} for your own business records, and only for lawful purposes.</li>
        <li>Each company has a limit on changes per hour, and can store up to 1 GB of receipt photos.</li>
        <li>Do not try to reach another company’s records, or overload or break the service.</li>
      </ul>

      <h2>No guarantee</h2>
      <p>
        {APP_NAME} is free and provided as it is. We work to keep it running and your records safe, but we cannot promise it
        will always be available or free of mistakes. Keep the monthly backup email, and keep your own copy of your records in
        Canada. To the extent the law allows, we are not responsible for losses from using {APP_NAME}, including tax owed,
        interest or penalties.
      </p>

      <h2>Changes</h2>
      <p>
        We may change {APP_NAME} or these terms. If a change matters, we will say so in the app or by email before it applies.
        We may close accounts that break these terms.
      </p>

      {supportEmail && (
        <>
          <h2>Contact</h2>
          <p>
            Questions about these terms: <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.
          </p>
        </>
      )}
    </LegalPage>
  );
}
