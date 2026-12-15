// Dates arrive as YYYY-MM-DD (or YYYY-MM) strings in the company's local date. They are shown
// by splitting the string, never through Date, so a time zone can never shift the day.
export const FULL_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12" -> "Dec 2026" */
export const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

/** "2026-12-08" -> "Dec 8" */
export const shortDate = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;

/** "2026-12-08" -> "Dec 8, 2026" */
export const longDate = (d: string) => `${shortDate(d)}, ${d.slice(0, 4)}`;

/** "2027-02-10" -> "February 10, 2027" (deadlines and other dates that must not be misread). */
export const fullDate = (d: string) => `${FULL_MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}, ${d.slice(0, 4)}`;
