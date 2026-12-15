// $10 million: the most one invoice, quote, payment, deposit or expense can be. The server refuses
// more (too_large); the invoice editor says so before saving.
export const MAX_AMOUNT_CENTS = 1_000_000_000;
