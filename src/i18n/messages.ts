/**
 * Словари: `src/messages/{ru,lv}/<раздел>.json`, плоские, ключи `раздел.экран.элемент`. RU — основной, LV — черновик для носителя
 * (чего в LV нет — показывается RU, список в `src/messages/lv-review.json`). Подключение вручную: новый раздел = новая пара строк ниже.
 */
import ruCommon from "../messages/ru/common.json";
import ruNav from "../messages/ru/nav.json";
import ruShell from "../messages/ru/shell.json";
import ruToday from "../messages/ru/today.json";
import ruDecisions from "../messages/ru/decisions.json";
import ruAutopilot from "../messages/ru/autopilot.json";
import ruBot from "../messages/ru/bot.json";
import ruClients from "../messages/ru/clients.json";
import ruOrders from "../messages/ru/orders.json";
import ruTasks from "../messages/ru/tasks.json";
import ruBookings from "../messages/ru/bookings.json";
import ruTeam from "../messages/ru/team.json";
import ruPush from "../messages/ru/push.json";
import ruMedia from "../messages/ru/media.json";
import ruNumbers from "../messages/ru/numbers.json";
import ruAltegio from "../messages/ru/altegio.json";
import ruContent from "../messages/ru/content.json";
import ruMail from "../messages/ru/mail.json";
import ruMontage from "../messages/ru/montage.json";
import ruEstimates from "../messages/ru/estimates.json";
import ruSeries from "../messages/ru/series.json";
import ruSuppliers from "../messages/ru/suppliers.json";
import ruInbox from "../messages/ru/inbox.json";
import ruChannels from "../messages/ru/channels.json";
import ruDedupe from "../messages/ru/dedupe.json";
import ruMigration from "../messages/ru/migration.json";
import ruVoice from "../messages/ru/voice.json";
import ruAireply from "../messages/ru/aireply.json";
import ruFormulas from "../messages/ru/formulas.json";
import ruFxbar from "../messages/ru/fxbar.json";
import ruEstpdf from "../messages/ru/estpdf.json";
import ruEstuxe from "../messages/ru/estuxe.json";
import ruEstux from "../messages/ru/estux.json";
import ruEstmob from "../messages/ru/estmob.json";
import ruEstprice from "../messages/ru/estprice.json";
import ruEstsup from "../messages/ru/estsup.json";
import ruVideo from "../messages/ru/video.json";
import lvVideo from "../messages/lv/video.json";
import lvCommon from "../messages/lv/common.json";
import lvNav from "../messages/lv/nav.json";
import lvShell from "../messages/lv/shell.json";
import lvToday from "../messages/lv/today.json";
import lvDecisions from "../messages/lv/decisions.json";
import lvAutopilot from "../messages/lv/autopilot.json";
import lvBot from "../messages/lv/bot.json";
import lvClients from "../messages/lv/clients.json";
import lvOrders from "../messages/lv/orders.json";
import lvTasks from "../messages/lv/tasks.json";
import lvBookings from "../messages/lv/bookings.json";
import lvTeam from "../messages/lv/team.json";
import lvPush from "../messages/lv/push.json";
import lvMedia from "../messages/lv/media.json";
import lvNumbers from "../messages/lv/numbers.json";
import lvAltegio from "../messages/lv/altegio.json";
import lvContent from "../messages/lv/content.json";
import lvMail from "../messages/lv/mail.json";
import lvMontage from "../messages/lv/montage.json";
import lvEstimates from "../messages/lv/estimates.json";
import lvSeries from "../messages/lv/series.json";
import lvSuppliers from "../messages/lv/suppliers.json";
import lvInbox from "../messages/lv/inbox.json";
import lvChannels from "../messages/lv/channels.json";
import lvDedupe from "../messages/lv/dedupe.json";
import lvMigration from "../messages/lv/migration.json";
import lvVoice from "../messages/lv/voice.json";
import lvAireply from "../messages/lv/aireply.json";
import lvFormulas from "../messages/lv/formulas.json";
import lvFxbar from "../messages/lv/fxbar.json";
import lvEstpdf from "../messages/lv/estpdf.json";
import lvEstuxe from "../messages/lv/estuxe.json";
import lvEstux from "../messages/lv/estux.json";
import lvEstmob from "../messages/lv/estmob.json";
import lvEstprice from "../messages/lv/estprice.json";
import lvEstsup from "../messages/lv/estsup.json";

export type Locale = "ru" | "lv";
export type Dict = Record<string, string>;

/** Имена разделов в порядке подключения (тесты читают файлы по этому списку). */
export const SECTIONS = ["common", "nav", "shell", "today", "decisions", "autopilot", "bot", "clients", "orders", "tasks", "bookings", "team", "media", "numbers", "altegio", "content", "mail", "montage", "estimates", "series", "suppliers", "inbox", "channels", "dedupe", "push", "migration", "voice", "aireply", "formulas", "fxbar", "estpdf", "estuxe", "estux", "estmob", "estprice", "estsup", "video"] as const;

const merge = (...parts: Dict[]): Dict => Object.assign({}, ...parts);

export const MESSAGES: Record<Locale, Dict> = {
  ru: merge(ruCommon, ruNav, ruShell, ruToday, ruDecisions, ruAutopilot, ruBot, ruClients, ruOrders, ruTasks, ruBookings, ruTeam, ruMedia, ruNumbers, ruAltegio, ruContent, ruMail, ruMontage, ruEstimates, ruSeries, ruSuppliers, ruInbox, ruChannels, ruDedupe, ruPush, ruMigration, ruVoice, ruAireply, ruFormulas, ruFxbar, ruEstpdf, ruEstuxe, ruEstux, ruEstmob, ruEstprice, ruEstsup, ruVideo),
  lv: merge(lvCommon, lvNav, lvShell, lvToday, lvDecisions, lvAutopilot, lvBot, lvClients, lvOrders, lvTasks, lvBookings, lvTeam, lvMedia, lvNumbers, lvAltegio, lvContent, lvMail, lvMontage, lvEstimates, lvSeries, lvSuppliers, lvInbox, lvChannels, lvDedupe, lvPush, lvMigration, lvVoice, lvAireply, lvFormulas, lvFxbar, lvEstpdf, lvEstuxe, lvEstux, lvEstmob, lvEstprice, lvEstsup, lvVideo),
};
