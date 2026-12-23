import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompanyContext } from '../company';
import { DocumentEditor } from './DocumentEditor';
import { DocumentView } from './DocumentView';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const client = { id: 'c1', name: 'Maple Homes', type: 'client', province: 'ON', country: 'CA' };
const doc = {
  id: 'd1', kind: 'invoice', number: 'INV-0007', status: 'draft', displayStatus: 'Draft', clientId: 'c1',
  clientName: 'Maple Homes', jobId: null, issueDate: '2026-12-10', dueDate: '2027-01-09', taxProvince: 'ON',
  taxLabel: 'HST', taxBp: 1300, subtotalCents: 10000, taxCents: 1301, totalCents: 11301, paidCents: 0,
  balanceCents: 11301, notes: null, publicToken: 'tok123', enteredBy: 'user', confirmedAt: '2026-12-10T00:00:00Z',
  createdAt: '2026-12-10T00:00:00Z',
  lines: [{ description: 'Replace water heater', qtyHundredths: 100, unitCents: 10000, lineCents: 10000 }],
  payments: [],
};

let posted: { url: string; method: string; body: unknown }[] = [];
const NOTICE = 'Chalkbook does not handle PST or QST yet. Only GST is calculated.';
let clients: unknown[] = [client];
let jobs: unknown[] = [];

function renderInCompany(province: string) {
  return render(
    <MemoryRouter>
      <CompanyContext.Provider value={{ name: 'Co', province, timeZone: 'America/Toronto' } as never}>
        <DocumentEditor open kind="invoice" onClose={() => {}} />
      </CompanyContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  posted = [];
  clients = [client];
  jobs = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.split('?')[0];
    const method = init?.method ?? 'GET';
    if (method !== 'GET') posted.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (path === '/api/contacts') return json(200, clients);
    if (path === '/api/jobs') return json(200, jobs);
    if (path === '/api/documents' && method === 'POST') return json(201, doc);
    if (path === '/api/documents/preview') return json(200, { taxLabel: 'HST', taxBp: 1300, subtotalCents: 10000, taxCents: 1300, totalCents: 11300 });
    if (path === '/api/documents/d1/send') return sendReply();
    if (path === '/api/documents/gone') return json(404, { error: 'not_found' });
    if (path === '/api/documents/d1' || path === '/api/documents/d2') return json(200, docFor(path));
    return json(200, []);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

let sentDoc = doc;
let draftDoc: Record<string, unknown> = doc;
let sendReply = () => json(200, { ...doc, status: 'sent', displayStatus: 'Pending' });
const docFor = (path: string) => (path.endsWith('d2') ? sentDoc : draftDoc);

describe('DocumentEditor', () => {
  it('Cancel asks before throwing away typed changes, and not when nothing changed', async () => {
    const closed = vi.fn();
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(
      <MemoryRouter>
        <DocumentEditor open kind="invoice" onClose={closed} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByRole('option', { name: 'Maple Homes' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(ask).not.toHaveBeenCalled();
    expect(closed).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Paint' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
    ask.mockRestore();
  });

  it('shows the server’s tax and total after save, not its own preview', async () => {
    render(
      <MemoryRouter>
        <DocumentEditor open kind="invoice" onClose={() => {}} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByRole('option', { name: 'Maple Homes' })).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Client'), { target: { value: 'c1' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Replace water heater' } });
    fireEvent.change(screen.getByLabelText('Unit price'), { target: { value: '100' } });

    // While typing, tax and the total come from the server's preview, never the browser's maths.
    await waitFor(() => expect(screen.getByText('$113.00')).toBeTruthy());
    expect(screen.getByText('$13.00')).toBeTruthy();
    expect(posted.some((p) => p.url === '/api/documents/preview')).toBe(true);
    expect(screen.queryByText('$113.01')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(screen.getByText('$113.01')).toBeTruthy());
    expect(screen.getByText('$13.01')).toBeTruthy();
    expect(screen.queryByText(/Estimate/)).toBeNull();

    const body = posted.find((p) => p.method === 'POST' && p.url === '/api/documents')!.body as Record<string, unknown>;
    expect(body).toMatchObject({ kind: 'invoice', clientId: 'c1', lines: [{ description: 'Replace water heater', qtyHundredths: 100, unitCents: 10000 }] });
    expect(body).not.toHaveProperty('taxCents');
    expect(body).not.toHaveProperty('totalCents');
  });

  it('shows the GST-only notice for a company in BC', async () => {
    renderInCompany('BC');
    expect(screen.getByText(NOTICE)).toBeTruthy();
  });

  it('follows the tax province like the server: job, then client, then company', async () => {
    clients = [
      { ...client, id: 'c1', name: 'Maple Homes', province: 'ON' },
      { ...client, id: 'c2', name: 'Coast Cafe', province: 'BC' },
      { ...client, id: 'c3', name: 'Plain Co', province: null },
    ];
    jobs = [{ id: 'j1', name: 'Quebec cabin', clientId: 'c1', province: 'QC', status: 'active', profitCents: 0 }];
    // An Ontario company: a BC client means GST only.
    renderInCompany('ON');
    await waitFor(() => expect(screen.getByRole('option', { name: 'Coast Cafe' })).toBeTruthy());
    expect(screen.queryByText(NOTICE)).toBeNull();
    fireEvent.change(screen.getByLabelText('Client'), { target: { value: 'c2' } });
    expect(screen.getByText(NOTICE)).toBeTruthy();
    // An Ontario client: HST, no notice; its job in Quebec: GST only again.
    fireEvent.change(screen.getByLabelText('Client'), { target: { value: 'c1' } });
    expect(screen.queryByText(NOTICE)).toBeNull();
    fireEvent.change(screen.getByLabelText('Job (optional)'), { target: { value: 'j1' } });
    expect(screen.getByText(NOTICE)).toBeTruthy();
    // A client with no province falls back to the company's.
    fireEvent.change(screen.getByLabelText('Client'), { target: { value: 'c3' } });
    expect(screen.queryByText(NOTICE)).toBeNull();
    cleanup();
    // A BC company billing an Ontario client charges HST: no GST-only notice.
    renderInCompany('BC');
    await waitFor(() => expect(screen.getByRole('option', { name: 'Maple Homes' })).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Client'), { target: { value: 'c1' } });
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});

describe('DocumentView', () => {
  const renderView = (id: string) =>
    render(
      <MemoryRouter initialEntries={[`/invoices/${id}`]}>
        <Routes>
          <Route path="/invoices/:id" element={<DocumentView />} />
        </Routes>
      </MemoryRouter>,
    );

  it('a sent invoice has no editable fields and offers Void, Record payment, Copy client link and Download PDF', async () => {
    sentDoc = { ...doc, id: 'd2', status: 'sent', displayStatus: 'Pending' };
    renderView('d2');
    await waitFor(() => expect(screen.getByRole('heading', { name: /INV-0007/ })).toBeTruthy());
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
    expect(screen.queryAllByRole('spinbutton')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Void' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Record payment' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy client link' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Download PDF' }).getAttribute('href')).toBe('/api/documents/d2/pdf');
    expect(screen.getAllByText('$113.01').length).toBeGreaterThan(0);
  });

  it('shows the GST-only notice by the document’s own tax province', async () => {
    sentDoc = { ...doc, id: 'd2', status: 'sent', displayStatus: 'Pending', taxProvince: 'BC', taxLabel: 'GST', taxBp: 500 };
    renderView('d2');
    await waitFor(() => expect(screen.getByRole('heading', { name: /INV-0007/ })).toBeTruthy());
    expect(screen.getByText(NOTICE)).toBeTruthy();
    cleanup();
    sentDoc = { ...doc, id: 'd2', status: 'sent', displayStatus: 'Pending', taxProvince: 'ON' };
    renderView('d2');
    await waitFor(() => expect(screen.getByRole('heading', { name: /INV-0007/ })).toBeTruthy());
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it('Void asks first, naming what will happen, then voids', async () => {
    sentDoc = { ...doc, id: 'd2', status: 'sent', displayStatus: 'Pending' };
    renderView('d2');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Void' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Void' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/cannot be undone/)).toBeTruthy();
    expect(posted).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Void invoice' }));
    await waitFor(() => expect(posted.some((p) => p.url === '/api/documents/d2/void' && p.method === 'POST')).toBe(true));
  });

  const draft = (more: Record<string, unknown> = {}) => ({
    ...doc,
    sendPreview: { totals: { taxLabel: 'HST', taxBp: 1300, subtotalCents: 10000, taxCents: 1301, totalCents: 11301 }, changed: false, problem: null },
    heldDeposits: [],
    ...more,
  });

  it('a draft saved before tax changed shows the total it will be sent with, and says so', async () => {
    draftDoc = draft({
      taxLabel: '', taxBp: 0, taxCents: 0, totalCents: 300000, subtotalCents: 300000,
      sendPreview: { totals: { taxLabel: 'HST', taxBp: 1300, subtotalCents: 300000, taxCents: 39000, totalCents: 339000 }, changed: true, problem: null },
    });
    renderView('d1');
    await waitFor(() => expect(screen.getByRole('heading', { name: /INV-0007/ })).toBeTruthy());
    expect(screen.getByText('Tax changed since this draft was saved — new total $3,390.00')).toBeTruthy();
    expect(screen.getAllByText('$3,390.00').length).toBeGreaterThan(0);
    expect(screen.queryByText('$3,000.00 ')).toBeNull();
  });

  it('a draft names a held deposit; Send to client shows the final total, applies the deposit and gives the link and PDF', async () => {
    draftDoc = draft({ heldDeposits: [{ id: 'dep1', clientId: 'c1', jobId: null, amountCents: 5000, receivedDate: '2026-12-01', method: 'etransfer', appliedDocumentId: null, enteredBy: 'user', confirmedAt: 'x' }] });
    renderView('d1');
    await waitFor(() => expect(screen.getByText('Deposit held: $50.00 — you can apply it when you send')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Mark as sent' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send to client' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('$113.01')).toBeTruthy();
    expect(within(dialog).getByText(/does not email/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /\$50\.00 deposit/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send to client' }));
    await waitFor(() => expect(within(dialog).getByText(/Copy the link or download the PDF and send it to your client/)).toBeTruthy());
    expect(posted.find((p) => p.url === '/api/documents/d1/send')!.body).toEqual({ depositIds: ['dep1'] });
    expect(within(dialog).getByRole('button', { name: 'Copy link' })).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: 'Download PDF' }).getAttribute('href')).toBe('/api/documents/d1/pdf');
  });

  it('when sending would be refused, the dialog says why with a link to Settings and cannot send', async () => {
    draftDoc = draft({
      sendPreview: {
        totals: { taxLabel: 'HST', taxBp: 1300, subtotalCents: 10000, taxCents: 1301, totalCents: 11301 }, changed: false,
        problem: { error: 'gst_number_required', message: 'Add your GST/HST number in Settings before you send invoices.' },
      },
    });
    renderView('d1');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send to client' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Send to client' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Add your GST/HST number in Settings before you send invoices.')).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: 'Open Settings' }).getAttribute('href')).toBe('/settings#gst');
    expect((within(dialog).getByRole('button', { name: 'Send to client' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a missing invoice says so plainly with a way back, not Try again', async () => {
    renderView('gone');
    await waitFor(() => expect(screen.getByText(/was not found/)).toBeTruthy());
    expect(screen.getByRole('link', { name: 'Back to invoices' }).getAttribute('href')).toBe('/invoices');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('moving from one invoice to another', () => {
  it('drops the first invoice’s notices; Restore it never acts on another invoice', async () => {
    const pay = { id: 'p1', amountCents: 20000, paidDate: '2026-12-11', method: 'etransfer', fromDeposit: false, enteredBy: 'user', confirmedAt: 'x' };
    const a = { ...doc, id: 'dA', number: 'INV-0001', status: 'partial', displayStatus: 'Part paid', paidCents: 20000, payments: [pay] };
    const b = { ...doc, id: 'dB', number: 'INV-0002', status: 'sent', displayStatus: 'Pending', payments: [] };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method !== 'GET') posted.push({ url, method, body: undefined });
      if (url === '/api/payments/p1' && method === 'DELETE') return json(200, { ok: true });
      if (url === '/api/documents/dA') return json(200, a);
      if (url === '/api/documents/dB') return json(200, b);
      return json(200, []);
    }));
    function Go() {
      const navigate = useNavigate();
      return <button type="button" onClick={() => navigate('/invoices/dB')}>Go to B</button>;
    }
    render(
      <MemoryRouter initialEntries={['/invoices/dA']}>
        <Go />
        <Routes>
          <Route path="/invoices/:id" element={<DocumentView />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove payment' }));
    await waitFor(() => expect(screen.getByText(/payment was removed/)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Go to B' }));
    // While B loads and after, nothing of A is on screen.
    expect(screen.queryByText(/INV-0001/)).toBeNull();
    await waitFor(() => expect(screen.getByRole('heading', { name: /INV-0002/ })).toBeTruthy());
    expect(screen.queryByText(/payment was removed/)).toBeNull();
  });
});

describe('very large amounts in the editor', () => {
  it('says the amounts are too large instead of crashing', async () => {
    render(
      <MemoryRouter>
        <DocumentEditor open kind="invoice" onClose={() => {}} />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '9999999' } });
    fireEvent.change(screen.getByLabelText('Unit price'), { target: { value: '999999999999' } });
    expect(screen.getByText('These amounts are too large.')).toBeTruthy();
  });
});

describe('Turn into invoice', () => {
  it('a double click makes one invoice, not two', async () => {
    const quote = { ...doc, id: 'q1', kind: 'quote', number: 'Q-0001', status: 'sent', displayStatus: 'Sent' };
    let converts = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/documents/q1/convert') {
        converts++;
        await new Promise((r) => setTimeout(r, 20));
        return json(201, { ...doc, id: 'd9', number: 'INV-0009' });
      }
      if (url === '/api/documents/q1') return json(200, quote);
      if (url === '/api/documents/d9') {
        await newReady;
        return json(200, { ...doc, id: 'd9', number: 'INV-0009' });
      }
      return json(200, []);
    }));
    let release: () => void = () => {};
    const newReady = new Promise<void>((r) => (release = r));
    render(
      <MemoryRouter initialEntries={['/invoices/q1']}>
        <Routes>
          <Route path="/invoices/:id" element={<DocumentView />} />
        </Routes>
      </MemoryRouter>,
    );
    const go = await screen.findByRole('button', { name: 'Turn into invoice' });
    fireEvent.click(go);
    fireEvent.click(go);
    // F-M10: while the new invoice loads, the quote is not shown under the new address.
    await waitFor(() => expect(screen.queryByRole('heading', { name: /Q-0001/ })).toBeNull());
    release();
    await waitFor(() => expect(screen.getByRole('heading', { name: /INV-0009/ })).toBeTruthy());
    expect(converts).toBe(1);
  });
});

describe('editing a sent quote', () => {
  it('says it was saved, not that it is a draft that has not been sent', async () => {
    const quote = { ...doc, id: 'q1', kind: 'quote', number: 'Q-0003', status: 'sent', displayStatus: 'Sent' };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.split('?')[0];
      if (path === '/api/contacts') return json(200, [client]);
      if (path === '/api/documents/q1' && init?.method === 'PATCH') return json(200, quote);
      return json(200, []);
    }));
    render(
      <MemoryRouter>
        <DocumentEditor open kind="quote" doc={quote as never} onClose={() => {}} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByRole('option', { name: 'Maple Homes' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.getByText(/Saved: Q-0003/)).toBeTruthy());
    expect(screen.queryByText(/Saved as a draft/)).toBeNull();
    expect(screen.queryByText(/Nothing has been sent/)).toBeNull();
  });
});

describe('DocumentView wording and the client link', () => {
  function show(d: Record<string, unknown>) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === `/api/documents/${d.id}` ? json(200, d) : json(200, []))));
    render(
      <MemoryRouter initialEntries={[`/invoices/${d.id}`]}>
        <Routes>
          <Route path="/invoices/:id" element={<DocumentView />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it('voiding a draft does not talk about the GST/HST summary', async () => {
    show({ ...doc, sendPreview: null });
    fireEvent.click(await screen.findByRole('button', { name: 'Void' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).not.toMatch(/GST\/HST summary/);
  });

  it('a draft offers Delete draft, and a sent invoice does not', async () => {
    show({ ...doc, sendPreview: null });
    fireEvent.click(await screen.findByRole('button', { name: 'Delete draft' }));
    expect(screen.getByRole('dialog').textContent).toMatch(/never sent/);
    cleanup();
    show({ ...doc, status: 'sent', displayStatus: 'Pending' });
    await screen.findByRole('heading', { name: /INV-0007/ });
    expect(screen.queryByRole('button', { name: 'Delete draft' })).toBeNull();
  });

  it('a void invoice offers no client link', async () => {
    show({ ...doc, status: 'void', displayStatus: 'Void' });
    await screen.findByRole('heading', { name: /INV-0007/ });
    expect(screen.queryByRole('button', { name: /Copy client link/ })).toBeNull();
  });

  it('when the clipboard is blocked, the link shows in a field to copy, not as an error', async () => {
    show({ ...doc, status: 'sent', displayStatus: 'Pending' });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('no')) }, configurable: true });
    fireEvent.click(await screen.findByRole('button', { name: /Copy client link/ }));
    const box = (await screen.findByLabelText('Client link')) as HTMLInputElement;
    expect(box.value).toMatch(/\/d\/tok123$/);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('loading', () => {
  it('a loading invoice is announced as Loading', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    render(
      <MemoryRouter initialEntries={['/invoices/x']}>
        <Routes>
          <Route path="/invoices/:id" element={<DocumentView />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole('status', { name: 'Loading' })).toBeTruthy();
  });
});
