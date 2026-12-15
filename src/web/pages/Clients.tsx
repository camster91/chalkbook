import { useState, type CSSProperties, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { api, ApiError, errorMessage } from '../api';
import { Dialog } from '../components/Dialog';
import { EmptyState } from '../components/EmptyState';
import { Field } from '../components/Field';
import { Icon } from '../components/Icon';
import { Notice } from '../components/Notice';
import { Segment } from '../components/Segment';
import { Tile } from '../components/Tile';
import { useToast } from '../components/Toast';
import { Problem, useLoad, useTitle } from '../hooks';
import { readCsvText } from '../readCsvText';
import type { Contact } from '../types';
import { ContactForm } from './ContactForm';

type Kind = 'client' | 'sub';
const MAX_IMPORT_BYTES = 1_000_000;

// Clients you bill and subcontractors you pay, one list at a time.
export function Clients() {
  const [params, setParams] = useSearchParams();
  const kind: Kind = params.get('type') === 'sub' ? 'sub' : 'client';
  useTitle(kind === 'sub' ? 'Subcontractors' : 'Clients', APP_NAME);
  const toast = useToast();
  const list = useLoad<Contact[]>(`/api/contacts?type=${kind}`);
  // ?new=1 (from the Overview's Get started list) opens Add client straight away.
  const [adding, setAdding] = useState(params.get('new') === '1');
  const [importing, setImporting] = useState(false);
  const word = kind === 'sub' ? 'subcontractor' : 'client';

  return (
    <>
      <div className="intro">
        <div>
          <h1>Clients</h1>
          <p className="muted">The people you bill, and the subcontractors you pay.</p>
        </div>
        <div className="actions wrap-actions">
          <button type="button" className="sp-button sp-secondary" onClick={() => setImporting(true)}>
            <Icon name="upload" />
            Import from CSV
          </button>
          <button type="button" className="sp-button" onClick={() => setAdding(true)}>
            <Icon name="plus" />
            Add {word}
          </button>
        </div>
      </div>
      <Segment
        label="Show"
        options={[
          ['client', 'Clients'],
          ['sub', 'Subcontractors'],
        ]}
        value={kind}
        onChange={(k) => setParams(k === 'sub' ? { type: 'sub' } : {}, { replace: true })}
      />
      <section className="card panel" aria-label={kind === 'sub' ? 'Subcontractors' : 'Clients'}>
        {list.error ? (
          <Problem text={list.error} retry={list.retry} />
        ) : !list.data ? (
          <div className="sp-skeleton" />
        ) : list.data.length === 0 ? (
          <EmptyState>{kind === 'sub' ? 'No subcontractors yet.' : 'No clients yet. Add one, or import a list from a CSV file.'}</EmptyState>
        ) : (
          <div className="entries">
            {list.data.map((c) => (
              <Link key={c.id} to={`/clients/${c.id}`} className="entry">
                <div className="who">
                  <Tile name={c.name} />
                  <div>
                    {c.name}
                    <small>{c.email ?? c.phone ?? ''}</small>
                  </div>
                </div>
                <div className="muted hide">{c.phone ?? ''}</div>
                <div className="muted hide">{[c.city, c.province].filter(Boolean).join(', ')}</div>
                <div className="right">
                  <Icon name="arrow-right" />
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
      <ContactForm
        open={adding}
        type={kind}
        onClose={() => {
          setAdding(false);
          if (params.has('new')) setParams(kind === 'sub' ? { type: 'sub' } : {}, { replace: true });
        }}
        onSaved={(c) => {
          toast(`${c.name} added.`);
          list.retry();
        }}
      />
      <ImportDialog open={importing} onClose={() => setImporting(false)} onImported={list.retry} />
    </>
  );
}

interface ImportResult {
  created: number;
  skipped: { row: number; reason: string }[];
}

// The server's reason for a skipped row, in plain words. An unknown reason is shown as sent.
const SKIP_REASONS: Record<string, string> = {
  'name is required': 'the name is missing',
  'duplicate name': 'a contact with this name is already in your list',
  'invalid name': 'the name is too long',
  'invalid email': 'the email address isn’t valid',
  'invalid phone': 'the phone number isn’t valid',
  'invalid addressLine1': 'the first address line is too long',
  'invalid addressLine2': 'the second address line is too long',
  'invalid city': 'the city is too long',
  'invalid province': 'the province isn’t a Canadian province code, like ON',
  'invalid postalCode': 'the postal code isn’t a Canadian one, like M4K 1N2',
  'invalid type': 'the type must be client or sub',
  'invalid country': 'the contact is outside Canada, which isn’t supported yet',
  'invalid businessNumber': 'the business number isn’t valid',
};
export const skipReason = (reason: string) => SKIP_REASONS[reason] ?? reason;

/** Plain words for a refused import. Nothing is imported in any of these cases. */
function importProblem(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.error === 'unterminated_quote') return 'A quote mark (“) is never closed in the file. Nothing was imported. Check the file and try again.';
    if (e.error === 'too_many_rows') return 'The file has more than 500 rows. Nothing was imported. Split it into smaller files.';
    if (e.status === 413 || e.error === 'too_large') return 'The file is larger than 1 MB. Nothing was imported. Split it into smaller files.';
    if (e.status === 422 && e.field === 'name') return 'The first row needs a column named “name”. Nothing was imported.';
    if (e.status === 422) return 'The file could not be read as CSV. Nothing was imported.';
  }
  return errorMessage(e);
}

function ImportDialog({ open, onClose, onImported }: { open: boolean; onClose: () => void; onImported: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [result, setResult] = useState<ImportResult | null>(null);

  const close = () => {
    setFile(null);
    setProblem('');
    setResult(null);
    onClose();
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !file) return;
    setProblem('');
    setResult(null);
    if (file.size > MAX_IMPORT_BYTES) {
      setProblem('The file is larger than 1 MB. Nothing was imported. Split it into smaller files.');
      return;
    }
    setBusy(true);
    try {
      const csv = await readCsvText(file);
      const r = await api<ImportResult>('/api/contacts/import', { method: 'POST', body: { csv } });
      setResult(r);
      if (r.created > 0) onImported();
    } catch (err) {
      setProblem(importProblem(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} title="Import from CSV" onClose={close} wide>
      <form className="sp-stack" style={{ '--gap': '16px' } as CSSProperties} noValidate onSubmit={submit}>
        <p style={{ lineHeight: 1.6 }}>
          The first row names the columns: <b>name</b> (needed), then any of email, phone, address_line1, address_line2, city, province
          (like ON), postal_code and type (client or sub). Up to 500 rows. A name you already have is skipped.
        </p>
        <Field label="CSV file">
          <input
            className="sp-input"
            type="file"
            accept=".csv,text/csv,text/plain"
            data-autofocus
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setResult(null);
              setProblem('');
            }}
          />
        </Field>
        {problem && (
          <Notice tone="negative" alert>
            {problem}
          </Notice>
        )}
        {result && (
          <div role="status" className="sp-stack" style={{ '--gap': '8px' } as CSSProperties}>
            <Notice tone={result.created > 0 ? 'positive' : 'info'}>
              {result.created === 1 ? '1 contact added.' : `${result.created} contacts added.`}
            </Notice>
            {result.skipped.length > 0 && (
              <div className="sp-panel">
                <p>
                  <b>{result.skipped.length === 1 ? '1 row skipped:' : `${result.skipped.length} rows skipped:`}</b>
                </p>
                <small>Rows are counted from the first row under the column names.</small>
                <ul className="skipped">
                  {result.skipped.map((s) => (
                    <li key={s.row}>{`Row ${s.row}: ${skipReason(s.reason)}`}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        <div className="sp-row">
          <button type="button" className="sp-button sp-secondary sp-push" onClick={close}>
            {result ? 'Done' : 'Cancel'}
          </button>
          <button type="submit" className="sp-button" aria-busy={busy} disabled={busy || !file}>
            Import
          </button>
        </div>
      </form>
    </Dialog>
  );
}
