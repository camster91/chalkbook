import { useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { GST_ONLY_NOTICE } from '../../shared/notices';
import { api, ApiError, errorMessage, upload } from '../api';
import { useCompany, useSession, type Company } from '../company';
import { Confirm } from '../components/Confirm';
import { Dialog } from '../components/Dialog';
import { EmptyState } from '../components/EmptyState';
import { Field } from '../components/Field';
import { DownloadLink } from '../components/DownloadLink';
import { Icon } from '../components/Icon';
import { Notice } from '../components/Notice';
import { Segment } from '../components/Segment';
import { useToast } from '../components/Toast';
import { FULL_MONTHS } from '../dates';
import { Problem, useLoad, useTitle } from '../hooks';
import { isGstOnly, PROVINCE_NAMES, SIGNUP_PROVINCES } from '../provinces';
import { usePublicInfo } from '../publicInfo';
import { setTheme, storedTheme, type ThemeChoice } from '../theme';
import { UnsavedGuard } from '../unsaved';

/** The typed company name matches when the letters and digits match, whatever the case or punctuation. */
export const sameName = (a: string, b: string) => {
  const k = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return k(a) !== '' && k(a) === k(b);
};

// Company, appearance, AI connections and your data. Admin has its own page (admins only).
export function Settings() {
  useTitle('Settings', APP_NAME);
  const company = useCompany();
  const { isAdmin } = useSession();
  return (
    <>
      <div className="intro">
        <div>
          <h1>Settings</h1>
          <p className="muted">Your business details, how {APP_NAME} looks, and your data.</p>
        </div>
        {isAdmin && (
          <div className="actions">
            <Link to="/admin" className="sp-button sp-secondary">
              <Icon name="shield" />
              Admin settings
            </Link>
          </div>
        )}
      </div>
      <div className="settings">
        {company ? <CompanyForm key={company.id} company={company} /> : <div className="sp-skeleton" />}
        <div className="sp-stack" style={{ '--gap': '20px' } as CSSProperties}>
          {company && <Logo company={company} />}
          <Appearance />
          <Connect />
          {company && <YourData company={company} />}
          <HelpAndLegal />
        </div>
      </div>
    </>
  );
}

type Key =
  | 'name' | 'province' | 'gstNumber' | 'gstRegisteredFrom' | 'booksStart' | 'addressLine1' | 'addressLine2' | 'city'
  | 'postalCode' | 'phone' | 'email' | 'paymentNote';
const MESSAGES: Record<Key, string> = {
  name: 'Enter your business name.',
  province: 'Choose your province or territory.',
  gstNumber: 'Enter your full GST/HST number, like 123456789RT0001. It goes on your invoices.',
  gstRegisteredFrom: 'Enter the date your GST/HST registration started.',
  booksStart: 'Enter a valid date.',
  addressLine1: 'Keep this under 200 characters.',
  addressLine2: 'Keep this under 200 characters.',
  city: 'Keep this under 200 characters.',
  postalCode: 'Keep the postal code under 12 characters.',
  phone: 'Keep the phone number under 40 characters.',
  email: 'Enter a complete email address, or leave it blank.',
  paymentNote: 'Keep the payment note under 1,000 characters.',
};
const GST_NUMBER = /^\d{9}RT\d{4}$/;

function CompanyForm({ company }: { company: Company }) {
  const { setCompany } = useSession();
  const toast = useToast();
  const form = useRef<HTMLFormElement>(null);
  const [v, setV] = useState({
    name: company.name,
    province: company.province,
    addressLine1: company.addressLine1 ?? '',
    addressLine2: company.addressLine2 ?? '',
    city: company.city ?? '',
    postalCode: company.postalCode ?? '',
    phone: company.phone ?? '',
    email: company.email ?? '',
    paymentNote: company.paymentNote ?? '',
    gstNumber: company.gstNumber ?? '',
    gstRegisteredFrom: company.gstRegisteredFrom ?? '',
    booksStart: company.booksStart ?? '',
  });
  const [registered, setRegistered] = useState(company.gstRegistered);
  const [hstFiling, setHstFiling] = useState(company.hstFiling);
  const [quick, setQuick] = useState(company.usesQuickMethod);
  const [allTaxable, setAllTaxable] = useState(company.allSalesTaxable);
  // Unset until the owner picks it (Setup no longer asks); never a silent December.
  const [yearEndMonth, setYearEndMonth] = useState<number | null>(company.yearEndMonth);
  const [errors, setErrors] = useState<Partial<Record<Key, string>>>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV((o) => ({ ...o, [k]: e.target.value }));
  const snapshot = JSON.stringify([v, registered, hstFiling, quick, allTaxable, yearEndMonth]);
  const [initial, setInitial] = useState(snapshot);
  const dirty = snapshot !== initial;
  // A change to the registration that leaves invoices already sent with tax outside it. That tax
  // still counts in the GST/HST summary (the client paid it), so the owner is warned, not stopped.
  const first = company.firstTaxedInvoiceDate ?? null;
  const regChanged = registered !== company.gstRegistered || v.gstRegisteredFrom !== (company.gstRegisteredFrom ?? '');
  const leavesTaxOut = first !== null && regChanged && (!registered || (v.gstRegisteredFrom !== '' && v.gstRegisteredFrom > first));
  const focusFirstError = () => requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    // Same tidying as the server (company-fields.ts): spaces and hyphens go, letters go upper case.
    const number = v.gstNumber.replace(/[\s-]+/g, '').toUpperCase();
    // The GST/HST fields are checked and sent only when the owner changed them, so saving an
    // address never forces a number; an older registered company without one sees the notice.
    const gstChanged =
      registered !== company.gstRegistered ||
      number !== (company.gstNumber ?? '') ||
      v.gstRegisteredFrom !== (company.gstRegisteredFrom ?? '');
    const found: Partial<Record<Key, string>> = {};
    if (!v.name.trim()) found.name = MESSAGES.name;
    if (gstChanged && registered && !GST_NUMBER.test(number)) found.gstNumber = MESSAGES.gstNumber;
    if (gstChanged && registered && !v.gstRegisteredFrom) found.gstRegisteredFrom = MESSAGES.gstRegisteredFrom;
    setErrors(found);
    setProblem('');
    if (Object.keys(found).length) return focusFirstError();
    setBusy(true);
    const text = (s: string) => (s.trim() === '' ? null : s.trim());
    try {
      const saved = await api<Company>('/api/company', {
        method: 'PATCH',
        body: {
          name: v.name.trim(),
          province: v.province,
          addressLine1: text(v.addressLine1),
          addressLine2: text(v.addressLine2),
          city: text(v.city),
          postalCode: text(v.postalCode),
          phone: text(v.phone),
          email: text(v.email),
          paymentNote: text(v.paymentNote),
          ...(gstChanged
            ? { gstRegistered: registered, ...(registered ? { gstNumber: number, gstRegisteredFrom: v.gstRegisteredFrom } : {}) }
            : {}),
          hstFiling,
          usesQuickMethod: quick,
          allSalesTaxable: allTaxable,
          ...(yearEndMonth ? { yearEndMonth } : {}),
          ...(v.booksStart ? { booksStart: v.booksStart } : {}),
        },
      });
      setInitial(snapshot);
      setCompany(saved);
      toast('Business details saved.');
    } catch (err) {
      if (err instanceof ApiError && err.error === 'quebec_unsupported') {
        setErrors({ province: `${APP_NAME} cannot be used for a business in Quebec yet.` });
        focusFirstError();
      } else if (err instanceof ApiError && err.field && err.field in MESSAGES) {
        setErrors({ [err.field]: MESSAGES[err.field as Key] });
        focusFirstError();
      } else setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-labelledby="co-title">
      <h2 id="co-title" className="card-title">
        Your business
      </h2>
      {company.detailsConfirmed === false && (
        <div className="sp-panel" style={{ margin: '8px 0' }} role="group" aria-labelledby="finish-title">
          <h3 id="finish-title" className="sub-title" style={{ marginTop: 0 }}>
            Finish your company details
          </h3>
          <p className="muted small">
            Add your address (it goes on your invoices), check how often you file GST/HST and when your business year ends, then press
            Save. We will only ask once.
          </p>
        </div>
      )}
      <form ref={form} className="form-stack" noValidate onSubmit={submit}>
        <UnsavedGuard when={dirty && !busy} />
        <Field label="Business name" error={errors.name}>
          <input className="sp-input" value={v.name} maxLength={200} autoComplete="organization" onChange={set('name')} />
        </Field>
        <Field label="Province or territory" error={errors.province}>
          <select className="sp-input" value={v.province} onChange={set('province')}>
            {SIGNUP_PROVINCES.map((p) => (
              <option key={p} value={p}>
                {PROVINCE_NAMES[p]}
              </option>
            ))}
          </select>
        </Field>
        {isGstOnly(v.province) && <Notice tone="warning">{GST_ONLY_NOTICE}</Notice>}
        <fieldset className="group">
          <legend>On your invoices</legend>
          <p className="muted small">Changes here show on every quote and invoice, including ones already sent.</p>
          <Field label="Address line 1" error={errors.addressLine1}>
            <input className="sp-input" value={v.addressLine1} maxLength={200} autoComplete="address-line1" onChange={set('addressLine1')} />
          </Field>
          <Field label="Address line 2 (optional)" error={errors.addressLine2}>
            <input className="sp-input" value={v.addressLine2} maxLength={200} autoComplete="address-line2" onChange={set('addressLine2')} />
          </Field>
          <div className="sp-grid" style={{ '--min': '160px' } as CSSProperties}>
            <Field label="City" error={errors.city}>
              <input className="sp-input" value={v.city} maxLength={200} autoComplete="address-level2" onChange={set('city')} />
            </Field>
            <Field label="Postal code" error={errors.postalCode}>
              <input className="sp-input" value={v.postalCode} maxLength={12} autoComplete="postal-code" onChange={set('postalCode')} />
            </Field>
          </div>
          <div className="sp-grid" style={{ '--min': '200px' } as CSSProperties}>
            <Field label="Phone" error={errors.phone}>
              <input className="sp-input" type="tel" value={v.phone} maxLength={40} onChange={set('phone')} />
            </Field>
            <Field label="Email" error={errors.email}>
              <input className="sp-input" type="email" value={v.email} maxLength={200} onChange={set('email')} />
            </Field>
          </div>
          <Field label="How to pay you" hint="Shown on every invoice, like your e-transfer email." error={errors.paymentNote}>
            <textarea className="sp-input" rows={2} value={v.paymentNote} maxLength={1000} onChange={set('paymentNote')} />
          </Field>
        </fieldset>
        <fieldset className="group" id="gst">
          <legend>GST/HST</legend>
          {company.gstRegistered && !company.gstNumber && (
            <Notice tone="warning">
              Add your GST/HST number below. Invoices cannot be sent until you do: your clients need it to claim back the tax.
            </Notice>
          )}
          <label className="sp-choice">
            <input type="checkbox" role="switch" checked={registered} onChange={(e) => setRegistered(e.target.checked)} />
            Registered for GST/HST
          </label>
          {registered && (
            <>
              <Field label="GST/HST number" hint="Like 123456789RT0001. It goes on your invoices." error={errors.gstNumber}>
                <input className="sp-input" value={v.gstNumber} maxLength={20} onChange={set('gstNumber')} />
              </Field>
              <Field label="Registered from" hint="The first day of your GST/HST registration." error={errors.gstRegisteredFrom}>
                <input className="sp-input" type="date" value={v.gstRegisteredFrom} onChange={set('gstRegisteredFrom')} />
              </Field>
              <Field label="How often you file GST/HST">
                <select className="sp-input" value={hstFiling} onChange={(e) => setHstFiling(e.target.value as Company['hstFiling'])}>
                  <option value="annual">Once a year</option>
                  <option value="quarterly">Every three months</option>
                  <option value="monthly">Every month</option>
                </select>
              </Field>
              <label className="sp-choice">
                <input type="checkbox" checked={quick} onChange={(e) => setQuick(e.target.checked)} />I use the Quick Method
              </label>
            </>
          )}
          {leavesTaxOut && (
            <Notice tone="warning">
              You have sent invoices with GST/HST from {first}. That tax still counts in your GST/HST summary, because your clients
              paid it. Check the date before you save.
            </Notice>
          )}
          <label className="sp-choice">
            <input type="checkbox" checked={allTaxable} onChange={(e) => setAllTaxable(e.target.checked)} />
            Everything I sell is taxable
          </label>
        </fieldset>
        <div className="sp-grid" style={{ '--min': '200px' } as CSSProperties}>
          <Field label="Your business year ends in">
            <select className="sp-input" value={yearEndMonth ?? ''} onChange={(e) => setYearEndMonth(e.target.value ? Number(e.target.value) : null)}>
              {yearEndMonth === null && <option value="">Choose your year-end month</option>}
              {FULL_MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </select>
          </Field>
          <Field label={`Books start in ${APP_NAME}`} hint="Reports before this date may be incomplete." error={errors.booksStart}>
            <input className="sp-input" type="date" value={v.booksStart} onChange={set('booksStart')} />
          </Field>
        </div>
        {problem && (
          <Notice tone="negative" alert>
            {problem}
          </Notice>
        )}
        <div className="sp-row">
          <button type="submit" className="sp-button" aria-busy={busy} disabled={busy}>
            Save business details
          </button>
        </div>
      </form>
    </section>
  );
}

const MAX_LOGO_BYTES = 1_048_576;

function Logo({ company }: { company: Company }) {
  const { setCompany } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [removing, setRemoving] = useState(false);
  const [version, setVersion] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const reload = async () => {
    setCompany(await api<Company>('/api/company'));
    setVersion((n) => n + 1);
  };

  async function sendLogo(file: File) {
    setProblem('');
    if (file.size > MAX_LOGO_BYTES) return setProblem('The logo must be 1 MB or smaller.');
    setBusy(true);
    try {
      try {
        await upload('/api/company/logo', file, file.type || 'application/octet-stream');
      } catch (e) {
        if (e instanceof ApiError && e.status === 415) throw new Error('Use a PNG, JPEG or WebP picture.');
        if (e instanceof ApiError && e.status === 413) throw new Error('The logo must be 1 MB or smaller.');
        if (e instanceof ApiError && (e.status === 0 || e.status === 429 || e.status === 401)) throw new Error(errorMessage(e));
        throw new Error('The logo could not be saved. Try again.');
      }
      toast('Logo saved.');
      // Saved; only showing it failed.
      await reload().catch(() => setProblem('Your logo is saved. Reload the page to see it.'));
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : 'The logo could not be saved. Try again.');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  return (
    <section className="card" aria-labelledby="logo-title">
      <h2 id="logo-title" className="card-title">
        Logo
      </h2>
      <p className="muted" style={{ margin: '4px 0 12px' }}>
        Shown on your quotes, invoices and PDFs. PNG, JPEG or WebP, up to 1 MB.
      </p>
      <div className="logo-row">
        {company.hasLogo && <img src={`/api/company/logo?v=${version}`} alt="Your logo" />}
        <Field label={company.hasLogo ? 'Change logo' : 'Add a logo'}>
          <input ref={input} className="sp-input" type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={(e) => e.target.files?.[0] && sendLogo(e.target.files[0])} />
        </Field>
        {company.hasLogo && (
          <button type="button" className="sp-button sp-ghost danger-text" onClick={() => setRemoving(true)}>
            Remove logo
          </button>
        )}
      </div>
      {problem && (
        <Notice tone="negative" alert>
          {problem}
        </Notice>
      )}
      <Confirm
        open={removing}
        title="Remove your logo?"
        action="Remove logo"
        danger
        onClose={() => setRemoving(false)}
        onConfirm={async () => {
          await api('/api/company/logo', { method: 'DELETE' });
          await reload();
          toast('Logo removed.');
        }}
      >
        Your quotes, invoices and PDFs will show your business name without a logo. You can add one again any time.
      </Confirm>
    </section>
  );
}

function Appearance() {
  const [theme, set] = useState<ThemeChoice>(storedTheme());
  return (
    <section className="card" aria-labelledby="look-title">
      <h2 id="look-title" className="card-title">
        Appearance
      </h2>
      <p className="muted" style={{ margin: '4px 0 12px' }}>
        “Match device” follows your phone or computer’s light or dark setting.
      </p>
      <Segment
        label="Theme"
        options={[
          ['light', 'Light'],
          ['dark', 'Dark'],
          ['system', 'Match device'],
        ]}
        value={theme}
        onChange={(t) => {
          setTheme(t);
          set(t);
        }}
      />
    </section>
  );
}

interface Connection {
  id: string;
  clientName: string;
  createdAt: string;
}

function Connect() {
  const toast = useToast();
  const address = `${location.origin}/mcp`;
  const list = useLoad<Connection[]>('/api/connections');
  const [removing, setRemoving] = useState<Connection | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      toast('Address copied.');
    } catch {
      toast('Could not copy. Select the address and copy it yourself.');
    }
  }

  return (
    <section className="card" id="ai" aria-labelledby="connect-title">
      <h2 id="connect-title" className="card-title">
        Connect Claude or ChatGPT
      </h2>
      <p className="muted" style={{ margin: '4px 0 12px' }}>
        Then you can add invoices, receipts and trips by asking in the AI app.
      </p>
      <div className="mcp-address">
        <code>{address}</code>
        <button type="button" className="sp-button sp-secondary sp-sm" onClick={copy}>
          <Icon name="copy" />
          Copy address
        </button>
      </div>
      {/* Steps from the official pages (menu names can move):
          Claude: https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp
            (all plans, Free limited to one custom connector; claude.ai/customize/connectors, + Add, Add custom connector)
          ChatGPT: https://developers.openai.com/api/docs/guides/developer-mode (developer mode with full MCP
            support on Pro, Plus, Business, Enterprise and Education accounts on the web: Settings, Security and
            login, Developer mode; then Plugins, +, add the server with OAuth; in a chat pick Developer mode from +)
            and https://help.openai.com/en/articles/12584461 (Business: an admin turns it on in Workspace settings). */}
      <h3 className="sub-title">In Claude</h3>
      <ol className="steps">
        <li>
          Open <b>claude.ai/customize/connectors</b>, press <b>+ Add</b>, then <b>Add custom connector</b>.
        </li>
        <li>Paste the address above, press Continue, then Add.</li>
        <li>Sign in to {APP_NAME} when asked, and press Approve.</li>
      </ol>
      <p className="muted small">Works on every Claude plan. The Free plan allows one custom connector.</p>
      <h3 className="sub-title">In ChatGPT (on the web)</h3>
      <ol className="steps">
        <li>
          Open <b>Settings</b> → <b>Security and login</b> and turn on <b>Developer mode</b>.
        </li>
        <li>
          Open <b>Plugins</b>, press <b>+</b>, name it {APP_NAME}, paste the address above and choose OAuth.
        </li>
        <li>Sign in to {APP_NAME} when asked, and press Approve.</li>
        <li>
          In a chat, choose <b>Developer mode</b> from the <b>+</b> menu and pick {APP_NAME}.
        </li>
      </ol>
      <p className="muted small">
        For Plus, Pro, Business, Enterprise and Education accounts. On Business, an admin first turns it on in Workspace settings.
        Menu names can move as ChatGPT changes.
      </p>
      <p className="muted small">Then try: “Add a $56.50 Home Depot receipt for materials.”</p>
      <Notice tone="info">Connecting an AI app sends your business records to that AI company under your own account with them.</Notice>
      <h3 className="sub-title">Connected apps</h3>
      {list.error ? (
        <Problem text={list.error} retry={list.retry} />
      ) : !list.data ? (
        <div className="sp-skeleton" />
      ) : list.data.length === 0 ? (
        <EmptyState>No AI apps connected.</EmptyState>
      ) : (
        <ul className="check-list">
          {list.data.map((c) => (
            <li key={c.id}>
              <div>
                <b>{c.clientName}</b>
                <small>Connected {new Date(c.createdAt).toLocaleDateString('en-CA', { dateStyle: 'medium' })}</small>
              </div>
              <button type="button" className="sp-button sp-ghost sp-sm danger-text" aria-label={`Disconnect ${c.clientName}`} onClick={() => setRemoving(c)}>
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      )}
      <Confirm
        open={removing !== null}
        title={`Disconnect ${removing?.clientName ?? ''}?`}
        action="Disconnect"
        danger
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          await api(`/api/connections/${removing!.id}`, { method: 'DELETE' });
          toast('Disconnected.');
          list.retry();
        }}
      >
        {removing?.clientName} will no longer be able to read or add to your records. Entries it already added stay. You can connect it again
        later.
      </Confirm>
    </section>
  );
}

function HelpAndLegal() {
  const { supportEmail } = usePublicInfo();
  return (
    <section className="card" aria-labelledby="help-title">
      <h2 id="help-title" className="card-title">
        Help and legal
      </h2>
      {supportEmail && (
        <p className="muted" style={{ margin: '4px 0 12px' }}>
          Need help? Email{' '}
          <a href={`mailto:${supportEmail}`} style={{ color: 'inherit', fontWeight: 'bold' }}>
            {supportEmail}
          </a>
          .
        </p>
      )}
      <div className="sp-row">
        <Link to="/privacy" className="sp-button sp-secondary">
          Privacy
        </Link>
        <Link to="/terms" className="sp-button sp-secondary">
          Terms
        </Link>
      </div>
    </section>
  );
}

function YourData({ company }: { company: Company }) {
  const [deleting, setDeleting] = useState(false);
  const [downloadProblem, setDownloadProblem] = useState('');
  return (
    <section className="card" aria-labelledby="data-title">
      <h2 id="data-title" className="card-title">
        Your data
      </h2>
      <p className="muted" style={{ margin: '4px 0 12px' }}>
        One zip with every record as CSV, every receipt photo and your logo.
      </p>
      <div className="sp-row">
        <DownloadLink href="/api/export/all" onError={setDownloadProblem}>
          <Icon name="download" />
          Download all data
        </DownloadLink>
        <button type="button" className="sp-button sp-ghost danger-text sp-push" onClick={() => setDeleting(true)}>
          Delete account…
        </button>
      </div>
      {downloadProblem && (
        <Notice tone="negative" alert>
          {downloadProblem}
        </Notice>
      )}
      <DeleteAccount open={deleting} name={company.name} onClose={() => setDeleting(false)} />
    </section>
  );
}

function DeleteAccount({ open, name, onClose }: { open: boolean; name: string; onClose: () => void }) {
  const navigate = useNavigate();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const matches = sameName(typed, name);
  const close = () => {
    setTyped('');
    setProblem('');
    onClose();
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !matches) return;
    setBusy(true);
    setProblem('');
    try {
      await api('/api/account', { method: 'DELETE', body: { confirmName: typed } });
      navigate('/signin?deleted=1', { replace: true });
    } catch (err) {
      setProblem(
        err instanceof ApiError && err.field === 'confirmName'
          ? 'The name does not match. Type it as shown.'
          : err instanceof ApiError && err.error === 'last_admin'
            ? `You are the only admin of this app, and other people use it. Your account cannot be deleted while they do, because nobody would be left to run Admin.`
            : errorMessage(err),
      );
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} title="Delete your account?" onClose={close}>
      <form className="sp-stack" style={{ '--gap': '16px' } as CSSProperties} noValidate onSubmit={submit}>
        <p style={{ lineHeight: 1.6 }}>
          This erases {name} and everything in it: clients, jobs, quotes, invoices, payments, expenses, trips, receipt photos, your logo and
          your sign-in. Connected AI apps lose access. It cannot be undone. Download all your data first if you want a copy.
        </p>
        <Field label={`Type ${name} to confirm`}>
          <input className="sp-input" value={typed} autoComplete="off" data-autofocus onChange={(e) => setTyped(e.target.value)} />
        </Field>
        {problem && (
          <Notice tone="negative" alert>
            {problem}
          </Notice>
        )}
        <div className="sp-row">
          <button type="button" className="sp-button sp-secondary" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="sp-button sp-danger sp-push" aria-busy={busy} disabled={busy || !matches}>
            Delete everything
          </button>
        </div>
      </form>
    </Dialog>
  );
}
