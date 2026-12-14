/** Tiny HTML readers for the Dextera (Odoo) pages: attributes, inputs, selects with options, links. Regex-based, no DOM. */

export function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|#39);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k === "amp") return "&"; if (k === "lt") return "<"; if (k === "gt") return ">"; if (k === "quot") return "\""; if (k === "apos" || k === "#39") return "'"; if (k === "nbsp") return " ";
    if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16));
    if (k.startsWith("#")) return String.fromCodePoint(parseInt(k.slice(1), 10));
    return m;
  });
}

export function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([\w:.-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  const inner = tag.replace(/^<\s*[\w-]+/, "").replace(/\/?>$/, "");
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner))) out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? "");
  return out;
}

const text = (html: string) => decode(html.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();

/** Every `<input>` with its attributes. */
export function inputs(html: string): Record<string, string>[] {
  return [...html.matchAll(/<input\b[^>]*>/gi)].map((m) => attrs(m[0]));
}

export type HtmlOption = { attrs: Record<string, string>; text: string };
export type HtmlSelect = { attrs: Record<string, string>; options: HtmlOption[] };

/** Every `<select>` in document order with its options. */
export function selects(html: string): HtmlSelect[] {
  const out: HtmlSelect[] = [];
  for (const m of html.matchAll(/<select\b[^>]*>([\s\S]*?)<\/select>/gi)) {
    const open = /^<select\b[^>]*>/i.exec(m[0])![0];
    const options = [...m[1].matchAll(/<option\b[^>]*>([\s\S]*?)(?=<option\b|<\/option>|$)/gi)].map((o) => ({ attrs: attrs(/^<option\b[^>]*>/i.exec(o[0])![0]), text: text(o[1]) }));
    out.push({ attrs: attrs(open), options });
  }
  return out;
}

/** href of every `<a>` matching a pattern (deduplicated, in order). */
export function links(html: string, re: RegExp): string[] {
  const seen = new Set<string>();
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi)) {
    const href = decode(m[1] ?? m[2] ?? "").split("#")[0].split("?")[0];
    if (re.test(href)) seen.add(href);
  }
  return [...seen];
}

export function titleOf(html: string): string {
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  if (h1) return text(h1[1]);
  const t = /<title>([\s\S]*?)<\/title>/i.exec(html);
  return t ? text(t[1]).replace(/\s*\|.*$/, "") : "";
}
