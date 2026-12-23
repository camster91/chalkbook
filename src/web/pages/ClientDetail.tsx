import { useState, type CSSProperties } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { api, ApiError, errorMessage } from '../api';
import { AiBadge, Badge, StatusBadge } from '../components/Badge';
import { Confirm } from '../components/Confirm';
import { EmptyState } from '../components/EmptyState';
import { HistoryButton } from '../components/History';
import { Icon } from '../components/Icon';
import { useToast } from '../components/Toast';
import { longDate } from '../dates';
import { Problem, unconfirmed, useLoad, useTitle } from '../hooks';
import { CATEGORY_LABELS } from '../labels';
import { formatCents } from '../money';
import { PROVINCE_NAMES } from '../provinces';
import type { Contact, Doc, Expense, Job } from '../types';
import { ContactForm } from './ContactForm';
import { JobStatusBadge } from './Jobs';

// One client (their quotes, invoices and jobs) or one subcontractor (what you paid them).
export function ClientDetail() {
  const { id = '' } = useParams();
  const toast = useToast();
  const contact = useLoad<Contact>(`/api/contacts/${encodeURIComponent(id)}`);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const navigate = useNavigate();
  const c = contact.data && contact.data.id === id ? contact.data : null;
  useTitle(c?.name ?? 'Client', APP_NAME);

  if (contact.error) return <Problem text={contact.error} retry={contact.retry} />;
  if (!c) return <div className="sp-skeleton" />;
  const isSub = c.type === 'sub';
  const address = [c.addressLine1, c.addressLine2, [c.city, c.province ? PROVINCE_NAMES[c.province as keyof typeof PROVINCE_NAMES] : null, c.postalCode].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ');

  return (
    <>
      <Link to={isSub ? '/clients?type=sub' : '/clients'} className="link back">
        <Icon name="arrow-left" />
        {isSub ? 'Subcontractors' : 'Clients'}
      </Link>
      <div className="intro">
        <div>
          <h1>{c.name}</h1>
          <Badge label={isSub ? 'Subcontractor' : 'Client'} />
        </div>
        <div className="actions wrap-actions">
          <HistoryButton entity="contact" id={c.id} />
          <button type="button" className="sp-button sp-secondary" onClick={() => setEditing(true)}>
            <Icon name="pencil" />
            Edit
          </button>
          <button type="button" className="sp-button sp-ghost danger-text" onClick={() => setDeleting(true)}>
            Delete
          </button>
        </div>
      </div>
      <Confirm
        open={deleting}
        title={`Delete ${c.name}?`}
        action={isSub ? 'Delete subcontractor' : 'Delete client'}
        danger
        onClose={() => setDeleting(false)}
        onConfirm={async () => {
          await api(`/api/contacts/${c.id}`, { method: 'DELETE' });
          toast(`${c.name} deleted.`);
          navigate(isSub ? '/clients?type=sub' : '/clients');
        }}
        problem={(e) =>
          e instanceof ApiError && e.error === 'in_use'
            ? `${c.name} still has quotes, invoices, jobs, expenses or deposits, so it can't be deleted.`
            : errorMessage(e)
        }
      >
        {`${c.name} will be deleted. This works only when nothing in your books uses ${isSub ? 'this subcontractor' : 'this client'}. This cannot be undone.`}
      </Confirm>
      <section className="card" aria-label="Contact details">
        <dl className="facts" style={{ margin: 0 }}>
          <div>
            <dt>Email</dt>
            <dd>{c.email ?? '—'}</dd>
          </div>
          <div>
            <dt>Phone</dt>
            <dd>{c.phone ?? '—'}</dd>
          </div>
          <div>
            <dt>Address</dt>
            <dd>{address || '—'}</dd>
          </div>
          <div>
            <dt>Business number</dt>
            <dd>{c.businessNumber ?? '—'}</dd>
          </div>
        </dl>
      </section>
      <div className="sp-stack panel" style={{ '--gap': '20px' } as CSSProperties}>
        {isSub ? <PaidToSub id={c.id} /> : <ClientRecords id={c.id} />}
      </div>
      <ContactForm
        open={editing}
        contact={c}
        type={c.type}
        onClose={() => setEditing(false)}
        onSaved={() => {
          toast('Saved.');
          contact.retry();
        }}
      />
    </>
  );
}

function ClientRecords({ id }: { id: string }) {
  const docs = useLoad<Doc[]>(`/api/documents?clientId=${encodeURIComponent(id)}`);
  const jobs = useLoad<Job[]>('/api/jobs');
  const mine = docs.data ?? [];
  const myJobs = (jobs.data ?? []).filter((j) => j.clientId === id);
  return (
    <>
      <section className="card" aria-labelledby="client-docs">
        <h2 id="client-docs" className="card-title">
          Quotes and invoices
        </h2>
        {docs.error ? (
          <Problem text={docs.error} retry={docs.retry} />
        ) : !docs.data ? (
          <div className="sp-skeleton" />
        ) : mine.length === 0 ? (
          <EmptyState action={<Link to="/invoices/new" className="sp-button sp-secondary sp-sm">New invoice</Link>}>
            No quotes or invoices for this client yet.
          </EmptyState>
        ) : (
          <DocRows docs={mine} />
        )}
      </section>
      <section className="card" aria-labelledby="client-jobs">
        <h2 id="client-jobs" className="card-title">
          Jobs
        </h2>
        {jobs.error ? (
          <Problem text={jobs.error} retry={jobs.retry} />
        ) : !jobs.data ? (
          <div className="sp-skeleton" />
        ) : myJobs.length === 0 ? (
          <EmptyState>No jobs for this client yet.</EmptyState>
        ) : (
          <div className="entries">
            {myJobs.map((j) => (
              <Link key={j.id} to={`/jobs/${j.id}`} className="entry">
                <div className="who">{j.name}</div>
                <div>
                  <JobStatusBadge status={j.status} />
                </div>
                <div className="muted hide">Profit before tax</div>
                <div className="right">{formatCents(j.profitCents)}</div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

/** Quote and invoice rows, shared by the client and job views. */
export function DocRows({ docs }: { docs: Doc[] }) {
  return (
    <div className="entries">
      {docs.map((d) => (
        <Link key={d.id} to={`/invoices/${d.id}`} className="entry">
          <div className="who">
            <div>
              {d.number}
              <small>
                {d.kind === 'quote' ? 'Quote' : 'Invoice'} · {longDate(d.issueDate)}
              </small>
              {unconfirmed(d) && <AiBadge />}
            </div>
          </div>
          <div>
            <StatusBadge status={d.displayStatus} />
          </div>
          <div className="muted hide">{d.kind === 'invoice' && d.balanceCents > 0 && d.status !== 'void' ? `${formatCents(d.balanceCents)} owing` : ''}</div>
          <div className="right">{formatCents(d.totalCents)}</div>
        </Link>
      ))}
    </div>
  );
}

function PaidToSub({ id }: { id: string }) {
  const expenses = useLoad<Expense[]>(`/api/expenses?paidToContactId=${encodeURIComponent(id)}`);
  const paid = expenses.data ?? [];
  return (
    <section className="card" aria-labelledby="sub-paid">
      <h2 id="sub-paid" className="card-title">
        Payments to this subcontractor
      </h2>
      <p className="muted small">
        Expenses with this subcontractor as “Paid to”. Yearly totals and T5018 slips are under <Link to="/reports?tab=year">Reports</Link>.
      </p>
      {expenses.error ? (
        <Problem text={expenses.error} retry={expenses.retry} />
      ) : !expenses.data ? (
        <div className="sp-skeleton" />
      ) : paid.length === 0 ? (
        <EmptyState>Nothing paid to this subcontractor yet. Choose them as “Paid to” on a subcontractors expense.</EmptyState>
      ) : (
        <ExpenseRows expenses={paid} />
      )}
    </section>
  );
}

/** Expense rows that open the expense, shared by the subcontractor and job views. */
export function ExpenseRows({ expenses }: { expenses: Expense[] }) {
  return (
    <div className="entries">
      {expenses.map((e) => (
        <Link key={e.id} to={`/expenses/${e.id}`} className="entry">
          <div className="who">
            <div>
              {e.sellerName || CATEGORY_LABELS[e.category] || 'Expense'}
              <small>{longDate(e.expenseDate)}</small>
              {unconfirmed(e) && <AiBadge />}
            </div>
          </div>
          <div className="muted hide">{CATEGORY_LABELS[e.category] ?? e.category}</div>
          <div className="muted hide">{e.hasReceipt ? 'Receipt' : 'No photo'}</div>
          <div className="right">{formatCents(e.totalCents)}</div>
        </Link>
      ))}
    </div>
  );
}
