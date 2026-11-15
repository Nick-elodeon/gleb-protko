/** Zod issues → Russian texts for the manual-step form (field path → message). */
import type { z } from "zod";

const n = (v: unknown) => Number(v);
function plural(x: number, one: string, few: string, many: string) {
  const a = Math.abs(x) % 100, b = a % 10;
  return b === 1 && a !== 11 ? one : b >= 2 && b <= 4 && (a < 12 || a > 14) ? few : many;
}

export function ruIssue(i: z.core.$ZodIssue): string {
  const x = i as z.core.$ZodIssue & { origin?: string; minimum?: unknown; maximum?: unknown; expected?: string; input?: unknown };
  switch (i.code) {
    case "too_small":
      if (x.origin === "string") return n(x.minimum) <= 1 ? "Заполните поле." : `Минимум ${n(x.minimum)} ${plural(n(x.minimum), "знак", "знака", "знаков")}.`;
      if (x.origin === "array") return `Добавьте хотя бы ${n(x.minimum)} ${plural(n(x.minimum), "пункт", "пункта", "пунктов")}.`;
      return `Не меньше ${n(x.minimum)}.`;
    case "too_big":
      if (x.origin === "string") return `Не больше ${n(x.maximum)} ${plural(n(x.maximum), "знака", "знаков", "знаков")}.`;
      if (x.origin === "array") return `Не больше ${n(x.maximum)} ${plural(n(x.maximum), "пункта", "пунктов", "пунктов")}.`;
      return `Не больше ${n(x.maximum)}.`;
    case "invalid_type":
      if (x.input === undefined || x.input === null || x.input === "") return "Заполните поле.";
      return x.expected === "number" || x.expected === "int" ? "Нужно число." : x.expected === "string" ? "Нужен текст." : "Неверное значение.";
    case "invalid_value":
      return "Выберите значение из списка.";
    case "invalid_format":
      return "Неверный формат.";
    default:
      return i.message && !/^(Invalid|Too|Expected)/.test(i.message) ? i.message : "Неверное значение.";
  }
}
