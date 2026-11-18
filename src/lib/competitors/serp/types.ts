/**
 * SERP provider abstraction (M5-1, `04` §1.5, `11` §7.3). The provider is chosen later by the owner: the panel talks to this interface,
 * one adapter (`dataforseo.ts`) exists today. A provider returns a snapshot of OUR Google results for our own keyword from Riga;
 * the panel never scrapes Google itself and never clicks an ad.
 */
import type { SerpBlock } from "@/lib/db/schema";

export type SerpAuth = { login: string; password: string };
export type SerpQuery = { keyword: string; lang: string; location: string; device: "mobile" | "desktop" };
export type ParsedSerpItem = { block: SerpBlock; position: number; domain: string; title: string; description: string; displayUrl: string };
export type SerpResult = {
  /** The provider's answer as received (kept in private storage for 90 days). */
  raw: unknown;
  items: ParsedSerpItem[];
  /** What the call cost, in millionths of a USD. */
  costMicros: number;
  /** The provider answered, but this results page has no ad block at all. */
  hasAdBlock: boolean;
};

export interface SerpProvider {
  key: string;
  label: string;
  /** Link to the terms that were read (the registry row keeps the date). */
  tosUrl: string;
  /** Planning price of one call, millionths of a USD (the limit is checked against it BEFORE the call). */
  estCostMicros: number;
  query(q: SerpQuery, auth: SerpAuth): Promise<SerpResult>;
  /** Cheap authenticated call: are the login and password valid. */
  checkAuth(auth: SerpAuth): Promise<{ ok: boolean; balanceUsd?: number; message?: string }>;
  /** Pure: provider answer → items (fixtures test this). */
  parse(raw: unknown): { items: ParsedSerpItem[]; hasAdBlock: boolean; costMicros: number };
}
