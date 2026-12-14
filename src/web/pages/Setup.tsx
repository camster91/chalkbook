import { useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { APP_NAME } from '../../shared/brand';
import { GST_ONLY_NOTICE } from '../../shared/notices';
import { api, ApiError, errorMessage } from '../api';
import { Field } from '../components/Field';
import { Notice } from '../components/Notice';
import { MONTHS } from '../dates';
import { isGstOnly, PROVINCE_NAMES, SIGNUP_PROVINCES } from '../provinces';

const FULL_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const GST_NUMBER = /^\d{9}RT\d{4}$/;

type Errors = Partial<Record<'name' | 'province' | 'gstNumber' | 'gstRegisteredFrom', string>>;

// Messages for a field the server refused.
const SERVER_FIELD: Record<string, keyof Errors> = {
  name: 'name',
  province: 'province',
  gstNumber: 'gstNumber',
  gstRegisteredFrom: 'gstRegisteredFrom',
};
const MESSAGE: Record<keyof Errors, string> = {
  name: 'Enter your business name.',
  province: 'Choose your province or territory.',
  gstNumber: 'Use the full GST/HST number, like 123456789RT0001.',
  gstRegisteredFrom: 'Enter the date your GST/HST registration started.',
};

// First run: the company's name, province and GST/HST registration. Everything else has a
// sensible default and can be changed later in Settings.
export function Setup() {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [province, setProvince] = useState('');
  const [registered, setRegistered] = useState(false);
  const [gstNumber, setGstNumber] = useState('');
  const [registeredFrom, setRegisteredFrom] = useState('');
  const [yearEndMonth, setYearEndMonth] = useState(12);
  const [hstFiling, setHstFiling] = useState<'annual' | 'quarterly' | 'monthly'>('annual');
  const [quick, setQuick] = useState(false);
  const [allTaxable, setAllTaxable] = useState(true);
  const [errors, setErrors] = useState<Errors>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  const focusFirstError = () =>
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const number = gstNumber.replace(/\s+/g, '').toUpperCase();
    const found: Errors = {};
    if (!name.trim()) found.name = MESSAGE.name;
    if (!province) found.province = MESSAGE.province;
    if (registered && number && !GST_NUMBER.test(number)) found.gstNumber = MESSAGE.gstNumber;
    if (registered && !registeredFrom) found.gstRegisteredFrom = MESSAGE.gstRegisteredFrom;
    setErrors(found);
    setProblem('');
    if (Object.keys(found).length) {
      focusFirstError();
      return;
    }
    setBusy(true);
    try {
      await api('/api/company', {
        method: 'POST',
        body: {
          name: name.trim(),
          province,
          gstRegistered: registered,
          ...(registered ? { gstNumber: number || null, gstRegisteredFrom: registeredFrom } : {}),
          yearEndMonth,
          hstFiling,
          usesQuickMethod: quick,
          allSalesTaxable: allTaxable,
        },
      });
      navigate('/', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.error === 'company_exists') {
        navigate('/', { replace: true });
        return;
      }
      const key = err instanceof ApiError && err.field ? SERVER_FIELD[err.field] : undefined;
      if (err instanceof ApiError && err.error === 'quebec_unsupported') {
        setErrors({ province: `${APP_NAME} cannot be used for a business in Quebec yet.` });
        focusFirstError();
      } else if (key) {
        setErrors({ [key]: MESSAGE[key] });
        focusFirstError();
      } else setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="centred">
      <div className="card">
        <div className="sp-logo signin-logo">
          <span className="sp-mark" aria-hidden="true" />
          {APP_NAME.toLowerCase()}
        </div>
        <h1 className="sp-heading">Set up your business</h1>
        <p className="sp-muted" style={{ marginTop: 6 }}>
          A few details so {APP_NAME} can work out GST/HST for you. You can change them later in Settings.
        </p>
        <form ref={form} className="form-stack" noValidate onSubmit={submit}>
          <Field label="Business name" error={errors.name}>
            <input className="sp-input" value={name} maxLength={200} autoComplete="organization" onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Province or territory" hint="Where your business is based. Businesses in Quebec cannot sign up yet." error={errors.province}>
            <select className="sp-input" value={province} onChange={(e) => setProvince(e.target.value)}>
              <option value="">Choose…</option>
              {SIGNUP_PROVINCES.map((p) => (
                <option key={p} value={p}>
                  {PROVINCE_NAMES[p]}
                </option>
              ))}
            </select>
          </Field>
          {isGstOnly(province) && <Notice tone="warning">{GST_ONLY_NOTICE}</Notice>}
          <label className="sp-choice">
            <input type="checkbox" role="switch" checked={registered} onChange={(e) => setRegistered(e.target.checked)} />
            Registered for GST/HST
          </label>
          {registered && (
            <>
              <Field label="GST/HST number" hint="Like 123456789RT0001. You can add it later." error={errors.gstNumber}>
                <input className="sp-input" value={gstNumber} maxLength={20} onChange={(e) => setGstNumber(e.target.value)} />
              </Field>
              <Field label="Registered from" hint="The first day of your GST/HST registration." error={errors.gstRegisteredFrom}>
                <input className="sp-input" type="date" value={registeredFrom} onChange={(e) => setRegisteredFrom(e.target.value)} />
              </Field>
            </>
          )}
          <details className="more">
            <summary>More about your business</summary>
            <div>
              <Field label="Your business year ends in">
                <select className="sp-input" value={yearEndMonth} onChange={(e) => setYearEndMonth(Number(e.target.value))}>
                  {MONTHS.map((_, i) => (
                    <option key={i} value={i + 1}>
                      {FULL_MONTHS[i]}
                    </option>
                  ))}
                </select>
              </Field>
              {registered && (
                <>
                  <Field label="How often you file GST/HST">
                    <select className="sp-input" value={hstFiling} onChange={(e) => setHstFiling(e.target.value as typeof hstFiling)}>
                      <option value="annual">Once a year</option>
                      <option value="quarterly">Every three months</option>
                      <option value="monthly">Every month</option>
                    </select>
                  </Field>
                  <label className="sp-choice">
                    <input type="checkbox" checked={quick} onChange={(e) => setQuick(e.target.checked)} />I use the Quick Method
                  </label>
                </>
              )}
              <label className="sp-choice">
                <input type="checkbox" checked={allTaxable} onChange={(e) => setAllTaxable(e.target.checked)} />
                Everything I sell is taxable
              </label>
            </div>
          </details>
          {problem && (
            <Notice tone="negative" alert>
              {problem}
            </Notice>
          )}
          <button type="submit" className="sp-button sp-lg" aria-busy={busy}>
            Start using {APP_NAME}
          </button>
        </form>
      </div>
    </main>
  );
}
