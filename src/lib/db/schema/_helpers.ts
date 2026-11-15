import { timestamp } from "drizzle-orm/pg-core";

/** `timestamptz` column. */
export const ts = (name: string) => timestamp(name, { withTimezone: true });
