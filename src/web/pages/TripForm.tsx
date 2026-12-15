import { useState, type CSSProperties, type FormEvent } from 'react';
import { api, ApiError, errorMessage } from '../api';
import { todayFor, useCompany } from '../company';
import { AiBadge } from '../components/Badge';
import { Confirm } from '../components/Confirm';
import { Dialog, useDialogClose, useFormChanges } from '../components/Dialog';
import { Field } from '../components/Field';
import { HistoryButton } from '../components/History';
import { Notice } from '../components/Notice';
import { longDate } from '../dates';
import { useLoad } from '../hooks';
import { formatDecimal, parseDecimal, type Job, type Trip } from '../types';

// A work trip: date, kilometres (to one decimal), and optionally the job and a note.
export function TripForm({
  open,
  trip,
  onClose,
  onSaved,
  onRemoved,
}: {
  open: boolean;
  trip?: Trip;
  onClose: () => void;
  onSaved: (t: Trip) => void;
  onRemoved?: (t: Trip) => void;
}) {
  return (
    <Dialog open={open} title={trip ? 'Trip' : 'Log a trip'} onClose={onClose}>
      {open && <Form trip={trip} onClose={onClose} onSaved={onSaved} onRemoved={onRemoved} />}
    </Dialog>
  );
}

function Form({ trip, onClose, onSaved, onRemoved }: { trip?: Trip; onClose: () => void; onSaved: (t: Trip) => void; onRemoved?: (t: Trip) => void }) {
  const company = useCompany();
  const jobs = useLoad<Job[]>('/api/jobs');
  const [date, setDate] = useState(trip?.tripDate ?? todayFor(company));
  const [km, setKm] = useState(trip ? formatDecimal(trip.kmTenths, 1, false) : '');
  const [jobId, setJobId] = useState(trip?.jobId ?? '');
  const [note, setNote] = useState(trip?.note ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  useFormChanges([date, km, jobId, note], busy);
  const cancel = useDialogClose(onClose);
  const [removing, setRemoving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const kmTenths = parseDecimal(km, 1);
    const found: Record<string, string> = {};
    if (!date) found.date = 'Enter the date of the trip.';
    if (kmTenths === null) found.km = 'Enter the distance in km, like 42 or 42.5.';
    setErrors(found);
    setProblem('');
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      const body = { tripDate: date, kmTenths, jobId: jobId || null, note: note.trim() || null };
      const saved = trip
        ? await api<Trip>(`/api/trips/${trip.id}`, { method: 'PATCH', body })
        : await api<Trip>('/api/trips', { method: 'POST', body });
      onSaved(saved);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.field === 'kmTenths') setErrors({ km: 'Enter a distance above zero and under 1,000,000 km.' });
      else if (err instanceof ApiError && err.field === 'tripDate') setErrors({ date: 'Enter a valid date.' });
      else setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="sp-stack" style={{ gap: 16 }} noValidate onSubmit={submit}>
      {trip?.confirmedAt === null && (
        <div>
          <AiBadge />
        </div>
      )}
      <div className="sp-grid" style={{ '--min': '160px' } as CSSProperties}>
        <Field label="Date" error={errors.date}>
          <input className="sp-input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Distance (km)" error={errors.km}>
          <input className="sp-input" inputMode="decimal" value={km} data-autofocus onChange={(e) => setKm(e.target.value)} />
        </Field>
      </div>
      {(jobs.data?.length ?? 0) > 0 && (
        <Field label="Job (optional)">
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
      <Field label="Note (optional)" hint="Where you went and why, for your records.">
        <input className="sp-input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {problem && (
        <Notice tone="negative" alert>
          {problem}
        </Notice>
      )}
      <div className="sp-row">
        {trip && <HistoryButton entity="trip" id={trip.id} />}
        {trip && onRemoved && (
          <button type="button" className="sp-button sp-ghost danger-text" onClick={() => setRemoving(true)}>
            Remove
          </button>
        )}
        {/* Cancel and Save stay together, so Save never ends up alone on a line. */}
        <div className="sp-row sp-nowrap sp-push">
          <button type="button" className="sp-button sp-secondary" onClick={cancel}>
            Cancel
          </button>
          <button type="submit" className="sp-button" aria-busy={busy} disabled={busy}>
            Save trip
          </button>
        </div>
      </div>
      {trip && onRemoved && (
        <Confirm
          open={removing}
          title="Remove this trip?"
          action="Remove trip"
          danger
          onClose={() => setRemoving(false)}
          onConfirm={async () => {
            await api(`/api/trips/${trip.id}`, { method: 'DELETE' });
            onRemoved(trip);
            onClose();
          }}
        >
          The {formatDecimal(trip.kmTenths, 1)} km trip on {longDate(trip.tripDate)} stops counting in your mileage. You can restore it
          afterwards.
        </Confirm>
      )}
    </form>
  );
}
