import { useEffect } from 'react';
import { APP_NAME } from '../../shared/brand';

// Task 12: every route that renders this is replaced by its real page in Task 12.
export function Placeholder({ title }: { title: string }) {
  useEffect(() => {
    document.title = `${title} · ${APP_NAME}`;
  }, [title]);
  return (
    <div className="intro">
      <h1>{title}</h1>
    </div>
  );
}
