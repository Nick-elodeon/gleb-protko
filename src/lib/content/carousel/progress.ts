/**
 * Where the creation of a carousel is (SA carousel-studio «gen-live»: four stages, a percent, an ETA, «Перерисовываем один слайд»),
 * read from the post's own events of the current run (`carousel.brief` … `carousel.done`, `carousel.progress` «pictures i/n» /
 * «slides k/n», `carousel.redraw`). Pure: the same function serves the page and the tests.
 */
export type GenEvent = { type: string; message: string; at: string | Date };
export type GenStage = 0 | 1 | 2 | 3;
export type GenProgress = {
  /** 0 «Запрос принят», 1 «Карусель в работе», 2 «Рисуем и проверяем слайды», 3 «Готово к вашей проверке». */
  stage: GenStage; percent: number;
  /** When this run started (ms) — the ETA hint counts from it. */
  startedAt: number | null;
  redraw: boolean;
  /** How the run ended (null = still running or never started). */
  ended: "done" | "failed" | "cancelled" | "manual" | null;
  endMessage: string;
};

const ms = (at: string | Date) => (typeof at === "string" ? Date.parse(at) : at.getTime());
const frac = (m: string, kind: string) => { const r = new RegExp(`^${kind} (\\d+)/(\\d+)$`, "u").exec(m); return r ? Math.min(1, Number(r[1]) / Math.max(1, Number(r[2]))) : null; };

export function generationProgress(events: GenEvent[], now = Date.now()): GenProgress {
  const list = [...events].sort((a, b) => ms(a.at) - ms(b.at));
  // the current run starts at its last «brief» event (a revision is a new run)
  let start = -1;
  for (let i = list.length - 1; i >= 0; i--) if (list[i]!.type === "carousel.brief") { start = i; break; }
  if (start < 0) return { stage: 0, percent: 2, startedAt: null, redraw: false, ended: null, endMessage: "" };
  const run = list.slice(start);
  const startedAt = ms(run[0]!.at);
  const has = (t: string) => run.some((e) => e.type === `carousel.${t}`);
  const last = (t: string) => [...run].reverse().find((e) => e.type === `carousel.${t}`);
  // «Остановить» wins over a late result of the same run
  const end = (["cancelled", "done", "failed", "manual"] as const).find((t) => has(t)) ?? null;
  let stage: GenStage = 0, percent = 5;
  if (has("compose")) {
    stage = 1;
    // the model writes the slides: no events until it answers, so the bar creeps 10 → 40 % over about a minute
    const since = Math.max(0, now - ms(last("compose")!.at));
    percent = 10 + Math.round(30 * Math.min(1, since / 70_000));
  }
  const pictures = run.filter((e) => e.type === "carousel.progress" && e.message.startsWith("pictures")).map((e) => frac(e.message, "pictures") ?? 0);
  const slides = run.filter((e) => e.type === "carousel.progress" && e.message.startsWith("slides")).map((e) => frac(e.message, "slides") ?? 0);
  if (has("images") || pictures.length || slides.length) {
    stage = 2;
    percent = 45 + Math.round(30 * Math.max(0, ...pictures));
    if (slides.length) percent = 75 + Math.round(20 * Math.max(...slides));
  }
  if (has("checks")) { stage = 2; percent = Math.max(percent, 96); }
  if (end === "done") { stage = 3; percent = 100; }
  const redraw = run.some((e) => e.type === "carousel.redraw") && !end;
  return { stage, percent: Math.min(100, percent), startedAt, redraw, ended: end, endMessage: end ? last(end)?.message ?? "" : "" };
}

/** SA ETA hint by elapsed time: under 2 min / about a minute more / longer than usual (then «Открыть в библиотеке»). */
export const etaKind = (elapsedMs: number): "usual" | "minute" | "long" => (elapsedMs >= 240_000 ? "long" : elapsedMs >= 120_000 ? "minute" : "usual");

/** A plain next step for a failure text (SA generationErrorHint by code; the panel's errors are words, so the words are matched). */
export function errorHintKind(text: string): "limit" | "busy" | "request" | "interrupted" | null {
  const s = text.toLowerCase();
  if (/лимит|бюджет|budget|limit|баланс|исчерпан/u.test(s)) return "limit";
  if (/перезапуск|прервал/u.test(s)) return "interrupted";
  if (/много запросов|rate|429|временно|timeout|недоступ/u.test(s)) return "busy";
  if (/проверк|не получилось собрать|отклон/u.test(s)) return "request";
  return null;
}
