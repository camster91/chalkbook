import { useState, type CSSProperties, type FormEvent } from 'react';
import { Link } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { api, ApiError, errorMessage } from '../api';
import { useCompany } from '../company';
import { Badge } from '../components/Badge';
import { Dialog, useDialogClose, useFormChanges } from '../components/Dialog';
import { EmptyState } from '../components/EmptyState';
import { Field } from '../components/Field';
import { Icon } from '../components/Icon';
import { Notice } from '../components/Notice';
import { useToast } from '../components/Toast';
import { Problem, useLoad, useTitle } from '../hooks';
import { formatCents } from '../money';
import { PROVINCE_NAMES } from '../provinces';
import type { Contact, Job } from '../types';

const STATUS: Record<Job['status'], [string, 'info' | 'warning' | 'positive']> = {
  quoted: ['Quoted', 'info'],
  active: ['Active', 'warning'],
  done: ['Done', 'positive'],
};
const PROVINCES = Object.entries(PROVINCE_NAMES).sort((a, b) => a[1].localeCompare(b[1], 'en-CA'));

export function JobStatusBadge({ status }: { status: Job['status'] }) {
  const [label, tone] = STATUS[status] ?? [status, 'info'];
  return <Badge label={label} tone={tone} />;
}

// Every job with its status and profit so far, before tax (services/income.ts).
export function Jobs() {
  useTitle('Jobs', APP_NAME);
  const toast = useToast();
  const jobs = useLoad<Job[]>('/api/jobs');
  const clients = useLoad<Contact[]>('/api/contacts?type=client');
  const [adding, setAdding] = useState(false);
  const clientName = (id: string | null) => clients.data?.find((c) => c.id === id)?.name ?? '';

  return (
    <>
      <div className="intro">
        <div>
          <h1>Jobs</h1>
          <p className="muted">Profit so far is what clients paid on a job’s invoices minus its expenses, both before GST/HST.</p>
        </div>
        <div className="actions">
          <button type="button" className="sp-button" onClick={() => setAdding(true)}>
            <Icon name="plus" />
            New job
          </button>
        </div>
      </div>
      <section className="card" aria-label="Jobs">
        {jobs.error ? (
          <Problem text={jobs.error} retry={jobs.retry} />
        ) : !jobs.data ? (
          <div className="sp-skeleton" />
        ) : jobs.data.length === 0 ? (
          <EmptyState>No jobs yet. A job groups the quotes, invoices, expenses and trips for one piece of work.</EmptyState>
        ) : (
          <div className="entries">
            {jobs.data.map((j) => (
              <Link key={j.id} to={`/jobs/${j.id}`} className="entry">
                <div className="who">
                  <div>
                    {j.name}
                    <small>{clientName(j.clientId)}</small>
                  </div>
                </div>
                <div>
                  <JobStatusBadge status={j.status} />
                </div>
                <div className="muted hide">Profit before tax</div>
                <div className={`right${j.profitCents > 0 ? ' in' : ''}`}>{formatCents(j.profitCents)}</div>
              </Link>
            ))}
          </div>
        )}
      </section>
      <JobForm
        open={adding}
        onClose={() => setAdding(false)}
        onSaved={(j) => {
          toast(`${j.name} added.`);
          jobs.retry();
        }}
      />
    </>
  );
}

// New job, or change one: name, client, status, where the work is, address.
export function JobForm({ open, job, onClose, onSaved }: { open: boolean; job?: Job; onClose: () => void; onSaved: (j: Job) => void }) {
  return (
    <Dialog open={open} title={job ? 'Edit job' : 'New job'} onClose={onClose}>
      {open && <Form job={job} onClose={onClose} onSaved={onSaved} />}
    </Dialog>
  );
}

function Form({ job, onClose, onSaved }: { job?: Job; onClose: () => void; onSaved: (j: Job) => void }) {
  const company = useCompany();
  const clients = useLoad<Contact[]>('/api/contacts?type=client');
  const [name, setName] = useState(job?.name ?? '');
  const [clientId, setClientId] = useState(job?.clientId ?? '');
  const [status, setStatus] = useState<Job['status']>(job?.status ?? 'quoted');
  const [province, setProvince] = useState(job?.province ?? company?.province ?? '');
  const [address, setAddress] = useState(job?.address ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  useFormChanges([name, clientId, status, province, address], busy);
  const cancel = useDialogClose(onClose);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const found: Record<string, string> = {};
    if (!name.trim()) found.name = 'Enter a name for the job.';
    if (!clientId) found.clientId = 'Choose the client.';
    setErrors(found);
    setProblem('');
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const body = { name: name.trim(), clientId, status, province: province || null, address: address.trim() || null };
      const saved = job
        ? await api<Job>(`/api/jobs/${job.id}`, { method: 'PATCH', body })
        : await api<Job>('/api/jobs', { method: 'POST', body });
      onSaved(saved);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.field === 'name') setErrors({ name: 'Use a name under 200 characters.' });
      else if (err instanceof ApiError && err.field === 'clientId') setErrors({ clientId: 'Choose one of your clients.' });
      else if (err instanceof ApiError && err.field === 'address') setErrors({ address: 'Use an address under 200 characters.' });
      else setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const none = clients.data?.length === 0;
  return (
    <form className="sp-stack" style={{ '--gap': '16px' } as CSSProperties} noValidate onSubmit={submit}>
      <Field label="Job name" error={errors.name}>
        <input className="sp-input" value={name} maxLength={200} data-autofocus onChange={(e) => setName(e.target.value)} />
      </Field>
      {none ? (
        <Notice tone="info">
          A job needs a client. <Link to="/clients">Add a client first.</Link>
        </Notice>
      ) : (
        <Field label="Client" error={errors.clientId}>
          <select className="sp-input" value={clientId} onChange={(e) => setClientId(e.target.value)}>
            <option value="">Choose…</option>
            {(clients.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="Status">
        <select className="sp-input" value={status} onChange={(e) => setStatus(e.target.value as Job['status'])}>
          <option value="quoted">Quoted</option>
          <option value="active">Active</option>
          <option value="done">Done</option>
        </select>
      </Field>
      <Field label="Province of the work" hint="Invoices for this job use this province’s tax rate.">
        <select className="sp-input" value={province} onChange={(e) => setProvince(e.target.value)}>
          {PROVINCES.map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Address (optional)" error={errors.address}>
        <input className="sp-input" value={address} maxLength={200} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      {problem && (
        <Notice tone="negative" alert>
          {problem}
        </Notice>
      )}
      <div className="sp-row">
        <button type="button" className="sp-button sp-secondary sp-push" onClick={cancel}>
          Cancel
        </button>
        <button type="submit" className="sp-button" aria-busy={busy} disabled={busy || none}>
          Save job
        </button>
      </div>
    </form>
  );
}
