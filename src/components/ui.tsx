import clsx from "clsx";
import type { ReactNode } from "react";
import type { Post } from "@/lib/db/schema";
import { fmtMoney, toCents } from "@/lib/money";
import { t as tl } from "@/i18n";
import { StatusPill, type StatusTone } from "./ui/status-pill";

const P: Record<string, string> = {
  today: "M3 12l9-8 9 8M5 10v10h5v-6h4v6h5V10",
  inbox: "M4 13l2-8h12l2 8M4 13v6h16v-6M4 13h5l1 2h4l1-2h5",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  check: "M5 12l4 4 10-10",
  chart: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  flask: "M9 3h6M10 3v6L4 19a1 1 0 0 0 1 2h14a1 1 0 0 0 1-2l-6-10V3",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-2.7-1.1l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0-1.1-2.7H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.1-2.7l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 2.7-1.1V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0 1.1 2.7H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1.3z",
  plus: "M12 5v14M5 12h14",
  story: "M8 3h8a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z",
  post: "M4 4h16v16H4zM4 15l5-5 4 4 3-3 4 4",
  carousel: "M7 5h10v14H7zM3 7v10M21 7v10",
  reel: "M4 4h16v16H4zM10 9l5 3-5 3z",
  mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3",
  ads: "M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1zM15 9a3 3 0 0 1 0 6M18 6a7 7 0 0 1 0 12",
  alert: "M12 9v4M12 17h.01M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  up: "M12 19V5M5 12l7-7 7 7",
  down: "M12 5v14M19 12l-7 7-7-7",
  telegram: "M21 4L3 11l6 2 2 6 3-4 5 4z",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  overview: "M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z",
  chat: "M4 5h16v11H9l-5 4z",
  task: "M4 4h16v16H4zM8 12l3 3 5-6",
  users: "M16 19v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM21 19v-1a4 4 0 0 0-3-3.9M15.5 3.2a3.5 3.5 0 0 1 0 6.7",
  deal: "M3 7h18v12H3zM8 7V5h8v2M3 12h18",
  order: "M4 4h16M6 4v16M18 4v16M6 8c4 2 8 2 12 0M6 13c4 2 8 2 12 0",
  drop: "M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z",
  send: "M4 12l16-8-6 16-3-7z",
  megaphone: "M3 10v4l11 5V5zM14 8a4 4 0 0 1 0 8M18 6v12",
  image: "M4 5h16v14H4zM4 15l4-4 4 4 3-3 5 5M15 9h.01",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  bell: "M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0",
  phone: "M5 3h4l2 5-3 2a11 11 0 0 0 6 6l2-3 5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 5a2 2 0 0 1 2-2z",
  mail: "M3 5h18v14H3zM3 6l9 7 9-7",
  instagram: "M4 4h16v16H4zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM17 7h.01",
  whatsapp: "M4 20l1.5-4A8 8 0 1 1 8 18.5zM9 9c0 3 3 6 6 6l1-1.5-2-1-1 1c-1 0-3-2-3-3l1-1-1-2z",
  web: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18",
  menu: "M4 7h16M4 12h16M4 17h16",
  x: "M6 6l12 12M18 6L6 18",
  note: "M5 4h10l4 4v12H5zM14 4v5h5",
  lock: "M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4",
  grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  pin: "M12 21s7-6 7-11a7 7 0 0 0-14 0c0 5 7 11 7 11zM12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
  spark: "M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  eyeoff: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 4l16 16",
  scissors: "M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.1 7.9L20 20M8.1 16.1L20 4",
  merge: "M8 4l4 4 4-4M8 20l4-4 4 4M5 12h14",
  chevron: "M9 6l6 6-6 6",
  back: "M15 6l-6 6 6 6",
  euro: "M17 6a7 7 0 1 0 0 12M4 10h9M4 14h9",
  expand: "M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7",
  sun: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  decide: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12l3 3 5-6",
  autopilot: "M20 12a8 8 0 0 1-14 5.3M4 12a8 8 0 0 1 14-5.3M18 3v4h-4M6 21v-4h4",
  camera: "M4 8h3l2-3h6l2 3h3v12H4zM12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  trash: "M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  pencil: "M4 20l1-4L16 5l3 3L8 19zM14 7l3 3",
  copy: "M8 8h12v12H8zM4 16V4h12",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
};

export function Icon({ name, className = "h-5 w-5" }: { name: keyof typeof P | string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={P[name] ?? P.post} />
    </svg>
  );
}

/** Статус поста → один из 6 тонов StatusPill (SPEC §8.1). */
const POST_TONE: Record<Post["status"], StatusTone> = {
  draft: "neutral", generating: "progress", ready: "progress", pending_approval: "waiting", approved: "done",
  scheduled: "progress", publishing: "progress", published: "done", failed: "problem", rejected: "muted",
};
export const STATUS_TEXT: Record<Post["status"], string> = {
  draft: "Черновик", generating: "Готовлю пост…", ready: "Ждёт одобрения", pending_approval: "Ждёт одобрения", approved: "Одобрен",
  scheduled: "Запланирован", publishing: "Публикуется…", published: "Опубликован", failed: "Ошибка", rejected: "Отклонён",
};

/** Совместимость: старое имя. Новый код берёт `StatusPill` напрямую. */
export function StatusBadge({ status }: { status: Post["status"] }) {
  return <StatusPill tone={POST_TONE[status]} dot={false}>{STATUS_TEXT[status]}</StatusPill>;
}

const FMT_TEXT = { story: "Сторис", post: "Фото", carousel: "Карусель", reel: "Reels" } as const;
export function FormatBadge({ format }: { format: Post["format"] }) {
  return (
    <span className="chip bg-surface-sunken text-ink border border-line">
      <Icon name={format} className="h-3.5 w-3.5" />
      {FMT_TEXT[format]}
    </span>
  );
}

export function Kpi({ label, value, unit, delta, hint }: { label: string; value: string | number | null; unit?: string; delta?: number | null; hint?: string }) {
  return (
    <div className="card p-4">
      <div className="text-micro font-semibold text-muted">{label}</div>
      <div className="mt-2 flex items-baseline gap-1.5">
        <span className="num font-display text-display text-ink">{value ?? "—"}</span>
        {unit && <span className="text-body font-semibold text-muted">{unit}</span>}
      </div>
      <div className="mt-2 flex items-center gap-2 text-small">
        {delta !== undefined && delta !== null && (
          <span className={clsx("inline-flex items-center gap-0.5 font-bold", delta >= 0 ? "text-ok-text" : "text-bad-text")}>
            <Icon name={delta >= 0 ? "up" : "down"} className="h-3 w-3" />
            {Math.abs(delta)}%
          </span>
        )}
        {hint && <span className="text-muted">{hint}</span>}
      </div>
    </div>
  );
}

/** Совместимость: простая пустая карточка. Новый код берёт `EmptyState` из ui/empty-state. */
export function Empty({ title, text, action }: { title: string; text: string; action?: ReactNode }) {
  return (
    <div className="card flex flex-col items-center px-6 py-10 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-surface-sunken text-muted"><Icon name="inbox" /></div>
      <div className="h2">{title}</div>
      <p className="mt-1 max-w-sm text-body text-muted">{text}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Sparkline({ values, className = "h-10 w-full", color = "rgb(var(--brand))" }: { values: number[]; className?: string; color?: string }) {
  if (!values.length) return null;
  const max = Math.max(1, ...values);
  const w = 100, h = 30;
  const pts = values.map((v, i) => `${(i / Math.max(1, values.length - 1)) * w},${h - (v / max) * (h - 2) - 1}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className={className} aria-hidden>
      <polyline points={`0,${h} ${pts} ${w},${h}`} fill={color} fillOpacity={0.08} stroke="none" />
      <polyline points={pts} fill="none" stroke={color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function Bars({ data, className = "h-36" }: { data: { label: string; value: number }[]; className?: string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div className={clsx("flex items-end gap-1.5", className)}>
      {data.map((d, i) => (
        <div key={i} className="flex h-full flex-1 flex-col items-center justify-end gap-1" title={`${d.label}: ${d.value}`}>
          <div className="num text-micro font-semibold text-muted">{d.value || ""}</div>
          <div className="w-full rounded-t-md bg-primary/80" style={{ height: `${Math.max(2, (d.value / max) * 100)}%` }} />
          <div className="text-micro text-muted">{d.label}</div>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ Gleb Protko primitives

export type Biz = "polar" | "homestory";
const BIZ_NAME: Record<Biz, string> = { polar: "Polar", homestory: "HomeStory" };

/** Small coloured dot naming the business. Colour is always paired with text or a title. */
export function BizDot({ biz, className }: { biz: Biz; className?: string }) {
  return <span data-biz={biz} title={BIZ_NAME[biz]} className={clsx("inline-block h-2 w-2 shrink-0 rounded-full bg-brand", className)} />;
}

export function BizChip({ biz }: { biz: Biz }) {
  return <span className={clsx("chip border border-line bg-white text-ink")}><BizDot biz={biz} />{BIZ_NAME[biz]}</span>;
}

const CH_ICON: Record<string, string> = { instagram: "instagram", whatsapp: "whatsapp", telegram: "telegram", email: "mail", sms: "chat", phone: "phone", web: "web", altegio: "calendar", meta_lead: "ads" };
export function ChannelIcon({ channel, className = "h-4 w-4" }: { channel: string; className?: string }) {
  return <Icon name={CH_ICON[channel] ?? "chat"} className={className} />;
}

/** Инициалы: только буквы и цифры, пояснение в скобках не считается («Анна (админ Polar)» → «А», не «А(»). */
export function avatarInitials(name: string): string {
  const words = name.replace(/\([^)]*\)?/g, " ").split(/\s+/).map((w) => w.match(/[\p{L}\p{N}]/u)?.[0]).filter((c): c is string => !!c);
  return words.slice(0, 2).join("").toUpperCase() || "?";
}

export function Avatar({ name, size = 36, biz }: { name: string; size?: number; biz?: Biz | null }) {
  const initials = avatarInitials(name);
  return (
    <span className={clsx("relative inline-flex shrink-0 items-center justify-center rounded-full bg-stone-3 font-semibold text-ink-2")}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }} aria-hidden>
      {initials}
      {biz && <span data-biz={biz} className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white bg-brand" />}
    </span>
  );
}

export type Tone = "ok" | "warn" | "bad" | "info" | "neutral";
const TONE: Record<Tone, string> = {
  ok: "bg-ok/10 text-ok-text", warn: "bg-warn/10 text-warn-text", bad: "bg-bad/10 text-bad-text", info: "bg-stone-2 text-ink-2", neutral: "bg-stone-2 text-muted",
};
export function Pill({ tone = "neutral", children, icon }: { tone?: Tone; children: ReactNode; icon?: string }) {
  return <span className={clsx("chip", TONE[tone])}>{icon && <Icon name={icon} className="h-3 w-3" />}{children}</span>;
}

export function PageHeader({ title, sub, actions, back }: { title: string; sub?: ReactNode; actions?: ReactNode; back?: { href: string; label: string } }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {back && <a href={back.href} className="mb-1 inline-flex items-center gap-1 text-small text-muted hover:text-ink"><Icon name="back" className="h-4 w-4" />{back.label}</a>}
        <h1 className="h1 min-w-0 break-words">{title}</h1>
        {sub && <div className="sub mt-1">{sub}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Tabs({ items, active }: { items: { href: string; label: string; count?: number }[]; active: string }) {
  return (
    <nav className="mb-5 flex gap-1 overflow-x-auto border-b border-line">
      {items.map((t) => (
        <a key={t.href} href={t.href} className={clsx("-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2.5 text-body font-semibold transition-colors",
          active === t.href ? "border-primary text-ink" : "border-transparent text-muted hover:text-ink")}>
          {t.label}{t.count !== undefined && t.count > 0 && <span className="num rounded-full bg-stone-2 px-1.5 text-micro text-muted">{t.count}</span>}
        </a>
      ))}
    </nav>
  );
}

/** Коротко для больших сумм в шапках и итогах: «1,59 млн €», «157 тыс. €», «12,4 тыс. €»; до 10 000 — как обычно, без центов. */
export function shortMoney(euros: number): string {
  const a = Math.abs(euros), sign = euros < 0 ? "−" : "";
  const num = (x: number, d: number) => String(Number(x.toFixed(d))).replace(".", ",");
  if (a >= 1_000_000) return sign + tl("common.money.mln", { n: num(a / 1_000_000, 2) });
  if (a >= 10_000) return sign + tl("common.money.tys", { n: num(a / 1_000, a >= 100_000 ? 0 : 1) });
  return fmtMoney(toCents(Math.round(euros)));
}

export function Money({ value, className, short }: { value: number | string | null | undefined; className?: string; short?: boolean }) {
  // Копейки не теряем: 1200,5 -> «1 200,50 €», целые суммы без «,00». Считаем в центах (lib/money).
  // short — для шапок и колонок: большая сумма коротко, точная — в подсказке.
  const n = Number(value ?? 0);
  const full = fmtMoney(Number.isFinite(n) ? toCents(n) : 0);
  if (short && Number.isFinite(n) && Math.abs(n) >= 10_000) return <span className={clsx("num whitespace-nowrap", className)} title={full}>{shortMoney(n)}</span>;
  return <span className={clsx("num", className)}>{full}</span>;
}
