/** 3A: the form from an output schema (HumanStep) — schema shapes agents use, prefill normalisation. */
import { describe, it, expect } from "vitest";
import { z } from "zod";
import { renderToString } from "react-dom/server";
import { createElement } from "react";
import { SchemaForm, normalize, emptyOf, baseOf, type JsonSchema } from "@/components/ai/schema-form";
import { AISuggestion } from "@/components/ai/ai-suggestion";
import { outputJsonSchema } from "@/lib/ai/run-agent";

const Out = z.object({
  headline: z.string().max(140).describe("Главное"),
  trust: z.enum(["мало данных", "похоже", "уверенно"]),
  days: z.number().int().nullable(),
  risks: z.array(z.string()).max(3),
  actions: z.array(z.object({ title: z.string(), due_days: z.number().int() })).max(5),
  ok: z.boolean(),
});

describe("SchemaForm", () => {
  const js = outputJsonSchema(Out) as JsonSchema;
  it("empty value and prefill normalisation follow the schema", () => {
    expect(emptyOf(js)).toEqual({ headline: "", trust: "мало данных", days: null, risks: [], actions: [], ok: false });
    expect(normalize(js, { headline: "x", actions: [{ title: "a" }] })).toMatchObject({ headline: "x", actions: [{ title: "a", due_days: undefined }], risks: [] });
    expect(baseOf(js.properties!.days).nullable).toBe(true);
  });
  it("renders labels, select, textarea per line and the add button", () => {
    const html = renderToString(createElement(SchemaForm, { schema: js, value: normalize(js, {}), onChange: () => {}, errors: { headline: "Слишком длинно" } }));
    expect(html).toContain("Главное");
    expect(html).toContain("<select");
    expect(html.replace(/<!-- -->/g, "")).toContain("По одному пункту на строку, не больше 3");
    expect(html).toContain("+ Добавить");
    expect(html).toContain("Слишком длинно");
  });
  it("AISuggestion: stale disables the main action; unavailable shows the fallback", () => {
    const stale = renderToString(createElement(AISuggestion, { state: "stale", staleText: "Замер изменился после черновика", primary: { label: "Отправить", onClick: () => {} }, onRedo: () => {} }));
    expect(stale).toContain("Замер изменился после черновика");
    expect(stale).toMatch(/<button[^>]*disabled[^>]*>Отправить/);
    expect(renderToString(createElement(AISuggestion, { state: "unavailable", fallback: createElement("p", null, "Шаг для вас") }))).toContain("Шаг для вас");
    expect(renderToString(createElement(AISuggestion, { state: "loading" }))).toContain("обычно 10 с");
  });
});
