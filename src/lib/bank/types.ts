/** Shapes shared by the statement parsers (camt.053, CSV), the matcher and the service. Pure: no database here. */
export type ParsedLine = {
  bookedOn: string; // YYYY-MM-DD (Riga)
  valueOn: string | null;
  /** Signed cents: incoming > 0, outgoing < 0. */
  amountCents: number;
  currency: string;
  counterparty: string;
  counterpartyIban: string;
  purpose: string;
  reference: string;
  bankRef: string;
  accountIban: string;
};

export type ParsedStatement = {
  format: "camt053" | "csv";
  accountIban: string;
  currency: string;
  periodFrom: string | null;
  periodTo: string | null;
  openingCents: number | null;
  closingCents: number | null;
  lines: ParsedLine[];
  /** Rows that were skipped on purpose (headers, balances, pending): their count, for the summary. */
  skipped: number;
  warnings: string[];
};

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_LINES = 20_000;
