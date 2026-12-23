import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { APP_NAME } from '../../shared/brand';
import { api, ApiError, errorMessage } from '../api';
import { useSession } from '../company';
import { Confirm } from '../components/Confirm';
import { Field } from '../components/Field';
import { Icon } from '../components/Icon';
import { Notice } from '../components/Notice';
import { useToast } from '../components/Toast';
import { Problem, useLoad, useTitle } from '../hooks';
import { NotFound } from './NotFound';

type Plain =
  | 'google_client_id' | 'turnstile_site_key' | 'app_url' | 'write_limit_per_hour' | 'email_from' | 'support_email' | 'privacy_contact_email'
  | 'admin_email';
type Secret = 'google_client_secret' | 'turnstile_secret';
type Settings = Record<Plain, string | null> &
  Record<`${Secret}_set`, boolean> & { last_email_error?: { at: string; message: string } | null };

interface Usage {
  companyCount: number;
  companies: { id: string; name: string; createdAt: string; counts: Record<string, number>; receiptBytes: number }[];
}

const origin = typeof location === 'undefined' ? '' : location.origin;

// Every setting with the plain help text shown under it. Secrets are write-only.
const FIELDS: { key: Plain | Secret; label: string; help: string; secret?: boolean; type?: string; group: string }[] = [
  { group: 'Sign in with Google', key: 'google_client_id', label: 'Google client ID', help: `From Google Cloud Console: an OAuth client of type “Web application” with the redirect address ${origin}/api/auth/google/callback. With the ID and the secret set, the sign-in page offers Sign in with Google.` },
  { group: 'Sign in with Google', key: 'google_client_secret', label: 'Google client secret', secret: true, help: 'From the same OAuth client. It is never shown again after saving.' },
  { group: 'Bot check on sign-in', key: 'turnstile_site_key', label: 'Turnstile site key', help: 'From Cloudflare Turnstile. With the site key and the secret set, the sign-in form asks for a Turnstile check; without them it skips it.' },
  { group: 'Bot check on sign-in', key: 'turnstile_secret', label: 'Turnstile secret key', secret: true, help: 'From the same Turnstile widget. It is never shown again after saving.' },
  { group: 'Email', key: 'email_from', label: 'Send email from', type: 'email', help: 'The address sign-in links and monthly backups are sent from. Sign-in by email does not work without it.' },
  { group: 'Email', key: 'support_email', label: 'Support email', type: 'email', help: 'The address people should write to for help.' },
  { group: 'Email', key: 'privacy_contact_email', label: 'Privacy contact email', type: 'email', help: `The address for questions about the data kept in ${APP_NAME}.` },
  { group: 'App', key: 'app_url', label: 'App address', help: 'The app’s own address starting with https://, like https://app.example.com. Used for links in emails sent outside a visit, like the monthly backup.' },
  { group: 'App', key: 'admin_email', label: 'Admin email', type: 'email', help: 'Only someone who signs in with this email becomes an admin. Admins you already have stay admins. Blank means the first person to sign in became the admin.' },
  { group: 'App', key: 'write_limit_per_hour', label: 'Changes per company per hour', help: 'The most changes one company can make in an hour, from the app and AI apps together. Blank means 300.' },
];
const GROUPS = [...new Set(FIELDS.map((f) => f.group))];

// Admin only: app-wide settings and how much each company uses. Hidden from everyone else.
export function Admin() {
  const { isAdmin } = useSession();
  if (!isAdmin) return <NotFound />;
  return <AdminPage />;
}

function AdminPage() {
  useTitle('Admin', APP_NAME);
  const settings = useLoad<Settings>('/api/admin/settings');
  return (
    <>
      <div className="intro">
        <div>
          <h1>Admin</h1>
          <p className="muted">Settings for the whole app, for every company on it. Only admins see this page.</p>
        </div>
      </div>
      <div className="sp-stack" style={{ '--gap': '20px' } as CSSProperties}>
        {settings.error ? (
          <Problem text={settings.error} retry={settings.retry} />
        ) : !settings.data ? (
          <div className="sp-skeleton" />
        ) : (
          <SettingsForm current={settings.data} onSaved={settings.retry} />
        )}
        <ReviewerLinkCard />
        <UsageCard />
      </div>
    </>
  );
}

function SettingsForm({ current, onSaved }: { current: Settings; onSaved: () => void }) {
  const toast = useToast();
  const initial = () => Object.fromEntries(FIELDS.map((f) => [f.key, f.secret ? '' : (current[f.key as Plain] ?? '')])) as Record<string, string>;
  const [v, setV] = useState<Record<string, string>>(initial);
  useEffect(() => setV(initial()), [current]);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<{ key: string; text: string } | null>(null);

  // Plain values are always sent (blank clears one); a secret only when something was typed.
  const body = () => Object.fromEntries(FIELDS.filter((f) => !f.secret || v[f.key].trim() !== '').map((f) => [f.key, v[f.key]]));

  function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setAsking(true);
  }

  return (
    <section className="card narrow" aria-labelledby="admin-settings">
      <h2 id="admin-settings" className="card-title">
        Settings
      </h2>
      <form className="form-stack" noValidate onSubmit={submit}>
        {GROUPS.map((g) => (
          <fieldset key={g} className="group">
            <legend>{g}</legend>
            {FIELDS.filter((f) => f.group === g).map((f) => {
              const set = f.secret ? current[`${f.key as Secret}_set`] : null;
              return (
                <Field
                  key={f.key}
                  label={
                    f.secret ? (
                      <>
                        {f.label} <span className="muted">({set ? 'set' : 'not set'})</span>
                      </>
                    ) : (
                      f.label
                    )
                  }
                  hint={f.help}
                  error={error?.key === f.key ? error.text : undefined}
                >
                  <input
                    className="sp-input"
                    type={f.secret ? 'password' : f.type ?? 'text'}
                    inputMode={f.key === 'write_limit_per_hour' ? 'numeric' : undefined}
                    autoComplete="off"
                    placeholder={f.secret && set ? 'Leave blank to keep it' : undefined}
                    maxLength={500}
                    value={v[f.key]}
                    onChange={(e) => setV((o) => ({ ...o, [f.key]: e.target.value }))}
                  />
                </Field>
              );
            })}
          </fieldset>
        ))}
        {error?.key === '' && (
          <Notice tone="negative" alert>
            {error.text}
          </Notice>
        )}
        <EmailStatus error={current.last_email_error ?? null} />
        <div className="sp-row">
          <button type="submit" className="sp-button">
            Save settings
          </button>
        </div>
      </form>
      <Confirm
        open={asking}
        title="Save these settings?"
        action="Save settings"
        onClose={() => setAsking(false)}
        onConfirm={async () => {
          try {
            await api('/api/admin/settings', { method: 'PUT', body: body() });
          } catch (err) {
            if (err instanceof ApiError && err.field) {
              const f = FIELDS.find((x) => x.key === err.field);
              setError({ key: err.field, text: `Check ${f?.label.toLowerCase() ?? 'this setting'}: ${f?.help ?? ''}` });
              return;
            }
            setError({ key: '', text: errorMessage(err) });
            return;
          }
          toast('Settings saved.');
          onSaved();
        }}
      >
        They apply right away, for every company on {APP_NAME}. A wrong sign-in setting can stop people from signing in.
      </Confirm>
    </section>
  );
}

// Read-only: the last email that failed to send (sign-in link or monthly backup).
function EmailStatus({ error }: { error: { at: string; message: string } | null }) {
  const when = error ? new Date(error.at) : null;
  return (
    <div className="sp-stack" style={{ '--gap': '6px' } as CSSProperties} aria-labelledby="admin-email-status">
      <h3 id="admin-email-status" className="sp-label">
        Last email error
      </h3>
      {error && when ? (
        <Notice tone="negative">
          {Number.isNaN(when.getTime()) ? error.at : when.toLocaleString('en-CA')}: {error.message}
        </Notice>
      ) : (
        <p className="muted">None recorded.</p>
      )}
    </div>
  );
}

const COUNTS: [string, string][] = [
  ['contacts', 'Contacts'],
  ['jobs', 'Jobs'],
  ['documents', 'Quotes and invoices'],
  ['expenses', 'Expenses'],
  ['trips', 'Trips'],
];
const size = (bytes: number) =>
  bytes < 1_048_576 ? `${Math.ceil(bytes / 1024).toLocaleString('en-CA')} KB` : `${(Math.round((bytes / 1_048_576) * 10) / 10).toLocaleString('en-CA')} MB`;

type ReviewLink = { url: string; expiresAt: string } | null;

// A sign-in link for the people at Claude and ChatGPT who review Chalkbook for their app lists.
// It opens a sample account only, never anyone's real books.
function ReviewerLinkCard() {
  const toast = useToast();
  const current = useLoad<{ link: ReviewLink }>('/api/admin/review-link');
  const [busy, setBusy] = useState(false);
  async function change(method: 'POST' | 'DELETE') {
    setBusy(true);
    try {
      await api('/api/admin/review-link', { method });
      toast(method === 'POST' ? 'Reviewer link ready.' : 'Reviewer link turned off.');
      current.retry();
    } catch (e) {
      toast(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      toast('Link copied.');
    } catch {
      toast('Could not copy. Select the link and copy it yourself.');
    }
  }
  const link = current.data?.link ?? null;
  return (
    <section className="card narrow" aria-labelledby="admin-review">
      <h2 id="admin-review" className="card-title">
        Link for app reviewers
      </h2>
      <p className="muted" style={{ margin: '4px 0 12px' }}>
        Claude and ChatGPT check {APP_NAME} before listing it. This link signs their reviewers in to a sample business, not to anyone’s
        real books. The sample business is filled in with made-up clients, invoices, expenses and trips. Paste the link in the review form. It works for 90 days.
      </p>
      {current.error ? (
        <Problem text={current.error} retry={current.retry} />
      ) : !current.data ? (
        <div className="sp-skeleton" />
      ) : link ? (
        <div className="sp-stack" style={{ '--gap': '10px' } as CSSProperties}>
          <div className="mcp-address">
            <code>{link.url}</code>
            <button type="button" className="sp-button sp-secondary sp-sm" onClick={() => copy(link.url)}>
              <Icon name="copy" />
              Copy link
            </button>
          </div>
          <p className="muted small">Works until {new Date(link.expiresAt).toLocaleDateString('en-CA', { dateStyle: 'medium' })}. A new link stops this one.</p>
          <div className="sp-row">
            <button type="button" className="sp-button sp-secondary sp-sm" disabled={busy} onClick={() => change('POST')}>
              Make a new link
            </button>
            <button type="button" className="sp-button sp-ghost sp-sm danger-text" disabled={busy} onClick={() => change('DELETE')}>
              Turn off
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="sp-button" disabled={busy} onClick={() => change('POST')}>
          Make reviewer link
        </button>
      )}
    </section>
  );
}

function UsageCard() {
  const usage = useLoad<Usage>('/api/admin/usage');
  return (
    <section className="card" aria-labelledby="admin-usage">
      <h2 id="admin-usage" className="card-title">
        Usage
      </h2>
      {usage.error ? (
        <Problem text={usage.error} retry={usage.retry} />
      ) : !usage.data ? (
        <div className="sp-skeleton" />
      ) : (
        <div className="sp-stack" style={{ '--gap': '12px' } as CSSProperties}>
          <p className="muted">{usage.data.companyCount === 1 ? '1 company' : `${usage.data.companyCount} companies`}. Counts only; no records are shown here.</p>
          <div className="sp-scroll" role="region" aria-label="Usage by company" tabIndex={0}>
            <table className="sp-table">
              <thead>
                <tr>
                  <th scope="col">Company</th>
                  <th scope="col">Since</th>
                  {COUNTS.map(([k, label]) => (
                    <th key={k} scope="col" className="sp-num">
                      {label}
                    </th>
                  ))}
                  <th scope="col" className="sp-num">
                    Receipts
                  </th>
                </tr>
              </thead>
              <tbody>
                {usage.data.companies.map((co) => (
                  <tr key={co.id}>
                    <th scope="row">{co.name}</th>
                    <td>{new Date(co.createdAt).toLocaleDateString('en-CA', { dateStyle: 'medium' })}</td>
                    {COUNTS.map(([k]) => (
                      <td key={k} className="sp-num">
                        {(co.counts[k] ?? 0).toLocaleString('en-CA')}
                      </td>
                    ))}
                    <td className="sp-num">{size(co.receiptBytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
