// Money math in integer cents. Rounding is half up on non-negative integers, done in integer arithmetic.

/** Throws RangeError unless n is a non-negative safe integer. */
export function assertCount(n: number, name: string): void {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
}

function safeProduct(a: number, b: number): number {
  const p = a * b;
  if (!Number.isSafeInteger(p)) throw new RangeError('amount too large');
  return p;
}

/** Tax on a subtotal at a rate in basis points, rounded half up to the cent. */
export function taxOn(subtotalCents: number, bp: number): number {
  assertCount(subtotalCents, 'subtotalCents');
  assertCount(bp, 'bp');
  return Math.floor((safeProduct(subtotalCents, bp) + 5000) / 10000);
}

/** Line amount from quantity in hundredths and unit price in cents, rounded half up. */
export function lineCents(qtyHundredths: number, unitCents: number): number {
  assertCount(qtyHundredths, 'qtyHundredths');
  assertCount(unitCents, 'unitCents');
  return Math.floor((safeProduct(qtyHundredths, unitCents) + 50) / 100);
}

/** Subtotal from rounded lines, then tax once on the subtotal. */
export function documentTotals(
  lines: { qtyHundredths: number; unitCents: number }[],
  bp: number,
): { subtotalCents: number; taxCents: number; totalCents: number } {
  let subtotalCents = 0;
  for (const l of lines) subtotalCents += lineCents(l.qtyHundredths, l.unitCents);
  assertCount(subtotalCents, 'subtotalCents');
  const taxCents = taxOn(subtotalCents, bp);
  return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents };
}
