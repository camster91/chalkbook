import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, ApiError, errorMessage } from '../api';
import { todayFor, useCompany } from '../company';
import { AiBadge } from '../components/Badge';
import { Confirm } from '../components/Confirm';
import { Dialog, useDialogClose, useFormChanges } from '../components/Dialog';
import { EmptyState } from '../components/EmptyState';
import { Field } from '../components/Field';
import { Icon } from '../components/Icon';
import { Notice } from '../components/Notice';
import { useToast } from '../components/Toast';
import { longDate } from '../dates';
import { Problem, unconfirmed, useBusy, useLoad } from '../hooks';
import { METHOD_LABELS } from '../labels';
import { formatCents, parseDollars } from '../money';
import type { Contact, Deposit, Doc, Job } from '../types';

// Money a client paid before there was an invoice. Held deposits count in no figure until they
// are applied to an invoice, which turns them into a payment on it.
export function Deposits() {
  const toast = useToast();
  const deposits = useLoad<Deposit[]>('/api/deposits');
  const clients = useLoad<Contact[]>('/api/contacts?type=client');
  const invoices = useLoad<Doc[]>('/api/documents?kind=invoice');
  const jobs = useLoad<Job[]>('/api/jobs');
  const jobName = (id: string | null) => (id ? jobs.data?.find((j) => j.id === id)?.name : undefined);
  const [adding, setAdding] = useState(false);
  const [applying, setApplying] = useState<Deposit | null>(null);
  const [removing, setRemoving] = useState<Deposit | null>(null);
  const [removed, setRemoved] = useState<Deposit | null>(null);
  const [problem, setProblem] = useState('');

  const name = (id: string) => clients.data?.find((c) => c.id === id)?.name ?? 'Client';
  const invoice = (id: string | null) => invoices.data?.find((d) => d.id === id);
  const reload = () => {
    deposits.retry();
    invoices.retry();
  };

  const [restoring, runRestore] = useBusy();
  const restore = (d: Deposit) =>
    runRestore(async () => {
      setProblem('');
      try {
        await api(`/api/deposits/${d.id}/restore`, { method: 'POST', body: {} });
        setRemoved(null);
        toast('Deposit restored.');
        reload();
      } catch (e) {
        setProblem(errorMessage(e));
      }
    });

  // Without the clients, invoices and jobs, names and Apply would be wrong: say so and offer again.
  const failed = [deposits, clients, invoices, jobs].find((l) => l.error);
  if (failed) return <Problem text={failed.error} retry={failed.retry} />;
  if (!deposits.data) return <div className="sp-skeleton" />;
  const list = deposits.data;

  return (
    <div className="sp-stack">
      <div className="sp-row">
        <p className="muted">A deposit counts as income once you apply it to an invoice.</p>
        <button type="button" className="sp-button sp-secondary sp-push" onClick={() => setAdding(true)}>
          <Icon name="plus" />
          Record deposit
        </button>
      </div>
      {problem && (
        <Notice tone="negative" alert>
          {problem}
        </Notice>
      )}
      {removed && (
        <Notice tone="info">
          The {formatCents(removed.amountCents)} deposit from {name(removed.clientId)} was removed.{' '}
          <button type="button" className="sp-button sp-secondary sp-sm" onClick={() => restore(removed)} disabled={restoring} aria-busy={restoring}>
            Restore it
          </button>
        </Notice>
      )}
      {list.length === 0 ? (
        <EmptyState>No deposits. Record one when a client pays before you invoice them.</EmptyState>
      ) : (
        <div className="sp-scroll" role="region" aria-label="Deposits" tabIndex={0}>
          <table className="sp-table stack-table">
            <thead>
              <tr>
                <th scope="col">Client</th>
                <th scope="col">Received</th>
                <th scope="col">Method</th>
                <th scope="col" className="sp-num">Amount</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sp-sr">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((d) => {
                const inv = invoice(d.appliedDocumentId);
                return (
                  <tr key={d.id}>
                    <td>
                      <b>{name(d.clientId)}</b> {unconfirmed(d) && <AiBadge />}
                      {jobName(d.jobId) && <small className="muted"> · {jobName(d.jobId)}</small>}
                    </td>
                    <td data-label="Received">{longDate(d.receivedDate)}</td>
                    <td data-label="Method">{METHOD_LABELS[d.method] ?? d.method}</td>
                    <td className="sp-num" data-label="Amount">{formatCents(d.amountCents)}</td>
                    <td data-label="Status">
                      {d.appliedDocumentId ? (
                        <span className="sp-badge sp-positive">
                          <Icon name="check" />
                          Applied{inv ? <> to&nbsp;<Link to={`/invoices/${inv.id}`}>{inv.number}</Link></> : ''}
                        </span>
                      ) : (
                        <span className="sp-badge sp-warning">
                          <Icon name="clock" />
                          Held
                        </span>
                      )}
                    </td>
                    <td>
                      {!d.appliedDocumentId && (
                        <div className="sp-row">
                          <button type="button" className="sp-button sp-secondary sp-sm" onClick={() => setApplying(d)}>
                            Apply to invoice
                          </button>
                          <button type="button" className="sp-button sp-ghost sp-sm" onClick={() => setRemoving(d)}>
                            Remove
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Dialog open={adding} title="Record a deposit" onClose={() => setAdding(false)}>
        {adding && (
          <DepositForm
            clients={clients.data ?? []}
            onClose={() => setAdding(false)}
            onSaved={() => {
              toast('Deposit recorded.');
              reload();
            }}
          />
        )}
      </Dialog>
      <Dialog open={applying !== null} title="Apply deposit to an invoice" onClose={() => setApplying(null)}>
        {applying && (
          <ApplyForm
            deposit={applying}
            clientName={name(applying.clientId)}
            invoices={invoices.data ?? []}
            onClose={() => setApplying(null)}
            onApplied={(inv) => {
              toast(`Deposit applied to ${inv.number}.`);
              reload();
            }}
          />
        )}
      </Dialog>
      <Confirm
        open={removing !== null}
        title="Remove this deposit?"
        action="Remove deposit"
        danger
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          const d = removing!;
          await api(`/api/deposits/${d.id}`, { method: 'DELETE' });
          setRemoved(d);
          reload();
        }}
      >
        {removing && `The ${formatCents(removing.amountCents)} deposit from ${name(removing.clientId)} will be removed. You can restore it afterwards.`}
      </Confirm>
    </div>
  );
}

function DepositForm({ clients, onClose, onSaved }: { clients: Contact[]; onClose: () => void; onSaved: () => void }) {
  const company = useCompany();
  const jobs = useLoad<Job[]>('/api/jobs');
  const [clientId, setClientId] = useState('');
  const [jobId, setJobId] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(todayFor(company));
  const [method, setMethod] = useState('etransfer');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  useFormChanges([clientId, jobId, amount, date, method], busy);
  const clientJobs = (jobs.data ?? []).filter((j) => j.clientId === clientId);
  const cancel = useDialogClose(onClose);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const cents = parseDollars(amount);
    const found: Record<string, string> = {};
    if (!clientId) found.clientId = 'Choose a client.';
    if (!cents) found.amount = 'Enter the amount, like 500 or 500.50.';
    if (!date) found.date = 'Enter the date you received it.';
    setErrors(found);
    setProblem('');
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      await api('/api/deposits', { method: 'POST', body: { clientId, jobId: jobId || null, amountCents: cents, receivedDate: date, method } });
      onSaved();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.error === 'foreign_client_unsupported') setErrors({ clientId: 'Clients outside Canada are not available yet.' });
      else setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="sp-stack" style={{ gap: 16 }} noValidate onSubmit={submit}>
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
          <option value="">Choose…</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </Field>
      {clientJobs.length > 0 && (
        <Field label="Job (optional)" hint="Helps tell deposits apart when a client has more than one job.">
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
      <Field label="Amount (CAD)" error={errors.amount}>
        <input className="sp-input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </Field>
      <Field label="Date received" error={errors.date}>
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
          Record deposit
        </button>
      </div>
    </form>
  );
}

// Only this client's sent invoices with room for the whole deposit can take it.
function ApplyForm({
  deposit,
  clientName,
  invoices,
  onClose,
  onApplied,
}: {
  deposit: Deposit;
  clientName: string;
  invoices: Doc[];
  onClose: () => void;
  onApplied: (inv: Doc) => void;
}) {
  const fits = invoices.filter(
    (d) => d.clientId === deposit.clientId && (d.status === 'sent' || d.status === 'partial') && d.balanceCents >= deposit.amountCents,
  );
  // The invoice picked, else the first that fits (the list may load after the dialog opens).
  const [picked, setDocumentId] = useState('');
  const documentId = fits.some((d) => d.id === picked) ? picked : (fits[0]?.id ?? '');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  async function apply() {
    if (busy || !documentId) return;
    setBusy(true);
    setProblem('');
    try {
      await api(`/api/deposits/${deposit.id}/apply`, { method: 'POST', body: { documentId } });
      onApplied(fits.find((d) => d.id === documentId)!);
      onClose();
    } catch (e) {
      setProblem(e instanceof ApiError && e.error === 'over_balance' ? 'The deposit is more than the balance on that invoice.' : errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sp-stack" style={{ gap: 16 }}>
      <p>
        {formatCents(deposit.amountCents)} from {clientName}, received {longDate(deposit.receivedDate)}. It becomes a payment on the
        invoice you choose.
      </p>
      {fits.length === 0 ? (
        <Notice tone="info">No sent invoice for {clientName} has a balance of at least {formatCents(deposit.amountCents)}. Send one first.</Notice>
      ) : (
        <Field label="Invoice">
          <select className="sp-input" value={documentId} data-autofocus onChange={(e) => setDocumentId(e.target.value)}>
            {fits.map((d) => (
              <option key={d.id} value={d.id}>
                {d.number} · balance {formatCents(d.balanceCents)}
              </option>
            ))}
          </select>
        </Field>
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
        <button type="button" className="sp-button sp-push" disabled={busy || fits.length === 0} aria-busy={busy} onClick={apply}>
          Apply deposit
        </button>
      </div>
    </div>
  );
}
