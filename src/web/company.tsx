import { createContext, useContext } from 'react';

// The signed-in company, as GET /api/company returns it (the fields the screens read).
export interface Company {
  id: string;
  name: string;
  province: string;
  gstRegistered: boolean;
  gstNumber: string | null;
  gstRegisteredFrom: string | null;
  hstFiling: 'annual' | 'quarterly' | 'monthly';
  usesQuickMethod: boolean;
  allSalesTaxable: boolean;
  yearEndMonth: number | null;
  booksStart: string | null;
  timeZone: string;
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  postalCode: string | null;
  phone: string | null;
  email: string | null;
  paymentNote: string | null;
  hasLogo?: boolean;
  /** False until Settings has an address and a year end (Setup asks only the essentials). */
  detailsConfirmed?: boolean;
  /** Issue date of the first sent invoice that carries tax; Settings warns before leaving it outside the registration. */
  firstTaxedInvoiceDate?: string | null;
}

// Provided by the app shell once the company has loaded. Null outside the shell (tests).
export const CompanyContext = createContext<Company | null>(null);
export const useCompany = () => useContext(CompanyContext);

// What the shell shares besides the company: whether this person is an admin, and a way for
// Settings to hand back the company after saving so the sidebar and every screen see the change.
export interface Session {
  isAdmin: boolean;
  setCompany: (c: Company) => void;
}
export const SessionContext = createContext<Session>({ isAdmin: false, setCompany: () => {} });
export const useSession = () => useContext(SessionContext);

/** Today as YYYY-MM-DD in the company's time zone (the browser's own when unknown). */
export function todayFor(company: Pick<Company, 'timeZone'> | null, now: Date = new Date()): string {
  try {
    if (company?.timeZone) {
      return new Intl.DateTimeFormat('en-CA', { timeZone: company.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    }
  } catch {
    // An unknown zone falls back to the browser's date.
  }
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** A notification's `at` as a date: a YYYY-MM-DD stays, a timestamp becomes its date in the company's time zone. */
export function localDay(at: string, company: Pick<Company, 'timeZone'> | null): string {
  return at.length === 10 ? at : todayFor(company, new Date(at));
}
