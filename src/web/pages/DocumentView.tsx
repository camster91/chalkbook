import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { GST_ONLY_NOTICE } from '../../shared/notices';
import { api, ApiError, errorMessage } from '../api';
import { todayFor, useCompany } from '../company';
import { AiBadge, StatusBadge } from '../components/Badge';
import { Confirm } from '../components/Confirm';
import { Dialog, useDialogClose, useFormChanges } from '../components/Dialog';
import { DownloadLink } from '../components/DownloadLink';
import { Field } from '../components/Field';
import { HistoryButton } from '../components/History';
import { Icon } from '../components/Icon';
import { Notice } from '../components/Notice';
import { useToast } from '../components/Toast';
import { longDate } from '../dates';
import { Problem, unconfirmed, useBusy, useLoad, useTitle } from '../hooks';
import { METHOD_LABELS } from '../labels';
import { isGstOnly } from '../provinces';
import { formatCents, parseDollars } from '../money';
import { centsToInput, formatDecimal, type Doc, type Payment } from '../types';
import { DocumentEditor, SavedTotals } from './DocumentEditor';
import { ProblemNotice, SendDialog, sendTotals, taxChangedText } from './SendDialog';

const kindWord = (d: Doc) => (d.kind === 'invoice' ? 'Invoice' : 'Quote');

// One quote or invoice. A draft can be edited; once sent an invoice is read-only, and the only
// changes are payments and Void (which needs zero payments).
// Keyed on the id, so moving to another invoice (search, notifications, Turn into invoice) starts
// fresh: no notice, dialog or Restore button carries over from the last one.
export function DocumentView() {
  const { id = '' } = useParams();
  return <DocumentPage key={id} id={id} />;
}

function DocumentPage({ id }: { id: string }) {
  const navigate = useNavigate();
  const toast = useToast();
  const res = useLoad<Doc>(`/api/documents/${encodeURIComponent(id)}`);
  const [open, setOpen] = useState<'edit' | 'send' | 'void' | 'pay' | 'delete' | null>(null);
  const [removing, setRemoving] = useState<Payment | null>(null);
  const [removed, setRemoved] = useState<Payment | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, run] = useBusy();
  const [copyBox, setCopyBox] = useState(false);
  const d = res.data;
  useTitle(d ? `${kindWord(d)} ${d.number}` : 'Invoice', APP_NAME);

  if (res.error && res.status === 404) {
    return (
      <Notice tone="info">
        This invoice or quote was not found. It may have been deleted. <Link to="/invoices">Back to invoices</Link>
      </Notice>
    );
  }
  if (res.error) return <Problem text={res.error} retry={res.retry} />;
  if (!d || d.id !== id) return <div className="sp-skeleton" style={{ height: 200 }} role="status" aria-label="Loading" />;

  const link = `${window.location.origin}/d/${d.publicToken}`;
  const isInvoice = d.kind === 'invoice';
  const editable = isInvoice ? d.status === 'draft' : d.status === 'draft' || d.status === 'sent';
  const canPay = isInvoice && (d.status === 'sent' || d.status === 'partial');
  const canVoid = isInvoice && (d.status === 'draft' || d.status === 'sent') && d.paidCents === 0;
  const payments = d.payments ?? [];
  const held = (d.heldDeposits ?? []).reduce((n, x) => n + x.amountCents, 0);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      toast('Client link copied.');
    } catch {
      // The browser would not copy: show the link in a field to copy by hand.
      setCopyBox(true);
    }
  }

  const convert = () =>
    run(async () => {
      setProblem('');
      try {
        const inv = await api<Doc>(`/api/documents/${d!.id}/convert`, { method: 'POST', body: {} });
        toast(`Draft invoice ${inv.number} created from ${d!.number}.`);
        navigate(`/invoices/${inv.id}`);
      } catch (e) {
        setProblem(e instanceof ApiError && e.error === 'must_register_gst' && typeof e.body?.message === 'string' ? e.body.message : errorMessage(e));
      }
    });

  const restore = (p: Payment) =>
    run(async () => {
      setProblem('');
      try {
        await api(`/api/payments/${p.id}/restore`, { method: 'POST', body: {} });
        setRemoved(null);
        toast('Payment restored.');
        res.retry();
      } catch (e) {
        setProblem(e instanceof ApiError && e.error === 'over_balance' ? 'This payment no longer fits the balance, so it cannot be restored.' : errorMessage(e));
      }
    });

  return (
    <>
      <Link to={d.kind === 'quote' ? '/invoices?tab=quotes' : '/invoices'} className="link back">
        <Icon name="arrow-left" />
        {d.kind === 'quote' ? 'Quotes' : 'Invoices'}
      </Link>
      <div className="intro">
        <div>
          <h1>
            {kindWord(d)} {d.number}
          </h1>
          <div className="sp-row" style={{ marginTop: 8 }}>
            <StatusBadge status={d.displayStatus} />
            {unconfirmed(d) && <AiBadge />}
            <span className="muted">{d.clientName}</span>
          </div>
        </div>
        <div className="actions wrap-actions">
          {editable && (
            <button type="button" className="sp-button sp-secondary" onClick={() => setOpen('edit')}>
              <Icon name="pencil" />
              Edit
            </button>
          )}
          {d.status === 'draft' && (
            <button type="button" className="sp-button" onClick={() => setOpen('send')}>
              Send to client
            </button>
          )}
          {!isInvoice && editable && (
            <button type="button" className="sp-button" onClick={convert} disabled={busy} aria-busy={busy}>
              Turn into invoice
            </button>
          )}
          {canPay && (
            <button type="button" className="sp-button" onClick={() => setOpen('pay')}>
              <Icon name="banknote" />
              Record payment
            </button>
          )}
          {d.status !== 'draft' && d.status !== 'void' && (
            <button type="button" className="sp-button sp-secondary" onClick={copyLink}>
              <Icon name="link" />
              Copy client link
            </button>
          )}
          <DownloadLink href={`/api/documents/${d.id}/pdf`} onError={setProblem}>
            <Icon name="download" />
            Download PDF
          </DownloadLink>
        </div>
      </div>

      <div className="notices">
        {copyBox && (
          <Notice tone="info">
            <Field label="Client link" hint="Copy it and send it to your client.">
              <input className="sp-input" readOnly value={link} onFocus={(e) => e.target.select()} />
            </Field>
          </Notice>
        )}
        {problem && (
          <Notice tone="negative" alert>
            {problem}
          </Notice>
        )}
        {removed && (
          <Notice tone="info">
            The {formatCents(removed.amountCents)} payment was removed.{' '}
            <button type="button" className="sp-button sp-secondary sp-sm" onClick={() => restore(removed)} disabled={busy} aria-busy={busy}>
              Restore it
            </button>
          </Notice>
        )}
        {taxChangedText(d) && <Notice tone="info">{taxChangedText(d)}</Notice>}
        {d.status === 'draft' && d.sendPreview?.problem && <ProblemNotice problem={d.sendPreview.problem} />}
        {held > 0 && (
          <Notice tone="info">
            {d.status === 'draft' ? (
              `Deposit held: ${formatCents(held)} — you can apply it when you send`
            ) : (
              <>
                Deposit held: {formatCents(held)}. <Link to="/invoices?tab=deposits">Apply it on the Deposits page</Link>.
              </>
            )}
          </Notice>
        )}
        {unconfirmed(d) && (
          <Notice tone="info">
            An AI app added this {d.kind}. Check it, then OK it on the <Link to="/to-confirm">AI entries page</Link>.
          </Notice>
        )}
      </div>

      <div className="doc-grid">
        <section className="card" aria-label={`${kindWord(d)} details`}>
          <dl className="facts">
            <div>
              <dt>Client</dt>
              <dd>{d.clientName}</dd>
            </div>
            <div>
              <dt>Issued</dt>
              <dd>{longDate(d.issueDate)}</dd>
            </div>
            {d.dueDate && (
              <div>
                <dt>{isInvoice ? 'Due' : 'Valid until'}</dt>
                <dd>{longDate(d.dueDate)}</dd>
              </div>
            )}
          </dl>
          <div className="sp-scroll" role="region" aria-label="Line items" tabIndex={0}>
            <table className="sp-table lines-table">
              <thead>
                <tr>
                  <th scope="col">Description</th>
                  <th scope="col" className="sp-num">Qty</th>
                  <th scope="col" className="sp-num">Unit price</th>
                  <th scope="col" className="sp-num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {(d.lines ?? []).map((l, i) => (
                  <tr key={i}>
                    <td className="wrap-cell" data-label="Description">{l.description}</td>
                    <td className="sp-num" data-label="Qty">{formatDecimal(l.qtyHundredths, 2)}</td>
                    <td className="sp-num" data-label="Unit price">{formatCents(l.unitCents)}</td>
                    <td className="sp-num" data-label="Amount">{formatCents(l.lineCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {d.notes && <p className="doc-notes">{d.notes}</p>}
        </section>

        <aside className="sp-stack">
          {isGstOnly(d.taxProvince) && <Notice tone="warning">{GST_ONLY_NOTICE}</Notice>}
          <SavedTotals d={d.status === 'draft' ? sendTotals(d) : d} />
          {isInvoice && d.status !== 'draft' && d.status !== 'void' && (
            <dl className="sp-panel totals">
              <div>
                <dt>Paid</dt>
                <dd className="sp-num">{formatCents(d.paidCents)}</dd>
              </div>
              <div className="grand">
                <dt>Balance</dt>
                <dd className="sp-num">{formatCents(d.balanceCents)}</dd>
              </div>
            </dl>
          )}
          {isInvoice && payments.length > 0 && (
            <section className="card" aria-labelledby="payments-title">
              <h2 id="payments-title" className="card-title">
                Payments
              </h2>
              {payments.map((p) => (
                <div className="entry" key={p.id}>
                  <div>
                    {formatCents(p.amountCents)}
                    <small>
                      {longDate(p.paidDate)} · {METHOD_LABELS[p.method] ?? p.method}
                      {p.fromDeposit ? ' · From a deposit' : ''}
                    </small>
                    {unconfirmed(p) && <AiBadge />}
                  </div>
                  {!p.fromDeposit && (
                    <button type="button" className="sp-button sp-ghost sp-sm sp-push" onClick={() => setRemoving(p)}>
                      Remove
                    </button>
                  )}
                </div>
              ))}
            </section>
          )}
          <div className="sp-row">
            <HistoryButton entity="document" id={d.id} />
            {canVoid && (
              <button type="button" className="sp-button sp-ghost sp-push danger-text" onClick={() => setOpen('void')}>
                Void
              </button>
            )}
            {d.status === 'draft' && (
              <button type="button" className={`sp-button sp-ghost danger-text${canVoid ? '' : ' sp-push'}`} onClick={() => setOpen('delete')}>
                Delete draft
              </button>
            )}
          </div>
          {isInvoice && d.status === 'partial' && <p className="muted small">To void this invoice, remove its payments first.</p>}
        </aside>
      </div>

      <DocumentEditor open={open === 'edit'} kind={d.kind} doc={d} onClose={() => setOpen(null)} onSaved={() => res.retry()} />
      <SendDialog open={open === 'send'} d={d} onClose={() => setOpen(null)} onSent={() => res.retry()} />
      <Confirm
        open={open === 'void'}
        title={`Void ${d.number}?`}
        action="Void invoice"
        danger
        onClose={() => setOpen(null)}
        onConfirm={async () => {
          await api(`/api/documents/${d.id}/void`, { method: 'POST', body: {} });
          toast(`${d.number} is void.`);
          res.retry();
        }}
        problem={(e) => (e instanceof ApiError && e.error === 'has_payments' ? 'This invoice has payments. Remove them first.' : errorMessage(e))}
      >
        {d.status === 'draft'
          ? `${d.number} for ${d.clientName} (${formatCents(d.totalCents)}) will be marked void. It was never sent, so no totals change. This cannot be undone.`
          : `${d.number} for ${d.clientName} (${formatCents(d.totalCents)}) will be marked void. It stops counting as money owed to you and drops out of your GST/HST summary. This cannot be undone.`}
      </Confirm>
      <Confirm
        open={open === 'delete'}
        title={`Delete draft ${d.number}?`}
        action="Delete draft"
        danger
        onClose={() => setOpen(null)}
        onConfirm={async () => {
          await api(`/api/documents/${d.id}`, { method: 'DELETE' });
          toast(`${d.number} deleted.`);
          navigate('/invoices');
        }}
      >
        {`Draft ${d.number} for ${d.clientName} (${formatCents(d.totalCents)}) will be deleted. It was never sent, so no totals change. This cannot be undone.`}
      </Confirm>
      <Confirm
        open={removing !== null}
        title="Remove this payment?"
        action="Remove payment"
        danger
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          const p = removing!;
          await api(`/api/payments/${p.id}`, { method: 'DELETE' });
          setRemoved(p);
          res.retry();
        }}
      >
        {removing &&
          `The ${formatCents(removing.amountCents)} payment from ${longDate(removing.paidDate)} stops counting, and the balance on ${d.number} goes back up. You can restore it afterwards.`}
      </Confirm>
      <PaymentDialog open={open === 'pay'} d={d} onClose={() => setOpen(null)} onPaid={() => res.retry()} />
    </>
  );
}

// "Record payment": records a payment, the balance by default. Part payments are fine.
function PaymentDialog({ open, d, onClose, onPaid }: { open: boolean; d: Doc; onClose: () => void; onPaid: () => void }) {
  return (
    <Dialog open={open} title={`Record a payment on ${d.number}`} onClose={onClose}>
      {open && <PaymentForm d={d} onClose={onClose} onPaid={onPaid} />}
    </Dialog>
  );
}

function PaymentForm({ d, onClose, onPaid }: { d: Doc; onClose: () => void; onPaid: () => void }) {
  const company = useCompany();
  const toast = useToast();
  const [amount, setAmount] = useState(centsToInput(d.balanceCents));
  const [date, setDate] = useState(todayFor(company));
  const [method, setMethod] = useState('etransfer');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  useFormChanges([amount, date, method], busy);
  const cancel = useDialogClose(onClose);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const cents = parseDollars(amount);
    const found: Record<string, string> = {};
    if (!cents) found.amount = 'Enter the amount paid, like 250 or 250.50.';
    else if (cents > d.balanceCents) found.amount = `That is more than the balance of ${formatCents(d.balanceCents)}.`;
    if (!date) found.date = 'Enter the date it was paid.';
    setErrors(found);
    setProblem('');
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      await api(`/api/documents/${d.id}/payments`, { method: 'POST', body: { amountCents: cents, paidDate: date, method } });
      toast(`Payment of ${formatCents(cents!)} recorded.`);
      onPaid();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.error === 'over_balance') setErrors({ amount: 'That is more than the balance left on this invoice.' });
      // Usually another tab or person paid it first; reload so the page shows it.
      else if (err instanceof ApiError && err.error === 'invalid_status') {
        setProblem('This invoice was already paid or voided, so no payment was saved.');
        onPaid();
      } else if (err instanceof ApiError && err.field === 'paidDate') setErrors({ date: 'Enter a valid date.' });
      else setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="sp-stack" style={{ gap: 16 }} noValidate onSubmit={submit}>
      <Field label="Amount (CAD)" hint={`Balance ${formatCents(d.balanceCents)}`} error={errors.amount}>
        <input className="sp-input" inputMode="decimal" value={amount} data-autofocus onChange={(e) => setAmount(e.target.value)} />
      </Field>
      <Field label="Date paid" error={errors.date}>
        <input className="sp-input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <Field label="How it was paid">
        <select className="sp-input" value={method} onChange={(e) => setMethod(e.target.value)}>
          {Object.entries(METHOD_LABELS).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      {problem && (
        <Notice tone="negative" alert>
          {problem}
        </Notice>
      )}
      <div className="sp-row">
        <button type="button" className="sp-button sp-secondary" onClick={cancel}>
          Cancel
        </button>
        <button type="submit" className="sp-button sp-push" aria-busy={busy} disabled={busy}>
          Record payment
        </button>
      </div>
    </form>
  );
}
