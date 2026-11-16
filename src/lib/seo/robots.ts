/** robots.txt: правила для нашего робота (или `*`), самое длинное совпадение выигрывает, `Allow` при равенстве. Чистая функция. */
export const SEO_BOT_TOKEN = "GlebProtkoPanel";

type Rule = { allow: boolean; pattern: string };

function groupsOf(text: string): { agents: string[]; rules: Rule[] }[] {
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let cur: { agents: string[]; rules: Rule[] } | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const i = line.indexOf(":");
    if (i < 0) continue;
    const key = line.slice(0, i).trim().toLowerCase(), value = line.slice(i + 1).trim();
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((key === "allow" || key === "disallow") && cur) {
      lastWasAgent = false;
      if (value) cur.rules.push({ allow: key === "allow", pattern: value.slice(0, 500) });
      else if (key === "allow") cur.rules.push({ allow: true, pattern: "/" });
    } else lastWasAgent = false;
  }
  return groups;
}

function matchLen(pattern: string, path: string): number {
  // `*` — любая цепочка, `$` в конце — конец пути; остальное — начало пути
  const end = pattern.endsWith("$");
  const body = end ? pattern.slice(0, -1) : pattern;
  const re = new RegExp(`^${body.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}${end ? "$" : ""}`);
  return re.test(path) ? body.replace(/\*/g, "").length : -1;
}

export function robotsAllows(robotsTxt: string, path: string, token = SEO_BOT_TOKEN): boolean {
  const t = token.toLowerCase();
  const groups = groupsOf(robotsTxt);
  const mine = groups.filter((g) => g.agents.some((a) => a !== "*" && t.includes(a)));
  const use = mine.length ? mine : groups.filter((g) => g.agents.includes("*"));
  let best = -1, allow = true;
  for (const g of use) for (const r of g.rules) {
    const n = matchLen(r.pattern, path);
    if (n > best || (n === best && r.allow)) { if (n >= 0) { best = n; allow = r.allow; } }
  }
  return allow;
}

export function sitemapsOf(robotsTxt: string): string[] {
  return [...robotsTxt.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)].map((m) => m[1]);
}
