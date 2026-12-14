// Display words for the fixed API values.
export const CATEGORY_LABELS: Record<string, string> = {
  materials: 'Materials',
  tools: 'Tools',
  fuel: 'Fuel',
  vehicle: 'Vehicle',
  subcontractors: 'Subcontractors',
  insurance: 'Insurance',
  office: 'Office',
  software: 'Software',
  advertising: 'Advertising',
  rent: 'Rent',
  professional_fees: 'Professional fees',
  meals: 'Meals',
  other: 'Other',
};

export const METHOD_LABELS: Record<string, string> = {
  etransfer: 'E-transfer',
  cash: 'Cash',
  cheque: 'Cheque',
  card: 'Card',
};

// Soft tile colours from the core palette, picked by name so a client keeps its colour.
const TILES = ['--sp-clay-200', '--sp-iris-200', '--sp-pine-200', '--sp-gold-200', '--sp-ink-200'];
export function tileColour(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `var(${TILES[h % TILES.length]})`;
}
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '·';
