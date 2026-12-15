/**
 * ZALUZI.LV connector — the dborders.com REST API (POST + JSON everywhere). Read-only: login, user, the product tree, a product's
 * configuration, colours and `configuration/calculate` (the price). `/api/cart/*`, `/api/order/*`, `/api/claim/*`,
 * `/api/settlement/*` are never called (assertSafePath).
 *
 * Session: the login answers a JWT (≈24 h). It is kept by the SessionStore (encrypted in supplier_accounts) and in memory; a
 * request re-logs in when the token is about to end (10 min) or the API answers 401.
 */
import { politeFetch, SupplierError } from "./http";
import type { SessionStore, ZConfig, ZField } from "./types";

export const ZALUZI_BASE = "https://dborders.com";
const APP = "zaluzi";
const LANG = 2;
const OK = 3000;

const FORBIDDEN = /^\/api\/(cart|order|claim|settlement)\b/i;
export function assertSafePath(path: string) {
  if (FORBIDDEN.test(path) || !path.startsWith("/api/")) throw new SupplierError("bad", `forbidden path ${path}`);
}

type Envelope<T> = { responseCode?: number; message?: string | null; responseData?: T };

/** exp of a JWT (seconds → Date); null when it cannot be read. */
export function jwtExp(token: string): Date | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const json = JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as { exp?: number };
    return typeof json.exp === "number" ? new Date(json.exp * 1000) : null;
  } catch { return null; }
}

const mem = new Map<string, { token: string; exp: Date | null }>();
const SKEW_MS = 10 * 60_000;
const fresh = (t: { exp: Date | null } | null | undefined) => !!t && (!t.exp || t.exp.getTime() - Date.now() > SKEW_MS);

export class ZaluziClient {
  private companyId: number | null | undefined = undefined;
  constructor(private store: SessionStore, private base = ZALUZI_BASE, private memKey = "zaluzi") {}

  /** Log in with the owner's company / login / password; saves the token. Throws SupplierError("auth") when refused. */
  async login(): Promise<string> {
    const c = await this.store.creds();
    const res = await politeFetch("zaluzi", `${this.base}/api/user/login`, {
      method: "POST", headers: { "Content-Type": "application/json", "App-Name": APP, "X-App-Name": APP },
      body: JSON.stringify({ appName: APP, company: c.company ?? "", username: c.login, password: c.password }),
    });
    const j = (await res.json().catch(() => ({}))) as Envelope<{ token?: string }>;
    const token = j.responseData?.token;
    if (!res.ok || j.responseCode !== OK || !token) {
      mem.delete(this.memKey);
      await this.store.saveToken(null, null);
      throw new SupplierError(res.status >= 500 ? "network" : "auth", j.message || `login ${res.status}`, res.status);
    }
    const exp = jwtExp(token);
    mem.set(this.memKey, { token, exp });
    await this.store.saveToken(token, exp);
    return token;
  }

  private async token(): Promise<string> {
    const m = mem.get(this.memKey);
    if (fresh(m)) return m!.token;
    const stored = await this.store.loadToken();
    if (stored && fresh(stored)) { mem.set(this.memKey, stored); return stored.token; }
    return this.login();
  }

  /** POST a read endpoint; re-logs in once on 401. Returns responseData; throws on a non-3000 envelope. */
  async call<T>(path: string, body: Record<string, unknown>): Promise<T> {
    assertSafePath(path);
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.token();
      const res = await politeFetch("zaluzi", `${this.base}${path}`, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "App-Name": APP, "X-App-Name": APP }, body: JSON.stringify(body),
      });
      if (res.status === 401 || res.status === 403) {
        mem.delete(this.memKey);
        await this.store.saveToken(null, null);
        if (attempt === 0) continue;
        throw new SupplierError("session", `HTTP ${res.status}`, res.status);
      }
      const j = (await res.json().catch(() => null)) as Envelope<T> | null;
      if (!res.ok || !j) throw new SupplierError("bad", `HTTP ${res.status}`, res.status);
      if (j.responseCode !== OK) throw new SupplierError("bad", j.message || `code ${j.responseCode}`);
      return j.responseData as T;
    }
    throw new SupplierError("session", "session");
  }

  /** activeCompanyId of the user (may be null — passed as is). */
  async company(): Promise<number | null> {
    if (this.companyId !== undefined) return this.companyId;
    const d = await this.call<{ activeCompanyId?: number | null }>("/api/user/data", { languageId: LANG });
    this.companyId = d?.activeCompanyId ?? null;
    return this.companyId;
  }

  private async list(path: string, extra: Record<string, unknown>): Promise<{ id: number; text: string }[]> {
    const d = await this.call<{ configurationPositionFilterListItems?: { id: number; text: string }[] }>(path, { ...extra, languageId: LANG, companyId: await this.company() });
    return d?.configurationPositionFilterListItems ?? [];
  }
  rwg() { return this.list("/api/finishedGood/configuration/rwg", {}); }
  swg(rwgId: number) { return this.list("/api/finishedGood/configuration/swg", { rwgId }); }
  types(rwgId: number, swgId: number) { return this.list("/api/finishedGood/configuration/types", { rwgId, swgId }); }
  subtypes(rwgId: number, swgId: number, typeId: number) { return this.list("/api/finishedGood/configuration/subtypes", { rwgId, swgId, typeId }); }

  async configuration(ids: ZConfig["ids"]): Promise<{ configurationId: number; fields: ZField[] }> {
    const d = await this.call<{ configurationId: number; configurationFields: ZField[] }>("/api/finishedGood/configuration", {
      rwgId: ids.rwg, swgId: ids.swg, typeId: ids.type, subtypeId: ids.subtype || null, languageId: LANG, companyId: await this.company(),
    });
    return { configurationId: d.configurationId, fields: d.configurationFields ?? [] };
  }

  async colors(fulfillmentId: number, kpId: number | null): Promise<{ id: number; text: string }[]> {
    const d = await this.call<{ colors?: { id: number; text: string }[] }>("/api/finishedGood/color", {
      fulfillmentId, kpId, kindId: null, toneId: null, typeId: null, patternId: null, languageId: LANG,
    });
    return d?.colors ?? [];
  }

  /** The price: clientPrice in EUR (net purchase). ≤ 0 → the size is not allowed. */
  async calculate(cfg: Pick<ZConfig, "configurationId" | "fields" | "colors">, choices: Record<string, string>, wCm: number, hCm: number): Promise<{ purchase: number | null; info?: string | null; error?: unknown }> {
    // 15.12 live: the portal prices a missing colour as a (cheaper) valid price, so a required choice is never sent empty
    const missing = missingRequired(cfg, choices);
    if (missing.length) throw new SupplierError("choice", `выберите: ${missing.join(", ")}`);
    const body = { languageId: LANG, configurationId: cfg.configurationId, companyId: await this.company(), configurationPositions: calculatePositions(cfg, choices, wCm, hCm) };
    const d = await this.call<{ clientPrice?: number; clientCurrency?: string; info?: string | null; errorProdParam?: unknown }>("/api/finishedGood/configuration/calculate", body);
    const p = typeof d?.clientPrice === "number" ? d.clientPrice : 0;
    return { purchase: p > 0 ? Math.round(p * 100) : null, info: d?.info ?? null, error: d?.errorProdParam ?? null };
  }
}

/** Default option of a select-like field: isDefault, else the standard id, else the first visible one. */
export function defaultOption(f: ZField) {
  const opts = (f.options ?? []).filter((o) => o.visible !== false);
  return opts.find((o) => o.isDefault) ?? opts.find((o) => f.standard !== null && f.standard !== undefined && String(o.id) === String(f.standard)) ?? opts[0] ?? null;
}

/**
 * `configurationPositions` for EVERY visible field in order: Text {valueId:null, value:"100"} (cm; field 1 width, 2 height),
 * Select / Fulfillment / Color / Checkbox with options {valueId:<id>, value:<text>}, nothing chosen {valueId:null, value:null}.
 * Colours come from the stored colour list of the chosen Fulfillment option.
 */
export function calculatePositions(cfg: Pick<ZConfig, "fields" | "colors">, choices: Record<string, string>, wCm: number, hCm: number): { fieldId: number; valueId: number | null; value: string | null }[] {
  const out: { fieldId: number; valueId: number | null; value: string | null }[] = [];
  const fulfillment = cfg.fields.find((f) => f.type === "Fulfillment");
  const fulOpt = fulfillment ? chosenOption(fulfillment, choices) : null;
  for (const f of cfg.fields) {
    if (f.visible === false) continue;
    const id = f.fieldId;
    if (id === 1) { out.push({ fieldId: id, valueId: null, value: String(Math.round(wCm)) }); continue; }
    if (id === 2) { out.push({ fieldId: id, valueId: null, value: String(Math.round(hCm)) }); continue; }
    if (f.type === "Color") {
      const list = (fulOpt && cfg.colors?.[String(fulOpt.id)]) || Object.values(cfg.colors ?? {})[0] || [];
      const want = choices[String(id)];
      const c = (want ? list.find((x) => String(x.id) === want) : null) ?? null;
      out.push(c ? { fieldId: id, valueId: c.id, value: c.text } : { fieldId: id, valueId: null, value: null });
      continue;
    }
    if (f.options && f.options.length) {
      const o = chosenOption(f, choices);
      out.push(o ? { fieldId: id, valueId: o.id, value: o.text } : { fieldId: id, valueId: null, value: null });
      continue;
    }
    // 15.12 live: `standard` is a yes/no flag of the portal («true»/«false»), not a default value — sending «false» into a text or
    // checkbox field made /calculate answer HTTP 500. Nothing chosen → null, exactly as the portal's own form sends it.
    const v = choices[String(id)] ?? null;
    out.push({ fieldId: id, valueId: null, value: v });
  }
  return out;
}

/**
 * Labels of the required fields that would go to /calculate empty: a Color field (always needed when the product has colours for
 * the chosen «выполнение»), a required select / text whose chosen option is not found. [] = nothing missing.
 */
export function missingRequired(cfg: Pick<ZConfig, "fields" | "colors">, choices: Record<string, string>): string[] {
  const pos = calculatePositions(cfg, choices, 1, 1);
  const out: string[] = [];
  for (const f of cfg.fields) {
    if (f.visible === false || f.fieldId === 1 || f.fieldId === 2) continue;
    const p = pos.find((x) => x.fieldId === f.fieldId);
    if (!p || (p.valueId !== null && p.valueId !== undefined) || (p.value !== null && p.value !== "")) continue;
    if (f.type === "Color") {
      const fulfillment = cfg.fields.find((x) => x.type === "Fulfillment");
      const fulOpt = fulfillment ? chosenOption(fulfillment, choices) : null;
      const list = (fulOpt && cfg.colors?.[String(fulOpt.id)]) || Object.values(cfg.colors ?? {})[0] || [];
      if (list.length) out.push(f.fieldName || "цвет");
    } else if (f.isRequired || f.type === "Fulfillment") out.push(f.fieldName || String(f.fieldId));
  }
  return out;
}

function chosenOption(f: ZField, choices: Record<string, string>) {
  const want = choices[String(f.fieldId)];
  if (want === "") return null;
  if (want !== undefined) return (f.options ?? []).find((o) => String(o.id) === want) ?? null;
  return f.isRequired || f.type === "Fulfillment" ? defaultOption(f) : (f.options ?? []).find((o) => o.isDefault) ?? null;
}
