import type { SerpProvider } from "./types";
import { dataforseo } from "./dataforseo";

/** Providers the panel can talk to. A second adapter (SerpApi) is one more file and one line here; its ToS were not obtained in the research (`04` §1.4). */
export const SERP_PROVIDERS: Record<string, SerpProvider> = { [dataforseo.key]: dataforseo };
export const providerByKey = (k: string): SerpProvider | null => SERP_PROVIDERS[k] ?? null;
export type { SerpProvider, SerpQuery, SerpAuth, SerpResult, ParsedSerpItem } from "./types";
