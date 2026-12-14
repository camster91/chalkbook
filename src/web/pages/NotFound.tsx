import { useEffect } from 'react';
import { Link } from 'react-router';
import { APP_NAME } from '../../shared/brand';

export function NotFound() {
  useEffect(() => {
    document.title = `Page not found · ${APP_NAME}`;
  }, []);
  return (
    <div className="card" style={{ maxWidth: 560 }}>
      <h1 className="sp-heading">Page not found</h1>
      <p className="sp-muted" style={{ margin: '8px 0 18px' }}>
        This page does not exist, or it has moved.
      </p>
      <Link to="/" className="sp-button">
        Go to Overview
      </Link>
    </div>
  );
}
