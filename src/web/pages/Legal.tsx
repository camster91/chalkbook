import { useEffect, type ReactNode } from 'react';
import { Link } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { Notice } from '../components/Notice';

// The frame shared by the Privacy and Terms pages. Both work signed out.
export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  useEffect(() => {
    document.title = `${title} · ${APP_NAME}`;
  }, [title]);
  return (
    <main className="centred">
      <article className="card legal">
        <div className="sp-logo signin-logo">
          <span className="sp-mark" aria-hidden="true" />
          {APP_NAME.toLowerCase()}
        </div>
        <h1 className="sp-heading">{title}</h1>
        <p className="sp-muted">Last updated {updated}</p>
        <Notice tone="warning">Draft, to be reviewed by a lawyer. The wording may change before launch.</Notice>
        {children}
        <p className="legal-foot">
          <Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link> · <Link to="/">Back to {APP_NAME}</Link>
        </p>
      </article>
    </main>
  );
}
