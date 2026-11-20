/**
 * Честные глаголы по видам (03-spec §4.3): что произойдёт после «Да», до какого времени можно отменить и можно ли вообще.
 * Чистая функция: тесты `describe-verbs`; Telegram (`tgpult/render.ts`) может брать те же строки.
 * Правило: кнопка называет реальный эффект; если вернуть нельзя, это написано до нажатия.
 */
import type { DecisionType } from "@/lib/contracts";
import { KIND_TEXT } from "./kind-text";

export type VerbCtx = {
  /** Публикация: аккаунт Instagram подключён. */
  instagram?: boolean;
  /** Публикация: когда выйдет («завтра 12:00»), уже по Риге. */
  slotLabel?: string;
  /** Публикация: до какого часа можно отменить («11:59»). */
  cancelUntil?: string;
  /** Реклама: панель может менять кабинет (`ads_management`). */
  adsWrite?: boolean;
  /** Ответ клиенту: есть канал отправки из панели. */
  messageChannel?: boolean;
  /** Кому: «Анне». */
  to?: string;
  /** Сумма, уже отформатированная: «2 300 €». */
  amount?: string;
  /** Получателей рассылки. */
  recipients?: number;
  /** Объект: имя кампании, процесса. */
  name?: string;
  /** Сколько постов в плане. */
  count?: number;
  /** `lab.decision`: что решено по пробе (`scale` | `iterate` | `kill`). */
  decision?: string;
  /** Реклама «Сделайте сами»: в каком кабинете (Google Ads, иначе Ads Manager). */
  cabinet?: "google" | "meta";
};

export type Verbs = {
  type: DecisionType;
  /** Надпись на «Да» (для manual — на главной кнопке-ссылке). */
  yes: string;
  /** Что будет. */
  effect: string;
  /** Отмена: что можно, до какого времени, или «вернуть нельзя». */
  undo: string;
  /** Текст «?» (≤240 знаков). */
  more?: string;
  /** Подпись главной кнопки для `manual`. */
  manualPrimary?: string;
  /** Нельзя вернуть: карточка bad, «Да» просит подтверждения. */
  irreversible?: boolean;
};

const plural = (n: number, a: string, b: string, c: string) => {
  const m = Math.abs(n) % 100, d = m % 10;
  return m > 10 && m < 20 ? c : d === 1 ? a : d >= 2 && d <= 4 ? b : c;
};

export function verbsFor(kind: string, c: VerbCtx = {}): Verbs {
  switch (kind) {
    case "post.publish": {
      if (c.instagram === false) {
        return {
          type: "manual", yes: "Опубликуйте сами: пакет готов", manualPrimary: "Скачать пакет",
          effect: "Instagram не подключён: панель не может опубликовать сама. Пакет готов, выложите пост вручную.",
          undo: "Ничего не уйдёт без вас.",
        };
      }
      const when = c.slotLabel ?? "в ближайший слот";
      return {
        type: "yesno", yes: `Опубликовать в Instagram ${when}`, effect: `Пост выйдет в Instagram ${when}.`,
        undo: c.cancelUntil ? `Отменить можно до ${c.cancelUntil}, после выхода только вручную в Instagram.` : "Отменить можно до выхода, после только вручную в Instagram.",
        more: "После выхода панель не удаляет пост: его убирают в самом Instagram. До выхода кнопка «Отменить» работает.",
        irreversible: true,
      };
    }
    case "content.plan":
      return {
        type: "yesno", yes: c.count ? `Утвердить план: ${c.count} ${plural(c.count, "пост", "поста", "постов")} на неделю` : "Утвердить план",
        effect: "Черновики соберутся сами.", undo: "Каждый пост спросит отдельно, пока не включено «План утверждён — публиковать в слоты».",
      };
    case "message.send":
      return {
        type: "manual", yes: `Утвердить текст ответа${c.to ? ` ${c.to}` : ""}`, manualPrimary: "Скопировать и открыть",
        effect: "Текст записан. Клиенту он не уйдёт сам: канала отправки из панели нет.", undo: "Отправите вы: скопируйте текст и отправьте в WhatsApp.",
      };
    case "quote.send":
      return {
        type: "yesno", yes: `Отправить КП${c.amount ? ` на ${c.amount}` : ""} клиенту`, effect: "Клиент получит письмо со ссылкой на КП.", undo: "Отправленное вернуть нельзя.",
        irreversible: true,
      };
    case "campaign.send":
      return {
        type: "yesno", yes: c.recipients ? `Отправить рассылку ${c.recipients} ${plural(c.recipients, "клиенту", "клиентам", "клиентам")}` : "Отправить рассылку",
        effect: "Все получатели получат текст.", undo: "Отправленное вернуть нельзя.", irreversible: true,
      };
    case "quote.draft":
      return { type: "yesno", yes: "Создать черновик КП", effect: "В заказе появится черновик КП.", undo: "Клиенту ничего не уйдёт: КП вы отправите сами." };
    case "lab.decision": {
      const n = c.name ? ` «${c.name}»` : "";
      if (c.decision === "kill") return { type: "yesno", yes: `Убрать${n}`, effect: "Подход уйдёт из плана и больше не будет предлагаться.", undo: "Вернуть можно в разделе «Что попробовать»." };
      if (c.decision === "iterate") return { type: "yesno", yes: `Доработать${n}`, effect: "Подход вернётся в работу: ИИ предложит новую пробу.", undo: "Вернуть можно в разделе «Что попробовать»." };
      return { type: "yesno", yes: c.name ? `Оставить «${c.name}» везде` : "Оставить везде", effect: "Подход станет основным.", undo: "Вернуть можно в разделе «Что попробовать»." };
    }
    case "rule.level_change":
      return { type: "yesno", yes: c.name ? `Разрешить ИИ «${c.name}» без вашего Да` : "Разрешить ИИ без вашего Да", effect: "ИИ начнёт делать это сам.", undo: "Вернуть «спрашивать» можно в любой момент." };
    case "month.close":
      return { type: "yesno", yes: c.name ? `Закрыть ${c.name}` : "Закрыть месяц", effect: "Цифры месяца зафиксируются.", undo: "Вернуть нельзя.", irreversible: true };
    case "data.delete":
      return { type: "yesno", yes: "Удалить данные клиента по его запросу", effect: "Данные клиента будут удалены.", undo: "Вернуть нельзя.", irreversible: true };
    default:
      break;
  }
  if (/^ads\./.test(kind) && !KIND_TEXT[kind]) {
    const what = c.name ? `«${c.name}»` : "объект";
    const where = c.cabinet === "google" ? "Google Ads" : "Ads Manager";
    if (!c.adsWrite) {
      const pause = kind === "ads.pause";
      return {
        type: "manual", yes: pause ? `Поставьте на паузу ${what} в ${where}` : `Сделайте в ${where}: ${what}`, manualPrimary: `Открыть ${where}`,
        effect: c.cabinet === "google" ? "В кабинет не отправится: у панели нет права менять Google Ads." : "В кабинет не отправится: у панели только право чтения Meta.",
        undo: `Сделайте в ${where} и нажмите «Сделано».`,
        more: "Чтобы панель меняла рекламу сама, нужно право ads_management. Его подключает исполнитель.",
      };
    }
    return { type: "yesno", yes: `Выполнить в рекламном кабинете: ${what}`, effect: "Изменение уйдёт в рекламный кабинет.", undo: "Вернуть можно в 1 тап (это новое действие)." };
  }
  const t = KIND_TEXT[kind];
  if (t) return { type: "yesno", yes: t.yes, effect: t.effect, undo: t.undo };
  return { type: "yesno", yes: "Утвердить", effect: "Предложение будет выполнено.", undo: "Что можно отменить, написано в «Подробнее»." };
}
