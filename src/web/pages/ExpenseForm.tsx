import { useEffect, useState, type FormEvent } from 'react';
import { APP_NAME } from '../../shared/brand';
import { api, ApiError, errorMessage } from '../api';
import { todayFor, useCompany } from '../company';
import { AiBadge } from '../components/Badge';
import { Confirm } from '../components/Confirm';
import { Dialog } from '../components/Dialog';
import { Field } from '../components/Field';
import { HistoryButton } from '../components/History';
import { Icon } from '../components/Icon';
import { Notice } from '../components/Notice';
import { useBusy, useLoad } from '../hooks';
import { CATEGORY_LABELS } from '../labels';
import { formatCents, parseDollars } from '../money';
import { shrinkImage } from '../shrinkImage';
import { centsToInput, type Contact, type Expense, type Job } from '../types';
import { UnsavedGuard, useGuardedClose } from '../unsaved';

export const FLAG_TEXT = {
  needs_gst_number: 'Add the seller’s GST/HST number to claim this tax back.',
  possible_duplicate: 'This looks like a receipt you already entered.',
} as const;

const GST_NUMBER = /^\d{9}RT\d{4}$/;
type Errors = Record<string, string>;

/** Plain words for a refused receipt upload (the server sends only a code). */
export function receiptProblem(status: number, error: string): string {
  if (error === 'storage_full') return 'Your receipt storage is full (1 GB). Remove old receipts you no longer need.';
  if (status === 413) return 'This photo is too large. Photos can be up to 2 MB.';
  if (status === 415) return `${APP_NAME} could not read this file as a photo. Use a JPEG or PNG.`;
  if (status === 0) return 'Could not reach the server. Check your connection and try again.';
  return 'The photo could not be saved. Try again.';
}

// The body is the shrunk JPEG itself, not JSON.
async function uploadReceipt(id: string, blob: Blob): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/expenses/${id}/receipt`, {
      method: 'PUT',
      body: blob,
      headers: { 'content-type': 'image/jpeg', accept: 'application/json' },
      credentials: 'same-origin',
    });
  } catch {
    throw new Error(receiptProblem(0, 'network'));
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(receiptProblem(res.status, data?.error ?? ''));
  }
}

const SERVER_FIELD: Record<string, [string, string]> = {
  expenseDate: ['date', 'Enter a valid date.'],
  category: ['category', 'Choose a category.'],
  totalCents: ['total', 'Enter the total, like 45.20.'],
  taxPaidCents: ['tax', 'The tax cannot be more than the total.'],
  sellerName: ['seller', 'The seller name can be up to 200 characters.'],
  sellerGstNumber: ['sellerGst', 'Use the full number, like 123456789RT0001.'],
  jobId: ['jobId', 'Choose a job from the list.'],
  paidToContactId: ['paidTo', 'Choose a subcontractor from the list.'],
};

// "Snap receipt": a photo (optional), what was paid and to whom. Opens full screen on phones.
export function ExpenseForm({
  open,
  expense,
  onClose,
  onSaved,
  onRemoved,
}: {
  open: boolean;
  expense?: Expense;
  onClose: () => void;
  onSaved: (e: Expense) => void;
  onRemoved?: (e: Expense) => void;
}) {
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!open) setDirty(false);
  }, [open]);
  const close = useGuardedClose(dirty, onClose);
  return (
    <Dialog open={open} title={expense ? 'Expense' : 'Snap receipt'} onClose={close} full>
      {open && <Form expense={expense} onClose={onClose} onCancel={close} onDirty={setDirty} onSaved={onSaved} onRemoved={onRemoved} />}
    </Dialog>
  );
}

function Form({
  expense,
  onClose,
  onCancel,
  onDirty,
  onSaved,
  onRemoved,
}: {
  expense?: Expense;
  onClose: () => void;
  onCancel: () => void;
  onDirty: (dirty: boolean) => void;
  onSaved: (e: Expense) => void;
  onRemoved?: (e: Expense) => void;
}) {
  const company = useCompany();
  const jobs = useLoad<Job[]>('/api/jobs');
  const subs = useLoad<Contact[]>('/api/contacts?type=sub');
  // After a save whose photo failed, further saves update that same expense.
  const [current, setCurrent] = useState<Expense | undefined>(expense);
  const [date, setDate] = useState(expense?.expenseDate ?? todayFor(company));
  const [total, setTotal] = useState(expense ? centsToInput(expense.totalCents) : '');
  const [tax, setTax] = useState(expense && expense.taxPaidCents > 0 ? centsToInput(expense.taxPaidCents) : '');
  const [seller, setSeller] = useState(expense?.sellerName ?? '');
  const [sellerGst, setSellerGst] = useState(expense?.sellerGstNumber ?? '');
  const [category, setCategory] = useState(expense?.category ?? '');
  const [jobId, setJobId] = useState(expense?.jobId ?? '');
  const [paidTo, setPaidTo] = useState(expense?.paidToContactId ?? '');
  const [personal, setPersonal] = useState(expense?.paidPersonally ?? false);
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [addedSubs, setAddedSubs] = useState<Contact[]>([]);
  // Open straight away when the expense already has something in these fields.
  const [more, setMore] = useState(
    () => !!expense && (!!expense.sellerName || !!expense.sellerGstNumber || !!expense.jobId || expense.paidPersonally || expense.flags.length > 0),
  );
  const [newSub, setNewSub] = useState<string | null>(null);
  const allSubs = [...(subs.data ?? []), ...addedSubs];
  // Unsaved changes: anything typed or picked since the form opened.
  const snapshot = JSON.stringify([date, total, tax, seller, sellerGst, category, jobId, paidTo, personal, photo !== null]);
  const [initial] = useState(snapshot);
  const dirty = snapshot !== initial;
  useEffect(() => onDirty(dirty), [dirty, onDirty]);

  const [adding, runAdd] = useBusy();
  const addSub = () =>
    runAdd(async () => {
      const name = (newSub ?? '').trim();
      if (!name) {
        setErrors((e) => ({ ...e, newSub: 'Enter the subcontractor’s name.' }));
        return;
      }
      try {
        const c = await api<Contact>('/api/contacts', { method: 'POST', body: { name, type: 'sub' } });
        setAddedSubs((a) => [...a, c]);
        setPaidTo(c.id);
        setNewSub(null);
        setErrors((e) => ({ ...e, newSub: '' }));
      } catch (err) {
        setErrors((e) => ({ ...e, newSub: errorMessage(err) }));
      }
    });

  useEffect(() => () => {
    if (photo) URL.revokeObjectURL(photo.url);
  }, [photo]);

  async function pick(file: File | undefined) {
    setErrors((e) => ({ ...e, photo: '' }));
    if (!file) return;
    try {
      const blob = await shrinkImage(file);
      setPhoto({ blob, url: URL.createObjectURL(blob) });
    } catch {
      setPhoto(null);
      setErrors((e) => ({ ...e, photo: `${APP_NAME} could not read this file as a photo. Use a JPEG or PNG.` }));
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const totalCents = parseDollars(total);
    const taxCents = tax.trim() === '' ? 0 : parseDollars(tax);
    const gst = sellerGst.replace(/\s+/g, '').toUpperCase();
    const found: Errors = {};
    if (!date) found.date = 'Enter the date on the receipt.';
    if (!totalCents) found.total = 'Enter the total, like 45.20.';
    if (taxCents === null) found.tax = 'Enter the GST/HST paid, like 5.20, or leave it blank.';
    else if (totalCents && taxCents > totalCents) found.tax = 'The tax cannot be more than the total.';
    if (gst && !GST_NUMBER.test(gst)) found.sellerGst = 'Use the full number, like 123456789RT0001.';
    if (!category) found.category = 'Choose a category.';
    setErrors(found);
    setProblem('');
    if (found.date || found.sellerGst) setMore(true);
    if (Object.keys(found).length) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.sp-dialog [aria-invalid="true"]')?.focus());
      return;
    }
    const body = {
      expenseDate: date,
      category,
      totalCents,
      taxPaidCents: taxCents,
      sellerName: seller.trim() || null,
      sellerGstNumber: gst || null,
      jobId: jobId || null,
      paidToContactId: paidTo || null,
      paidPersonally: personal,
    };
    setBusy(true);
    let saved: Expense;
    try {
      saved = current
        ? await api<Expense>(`/api/expenses/${current.id}`, { method: 'PATCH', body })
        : await api<Expense>('/api/expenses', { method: 'POST', body });
    } catch (err) {
      const f = err instanceof ApiError && err.field ? SERVER_FIELD[err.field] : undefined;
      if (f) {
        if (['date', 'seller', 'sellerGst', 'jobId'].includes(f[0])) setMore(true);
        setErrors({ [f[0]]: f[1] });
      }
      else setProblem(err instanceof ApiError && err.error === 'removed' ? 'This expense was removed.' : errorMessage(err));
      setBusy(false);
      return;
    }
    setCurrent(saved);
    if (photo) {
      try {
        await uploadReceipt(saved.id, photo.blob);
        saved = { ...saved, hasReceipt: true };
      } catch (err) {
        setProblem(`The expense is saved, but the photo is not. ${(err as Error).message}`);
        onSaved(saved);
        setBusy(false);
        return;
      }
    }
    setBusy(false);
    onDirty(false);
    onSaved(saved);
    onClose();
  }

  return (
    <form className="sp-stack editor" noValidate onSubmit={submit}>
      <UnsavedGuard when={dirty && !busy} />
      {current && (current.flags.length > 0 || current.confirmedAt === null) && (
        <div className="notices" style={{ marginBottom: 0 }}>
          {current.confirmedAt === null && (
            <div>
              <AiBadge />
            </div>
          )}
          {current.flags.map((f) => (
            <Notice key={f} tone="warning">
              {FLAG_TEXT[f]}
            </Notice>
          ))}
        </div>
      )}
      <div className="receipt-pick">
        <Field label={photo || current?.hasReceipt ? 'Replace receipt photo' : 'Receipt photo'} hint="Optional. Take a photo or choose one you already have." error={errors.photo}>
          <input className="sp-input" type="file" accept="image/*" onChange={(e) => pick(e.target.files?.[0])} />
        </Field>
        {photo && <img src={photo.url} alt="The receipt you chose" />}
        {current?.hasReceipt && !photo && (
          <a href={`/api/expenses/${current.id}/receipt`} target="_blank" rel="noopener" className="sp-button sp-ghost sp-sm">
            <Icon name="paperclip" />
            View receipt
          </a>
        )}
      </div>
      {/* What every receipt needs first; the rest waits under More details (short on a phone). */}
      <div className="sp-grid">
        <Field label="Total paid (CAD)" hint="Including tax" error={errors.total}>
          <input className="sp-input" inputMode="decimal" placeholder="0.00" value={total} data-autofocus onChange={(e) => setTotal(e.target.value)} />
        </Field>
        <Field label="GST/HST paid" hint="From the receipt. Blank if none." error={errors.tax}>
          <input className="sp-input" inputMode="decimal" placeholder="0.00" value={tax} onChange={(e) => setTax(e.target.value)} />
        </Field>
        <Field label="Category" error={errors.category}>
          <select className="sp-input" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">Choose…</option>
            {Object.entries(CATEGORY_LABELS).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="sp-grid">
        <Field
          label="Paid to (subcontractor)"
          hint={category === 'subcontractors' && !paidTo ? undefined : 'Only for payments to a subcontractor. Counts toward their yearly T5018 total.'}
          error={errors.paidTo}
        >
          <select className="sp-input" value={paidTo} onChange={(e) => setPaidTo(e.target.value)}>
            <option value="">Not a subcontractor</option>
            {allSubs.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {category === 'subcontractors' && !paidTo && (
        <Notice tone="warning">Choose who you paid, so it counts toward their T5018 slip. Not listed? Add them below.</Notice>
      )}
      {newSub === null ? (
        <button type="button" className="sp-button sp-ghost sp-sm add-client" onClick={() => setNewSub('')}>
          <Icon name="plus" />
          Add a subcontractor
        </button>
      ) : (
        <div className="sp-panel sp-row" role="group" aria-label="New subcontractor" style={{ alignItems: 'flex-end' }}>
          <Field label="Subcontractor name" error={errors.newSub}>
            <input
              className="sp-input"
              value={newSub}
              maxLength={200}
              autoFocus
              onChange={(e) => setNewSub(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void addSub();
                }
              }}
            />
          </Field>
          <button type="button" className="sp-button sp-ghost sp-sm" onClick={() => setNewSub(null)}>
            Cancel
          </button>
          <button type="button" className="sp-button sp-secondary sp-sm" onClick={addSub} disabled={adding} aria-busy={adding}>
            Add
          </button>
        </div>
      )}
      {!more ? (
        <button type="button" className="sp-button sp-ghost sp-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setMore(true)}>
          More details (date, seller, job)
        </button>
      ) : (
        <>
          <div className="sp-grid">
            <Field label="Date" error={errors.date}>
              <input className="sp-input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            {(jobs.data?.length ?? 0) > 0 && (
              <Field label="Job (optional)" error={errors.jobId}>
                <select className="sp-input" value={jobId} onChange={(e) => setJobId(e.target.value)}>
                  <option value="">No job</option>
                  {jobs.data!.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
          <div className="sp-grid">
            <Field label="Seller (optional)" error={errors.seller}>
              <input className="sp-input" value={seller} maxLength={200} onChange={(e) => setSeller(e.target.value)} />
            </Field>
            <Field label="Seller’s GST/HST number (optional)" hint="Needed to claim the tax back on larger receipts." error={errors.sellerGst}>
              <input className="sp-input" value={sellerGst} maxLength={20} onChange={(e) => setSellerGst(e.target.value)} />
            </Field>
          </div>
          <label className="sp-choice">
            <input type="checkbox" checked={personal} onChange={(e) => setPersonal(e.target.checked)} />I paid with my own money
          </label>
        </>
      )}
      {current && current.itcCents > 0 && (
        <p className="muted">Tax you can claim back: {formatCents(current.itcCents)}</p>
      )}
      {problem && (
        <Notice tone="negative" alert>
          {problem}
        </Notice>
      )}
      <div className="sp-row">
        {current && <HistoryButton entity="expense" id={current.id} />}
        {current && onRemoved && (
          <button type="button" className="sp-button sp-ghost danger-text" onClick={() => setRemoving(true)}>
            Remove
          </button>
        )}
        <button type="button" className="sp-button sp-secondary sp-push" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="sp-button" aria-busy={busy} disabled={busy}>
          Save expense
        </button>
      </div>
      {current && onRemoved && (
        <Confirm
          open={removing}
          title="Remove this expense?"
          action="Remove expense"
          danger
          onClose={() => setRemoving(false)}
          onConfirm={async () => {
            await api(`/api/expenses/${current.id}`, { method: 'DELETE' });
            onRemoved(current);
            onClose();
          }}
        >
          The {formatCents(current.totalCents)} expense{current.sellerName ? ` from ${current.sellerName}` : ''} stops counting in your
          totals. You can restore it afterwards; its photo is kept for 30 days.
        </Confirm>
      )}
    </form>
  );
}
