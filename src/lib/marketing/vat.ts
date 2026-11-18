/**
 * VAT of ad spend and the legal entity that pays (M1-8, P1-14). The platform reports spend; what the business really pays is
 * spend × (1 + non-recoverable VAT). The share comes from the accountant's answer (Q-F1); until it is given the default 21 % is used
 * and every number that rests on it is marked «допущение». If the platform's own figure already includes VAT (answer per account), nothing is added.
 * Transfers between the two businesses (E3) are switched off unless BOTH businesses are the same legal entity.
 */
export const DEFAULT_VAT_PCT = 21;

export type VatSettings = { vatNonrecoverablePct: number | null; sameLegalEntity: boolean | null };
export type PayerInfo = { vatIncludedInSpend: boolean | null; payerEntity: string };

export type VatResult = { cents: number; vatCents: number; pct: number; assumed: boolean; included: boolean };

/** `spendCents` is what the platform shows. */
export function withVat(spendCents: number, s: Pick<VatSettings, "vatNonrecoverablePct"> | null, payer: Pick<PayerInfo, "vatIncludedInSpend"> | null): VatResult {
  const answered = s?.vatNonrecoverablePct != null;
  const pct = answered ? s!.vatNonrecoverablePct! : DEFAULT_VAT_PCT;
  const included = payer?.vatIncludedInSpend === true;
  const vatCents = included ? 0 : Math.round((spendCents * pct) / 100);
  // «assumed»: the share was not answered and VAT is actually added
  return { cents: spendCents + vatCents, vatCents, pct: included ? 0 : pct, assumed: !answered && !included, included };
}

/** E3 (a transfer between the businesses) works only when both businesses are explicitly the same legal entity. */
export function e3Enabled(a: Pick<VatSettings, "sameLegalEntity"> | null, b: Pick<VatSettings, "sameLegalEntity"> | null): boolean {
  return a?.sameLegalEntity === true && b?.sameLegalEntity === true;
}
