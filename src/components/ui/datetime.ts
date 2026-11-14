/**
 * Дата и время в 24 ч и зоне Europe/Riga, независимо от зоны устройства.
 * Чистые функции (без React), безопасны для сервера и клиента.
 * TODO: когда в src/lib/time.ts появится parseRigaLocal (пакет 0.4), заменить локальную реализацию на неё.
 */
const TZ = "Europe/Riga";

const parts = (d: Date) => {
  const f = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const o: Record<string, string> = {};
  for (const p of f.formatToParts(d)) o[p.type] = p.value;
  return o;
};

/** «2026-11-20T14:00» для <input type=datetime-local>, время по Риге. */
export function toRigaLocalInput(value: Date | string | null | undefined): string {
  if (!value) return "";
  const d = new Date(value);
  if (isNaN(d.getTime())) return "";
  const p = parts(d);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** Смещение Риги (мс) в момент t. */
function rigaOffsetMs(t: number) {
  const p = parts(new Date(t));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return asUtc - Math.floor(t / 60000) * 60000;
}

/** «2026-11-20T14:00» (время по Риге) -> ISO UTC. Пустая или неверная строка -> null. */
export function rigaLocalToIso(local: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local ?? "");
  if (!m) return null;
  const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  let t = naive - rigaOffsetMs(naive);
  t = naive - rigaOffsetMs(t); // второй проход у границы перехода на летнее время
  const d = new Date(t);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/** «20 нояб., 14:00» (24 ч, Рига). Год добавляется, если он не текущий. */
export function fmtDateTime(value: Date | string | null | undefined, opts: { year?: boolean; seconds?: boolean } = {}): string {
  if (!value) return "—";
  const d = new Date(value);
  if (isNaN(d.getTime())) return "—";
  const sameYear = parts(d).year === parts(new Date()).year;
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: TZ, day: "numeric", month: "short", ...(opts.year || !sameYear ? { year: "numeric" } : {}),
    hour: "2-digit", minute: "2-digit", ...(opts.seconds ? { second: "2-digit" } : {}), hourCycle: "h23",
  }).format(d);
}

export function fmtDate(value: Date | string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (isNaN(d.getTime())) return "—";
  const sameYear = parts(d).year === parts(new Date()).year;
  return new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, day: "numeric", month: "long", ...(sameYear ? {} : { year: "numeric" }) }).format(d);
}
