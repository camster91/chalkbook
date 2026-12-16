import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Outlet, Route, Routes, useLocation, useNavigate, useOutletContext } from 'react-router';
import { APP_NAME } from '../shared/brand';
import { api, ApiError, setNavigator } from './api';
import { CompanyContext, SessionContext, type Company } from './company';
import { Dialog } from './components/Dialog';
import { Icon } from './components/Icon';
import { Notice } from './components/Notice';
import { NotificationsMenu } from './components/NotificationsMenu';
import { SearchDialog } from './components/SearchDialog';
import { Sidebar } from './components/Sidebar';
import { ToastProvider } from './components/Toast';
import { Topbar } from './components/Topbar';
import { usePublicInfo } from './publicInfo';
import { UnsavedChangesRoot } from './unsaved';
// The signed-in screens load in their own bundle, so sign-in and the legal pages stay small.
const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType<never>>>, name: K) =>
  lazy(async () => ({ default: (await load())[name] as React.ComponentType }));
const NotFound = named(() => import('./pages/NotFound'), 'NotFound');
const Overview = named(() => import('./pages/Overview'), 'Overview') as unknown as React.ComponentType<{ companyName: string }>;
const DocumentView = named(() => import('./pages/DocumentView'), 'DocumentView');
const Expenses = named(() => import('./pages/Expenses'), 'Expenses');
const Invoices = named(() => import('./pages/Invoices'), 'Invoices') as unknown as React.ComponentType<{ compose?: boolean }>;
const Admin = named(() => import('./pages/Admin'), 'Admin');
const ClientDetail = named(() => import('./pages/ClientDetail'), 'ClientDetail');
const Clients = named(() => import('./pages/Clients'), 'Clients');
const JobDetail = named(() => import('./pages/JobDetail'), 'JobDetail');
const Jobs = named(() => import('./pages/Jobs'), 'Jobs');
const Reports = named(() => import('./pages/Reports'), 'Reports');
const Settings = named(() => import('./pages/Settings'), 'Settings');
const ToConfirm = named(() => import('./pages/ToConfirm'), 'ToConfirm');
import { SignIn } from './pages/SignIn';
import { Privacy } from './pages/Privacy';
import { Terms } from './pages/Terms';
import { Setup } from './pages/Setup';

interface Me {
  signedIn: boolean;
  id: string;
  email: string;
  companyId: string | null;
  isAdmin: boolean;
}

type Open = 'search' | 'notifications' | 'help' | 'account' | null;

// The signed-in frame: sidebar, top bar, and the page in the content column.
function Shell() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [me, setMe] = useState<Me | null>(null);
  const [company, setCompany] = useState<Company | null>(null);
  const companyName = company?.name ?? '';
  const [drawer, setDrawer] = useState(false);
  const [open, setOpen] = useState<Open>(null);
  const [unseen, setUnseen] = useState(false);
  const [failed, setFailed] = useState(false);
  const main = useRef<HTMLElement>(null);
  // A new screen fades up into place. An open expense or a new invoice opens over its own list, so
  // those count as the same screen and the list does not move behind the form.
  const screen = pathname.replace(/^\/expenses\/.+/, '/expenses').replace(/^\/invoices\/new$/, '/invoices');
  useEffect(() => {
    const el = main.current;
    if (!el || typeof el.animate !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }, [screen]);

  useEffect(() => {
    let gone = false;
    (async () => {
      const u = await api<Me>('/api/me');
      if (gone) return;
      if (!u.signedIn) {
        navigate('/signin', { replace: true });
        return;
      }
      if (!u.companyId) {
        navigate('/setup', { replace: true });
        return;
      }
      const co = await api<Company>('/api/company');
      if (gone) return;
      setCompany(co);
      setMe(u);
      // The bell dot is a nicety: a failure here never blocks the app.
      api<{ unseen: boolean }>('/api/notifications')
        .then((n) => !gone && setUnseen(n.unseen))
        .catch(() => {});
    })().catch((e) => {
      // 401 and needs_company have already moved the person on.
      if (!gone && !(e instanceof ApiError && (e.status === 401 || e.error === 'needs_company'))) setFailed(true);
    });
    return () => {
      gone = true;
    };
  }, [navigate]);

  // Close the drawer on navigation, when the window grows past the drawer breakpoint, and on a
  // press outside it (the rest of the page is inert while it is open).
  useEffect(() => setDrawer(false), [pathname]);
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 981px)');
    const onChange = () => wide.matches && setDrawer(false);
    wide.addEventListener('change', onChange);
    return () => wide.removeEventListener('change', onChange);
  }, []);
  useEffect(() => {
    if (!drawer) return;
    const onDown = (e: PointerEvent) => {
      if (!document.getElementById('sidebar')?.contains(e.target as Node)) setDrawer(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [drawer]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen('search');
      } else if (e.key === 'Escape' && drawer) {
        setDrawer(false);
        document.querySelector<HTMLElement>('.topbar .menu')?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawer]);

  const close = useCallback(() => setOpen(null), []);
  const session = useMemo(() => ({ isAdmin: me?.isAdmin ?? false, setCompany }), [me?.isAdmin]);
  const seen = useCallback(() => setUnseen(false), []);

  async function signOut() {
    await api('/api/auth/logout', { method: 'POST', body: {} }).catch(() => {});
    navigate('/signin', { replace: true });
  }

  if (failed) {
    return (
      <main className="centred">
        <div className="card">
          <Notice tone="negative">
            {APP_NAME} could not load. Check your connection and try again.
          </Notice>
          <button type="button" className="sp-button" style={{ marginTop: 16 }} onClick={() => window.location.reload()}>
            Try again
          </button>
        </div>
      </main>
    );
  }

  if (!me) {
    return (
      <div className="centred" aria-busy="true">
        <span className="sp-spinner" role="status" aria-label="Loading" />
      </div>
    );
  }

  return (
    <SessionContext.Provider value={session}>
      <CompanyContext.Provider value={company}>
        <Sidebar companyName={companyName} isAdmin={me.isAdmin} open={drawer} onClose={() => setDrawer(false)} onHelp={() => setOpen('help')} />
        <div className="shell-main" inert={drawer || undefined}>
          <Topbar
            email={me.email}
            unseen={unseen}
            menuOpen={drawer}
            onMenu={() => setDrawer(true)}
            onSearch={() => setOpen('search')}
            onBell={() => setOpen('notifications')}
            onProfile={() => setOpen('account')}
          />
          <main className="wrap" id="main" ref={main}>
            <Suspense fallback={<div className="sp-skeleton" style={{ height: 200 }} role="status" aria-label="Loading" />}>
              <Outlet context={{ companyName }} />
            </Suspense>
          </main>
        </div>
        <SearchDialog open={open === 'search'} onClose={close} />
        <NotificationsMenu open={open === 'notifications'} onClose={close} onSeen={seen} />
        <Dialog open={open === 'help'} title="Help" onClose={close}>
          <HelpAnswers />
        </Dialog>
        <Dialog open={open === 'account'} title="Account" onClose={close}>
          <p className="sp-muted" style={{ overflowWrap: 'anywhere' }}>
            Signed in as {me.email}
          </p>
          <div className="menu-list" style={{ marginTop: 12 }}>
            <Link to="/settings" className="sp-nav" onClick={close}>
              <Icon name="settings" />
              Settings
            </Link>
            <button type="button" className="sp-nav" onClick={signOut}>
              <Icon name="log-out" />
              Sign out
            </button>
          </div>
        </Dialog>
      </CompanyContext.Provider>
    </SessionContext.Provider>
  );
}

// Five short "how do I" answers, the search shortcut, and the support address when there is one.
const HOW: [string, string][] = [
  ['Send an invoice', 'Open it and press Send to client. Then copy the link or download the PDF and send it to your client.'],
  ['Take a deposit', 'Invoices → Deposits → Record deposit. When you send that client’s invoice, tick the deposit to take it off.'],
  ['Snap a receipt', 'Expenses → Snap receipt. Take a photo, enter the total and the GST/HST on it, pick a category, and save.'],
  ['File GST/HST', 'Reports → GST/HST shows what you collected, what you can claim back and the net to pay for each filing period.'],
  ['Give my bookkeeper what they need', 'Reports → GST/HST or Year end → Download bookkeeper pack. It is one zip with plain CSV files and your receipts.'],
];

function HelpAnswers() {
  const { supportEmail } = usePublicInfo();
  return (
    <div className="sp-stack" style={{ gap: 12 }}>
      {HOW.map(([q, a]) => (
        <div key={q}>
          <b>{q}</b>
          <p style={{ lineHeight: 1.6 }}>{a}</p>
        </div>
      ))}
      <p className="muted" style={{ lineHeight: 1.6 }}>
        Press {navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl'} + K to search clients, invoices, jobs and expenses.
        {supportEmail && (
          <>
            {' '}
            Still stuck? Email <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.
          </>
        )}
      </p>
      <p className="muted" style={{ lineHeight: 1.6 }}>
        {APP_NAME} is a bookkeeping tool. Check your numbers before you file.
      </p>
    </div>
  );
}

// The company name comes from the shell, so Overview itself needs no router context.
function OverviewRoute() {
  const { companyName } = useOutletContext<{ companyName: string }>();
  return <Overview companyName={companyName} />;
}

// Lets api() send people to /signin or /setup without a full page load.
function NavigatorBridge() {
  const navigate = useNavigate();
  useEffect(() => setNavigator((path) => navigate(path, { replace: true })), [navigate]);
  return null;
}

export function App() {
  return (
    <ToastProvider>
      <NavigatorBridge />
      <UnsavedChangesRoot />
      <Routes>
        <Route path="/signin" element={<SignIn />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/terms" element={<Terms />} />
        <Route path="/setup" element={<Setup />} />
        <Route element={<Shell />}>
          <Route index element={<OverviewRoute />} />
          <Route path="invoices" element={<Invoices />} />
          <Route path="invoices/new" element={<Invoices compose />} />
          <Route path="invoices/:id" element={<DocumentView />} />
          <Route path="expenses" element={<Expenses />} />
          <Route path="expenses/:id" element={<Expenses />} />
          <Route path="jobs" element={<Jobs />} />
          <Route path="jobs/:id" element={<JobDetail />} />
          <Route path="clients" element={<Clients />} />
          <Route path="clients/:id" element={<ClientDetail />} />
          <Route path="reports" element={<Reports />} />
          <Route path="settings" element={<Settings />} />
          <Route path="to-confirm" element={<ToConfirm />} />
          <Route path="admin" element={<Admin />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </ToastProvider>
  );
}
