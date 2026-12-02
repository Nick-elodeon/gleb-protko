/**
 * Виды решений запуска рекламы: `ads.create` (создать на паузе) и `ads.launch` (включить). Оба — «Реклама», риск «высокий»
 * (решает владелец), только на сайте с кодом 2FA (`auth/danger.ts`: все `ads.*`, кроме пауз), никогда в пакете и не из Telegram.
 * `version` — отпечаток содержимого запуска: правка после запроса делает решение «Устаревшим». Файл не импортирует registry (нет цикла).
 */
import type { KindSpec } from "@/lib/approvals/registry";

const version: KindSpec["version"] = async (id) => (await import("./service")).launchVersion(id);
const group = "Реклама: запуск из панели";

export const LAUNCH_APPROVAL_KINDS: Record<string, KindSpec> = {
  "ads.create": { label: "Создать рекламу на паузе", primary: "Создать на паузе", group, version, run: async (a) => (await import("./service")).executeCreate(a) },
  "ads.launch": { label: "Запустить рекламу", primary: "Запустить", group, version, run: async (a) => (await import("./service")).executeLaunch(a) },
};
