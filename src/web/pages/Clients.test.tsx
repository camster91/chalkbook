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
    importReply = json(200, {
      created: 2,
      skipped: [
        { row: 3, reason: 'duplicate name' },
        { row: 5, reason: 'invalid email' },
        { row: 6, reason: 'invalid businessNumber' },
        { row: 7, reason: 'invalid postalCode' },
        { row: 8, reason: 'something new' },
      ],
    });
    const csv = 'name,email\nAspen Law,a@b.ca\nBirch Dental,\nAspen Law,\n';
    await importFile(csv);
    await waitFor(() => expect(screen.getByText('2 contacts added.')).toBeTruthy());
    expect(screen.getByText('5 rows skipped:')).toBeTruthy();
    expect(screen.getByText('Row 3: a contact with this name is already in your list')).toBeTruthy();
    expect(screen.getByText('Row 5: the email address isn’t valid')).toBeTruthy();
    expect(screen.getByText('Row 6: the business number isn’t valid')).toBeTruthy();
    expect(screen.getByText('Row 7: the postal code isn’t a Canadian one, like M4K 1N2')).toBeTruthy();
    expect(screen.getByText('Row 8: something new')).toBeTruthy();
    expect(sent).toEqual([{ url: '/api/contacts/import', method: 'POST', body: { csv } }]);
  });

  it('imports a Windows-1252 file (Excel on Windows) with its accents intact', async () => {
    importReply = json(200, { created: 1, skipped: [] });
    render(<MemoryRouter initialEntries={['/clients']}><Clients /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /Import from CSV/ }));
    // "name\nCafé Montréal\n" saved as Windows-1252: é is the byte 0xE9.
    const bytes = new Uint8Array([...new TextEncoder().encode('name\nCaf'), 0xe9, ...new TextEncoder().encode(' Montr'), 0xe9, ...new TextEncoder().encode('al\n')]);
    fireEvent.change(screen.getByLabelText('CSV file'), { target: { files: [new File([bytes], 'clients.csv', { type: 'text/csv' })] } });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(screen.getByText('1 contact added.')).toBeTruthy());
    expect(sent).toEqual([{ url: '/api/contacts/import', method: 'POST', body: { csv: 'name\nCafé Montréal\n' } }]);
  });

  it('says plainly when a quote mark is never closed', async () => {
    importReply = json(422, { error: 'unterminated_quote' });
    await importFile('name\n"Aspen Law\n');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/quote mark \(“\) is never closed/));
    expect(screen.getByRole('alert').textContent).toMatch(/Nothing was imported/);
  });

  it('says plainly when the file has no name column', async () => {
    importReply = json(422, { error: 'invalid_input', field: 'name' });
    await importFile('email\na@b.ca\n');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/needs a column named “name”/));
  });
});

describe('Add client', () => {
  it('asks only for name and email; More details shows the rest; no Type list', async () => {
    render(<MemoryRouter initialEntries={['/clients?new=1']}><Clients /></MemoryRouter>);
    const dialog = await screen.findByRole('dialog');
    expect(screen.getByLabelText('Name')).toBeTruthy();
    expect(screen.getByLabelText('Email (optional)')).toBeTruthy();
    expect(screen.queryByLabelText('Type')).toBeNull();
    expect(screen.queryByLabelText('Phone (optional)')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More details' }));
    expect(screen.getByLabelText('Phone (optional)')).toBeTruthy();
    expect(screen.getByLabelText('Business number (optional)')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Sarah Thompson' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent.some((s) => s.url === '/api/contacts')).toBe(true));
    expect(sent.find((s) => s.url === '/api/contacts')!.body).toMatchObject({ name: 'Sarah Thompson', type: 'client' });
    expect(dialog).toBeTruthy();
  });

  it('the subcontractor list adds subcontractors', async () => {
    render(<MemoryRouter initialEntries={['/clients?type=sub']}><Clients /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Add subcontractor' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Mike Drywall' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent.find((s) => s.url === '/api/contacts')?.body).toMatchObject({ name: 'Mike Drywall', type: 'sub' }));
  });
});
