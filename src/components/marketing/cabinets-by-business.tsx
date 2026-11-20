import { BizDot } from "@/components/ui";

/** «Кабинеты по компаниям» (20.11, просьба владельца): какие рекламные кабинеты и страницы чьи, видно сразу — Polar слева, HomeStory справа. */
export type CabinetRow = {
  platform: string;
  name: string;
  externalId: string;
  defaultBusiness: "polar" | "homestory" | null;
  syncEnabled: boolean;
  syncState: Record<string, { at?: string; ok?: boolean } | undefined> | null;
};
export type PageRow = { channel: string; name: string | null; business: "polar" | "homestory" };

const PLATFORM: Record<string, string> = { meta: "Meta", google: "Google Ads" };
const STALE_MS = 26 * 3600_000;

function lastOk(r: CabinetRow): number {
  return Object.values(r.syncState ?? {}).reduce((m, x) => (x?.ok && x.at ? Math.max(m, Date.parse(x.at)) : m), 0);
}

function stateOf(r: CabinetRow, now: number): { text: string; tone: "ok" | "warn" | "muted" } {
  if (!r.syncEnabled) return { text: "не используется", tone: "muted" };
  const t = lastOk(r);
  if (!t) return { text: "ждёт первой загрузки", tone: "warn" };
  const d = new Date(t).toLocaleDateString("ru-RU", { day: "numeric", month: "short", timeZone: "Europe/Riga" });
  return now - t > STALE_MS ? { text: `не обновляется с ${d}`, tone: "warn" } : { text: "данные идут", tone: "ok" };
}

const TONE = { ok: "text-ok-text", warn: "text-warn-text", muted: "text-muted" } as const;

function Cabinet({ r, now }: { r: CabinetRow; now: number }) {
  const s = stateOf(r, now);
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-3 py-1.5 text-sm">
      <span><span className="font-semibold">{PLATFORM[r.platform] ?? r.platform}</span> · {r.name}</span>
      <span className={TONE[s.tone]}>{s.text}</span>
    </li>
  );
}

export function CabinetsByBusiness({ cabinets, pages, now = Date.now() }: { cabinets: CabinetRow[]; pages: PageRow[]; now?: number }) {
  const col = (biz: "polar" | "homestory", title: string) => {
    const own = cabinets.filter((c) => c.syncEnabled && c.defaultBusiness === biz);
    const social = pages.filter((p) => p.business === biz);
    return (
      <div data-biz={biz} className="rounded-xl border border-line border-l-4 border-l-brand bg-white p-3">
        <h3 className="flex items-center gap-2 font-semibold"><BizDot biz={biz} />{title}</h3>
        {own.length ? <ul className="mt-1 divide-y divide-line">{own.map((r) => <Cabinet key={r.platform + r.externalId} r={r} now={now} />)}</ul>
          : <p className="mt-1 text-sm text-muted">Рекламных кабинетов нет.</p>}
        {social.length > 0 && <p className="mt-2 text-sm text-ink-2">Страницы: {social.map((p) => `${p.channel === "instagram" ? "Instagram" : "Facebook"} ${p.channel === "instagram" ? "@" : ""}${p.name ?? ""}`).join(" · ")}</p>}
      </div>
    );
  };
  const mixed = cabinets.filter((c) => c.syncEnabled && !c.defaultBusiness);
  const unused = cabinets.filter((c) => !c.syncEnabled);
  return (
    <section className="card space-y-3 p-4" aria-labelledby="by-biz">
      <h2 id="by-biz" className="h2">Кабинеты по компаниям</h2>
      <div className="grid gap-3 md:grid-cols-2">{col("polar", "Polar Recovery Club")}{col("homestory", "HomeStory")}</div>
      {mixed.length > 0 && (
        <div className="rounded-xl border border-line p-3">
          <h3 className="font-semibold">Вперемешку — делятся по названию кампании</h3>
          <ul className="mt-1 divide-y divide-line">{mixed.map((r) => <Cabinet key={r.platform + r.externalId} r={r} now={now} />)}</ul>
        </div>
      )}
      {unused.length > 0 && (
        <div className="rounded-xl border border-dashed border-line p-3">
          <h3 className="font-semibold">Не привязаны — данные не читаются</h3>
          <ul className="mt-1 divide-y divide-line">{unused.map((r) => <Cabinet key={r.platform + r.externalId} r={r} now={now} />)}</ul>
          <p className="mt-1 text-xs text-muted">Чтобы привязать, выберите компанию у кабинета ниже.</p>
        </div>
      )}
    </section>
  );
}
