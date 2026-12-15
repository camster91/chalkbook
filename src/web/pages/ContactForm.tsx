import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { api, ApiError, errorMessage } from '../api';
import { Dialog } from '../components/Dialog';
import { Field } from '../components/Field';
import { Notice } from '../components/Notice';
import { PROVINCE_NAMES } from '../provinces';
import type { Contact } from '../types';
import { UnsavedGuard, useGuardedClose } from '../unsaved';

type Key = 'name' | 'email' | 'phone' | 'addressLine1' | 'addressLine2' | 'city' | 'province' | 'postalCode' | 'businessNumber';
const MESSAGES: Partial<Record<Key | 'type', string>> = {
  name: 'Enter a name.',
  email: 'Enter a complete email address, or leave it blank.',
  province: 'Choose a province or territory.',
  businessNumber: 'Use the 9-digit business number, like 123456789, or with its program, like 123456789RT0001.',
  postalCode: 'Keep the postal code under 12 characters.',
  phone: 'Keep the phone number under 200 characters.',
};
const PROVINCES = Object.entries(PROVINCE_NAMES).sort((a, b) => a[1].localeCompare(b[1], 'en-CA'));

// Add or change a client or subcontractor. There is deliberately no field for a social insurance
// number: only the business number.
export function ContactForm({
  open,
  contact,
  type,
  onClose,
  onSaved,
}: {
  open: boolean;
  contact?: Contact;
  type: 'client' | 'sub';
  onClose: () => void;
  onSaved: (c: Contact) => void;
}) {
  const word = (contact?.type ?? type) === 'sub' ? 'subcontractor' : 'client';
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!open) setDirty(false);
  }, [open]);
  const close = useGuardedClose(dirty, onClose);
  return (
    <Dialog open={open} title={contact ? `Edit ${word}` : `Add a ${word}`} onClose={close} wide>
      {open && <Form contact={contact} type={type} onClose={onClose} onCancel={close} onDirty={setDirty} onSaved={onSaved} />}
    </Dialog>
  );
}

function Form({
  contact,
  type,
  onClose,
  onCancel,
  onDirty,
  onSaved,
}: {
  contact?: Contact;
  type: 'client' | 'sub';
  onClose: () => void;
  onCancel: () => void;
  onDirty: (dirty: boolean) => void;
  onSaved: (c: Contact) => void;
}) {
  const [v, setV] = useState<Record<Key, string>>({
    name: contact?.name ?? '',
    email: contact?.email ?? '',
    phone: contact?.phone ?? '',
    addressLine1: contact?.addressLine1 ?? '',
    addressLine2: contact?.addressLine2 ?? '',
    city: contact?.city ?? '',
    province: contact?.province ?? '',
    postalCode: contact?.postalCode ?? '',
    businessNumber: contact?.businessNumber ?? '',
  });
  // The list it was added from decides client or subcontractor; editing keeps the type.
  const kind = contact?.type ?? type;
  const [initial] = useState(v);
  const dirty = JSON.stringify(v) !== JSON.stringify(initial);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  // Name and email first; the rest only when asked for (or already filled in).
  const [more, setMore] = useState(() =>
    [v.phone, v.addressLine1, v.addressLine2, v.city, v.province, v.postalCode, v.businessNumber].some((x) => x !== ''),
  );
  const [errors, setErrors] = useState<Partial<Record<Key, string>>>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: Key) => (e: { target: { value: string } }) => setV((o) => ({ ...o, [k]: e.target.value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!v.name.trim()) {
      setErrors({ name: MESSAGES.name });
      return;
    }
    setErrors({});
    setProblem('');
    setBusy(true);
    const blankToNull = (s: string) => (s.trim() === '' ? null : s.trim());
    const body = {
      name: v.name.trim(),
      type: kind,
      email: blankToNull(v.email),
      phone: blankToNull(v.phone),
      addressLine1: blankToNull(v.addressLine1),
      addressLine2: blankToNull(v.addressLine2),
      city: blankToNull(v.city),
      province: v.province || null,
      postalCode: blankToNull(v.postalCode),
      businessNumber: blankToNull(v.businessNumber),
    };
    try {
      const saved = contact
        ? await api<Contact>(`/api/contacts/${contact.id}`, { method: 'PATCH', body })
        : await api<Contact>('/api/contacts', { method: 'POST', body });
      onDirty(false);
      onSaved(saved);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.error === 'in_use') {
        setProblem('This client has jobs, so it cannot become a subcontractor.');
      } else if (err instanceof ApiError && err.field && err.field in MESSAGES) {
        if (err.field !== 'name' && err.field !== 'email') setMore(true);
        setErrors({ [err.field]: MESSAGES[err.field as Key] });
      } else setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="sp-stack" style={{ '--gap': '16px' } as CSSProperties} noValidate onSubmit={submit}>
      <UnsavedGuard when={dirty && !busy} />
      <Field label="Name" error={errors.name}>
        <input className="sp-input" value={v.name} maxLength={200} data-autofocus onChange={set('name')} />
      </Field>
      <Field label="Email (optional)" error={errors.email}>
        <input className="sp-input" type="email" value={v.email} maxLength={200} onChange={set('email')} />
      </Field>
      {!more ? (
        <button type="button" className="sp-button sp-ghost sp-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setMore(true)}>
          More details
        </button>
      ) : (
        <>
          <Field label="Phone (optional)" error={errors.phone}>
            <input className="sp-input" type="tel" value={v.phone} maxLength={200} onChange={set('phone')} />
          </Field>
          <Field label="Address line 1 (optional)">
            <input className="sp-input" value={v.addressLine1} maxLength={200} onChange={set('addressLine1')} />
          </Field>
          <Field label="Address line 2 (optional)">
            <input className="sp-input" value={v.addressLine2} maxLength={200} onChange={set('addressLine2')} />
          </Field>
          <div className="sp-grid" style={{ '--min': '160px' } as CSSProperties}>
            <Field label="City (optional)">
              <input className="sp-input" value={v.city} maxLength={200} onChange={set('city')} />
            </Field>
            <Field label="Province (optional)" hint={kind === 'client' ? 'Where the work is. Blank means your own province.' : undefined} error={errors.province}>
              <select className="sp-input" value={v.province} onChange={set('province')}>
                <option value="">Not set</option>
                {PROVINCES.map(([code, name]) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Postal code (optional)" error={errors.postalCode}>
              <input className="sp-input" value={v.postalCode} maxLength={12} onChange={set('postalCode')} />
            </Field>
          </div>
          <Field label="Business number (optional)" hint="Their CRA business number, like 123456789." error={errors.businessNumber}>
            <input className="sp-input" value={v.businessNumber} maxLength={20} onChange={set('businessNumber')} />
          </Field>
        </>
      )}
      {problem && (
        <Notice tone="negative" alert>
          {problem}
        </Notice>
      )}
      <div className="sp-row">
        <button type="button" className="sp-button sp-secondary sp-push" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="sp-button" aria-busy={busy} disabled={busy}>
          Save
        </button>
      </div>
    </form>
  );
}
