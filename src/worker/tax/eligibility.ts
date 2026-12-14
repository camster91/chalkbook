// Whether GST/HST applies on a date: the company is registered and the date is on or after its
// registration date. A registered company with no date on file (older data) is taxed throughout.
// Used for tax charged on documents and tax claimed back on expenses alike.
export function taxable(company: { gst_registered: number; gst_registered_from: string | null }, date: string): boolean {
  if (company.gst_registered !== 1) return false;
  return company.gst_registered_from === null || date >= company.gst_registered_from;
}
