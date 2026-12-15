import { useEffect, useRef } from 'react';
import { NavLink } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { Icon, type IconName } from './Icon';

type Item = [label: string, to: string, icon: IconName];

// The menu from the plan: WORKSPACE and MANAGE groups, then Settings and Help at the bottom.
const WORKSPACE: Item[] = [
  ['Overview', '/', 'layout-grid'],
  ['Invoices', '/invoices', 'receipt'],
  ['Expenses', '/expenses', 'wallet'],
  ['Jobs', '/jobs', 'briefcase-business'],
];
const MANAGE: Item[] = [
  ['Clients', '/clients', 'users'],
  ['Reports', '/reports', 'chart-column'],
];

const initial = (name: string) => name.trim().charAt(0).toUpperCase() || '·';

export function Sidebar({
  companyName,
  isAdmin,
  open,
  onClose,
  onHelp,
}: {
  companyName: string;
  isAdmin?: boolean;
  open: boolean;
  onClose: () => void;
  onHelp: () => void;
}) {
  const closer = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) closer.current?.focus();
  }, [open]);

  const link = ([label, to, icon]: Item) => (
    <NavLink key={to} to={to} end={to === '/'} className="sp-nav" onClick={onClose}>
      <Icon name={icon} />
      {label}
    </NavLink>
  );

  return (
    <aside className={`sidebar${open ? ' open' : ''}`} id="sidebar" aria-label="Sidebar">
      <div className="brand">
        <span className="sp-logo">
          <span className="sp-mark" aria-hidden="true" />
          {APP_NAME.toLowerCase()}
        </span>
        <button ref={closer} type="button" className="sp-button sp-ghost sp-square sp-push closer" aria-label="Close menu" onClick={onClose}>
          <Icon name="x" />
        </button>
      </div>
      <div className="company">
        <span className="tile" aria-hidden="true">{initial(companyName)}</span>
        <div>
          {companyName}
          <small>Workspace</small>
        </div>
      </div>
      <nav aria-label="Main">
        <span className="navlabel">WORKSPACE</span>
        {WORKSPACE.map(link)}
        <span className="navlabel">MANAGE</span>
        {MANAGE.map(link)}
      </nav>
      <div className="bottom">
        {link(['Settings', '/settings', 'settings'])}
        {isAdmin && link(['Admin', '/admin', 'shield'])}
        <button type="button" className="sp-nav" onClick={onHelp}>
          <Icon name="circle-help" />
          Help
        </button>
      </div>
    </aside>
  );
}
