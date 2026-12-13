"use client";
import { useState } from "react";
import { BizChip, BizDot } from "@/components/ui";
import { DecisionCard, EXEC_STATES, type DecisionCardModel, type ExecState } from "@/components/ui/decision-card";
import { InfoTip } from "@/components/ui/info-tip";
import { Num, type NumModel } from "@/components/ui/num";
import { OwnerLine } from "@/components/ui/owner-line";
import { EmptyState, EMPTY_KINDS } from "@/components/ui/empty-state";
import { FilterChips } from "@/components/ui/filter-chips";
import { StatusBadge, BADGE_TONES } from "@/components/ui/status-badge";
import { SetupItem, type SetupStatus } from "@/components/ui/setup-item";

/** Ядро дизайн-системы (П1): токены, шрифты, кнопки, поля, InfoTip, Num, карточка решения. RU и длинные LV-строки. */

const LV_LONG = "Apstiprināt publicēšanu Instagram rīt plkst. 12:00 un nosūtīt paziņojumu visiem klientiem";
const LV_WHY = "Ieraksti «pirms/pēc» pēdējo 30 dienu laikā ieguva divreiz vairāk saglabājumu nekā parastie ieraksti";

const SWATCHES: [string, string, string][] = [
  ["ink", "bg-ink", "text-white"], ["ink-2", "bg-ink-2", "text-white"], ["muted", "bg-muted", "text-white"], ["field-line", "bg-field-line", "text-white"],
  ["ok", "bg-ok", "text-white"], ["ok-text", "bg-ok-text", "text-white"], ["warn", "bg-warn", "text-white"], ["warn-text", "bg-warn-text", "text-white"],
  ["bad", "bg-bad", "text-white"], ["bad-text", "bg-bad-text", "text-white"], ["ai", "bg-ai", "text-white"], ["brand", "bg-brand", "text-white"],
];
const SIZES: [string, string][] = [["display", "text-display"], ["title", "text-title"], ["h", "text-h"], ["body", "text-body"], ["small", "text-small"], ["micro", "text-micro"]];

const n = (value: string, period: string, extra: Partial<NumModel> = {}): NumModel => ({ value, period, ...extra });

const base: DecisionCardModel = {
  id: "d1", kind: "post.publish", type: "yesno", business: "homestory", topic: "Контент", source: { kind: "ai" },
  title: "Опубликовать карусель «До/после: кухня в Иманте» в Instagram завтра 12:00",
  preview: { text: "Кухня в Иманте: было и стало. Свет, фасады, подсветка.", caption: "Из 3 новых фото от 19.11 · 6 слайдов · подпись LV" },
  effect: "Пост выйдет в 12:00.", undo: "Отменить можно до 11:59, после — только вручную в Instagram.",
  effectMore: "До выхода пост можно отменить здесь. Когда он вышел, удалить его можно только в самом Instagram.",
  why: "Посты «до/после» дали в 2 раза больше сохранений, чем обычные", whyMore: "Сравнили 12 постов за 30 дней: у «до/после» в среднем 41 сохранение, у остальных 19.",
  risk: "warn", deadlineLabel: "ответ до завтра 18:00", yesLabel: "Опубликовать", altLabel: "Другой формат",
};
const execText: Partial<Record<ExecState, string>> = {
  undo_window: "Выполнится через 9:41", scheduled: "Запланировано на 12:00 · отменить можно до 11:59",
  needs_manual: "В кабинет не отправлено: у панели только право чтения Meta. Сделайте в Ads Manager",
  done: "Сделано 09:12", done_irreversible: "Опубликовано 12:00 · вернуть нельзя (удалите в Instagram вручную)",
  failed: "Не удалось: Instagram отклонил картинку (размер). Ничего не опубликовано", cancelled: "Отменено вами в 11:42 — ничего не сделано",
  rejected: "Нет · не сейчас", expired: "Истекло — ничего не сделано", stale: "Устарело: пост изменили после предложения. ИИ подготовит заново",
};

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return <section aria-labelledby={id} className="space-y-3"><h2 id={id} className="h2">{title}</h2>{children}</section>;
}

export function Core() {
  const [chip, setChip] = useState("30");
  const [log, setLog] = useState("—");
  const act = (id: string, p?: unknown) => setLog(`${id} ${p ? JSON.stringify(p) : ""}`);
  const setup: [SetupStatus, string][] = [["done", "ИИ подключён"], ["todo", "Вход с кодом (2FA)"], ["partial", "Реклама Google"], ["check", "Telegram привязан"]];
  return (
    <div className="space-y-10">
      <Section id="c-colors" title="Токены: цвета (текст статусов только *-text)">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {SWATCHES.map(([name, bg, fg]) => <div key={name} className={`${bg} ${fg} rounded-lg p-3 text-small font-medium`}>{name}</div>)}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-body">
          <span className="text-ok-text">ok-text ✓ Готово</span><span className="text-warn-text">warn-text ! Ждёт вас</span><span className="text-bad-text">bad-text ✕ Срочно</span>
          <span className="text-ink-2">● В процессе (ink-2, вместо синего info)</span>
        </div>
        <div className="flex flex-wrap gap-4" data-biz="polar"><BizChip biz="polar" /><BizChip biz="homestory" /><span className="rail rail-polar text-body">rail Polar</span><span className="rail rail-homestory text-body">rail HomeStory</span><span className="inline-flex items-center gap-2 text-body">BizDot <BizDot biz="polar" /><BizDot biz="homestory" /></span></div>
      </Section>

      <Section id="c-type" title="Шрифтовая шкала (6 размеров)">
        <div className="card space-y-2 p-4">
          {SIZES.map(([s, cls]) => <div key={s} className={`${cls} min-w-0 break-words`}><span className="text-micro text-muted">{s} · </span>Сегодня 1 240 € · Šodien: visas publikācijas apstiprinātas</div>)}
        </div>
      </Section>

      <Section id="c-btn" title="Кнопки, поля, ссылка (Tab: рамка на каждой кнопке)">
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary">Да</button><button className="btn-ghost">Комментарий</button><button className="btn-quiet">Подробнее</button>
          <button className="btn-danger">Удалить</button><button className="btn-primary" disabled>Недоступно</button><button className="btn-ghost min-w-28">{LV_LONG.slice(0, 24)}</button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className="label" htmlFor="c-in1">Поле (граница field-line)</label><input id="c-in1" className="input" placeholder="Например, Анна" /></div>
          <div><label className="label" htmlFor="c-in2">Lauks ar garu nosaukumu</label><input id="c-in2" className="input" defaultValue="Ilgs teksts latviešu valodā ar diakritiskām zīmēm ēšķīūžģ" /></div>
          <label className="flex items-center gap-2 text-body"><input type="checkbox" /> Чекбокс</label>
          <p className="text-body">Текст со ссылкой: <a className="link" href="#c-btn">открыть раздел</a> и <a className="link" href="#c-type">ещё одна</a>.</p>
        </div>
      </Section>

      <Section id="c-tip" title="InfoTip «?»: наведение, фокус, тап, Esc">
        <p className="text-body">Выручка <InfoTip text="Деньги, которые уже пришли на счёт за период. Ожидаемые оплаты сюда не входят." /> · Deficīts <InfoTip text={LV_WHY} more="#c-tip" /> · длинный <InfoTip text={"Очень длинная подсказка. ".repeat(14)} /></p>
        <p className="text-small text-muted">У правого края экрана всплывашка сдвигается внутрь.</p>
        <div className="flex justify-end"><span className="text-body">У края <InfoTip text="Подсказка у правого края не уходит за экран телефона." /></span></div>
      </Section>

      <Section id="c-num" title="Num и OwnerLine">
        <div className="card flex flex-wrap gap-6 p-4">
          <Num size="display" n={n("1 240 €", "за 30 дней", { source: "Meta Ads", label: "Потрачено", freshness: "fresh", freshLabel: "обновлено 09:12" })} />
          <Num n={n("37", "за 30 дней", { source: "CRM", label: "Заявки", freshness: "stale", freshLabel: "данные от 3 дней назад" })} />
          <Num n={n("Iztērēts 1 240 €", "pēdējās 30 dienas", { source: "Meta reklāma ar garu nosaukumu", label: "Izdevumi" })} />
        </div>
        <p className="text-small text-muted">Число без периода не рисуется: <Num n={n("5", "")} /> (здесь пусто).</p>
        <OwnerLine line={{
          items: [n("1 240 €", "за 30 дней", { label: "Потрачено", source: "Meta Ads" }), n("37", "за 30 дней", { label: "Заявки с рекламы", source: "CRM" }), n("33 €", "за 30 дней", { label: "Цена заявки", source: "Meta Ads, CRM" }), n("8 900 €", "ноябрь", { label: "Получено", source: "банк" })],
          breakdown: [{ biz: "polar", name: "Polar", items: [n("700 €", "за 30 дней", { label: "Потрачено", source: "Meta Ads" }), n("21", "за 30 дней", { label: "Заявки", source: "CRM" })] }, { biz: "homestory", name: "HomeStory", items: [n("540 €", "за 30 дней", { label: "Потрачено", source: "Meta Ads" }), n("16", "за 30 дней", { label: "Заявки", source: "CRM" })] }],
        }} />
      </Section>

      <Section id="c-badge" title="StatusBadge и FilterChips">
        <div className="flex flex-wrap gap-2">{BADGE_TONES.map((t) => <StatusBadge key={t} tone={t} label={t === "good" ? "Готово" : t === "warn" ? "Ждёт вас" : t === "bad" ? "Нельзя вернуть" : t === "progress" ? "В процессе" : "Отменено"} />)}</div>
        <div className="max-w-xs"><StatusBadge tone="warn" label={LV_LONG} /></div>
        <FilterChips label="Период" value={chip} onChange={setChip} options={[{ value: "7", label: "7 дней" }, { value: "30", label: "30 дней", count: 12 }, { value: "m", label: "Месяц" }, { value: "lv", label: "Pēdējās 30 dienas" }]} />
        <FilterChips label="Вид (ссылки)" value="all" hrefFor={(v) => `#c-badge-${v}`} options={[{ value: "all", label: "Все" }, { value: "ai", label: "ИИ" }, { value: "h", label: "Люди" }]} />
      </Section>

      <Section id="c-empty" title="EmptyState: 7 типов + загрузка">
        <div className="grid gap-3 md:grid-cols-2">
          {EMPTY_KINDS.map((k) => <EmptyState key={k} kind={k} text="Причина, почему пусто, и откуда это появится." action={<button className="btn-ghost">Одно действие</button>} checkedAt={k === "done" ? "Проверено в 09:12" : undefined} next={k === "done" ? "Следующая проверка завтра утром." : undefined} />)}
          <EmptyState kind="first" title="Nav neviena ieraksta šajā sadaļā" text={LV_WHY} action={<button className="btn-ghost">Izveidot pirmo ierakstu</button>} />
          <EmptyState kind="loading" />
        </div>
      </Section>

      <Section id="c-setup" title="SetupItem">
        <ul className="card divide-y divide-line px-4">
          {setup.map(([s, t]) => <SetupItem key={t} status={s} title={t} gives="Предложения «Да/Нет» вместо цифр" action={s === "done" ? undefined : { label: "Подключить" }} note={s === "partial" ? "данные из отчёта; прямой доступ ждёт одобрения Google" : undefined} tip={<InfoTip text="Зачем это нужно и сколько займёт." />} />)}
          <SetupItem status="todo" title="Kanāls atbildēm klientiem (WhatsApp Business)" gives={LV_WHY} action={{ label: "Uzzināt, kas vajadzīgs" }} />
        </ul>
      </Section>

      <Section id="c-card" title="DecisionCard: до решения">
        <p className="text-small text-muted">Последнее действие: <code>{log}</code></p>
        <div className="grid gap-4 lg:grid-cols-2">
          <DecisionCard model={base} onAction={act} />
          <DecisionCard model={{ ...base, id: "d2", kind: "quote.send", risk: "bad", business: "polar", topic: "Деньги", title: "Отправить КП на 2 300 € клиенту", amountCents: 230000, preview: undefined, effect: "Клиент получит письмо сразу.", undo: "Вернуть нельзя.", why: "Клиент просил КП вчера", whyMore: undefined, effectMore: undefined, altLabel: undefined, yesLabel: "Отправить КП" }} onAction={act} />
          <DecisionCard model={{ ...base, id: "d3", kind: "ads.pause", type: "manual", business: "polar", topic: "Реклама", source: { kind: "rule" }, title: "Поставьте на паузу «Lunch offer» в Ads Manager: 28 € за 3 дня, 0 заявок", preview: undefined, effect: "Панель не может менять рекламу: у неё право только на чтение.", undo: "Пауза снимается в Ads Manager.", risk: "good", manualPrimary: { label: "Открыть Ads Manager", href: "#c-card" } }} onAction={act} />
          <DecisionCard model={{ ...base, id: "d4", business: "polar", topic: "Klienti", source: { kind: "human", name: "Anna" }, title: LV_LONG, preview: undefined, external: { label: "Из сообщения клиента:", text: "Здравствуйте! Можно ли перенести визит? Смотрите https://example.com/very/long/link и ещё " + "очень длинный текст сообщения клиента, который обрезается до двухсот знаков. ".repeat(4) }, effect: LV_WHY, undo: LV_WHY, why: LV_WHY, altLabel: "Cits formāts", yesLabel: "Jā, publicēt" }} onAction={act} />
          <DecisionCard model={{ ...base, id: "d5", business: "polar", topic: "Клиенты", title: "Утвердить текст ответа Анне", preview: undefined, externalHidden: true, risk: "good" }} onAction={act} />
        </div>
      </Section>

      <Section id="c-exec" title="DecisionCard: все 10 состояний ExecState">
        <div className="grid gap-4 lg:grid-cols-2">
          {EXEC_STATES.map((s) => (
            <div key={s}>
              <p className="mb-1 text-small font-medium text-muted">{s}</p>
              <DecisionCard onAction={act} model={{
                ...base, id: `e-${s}`, kind: s === "needs_manual" ? "ads.pause" : "post.publish", type: s === "needs_manual" ? "manual" : "yesno",
                risk: s === "done_irreversible" || s === "failed" ? "bad" : s === "done" ? "good" : "warn", canRollback: s === "done", openHref: "#c-exec", openLabel: "Открыть пост",
                manualPrimary: s === "needs_manual" ? { label: "Открыть Ads Manager", href: "#c-exec" } : undefined,
                exec: { state: s, text: execText[s] },
              }} />
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}
