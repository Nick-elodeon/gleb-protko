/**
 * Dextera connector — the Odoo website didmena.dextera.lt with the owner's login (session cookie). Read-only: the login form, the
 * catalog pages, a product page, `adjust_selections_website` (the product's options and fabrics) and `get_combination_info_website`
 * (the price: `price` = our purchase, `list_price` = retail). Never /shop/cart/*, /shop/change_pricelist/* or anything that
 * changes the account (assertSafePath).
 *
 * Login: GET /web/login → the hidden csrf_token and a session_id cookie; POST /web/login (form) → the session_id of the logged-in
 * user (a redirect away from /web/login). A JSON-RPC answer «Session expired» → one re-login and the call again.
 */
import { politeFetch, SupplierError } from "./http";
import { inputs, links, selects, titleOf } from "./html";
import type { DConfig, DMeasure, DSelect, SessionStore } from "./types";

export const DEXTERA_BASE = "https://didmena.dextera.lt";

const ALLOWED = /^\/(([a-z]{2}(_[A-Z]{2})?\/)?web\/login(\?[^#]*)?$|en\/?$|en\/shop(\/category\/[\w-]+(\/page\/\d+)?|\/product\/[\w-]+|\/page\/\d+)?$|sale_product_configurator\/adjust_selections_website$|sale\/get_combination_info_website$)/;
export function assertSafePath(path: string) {
  if (/\/shop\/(cart|change_pricelist|checkout|address|payment|confirm)/i.test(path) || !ALLOWED.test(path)) throw new SupplierError("bad", `forbidden path ${path}`);
}

function sessionFrom(res: Response): string | null {
  const h = res.headers as Headers & { getSetCookie?: () => string[] };
  const all = h.getSetCookie ? h.getSetCookie() : (res.headers.get("set-cookie") ?? "").split(/,(?=\s*[\w-]+=)/);
  for (const c of all) { const m = /(?:^|\s)session_id=([^;]+)/.exec(c); if (m) return m[1]; }
  return null;
}

const mem = new Map<string, string>();
/** Odoo sessions last days; re-login happens on «Session expired». The stored cookie is trusted for 7 days. */
const SESSION_DAYS = 7;

export class DexteraClient {
  constructor(private store: SessionStore, private base = DEXTERA_BASE, private memKey = "dextera") {}

  private async get(path: string, cookie: string | null): Promise<Response> {
    assertSafePath(path);
    return politeFetch("dextera", `${this.base}${path}`, { method: "GET", redirect: "manual", headers: { Accept: "text/html", ...(cookie ? { Cookie: `session_id=${cookie}` } : {}) } });
  }

  /** The login form flow. Throws SupplierError("auth") when Odoo shows the login page again. */
  async login(): Promise<string> {
    const c = await this.store.creds();
    // 15.12 live: GET /web/login answers 302 (language prefix, e.g. /lt/web/login or /en/web/login): follow the redirects on the
    // same site (max 5), keeping the session cookie each answer sets; the form is posted to the path that showed it
    let path = "/en/web/login";
    let pre: string | null = null;
    let page = await this.get(path, null);
    for (let hop = 0; hop < 5 && page.status >= 300 && page.status < 400; hop++) {
      pre = sessionFrom(page) ?? pre;
      const loc = page.headers.get("location") ?? "";
      let next: URL;
      try { next = new URL(loc, `${this.base}${path}`); } catch { break; }
      if (next.origin !== new URL(this.base).origin) break;
      path = `${next.pathname}${next.search}`;
      page = await this.get(path, pre);
    }
    const html = await page.text();
    const csrf = inputs(html).find((i) => i.name === "csrf_token")?.value;
    pre = sessionFrom(page) ?? pre;
    if (!csrf) throw new SupplierError(page.status >= 500 ? "network" : "bad", `csrf_token not found (${path})`, page.status);
    const res = await politeFetch("dextera", `${this.base}${path.split("?")[0]}`, {
      method: "POST", redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...(pre ? { Cookie: `session_id=${pre}` } : {}) },
      body: new URLSearchParams({ csrf_token: csrf, login: c.login, password: c.password, redirect: "/" }).toString(),
    });
    const loc = res.headers.get("location") ?? "";
    const sid = sessionFrom(res) ?? pre;
    const redirected = res.status >= 300 && res.status < 400 && !/\/web\/login/.test(loc);
    if (!redirected || !sid) {
      mem.delete(this.memKey);
      await this.store.saveToken(null, null);
      throw new SupplierError(res.status >= 500 ? "network" : "auth", "login refused", res.status);
    }
    mem.set(this.memKey, sid);
    await this.store.saveToken(sid, new Date(Date.now() + SESSION_DAYS * 86_400_000));
    return sid;
  }

  private async session(): Promise<string> {
    const m = mem.get(this.memKey);
    if (m) return m;
    const s = await this.store.loadToken();
    if (s && (!s.exp || s.exp.getTime() > Date.now())) { mem.set(this.memKey, s.token); return s.token; }
    return this.login();
  }

  private async drop() { mem.delete(this.memKey); await this.store.saveToken(null, null); }

  /** JSON-RPC call; on «Session expired» logs in again once. */
  async rpc<T>(path: string, params: Record<string, unknown>): Promise<T> {
    assertSafePath(path);
    for (let attempt = 0; attempt < 2; attempt++) {
      const sid = await this.session();
      const res = await politeFetch("dextera", `${this.base}${path}`, {
        method: "POST", redirect: "manual", headers: { "Content-Type": "application/json", Cookie: `session_id=${sid}` },
        body: JSON.stringify({ jsonrpc: "2.0", method: "call", params }),
      });
      const j = (await res.json().catch(() => null)) as { result?: T; error?: { code?: number; message?: string; data?: { name?: string; message?: string } } } | null;
      const expired = (res.status >= 300 && res.status < 400) || res.status === 401 || res.status === 403
        || (j?.error && (j.error.code === 100 || /session/i.test(`${j.error.data?.name ?? ""} ${j.error.message ?? ""}`)));
      if (expired) { await this.drop(); if (attempt === 0) continue; throw new SupplierError("session", "session expired"); }
      if (!res.ok || !j) throw new SupplierError("bad", `HTTP ${res.status}`, res.status);
      if (j.error) throw new SupplierError("bad", j.error.data?.message ?? j.error.message ?? "rpc error");
      return j.result as T;
    }
    throw new SupplierError("session", "session");
  }

  /** A logged-in HTML page (re-login once when Odoo redirects to /web/login). */
  async page(path: string): Promise<string> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const sid = await this.session();
      const res = await this.get(path, sid);
      if (res.status >= 300 && res.status < 400) {
        if (/\/web\/login/.test(res.headers.get("location") ?? "")) { await this.drop(); if (attempt === 0) continue; throw new SupplierError("session", "session expired"); }
        throw new SupplierError("bad", `redirect ${res.headers.get("location")}`);
      }
      if (!res.ok) throw new SupplierError(res.status >= 500 ? "network" : "bad", `HTTP ${res.status}`, res.status);
      return res.text();
    }
    throw new SupplierError("session", "session");
  }

  /** Categories from the /en/ menu (or the known list when the menu has none). */
  async categories(): Promise<string[]> {
    const html = await this.page("/en/");
    const found = links(html, /^(https?:\/\/[^/]+)?\/en\/shop\/category\/[\w-]+$/).map((h) => h.replace(/^https?:\/\/[^/]+/, ""));
    return found.length ? found : KNOWN_CATEGORIES.map((s) => `/en/shop/category/${s}`);
  }

  /** Product links of a category, all its pages. */
  async productsOf(category: string): Promise<string[]> {
    const out: string[] = [];
    for (let n = 1; n <= 20; n++) {
      const html = await this.page(n === 1 ? category : `${category}/page/${n}`);
      const found = links(html, /^(https?:\/\/[^/]+)?\/en\/shop\/product\/[\w-]+$/).map((h) => h.replace(/^https?:\/\/[^/]+/, ""));
      const fresh = found.filter((h) => !out.includes(h));
      if (!fresh.length) break;
      out.push(...fresh);
      if (!html.includes(`/page/${n + 1}`)) break;
    }
    return out;
  }

  /** Product page → template / product ids, title and the measure selects. */
  async product(url: string): Promise<{ title: string; tmpl: number; pid: number; measures: DMeasure[] }> {
    return parseProductPage(await this.page(url));
  }

  /** The option selects of a product (big answer: cached per product by the catalog sync). */
  async options(tmpl: number, pid: number, measureIds: string[]): Promise<DSelect[]> {
    const r = await this.rpc<unknown[]>("/sale_product_configurator/adjust_selections_website", {
      product_template_id: tmpl, edit_combination: [], combination: measureIds.map(Number), parent_combination: [], pricelist_id: false,
      a1: null, a2: null, b1: null, b2: null, product_id: pid, add_qty: 1, product_custom_attribute_values: [], mrp_note: "", install_note: "", order_line_id: "", edit_line: "",
    });
    const html = Array.isArray(r) && typeof r[1] === "string" ? r[1] : "";
    return parseOptionSelects(html);
  }

  /** The price of a combination at a size (metres). */
  async price(cfg: Pick<DConfig, "tmpl" | "pid" | "measures" | "selects">, choices: Record<string, string>, wM: number, hM: number) {
    return this.rpc<CombinationInfo>("/sale/get_combination_info_website", combinationParams(cfg, choices, wM, hM));
  }
}

export const KNOWN_CATEGORIES = ["roller-blinds-day-night-36", "roller-blinds-classic-34", "nets-37", "blinds-wooden-41", "blinds-pleated-39", "blinds-scandinavian-style-40", "blinds-vertical-42", "blinds-roller-shutters-and-grilles-52", "awnings-48", "automatic-curtain-rails-53"];

export type CombinationInfo = {
  price?: number; list_price?: number; is_not_manufacturable?: boolean; warnings?: string[];
  limits?: Record<string, { minimum_value?: number; warning_value?: number; maximum_value?: number }>;
};

export function parseProductPage(html: string): { title: string; tmpl: number; pid: number; measures: DMeasure[] } {
  const ins = inputs(html);
  const val = (n: string) => Number(ins.find((i) => i.name === n)?.value ?? NaN);
  const measures: DMeasure[] = [];
  for (const s of selects(html)) {
    const name = s.attrs.name ?? "";
    if (!/^measure_/.test(name)) continue;
    const o = s.options[0];
    if (!o) continue;
    measures.push({ name, id: o.attrs.value ?? "", variable: o.attrs["data-value_name"] ?? s.attrs["data-value_name"] ?? "", attributeId: s.attrs["data-attribute_id"] ?? o.attrs["data-attribute_id"] ?? null });
  }
  return { title: titleOf(html), tmpl: val("product_template_id"), pid: val("product_id"), measures };
}

const SKIP = /choose a fabric|^no fabric$/i;
export function parseOptionSelects(html: string): DSelect[] {
  return selects(html).filter((s) => /^ptal-/.test(s.attrs.name ?? "")).map((s) => ({
    name: s.attrs.name!, attributeId: s.attrs["data-attribute_id"] ?? "",
    label: s.options.find((o) => o.attrs["data-attribute_name"])?.attrs["data-attribute_name"] ?? s.attrs["data-attribute_name"] ?? s.attrs.name!,
    options: s.options.filter((o) => (o.attrs.value ?? "") !== "" && !SKIP.test(o.text)).map((o) => ({ id: o.attrs.value!, text: o.text, ...("selected" in o.attrs ? { selected: true } : {}) })),
  }));
}

/** «FRANK WHITE 0100 2.4m [84] (250FR0100)» → «84»; «… [CONTRACT 90] …» → «CONTRACT 90»; none → "". */
export const fabricGroup = (text: string) => /\[([^\]]+)\]/.exec(text)?.[1]?.trim() ?? "";

/** Is a select the fabric list (price groups in brackets)? */
export const isFabricSelect = (s: DSelect) => /fabric|material|audin/i.test(s.label) || s.options.filter((o) => /\[[^\]]+\]/.test(o.text)).length >= Math.max(3, s.options.length / 2);

const num = (x: number) => String(Math.round(x * 1000) / 1000);

/**
 * get_combination_info_website params: the measure ids, then every ptal select's chosen value in DOM order (default: the
 * selected option, else the first); a1 = width, b1 = height (metres, as text); custom values for gam_plotis / gam_aukstis.
 */
export function combinationParams(cfg: Pick<DConfig, "tmpl" | "pid" | "measures" | "selects">, choices: Record<string, string>, wM: number, hM: number) {
  const combination = [...cfg.measures.map((m) => Number(m.id)), ...cfg.selects.map((s) => Number(choices[s.name] ?? s.options.find((o) => o.selected)?.id ?? s.options[0]?.id))].filter((x) => Number.isFinite(x));
  const custom = cfg.measures.filter((m) => m.variable === "gam_plotis" || m.variable === "gam_aukstis").map((m) => ({
    custom_product_template_attribute_value_id: Number(m.id), custom_value: num(m.variable === "gam_plotis" ? wM : hM), variable_name: m.variable, attribute_id: m.attributeId ? Number(m.attributeId) : null,
  }));
  return { product_template_id: cfg.tmpl, product_id: cfg.pid, combination, add_qty: 1, pricelist_id: false, a1: num(wM), a2: null, b1: num(hM), b2: null, product_custom_attribute_values: custom };
}

/** Only «Not manufacturable: gam_…» makes a size invalid (fabric-size warnings do not change the price). */
export const sizeRefused = (info: CombinationInfo) => (info.warnings ?? []).some((w) => /Not manufacturable:\s*gam_/i.test(w));
