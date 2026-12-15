import { MAX_AMOUNT_CENTS } from '../../shared/limits';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { GST_ONLY_NOTICE } from '../../shared/notices';
import { api, ApiError, errorMessage } from '../api';
import { useCompany, todayFor } from '../company';
import { Dialog } from '../components/Dialog';
import { Field } from '../components/Field';
import { Icon } from '../components/Icon';
import { Notice } from '../components/Notice';
import { useLoad } from '../hooks';
import { formatCents, parseDollars } from '../money';
import { isGstOnly, PROVINCE_NAMES } from '../provinces';
import { centsToInput, formatDecimal, parseDecimal, type Contact, type Doc, type Job, type Totals } from '../types';
import { UnsavedGuard, useGuardedClose } from '../unsaved';

type Kind = Doc['kind'];
interface LineDraft {
  key: number;
  description: string;
  qty: string;
  price: string;
}
type Errors = Record<string, string>;

const blankLine = (key: number): LineDraft => ({ key, description: '', qty: '1', price: '' });

/** "HST 13%", "GST 5%", or no tax. Display only: the rate comes from the server. */
export const taxLine = (d: Pick<Totals, 'taxLabel' | 'taxBp'>) =>
  d.taxBp > 0 ? `${d.taxLabel} ${formatDecimal(d.taxBp, 2)}%` : 'No GST/HST';

/** Plain words for a refused save. */
function saveProblem(e: unknown): { field?: string; text: string } {
  if (!(e instanceof ApiError)) return { text: errorMessage(e) };
  if (e.error === 'must_register_gst' && typeof e.body?.message === 'string') return { text: e.body.message };
  if (e.error === 'foreign_client_unsupported') return { field: 'clientId', text: 'Invoicing clients outside Canada is not available yet.' };
  if (e.status === 409 && e.error === 'locked') return { text: 'This was sent, so it can no longer be changed.' };
  switch (e.field) {
    case 'clientId':
      return { field: 'clientId', text: 'Choose a client.' };
    case 'jobId':
      return { field: 'jobId', text: 'Choose one of this client’s jobs, or no job.' };
    case 'issueDate':
      return { field: 'issueDate', text: e.error === 'no_rate' ? 'There is no tax rate for that date.' : 'Enter a valid date.' };
    case 'dueDate':
      return { field: 'dueDate', text: e.error === 'before_issue_date' ? 'The due date cannot be before the issue date.' : 'Enter a valid date.' };
    case 'lines':
      return { field: 'lines', text: e.error === 'too_large' ? 'These amounts are too large.' : 'Each line needs a description, a quantity above zero and a price.' };
    case 'notes':
      return { field: 'notes', text: 'Notes can be up to 2,000 characters.' };
  }
  return { text: errorMessage(e) };
}

// The "New invoice" compose pattern in a dialog (full screen under 760 px). Saving sends dollars as
// integer cents and quantities as hundredths; the server works out tax and the total, and the
// editor then shows the server's numbers. Its own preview is a subtotal estimate, marked as such.
export function DocumentEditor({
  open,
  kind,
  doc,
  onClose,
  onSaved,
}: {
  open: boolean;
  kind: Kind;
  doc?: Doc;
  onClose: () => void;
  onSaved?: (d: Doc) => void;
}) {
  const word = kind === 'invoice' ? 'invoice' : 'quote';
  const title = doc ? `Edit ${doc.number}` : `New ${word}`;
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!open) setDirty(false);
  }, [open]);
  const close = useGuardedClose(dirty, onClose);
  return (
    <Dialog open={open} title={title} onClose={close} full>
      {open && <EditorForm kind={kind} doc={doc} onClose={close} onSaved={onSaved} onDirty={setDirty} />}
    </Dialog>
  );
}

function EditorForm({
  kind,
  doc,
  onClose,
  onSaved,
  onDirty,
}: {
  kind: Kind;
  doc?: Doc;
  onClose: () => void;
  onSaved?: (d: Doc) => void;
  onDirty: (dirty: boolean) => void;
}) {
  const company = useCompany();
  const clients = useLoad<Contact[]>('/api/contacts?type=client');
  const jobs = useLoad<Job[]>('/api/jobs');
  const [added, setAdded] = useState<Contact[]>([]);
  const [clientId, setClientId] = useState(doc?.clientId ?? '');
  const [jobId, setJobId] = useState(doc?.jobId ?? '');
  const [issueDate, setIssueDate] = useState(doc?.issueDate ?? todayFor(company));
  const [dueDate, setDueDate] = useState(doc?.dueDate ?? '');
  const [notes, setNotes] = useState(doc?.notes ?? '');
  const nextKey = useRef(1);
  const [lines, setLines] = useState<LineDraft[]>(() =>
    doc?.lines?.length
      ? doc.lines.map((l) => ({ key: nextKey.current++, description: l.description, qty: formatDecimal(l.qtyHundredths, 2, false), price: centsToInput(l.unitCents) }))
      : [blankLine(nextKey.current++)],
  );
  const [adding, setAdding] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Doc | null>(null);
  const form = useRef<HTMLFormElement>(null);
  // Unsaved changes: anything different from how the form opened, until it is saved.
  const snapshot = JSON.stringify([clientId, jobId, issueDate, dueDate, notes, lines.map(({ description, qty, price }) => [description, qty, price])]);
  const [initial] = useState(snapshot);
  const dirty = !saved && snapshot !== initial;
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  const allClients = [...(clients.data ?? []), ...added].sort((a, b) => a.name.localeCompare(b.name, 'en-CA'));
  const clientJobs = (jobs.data ?? []).filter((j) => j.clientId === clientId);
  const word = kind === 'invoice' ? 'invoice' : 'quote';
  // The province the server will tax by: the job's, else the client's, else the company's
  // (documents.ts checkInput). It decides whether the GST-only notice shows.
  const taxProvince =
    clientJobs.find((j) => j.id === jobId)?.province ?? allClients.find((c) => c.id === clientId)?.province ?? company?.province ?? '';

  // Display only: each line rounded half up, summed. The saved figures always come from the server.
  // Past $10 million (the server's limit) it says so instead of showing a number.
  const estimate = lines.reduce<number | null>((sum, l) => {
    const q = parseDecimal(l.qty, 2);
    const u = parseDollars(l.price);
    if (sum === null || !q || u === null) return sum;
    const next = sum + Math.floor((q * u + 50) / 100);
    return Number.isSafeInteger(q * u) && next <= MAX_AMOUNT_CENTS ? next : null;
  }, 0);

  // Tax and the total as the server would work them out, asked for once typing pauses.
  const [preview, setPreview] = useState<Totals | null>(null);
  const previewBody = (() => {
    if (!clientId || !issueDate) return null;
    const out = lines.map((l) => ({ description: l.description.trim() || 'Line', qtyHundredths: parseDecimal(l.qty, 2), unitCents: parseDollars(l.price) }));
    if (out.some((l) => l.qtyHundredths === null || l.unitCents === null)) return null;
    return JSON.stringify({ kind, clientId, jobId: jobId || null, issueDate, lines: out });
  })();
  useEffect(() => {
    setPreview(null);
    if (!previewBody) return;
    let gone = false;
    const t = setTimeout(() => {
      api<Totals>('/api/documents/preview', { method: 'POST', body: JSON.parse(previewBody) })
        .then((p) => !gone && setPreview(p))
        .catch(() => {});
    }, 400);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [previewBody]);

  const setLine = (key: number, patch: Partial<LineDraft>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const focusFirstError = () =>
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const found: Errors = {};
    if (!clientId) found.clientId = 'Choose a client.';
    if (!issueDate) found.issueDate = 'Enter a valid date.';
    if (kind === 'invoice' && dueDate && issueDate && dueDate < issueDate) found.dueDate = 'The due date cannot be before the issue date.';
    const out = lines.map((l) => {
      const description = l.description.trim();
      const qtyHundredths = parseDecimal(l.qty, 2);
      const unitCents = parseDollars(l.price);
      if (!description) found[`d${l.key}`] = 'Describe the work or item.';
      if (qtyHundredths === null) found[`q${l.key}`] = 'Use a number above zero, like 1 or 2.5.';
      if (unitCents === null) found[`p${l.key}`] = 'Enter a price, like 120 or 120.50.';
      return { description, qtyHundredths: qtyHundredths ?? 0, unitCents: unitCents ?? 0 };
    });
    setErrors(found);
    setProblem('');
    if (Object.keys(found).length) {
      focusFirstError();
      return;
    }
    const body = {
      ...(doc ? {} : { kind }),
      clientId,
      jobId: jobId || null,
      issueDate,
      ...(kind === 'invoice' ? { dueDate: dueDate || null } : {}),
      notes: notes.trim() || null,
      lines: out,
    };
    setBusy(true);
    try {
      const res = doc
        ? await api<Doc>(`/api/documents/${doc.id}`, { method: 'PATCH', body })
        : await api<Doc>('/api/documents', { method: 'POST', body });
      setSaved(res);
      onSaved?.(res);
    } catch (err) {
      const p = saveProblem(err);
      if (p.field && p.field !== 'lines') {
        setErrors({ [p.field]: p.text });
        focusFirstError();
      } else setProblem(p.text);
    } finally {
      setBusy(false);
    }
  }

  if (saved) {
    return (
      <div className="sp-stack editor-done">
        <Notice tone="positive">
          {saved.status === 'draft'
            ? `Saved as a draft: ${saved.number}. Nothing has been sent to ${saved.clientName} yet.`
            : `Saved: ${saved.number}. ${saved.clientName} sees the changes on their link.`}
        </Notice>
        <SavedTotals d={saved} />
        <div className="sp-row">
          <button type="button" className="sp-button sp-secondary" onClick={onClose}>
            Done
          </button>
          <Link to={`/invoices/${saved.id}`} className="sp-button sp-push" onClick={onClose}>
            Open {word}
            <Icon name="arrow-right" />
          </Link>
        </div>
      </div>
    );
  }

  return (
    <form ref={form} className="sp-stack editor" noValidate onSubmit={submit}>
      <UnsavedGuard when={dirty} />
      {clients.error && <Notice tone="negative">{clients.error}</Notice>}
      <div className="sp-grid">
        <Field label="Client" error={errors.clientId}>
          <select
            className="sp-input"
            value={clientId}
            data-autofocus
            onChange={(e) => {
              setClientId(e.target.value);
              setJobId('');
            }}
          >
            <option value="">{clients.data ? 'Choose…' : 'Loading…'}</option>
            {allClients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        {clientJobs.length > 0 && (
          <Field label="Job (optional)" error={errors.jobId}>
            <select className="sp-input" value={jobId} onChange={(e) => setJobId(e.target.value)}>
              <option value="">No job</option>
              {clientJobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.name}
                </option>
              ))}
            </select>
          </Field>
        )}
      </div>
      {adding ? (
        <NewClient
          onAdded={(c) => {
            setAdded((a) => [...a, c]);
            setClientId(c.id);
            setAdding(false);
          }}
          onCancel={() => setAdding(false)}
        />
      ) : (
        <button type="button" className="sp-button sp-ghost sp-sm add-client" onClick={() => setAdding(true)}>
          <Icon name="plus" />
          Add new client
        </button>
      )}
      <div className="sp-grid">
        <Field label="Issue date" error={errors.issueDate}>
          <input className="sp-input" type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
        </Field>
        {kind === 'invoice' && (
          <Field label="Due date" hint="Leave blank for 30 days after the issue date." error={errors.dueDate}>
            <input className="sp-input" type="date" value={dueDate} min={issueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
        )}
      </div>

      <fieldset className="lines">
        <legend>Line items</legend>
        {lines.map((l, i) => (
          <div className="line" key={l.key} role="group" aria-label={`Line ${i + 1}`}>
            <Field label="Description" error={errors[`d${l.key}`]}>
              <input className="sp-input" value={l.description} maxLength={500} onChange={(e) => setLine(l.key, { description: e.target.value })} />
            </Field>
            <Field label="Quantity" error={errors[`q${l.key}`]}>
              <input className="sp-input" inputMode="decimal" value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value })} />
            </Field>
            <Field label="Unit price" error={errors[`p${l.key}`]}>
              <input className="sp-input" inputMode="decimal" placeholder="0.00" value={l.price} onChange={(e) => setLine(l.key, { price: e.target.value })} />
            </Field>
            {lines.length > 1 && (
              <button
                type="button"
                className="sp-button sp-ghost sp-square"
                aria-label={`Remove line ${i + 1}`}
                onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
              >
                <Icon name="trash2" />
              </button>
            )}
          </div>
        ))}
        <button type="button" className="sp-button sp-secondary sp-sm" onClick={() => setLines((ls) => [...ls, blankLine(nextKey.current++)])}>
          <Icon name="plus" />
          Add line
        </button>
      </fieldset>

      <Field label="Notes (optional)" hint={`Shown to the client on the ${word}.`} error={errors.notes}>
        <textarea className="sp-input" rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>

      {isGstOnly(taxProvince) && <Notice tone="warning">{GST_ONLY_NOTICE}</Notice>}
      {preview ? (
        <SavedTotals d={preview} />
      ) : (
        <div className="sp-panel sp-row estimate">
          <div>
            <b>Subtotal · CAD</b>
            <small>Choose a client and fill in each line to see the tax and total.</small>
          </div>
          {estimate === null ? (
            <output className="sp-push">These amounts are too large.</output>
          ) : (
            <output className="sp-push sp-heading sp-num">{formatCents(estimate)}</output>
          )}
        </div>
      )}
      {problem && (
        <Notice tone="negative" alert>
          {problem}
        </Notice>
      )}
      <div className="sp-row">
        <button type="button" className="sp-button sp-secondary" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="sp-button sp-push" aria-busy={busy} disabled={busy}>
          {doc && doc.status !== 'draft' ? 'Save changes' : 'Save draft'}
        </button>
      </div>
    </form>
  );
}

/** Subtotal, tax and total exactly as the server returned them. */
export function SavedTotals({ d }: { d: Totals }) {
  return (
    <dl className="sp-panel totals">
      <div>
        <dt>Subtotal</dt>
        <dd className="sp-num">{formatCents(d.subtotalCents)}</dd>
      </div>
      <div>
        <dt>{taxLine(d)}</dt>
        <dd className="sp-num">{formatCents(d.taxCents)}</dd>
      </div>
      <div className="grand">
        <dt>Total · CAD</dt>
        <dd className="sp-num">{formatCents(d.totalCents)}</dd>
      </div>
    </dl>
  );
}

// Adds a client without leaving the editor: name, and optionally email and province.
function NewClient({ onAdded, onCancel }: { onAdded: (c: Contact) => void; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [province, setProvince] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  async function add() {
    if (busy) return;
    if (!name.trim()) {
      setErrors({ name: 'Enter the client’s name.' });
      return;
    }
    setErrors({});
    setProblem('');
    setBusy(true);
    try {
      onAdded(
        await api<Contact>('/api/contacts', {
          method: 'POST',
          body: { name: name.trim(), type: 'client', ...(email.trim() ? { email: email.trim() } : {}), ...(province ? { province } : {}) },
        }),
      );
    } catch (e) {
      if (e instanceof ApiError && e.field === 'email') setErrors({ email: 'Enter a valid email address.' });
      else if (e instanceof ApiError && e.field === 'name') setErrors({ name: 'Enter the client’s name (up to 200 characters).' });
      else setProblem(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  // Not a nested <form>: Enter in these fields adds the client, not the invoice.
  return (
    <div className="sp-panel sp-stack" role="group" aria-label="New client">
      <div className="sp-grid">
        <Field label="Client name" error={errors.name}>
          <input
            className="sp-input"
            value={name}
            maxLength={200}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void add();
              }
            }}
          />
        </Field>
        <Field label="Email (optional)" error={errors.email}>
          <input className="sp-input" type="email" value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Province (optional)" hint="Where the work is. Blank means your own province.">
          <select className="sp-input" value={province} onChange={(e) => setProvince(e.target.value)}>
            <option value="">Same as my business</option>
            {Object.entries(PROVINCE_NAMES).map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {problem && <Notice tone="negative">{problem}</Notice>}
      <div className="sp-row">
        <button type="button" className="sp-button sp-ghost sp-sm" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="sp-button sp-secondary sp-sm sp-push" aria-busy={busy} disabled={busy} onClick={add}>
          Add client
        </button>
      </div>
    </div>
  );
}
