import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { Sidebar } from './Sidebar';

afterEach(cleanup);

function renderAt(path: string, isAdmin = false) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Sidebar companyName="Maple Plumbing" isAdmin={isAdmin} open={false} onClose={() => {}} onHelp={() => {}} />
    </MemoryRouter>,
  );
}

describe('Sidebar', () => {
  it('lists exactly Overview, Invoices, Expenses, Jobs, Clients and Reports in the main menu', () => {
    renderAt('/');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getAllByRole('link').map((a) => a.textContent?.trim())).toEqual([
      'Overview', 'Invoices', 'Expenses', 'Jobs', 'Clients', 'Reports',
    ]);
  });

  it('uses no software words like Workspace or Manage', () => {
    renderAt('/');
    expect(document.body.textContent).not.toMatch(/workspace|manage/i);
  });

  it('marks only the current page with aria-current="page"', () => {
    renderAt('/invoices');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    const current = within(nav).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page');
    expect(current.map((a) => a.textContent?.trim())).toEqual(['Invoices']);
  });

  it('Overview is current only on the home page', () => {
    renderAt('/');
    expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBe('page');
    cleanup();
    renderAt('/reports');
    expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBeNull();
  });

  it('has Settings and Help at the bottom and shows the company name', () => {
    renderAt('/');
    expect(screen.getByRole('link', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Help' })).toBeTruthy();
    expect(screen.getByText('Maple Plumbing')).toBeTruthy();
  });

  it('shows Admin only to admins', () => {
    renderAt('/');
    expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
    cleanup();
    renderAt('/admin', true);
    const admin = screen.getByRole('link', { name: 'Admin' });
    expect(admin.getAttribute('href')).toBe('/admin');
    expect(admin.getAttribute('aria-current')).toBe('page');
  });
});
