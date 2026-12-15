import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Clients } from './Clients';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let importReply: Response;
const sent: { url: string; method: string; body: unknown }[] = [];

beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET') sent.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === '/api/contacts/import') return importReply;
    return json(200, []);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function importFile(text: string) {
  render(<MemoryRouter initialEntries={['/clients']}><Clients /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: /Import from CSV/ }));
  const file = new File([text], 'clients.csv', { type: 'text/csv' });
  fireEvent.change(screen.getByLabelText('CSV file'), { target: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
}

describe('Clients CSV import', () => {
  it('sends the file text and shows how many were added and each skipped row with its reason', async () => {
    importReply = json(200, { created: 2, skipped: [{ row: 3, reason: 'duplicate name' }, { row: 5, reason: 'invalid email' }] });
    const csv = 'name,email\nAspen Law,a@b.ca\nBirch Dental,\nAspen Law,\n';
    await importFile(csv);
    await waitFor(() => expect(screen.getByText('2 contacts added.')).toBeTruthy());
    expect(screen.getByText('2 rows skipped:')).toBeTruthy();
    expect(screen.getByText('Row 3: duplicate name')).toBeTruthy();
    expect(screen.getByText('Row 5: invalid email')).toBeTruthy();
    expect(sent).toEqual([{ url: '/api/contacts/import', method: 'POST', body: { csv } }]);
  });

  it('says plainly when a quote mark is never closed', async () => {
    importReply = json(422, { error: 'unterminated_quote' });
    await importFile('name\n"Aspen Law\n');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/quote mark \(“\) is never closed/));
    expect(screen.getByRole('alert').textContent).toMatch(/Nothing was imported/);
  });

  it('says plainly when the file has no name column', async () => {
    importReply = json(422, { error: 'invalid', field: 'name' });
    await importFile('email\na@b.ca\n');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/needs a column named “name”/));
  });
});
