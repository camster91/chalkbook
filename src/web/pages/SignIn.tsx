import { useEffect, useRef, useState, type FormEvent } from 'react';
import { APP_NAME } from '../../shared/brand';
import { api, ApiError, errorMessage } from '../api';
import { Field } from '../components/Field';
import { Icon } from '../components/Icon';
import { Link, useSearchParams } from 'react-router';
import { Notice } from '../components/Notice';
import { usePublicInfo } from '../publicInfo';

interface Options {
  google: boolean;
  turnstileSiteKey?: string;
}

interface Turnstile {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  reset(id?: string): void;
  remove(id?: string): void;
}
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

// Cloudflare's script; its origin is allowed in the CSP (src/worker/security.ts) for this only.
const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let turnstileScript: Promise<void> | null = null;
function loadTurnstile(): Promise<void> {
  turnstileScript ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = TURNSTILE_SRC;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      turnstileScript = null;
      reject(new Error('turnstile'));
    };
    document.head.appendChild(s);
  });
  return turnstileScript;
}

const MESSAGES: Record<string, string> = {
  invalid_email: 'Enter your email address, like name@example.com.',
  rate_limited: 'Too many sign-in links were asked for. Wait a few minutes and try again.',
  turnstile_failed: 'The quick check did not pass. Try it again.',
  email_failed: 'We could not send the sign-in email just now. Try again in a few minutes.',
};

// Sign in with an emailed link, or with Google when the admin has set it up.
export function SignIn() {
  const [params] = useSearchParams();
  const deleted = params.get('deleted') === '1';
  // The home page's Start free buttons come here. It is the same form, worded for someone with no account yet.
  const isNew = params.get('new') === '1';
  const [options, setOptions] = useState<Options | null>(null);
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [problem, setProblem] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const { supportEmail } = usePublicInfo();

  useEffect(() => {
    document.title = `${isNew ? 'Start free' : 'Sign in'} · ${APP_NAME}`;
  }, [isNew]);

  useEffect(() => {
    api<Options>('/api/auth/options')
      .then(setOptions)
      .catch(() => setOptions({ google: false }));
  }, []);

  const siteKey = options?.turnstileSiteKey;
  useEffect(() => {
    if (!siteKey || sentTo) return;
    let gone = false;
    loadTurnstile()
      .then(() => {
        if (gone || !box.current || !window.turnstile) return;
        widget.current = window.turnstile.render(box.current, {
          sitekey: siteKey,
          callback: (t: string) => setToken(t),
          'expired-callback': () => setToken(''),
          'error-callback': () => setToken(''),
        });
      })
      .catch(() => setProblem('The sign-in check could not load. Check your connection and reload the page.'));
    return () => {
      gone = true;
      if (widget.current && window.turnstile) window.turnstile.remove(widget.current);
      widget.current = null;
    };
  }, [siteKey, sentTo]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const value = email.trim();
    setProblem('');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      setError(MESSAGES.invalid_email);
      input.current?.focus();
      return;
    }
    if (siteKey && !token) {
      setError('');
      setProblem('Finish the quick check above the button first.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      await api('/api/auth/link', { method: 'POST', body: siteKey ? { email: value, turnstileToken: token } : { email: value } });
      setSentTo(value);
    } catch (err) {
      const code = err instanceof ApiError ? err.error : '';
      if (code === 'invalid_email') setError(MESSAGES.invalid_email);
      else setProblem(MESSAGES[code] ?? errorMessage(err));
      if (siteKey && window.turnstile && widget.current) {
        window.turnstile.reset(widget.current);
        setToken('');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="centred">
      <div className="card">
        <div className="sp-logo signin-logo">
          <span className="sp-mark" aria-hidden="true" />
          {APP_NAME.toLowerCase()}
        </div>
        {sentTo ? (
          <div className="sp-stack" style={{ gap: 14 }}>
            <h1 className="sp-heading">Check your email</h1>
            <p>
              We sent a sign-in link to <b>{sentTo}</b>. It works once and expires in 15 minutes.
            </p>
            <p className="sp-muted">No email after a few minutes? Check your spam folder, or try again.</p>
            <div>
              <button type="button" className="sp-button sp-secondary" onClick={() => setSentTo('')}>
                Use a different email
              </button>
            </div>
          </div>
        ) : (
          <>
            {deleted && (
              <div style={{ marginBottom: 14 }}>
                <Notice tone="positive">Your account and everything in it were deleted.</Notice>
              </div>
            )}
            <h1 className="sp-heading">{isNew ? 'Start free with your email' : `Sign in to ${APP_NAME}`}</h1>
            <p className="sp-muted" style={{ marginTop: 6 }}>
              {isNew
                ? 'We email you a link that opens your new account. There is no password to make up.'
                : 'Free bookkeeping for Canadian trades and service businesses. New here? Signing in creates your account.'}
            </p>
            <form className="form-stack" noValidate onSubmit={submit}>
              <Field label="Email" error={error}>
                <input
                  ref={input}
                  className="sp-input"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  value={email}
                  maxLength={254}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </Field>
              {siteKey && <div ref={box} />}
              {problem && (
                <Notice tone="negative" alert>
                  {problem}
                </Notice>
              )}
              <button type="submit" className="sp-button sp-lg" aria-busy={busy}>
                <Icon name="mail" />
                {isNew ? 'Email me my link' : 'Email me a sign-in link'}
              </button>
            </form>
            {options?.google && (
              <div className="form-stack">
                <div className="or">or</div>
                <a className="sp-button sp-secondary sp-lg" href="/api/auth/google/start">
                  {isNew ? 'Continue with Google' : 'Sign in with Google'}
                </a>
              </div>
            )}
          </>
        )}
        <p className="signin-foot">
          {supportEmail && (
            <>
              Need help? Email <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.
              <br />
            </>
          )}
          <Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link>
        </p>
      </div>
    </main>
  );
}
