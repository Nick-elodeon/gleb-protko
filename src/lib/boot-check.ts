/**
 * Start-up check of the key material (critic P0-5). Production must not run with secrets derived from DATABASE_URL: whoever has
 * a dump plus the connection string would decrypt tokens, 2FA secrets and health forms. Dev and tests are exempt.
 *
 *   warn  — logged and shown in /api/health as a warning (still 200), the app runs. This is the default for every problem:
 *           an owner may not have set AUTH_SECRET yet (cloud-start.sh then derives it from DATABASE_URL, as it always did),
 *           and a hard stop in production could take the site down;
 *   fatal — only with STRICT_BOOT=1: a missing / derived AUTH_SECRET refuses the start (cloud-start.sh, instrumentation.ts,
 *           worker) and /api/health answers 503. Turn it on after AUTH_SECRET is set explicitly.
 *
 * Kept apart from crypto.ts on purpose: it only reads the environment, it never derives or changes a key.
 */
import { createHash } from "node:crypto";

export type BootProblem = { level: "fatal" | "warn"; code: string; message: string };

/** What the old cloud-start.sh used to put into AUTH_SECRET when it was not set. */
export const derivedFromDatabaseUrl = (databaseUrl: string | undefined) =>
  databaseUrl ? createHash("sha256").update(databaseUrl).digest("hex").slice(0, 64) : null;

/** `ENCRYPTION_KEYS=k0:<key>,k1:<key>` (kid optional) and the legacy single `ENCRYPTION_KEY`. */
function encryptionKeys(e: NodeJS.ProcessEnv): string[] {
  const list = (e.ENCRYPTION_KEYS ?? "").split(",").map((p) => p.trim()).filter(Boolean).map((p) => (p.includes(":") ? p.slice(p.indexOf(":") + 1) : p).trim());
  if (e.ENCRYPTION_KEY?.trim()) list.push(e.ENCRYPTION_KEY.trim());
  return list.filter(Boolean);
}

export function bootProblems(e: NodeJS.ProcessEnv = process.env): BootProblem[] {
  if (e.NODE_ENV !== "production") return [];
  const out: BootProblem[] = [];
  const strict = e.STRICT_BOOT === "1";
  const lvl = strict ? "fatal" : "warn";
  const derived = derivedFromDatabaseUrl(e.DATABASE_URL);
  const auth = e.AUTH_SECRET?.trim() ?? "";
  if (!auth || auth.startsWith("dev-secret")) {
    out.push({ level: lvl, code: "auth_secret_missing", message: "AUTH_SECRET не задан. Задайте его в переменных сервиса (при переходе со старого деплоя — прежнее выведенное значение, не новое). STRICT_BOOT=1 включит отказ старта." });
  } else if (e.AUTH_SECRET_DERIVED === "1") {
    out.push({ level: lvl, code: "auth_secret_derived", message: "AUTH_SECRET выведен из DATABASE_URL стартовым скриптом (прежнее поведение). Задайте его явно в переменных сервиса тем же значением, затем включите STRICT_BOOT=1." });
  } else if (derived && auth === derived) {
    out.push({ level: "warn", code: "auth_secret_weak", message: "AUTH_SECRET совпадает с хешем DATABASE_URL: ключ восстановим по строке подключения. Нужна ротация (ENCRYPTION_KEYS с k0 + отдельный HASH_KEY)." });
  }
  // Instagram downloads the media from APP_URL-based links: localhost or plain http there means every publication fails.
  const appUrl = e.APP_URL?.trim() ?? "";
  if (/^http:\/\//i.test(appUrl) || /^https?:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(appUrl)) {
    out.push({ level: "warn", code: "app_url_local", message: `APP_URL (${appUrl}) — локальный адрес или http: Instagram не сможет скачать файлы для публикации. Задайте публичный адрес https://… в переменных сервиса.` });
  }
  const keys = encryptionKeys(e);
  if (!keys.length) {
    out.push({ level: "warn", code: "encryption_keys_missing", message: "ENCRYPTION_KEYS не задан: токены и 2FA шифруются ключом от AUTH_SECRET. Запланируйте отдельный ключ (runbook M0-2)." });
  } else if (derived && keys[keys.length - 1] === derived) {
    out.push({ level: "warn", code: "encryption_key_weak", message: "Действующий ключ шифрования совпадает с хешем DATABASE_URL. Добавьте новый ключ в ENCRYPTION_KEYS и перешифруйте данные." });
  }
  return out;
}

export const fatalProblems = (e: NodeJS.ProcessEnv = process.env) => bootProblems(e).filter((p) => p.level === "fatal");

/** Log every problem; throw on a fatal one (only with STRICT_BOOT=1) (callers exit the process). */
export function assertBoot(where: string, e: NodeJS.ProcessEnv = process.env): BootProblem[] {
  const list = bootProblems(e);
  for (const p of list) (p.level === "fatal" ? console.error : console.warn)(`[boot:${where}] ${p.level === "fatal" ? "!!" : "!"} ${p.message}`);
  const fatal = list.filter((p) => p.level === "fatal");
  if (fatal.length) throw new Error(`[boot:${where}] запуск остановлен: ${fatal.map((p) => p.code).join(", ")}`);
  return list;
}
