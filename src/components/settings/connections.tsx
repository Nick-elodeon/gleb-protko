import Link from "next/link";
import { InfoTip } from "@/components/ui/info-tip";
import { StatusBadge } from "@/components/ui/status-badge";
import { t } from "@/i18n";

/**
 * /settings для владельца при `ui.owner_v2` (03-spec §10.2 П9): карточки «Подключено ✓ / Подключить».
 * Здесь НЕТ имён переменных окружения, адресов вебхуков и слотов: они в свёрнутом «Для настройщика» (`TechPanel`, только исполнителю).
 */
export type ConnKey = "ai" | "telegram" | "instagram" | "meta_ads" | "google_ads" | "altegio" | "email";
export type ConnInput = {
  ai: boolean; telegram: boolean; metaAds: boolean; googleAds: boolean; altegio: boolean; email: boolean;
  /** Три состояния рекламы из `lib/integrations/status`; без них `true` читается как полный доступ. */
  metaState?: "off" | "read" | "full"; googleState?: "off" | "read" | "full";
  instagram: { connected: boolean; handle?: string | null; until?: string | null; /** По бизнесам: куда пост уйдёт сам (`handle`) и где публикуете вы. */ byBusiness?: { business: "polar" | "homestory"; connected: boolean; handle: string | null }[] };
};
export type ConnectionCard = {
  key: ConnKey; title: string; connected: boolean; text: string;
  /** Подключено не до конца (только чтение): в общий счёт «Подключено K из N» не входит, как и в блоке «Настройка» на «Сегодня». */
  partial?: boolean;
  /** Кнопка «Подключить»; без href подключает настройщик (тогда `helper: true`). */
  cta: { label: string; href: string } | null; helper?: boolean; tip?: string;
};

const BIZ_NAME = { polar: "Polar", homestory: "HomeStory" } as const;
/** Метка честная по каждому бизнесу: где есть свой аккаунт — «публикуется само», у остальных — «публикуете сами». */
function igText(ig: ConnInput["instagram"]): string {
  if (ig.byBusiness?.length) return ig.byBusiness.map((b) => `${BIZ_NAME[b.business]}: ${b.connected ? `${b.handle ? `${b.handle}, ` : ""}публикуется само` : "публикуете сами"}.`).join(" ") + (ig.until ? ` Доступ действует до ${ig.until}.` : "");
  return ig.connected ? `${ig.handle ? `@${ig.handle}. ` : ""}${ig.until ? `Доступ действует до ${ig.until}.` : "Посты публикуются сами."}` : "Без подключения посты готовятся пакетом, публикуете вы сами.";
}

const ASK = { label: "Попросить настройщика", href: "/tasks?new=1" };

export function connectionCards(i: ConnInput): ConnectionCard[] {
  const ig = i.instagram;
  const meta = i.metaState ?? (i.metaAds ? "full" : "off");
  const google = i.googleState ?? (i.googleAds ? "full" : "off");
  return [
    { key: "ai", title: "ИИ", connected: i.ai, text: i.ai ? "Пишет тексты и готовит решения." : "Без ИИ тексты и решения готовятся вручную.", cta: i.ai ? { label: "Лимит и расход", href: "/autopilot/ai" } : { label: "Подключить", href: "/autopilot/ai" }, tip: "Ключ доступа хранится зашифрованно и обратно не показывается. Лимит расходов в месяц задаёте вы." },
    { key: "telegram", title: "Telegram", connected: i.telegram, text: i.telegram ? "Решения и сводки приходят в Telegram." : "Подключите бота, чтобы получать решения в Telegram.", cta: i.telegram ? null : ASK, helper: !i.telegram },
    { key: "instagram", title: "Instagram и Facebook", connected: ig.connected, text: igText(ig), cta: { label: ig.connected ? "Управлять" : "Подключить", href: "/settings/integrations" } },
    { key: "meta_ads", title: t("shell.connections.metaTitle"), connected: meta !== "off", partial: meta === "read", text: meta === "off" ? t("shell.connections.metaOff") : meta === "read" ? t("shell.connections.metaRead") : t("shell.connections.metaFull"), cta: { label: meta !== "off" ? t("shell.connections.manage") : t("shell.connections.connect"), href: "/marketing/connections" } },
    { key: "google_ads", title: t("shell.connections.googleTitle"), connected: google !== "off", partial: google === "read", text: google === "off" ? t("shell.connections.googleOff") : google === "read" ? t("shell.connections.googleRead") : t("shell.connections.googleFull"), cta: { label: google !== "off" ? t("shell.connections.manage") : t("shell.connections.connect"), href: "/marketing/connections" } },
    { key: "altegio", title: "Altegio (записи Polar)", connected: i.altegio, text: i.altegio ? "Записи и визиты приходят сами." : "Без подключения записи и визиты вносятся вручную.", cta: { label: i.altegio ? t("altegio.card.manage") : t("altegio.card.connect"), href: "/settings/altegio" } },
    { key: "email", title: "Почта", connected: i.email, text: i.email ? "Письма клиентам уходят с вашего адреса." : "Без почты письма клиентам не отправляются.", cta: { label: i.email ? t("mail.card.manage") : t("mail.card.connect"), href: "/settings/mail" } },
  ];
}

export function ConnectionCards({ cards }: { cards: ConnectionCard[] }) {
  const done = cards.filter((c) => c.connected && !c.partial).length;
  return (
    <div className="space-y-3" data-testid="connections">
      <p className="text-small text-muted">{t("shell.connections.countLine", { done, total: cards.length })}</p>
      <ul className="grid gap-3 sm:grid-cols-2">
        {cards.map((c) => (
          <li key={c.key} id={c.key} className="card flex flex-col gap-2 p-4" data-connected={c.connected ? "yes" : "no"}>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-h font-semibold">{c.title}</h3>
              {c.tip && <InfoTip text={c.tip} />}
              <StatusBadge tone={c.connected ? "good" : "muted"} label={c.partial ? t("shell.connections.readOnlyBadge") : c.connected ? t("shell.connections.on") : t("shell.connections.off")} className="ml-auto" />
            </div>
            <p className="text-small text-ink-2">{c.text}</p>
            {c.cta && <Link href={c.cta.href} className={c.connected ? "btn-ghost mt-auto min-h-[44px] self-start" : "btn-primary mt-auto min-h-[44px] self-start"}>{c.cta.label}</Link>}
          </li>
        ))}
      </ul>
    </div>
  );
}

export type TechRow = { name: string; ok: boolean; hint: string };
export type TechHook = { name: string; url: string };

/** «Для настройщика»: свёрнуто, по кнопке. Только исполнителю (`isExecutor`). Внутри — всё, что пугает владельца. */
export function TechPanel({ rows, hooks, children }: { rows: TechRow[]; hooks: TechHook[]; children?: React.ReactNode }) {
  return (
    <details className="card px-4 py-3 text-sm" data-testid="tech-panel">
      <summary className="min-h-[44px] cursor-pointer py-2 font-semibold">Для настройщика</summary>
      <div className="space-y-4 pt-2">
        <p className="text-muted">Ключи и адреса лежат на сервере. Владельцу вводить ничего не нужно.</p>
        <ul className="divide-y divide-line">
          {rows.map((r) => (
            <li key={r.name} className="flex flex-wrap gap-x-3 gap-y-1 py-2">
              <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${r.ok ? "bg-ok" : "bg-stone-3"}`} aria-hidden />
              <span className="w-48 font-semibold">{r.name}</span>
              <span className="min-w-0 flex-1 text-muted [overflow-wrap:anywhere]">{r.ok ? "подключено" : "не подключено"}: {r.hint}</span>
            </li>
          ))}
        </ul>
        <dl className="space-y-2">{hooks.map((h) => <div key={h.name}><dt className="text-muted">{h.name}</dt><dd className="font-mono text-small break-all">{h.url}</dd></div>)}</dl>
        {children}
      </div>
    </details>
  );
}
