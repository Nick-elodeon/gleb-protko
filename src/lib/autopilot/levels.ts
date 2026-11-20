/**
 * Уровни автоматизации словами (SPEC §3.16, debate-design Р3.2). В базе 0–4, в интерфейсе цифр нет.
 * Клиентский модуль: без базы, его читают и страница, и `LevelSwitch`.
 */
export type Level = 0 | 1 | 2 | 3 | 4;

/** Три основных режима и два под раскрытием «Другие режимы». */
export const LEVEL_WORD: Record<Level, string> = { 0: "Вручную", 1: "Только напомнить", 2: "Подготовить по кнопке", 3: "Спросить меня", 4: "Сам" };
export const MAIN_LEVELS: Level[] = [4, 3, 2];
export const OTHER_LEVELS: Level[] = [1, 0];
export const ALL_LEVELS: Level[] = [4, 3, 2, 1, 0];

export const LEVEL_HELP: Record<Level, string> = {
  4: "Делает сам и пишет в журнал. Уже отправленное сообщение не вернуть.",
  3: "Готовит сам и кладёт в «Решения»: уходит после вашего «Отправить».",
  2: "Сам ничего не делает: в карточке появляется кнопка «Подготовить».",
  1: "Создаёт задачу-напоминание человеку.",
  0: "Ничего не делается.",
};

export const levelWord = (l: number): string => LEVEL_WORD[clampLevel(l, 4)];
export function clampLevel(n: number, max: number): Level {
  return Math.max(0, Math.min(max, Math.trunc(Number.isFinite(n) ? n : 0))) as Level;
}

/** Причина, по которой уровень выше потолка закрыт замком (слова для владельца). */
export function lockReason(max: Level, risk?: string): string {
  if (risk) return risk;
  return max <= 3 ? "Сообщения клиентам по этому процессу не уходят без вашего «Отправить»." : "Выше этого режима процесс не поднимается.";
}

export type EffectiveInputs = {
  configured: Level;
  maxLevel: Level;
  enabled: boolean;
  /** Процесс отправляет клиенту, а канал не подключён. */
  channelMissing?: { channel: string; label: string } | null;
  /** Нужен ИИ-ключ, а его нет. */
  aiMissing?: boolean;
  paused?: { until: string | null } | null;
};
export type Effective = {
  level: Level;
  /** Почему работает не так, как выбрано (одна фраза), или null. */
  reason: string | null;
  /** Кнопка рядом с причиной. */
  action: { label: string; href: string } | null;
  /** true: отправка клиенту идёт вручную («Отправить вручную»). */
  manualSend: boolean;
};

/** Эффективный уровень и причина: выбранный режим, потолок, нет канала, нет ИИ, пауза всех исходящих. */
export function effectiveLevel(i: EffectiveInputs): Effective {
  const out: Effective = { level: clampLevel(i.configured, i.maxLevel), reason: null, action: null, manualSend: false };
  if (!i.enabled) return { ...out, level: 0, reason: "Процесс выключен" };
  if (i.aiMissing && out.level >= 3) return { ...out, level: 2, reason: "ИИ не подключён: шаг делает человек", action: { label: "Подключить ИИ", href: "/settings#integrations" } };
  if (i.paused && out.level >= 3) {
    return { ...out, level: out.level, manualSend: true, reason: `Пауза всех исходящих${i.paused.until ? ` до ${i.paused.until.split("-").reverse().join(".")}` : ""}: клиентам ничего не уходит`, action: { label: "Снять паузу", href: "/autopilot" } };
  }
  if (i.channelMissing && out.level >= 3) {
    return { ...out, manualSend: true, reason: `${i.channelMissing.label} не подключён: вы отправляете сообщение вручную`, action: { label: "Подключить", href: "/settings#integrations" } };
  }
  return out;
}

/** «Что будет: …» из шаблона процесса: `does` — что делает процесс одной фразой в 3-м лице. */
export function consequence(level: Level, p: { when: string; does: string; manualSend?: boolean }): string {
  switch (level) {
    case 4: return p.manualSend ? `${p.when}: система подготовит текст и поставит его в «Отправить вручную».` : `${p.when}: ${p.does} — без вашего участия.`;
    case 3: return `${p.when}: система подготовит результат и положит в «Решения». ${p.does} — только после вашего «Отправить».`;
    case 2: return `Сама система ничего не делает. В карточке появится кнопка «Подготовить»: ${p.does}.`;
    case 1: return `${p.when}: создаётся задача-напоминание. Остальное делаете вы.`;
    default: return "Процесс не работает: ни задач, ни сообщений.";
  }
}
