/** 3A: no personal data in agent context, C3 never reaches a model, «не обрабатывать ИИ», copy-for-AI without PII. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture, promptText } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let ai: typeof import("@/lib/ai");
let client: typeof import("@/lib/ai/client");
let mask: typeof import("@/lib/ai/mask");
let envm: typeof import("@/lib/env");
let ownerId: string;
const D = () => dbm.db();
const S = () => dbm.schema;
const actor = () => ({ kind: "user" as const, id: ownerId });

/** PII fixtures (privacy R12). */
const PII = {
  name: "Анна Петрова",
  phones: ["+371 29 123 456", "+37129123456", "29123456", "00371 67 123 456", "+7 (912) 345-67-89", "8 912 345 67 89", "+44 20 7946 0958"],
  emails: ["anna.petrova@gmail.com", "info@homestory.lv"],
  iban: "LV80BANK0000435195001",
  card: "4111 1111 1111 1111",
  address: "Brīvības iela 42-7",
  handle: "@anna_petrova",
};

let contactId: string;
let last: { text?: string } = {};

beforeAll(async () => {
  dbm = await import("@/lib/db");
  ai = await import("@/lib/ai");
  client = await import("@/lib/ai/client");
  mask = await import("@/lib/ai/mask");
  envm = await import("@/lib/env");

  ai.defineAgent({
    key: "t_client_reply", title: "Ответ клиенту", purpose: "Подготовить черновик ответа клиенту.",
    input: z.object({ contactId: z.string() }),
    output: z.object({ summary: z.string(), reply: z.string() }),
    detokenize: ["reply"],
    context: async (_e, i) => {
      const [c] = await D().select().from(S().contacts).where(eq(S().contacts.id, i.contactId));
      return {
        facts: {
          client: { name: c.name, phone: c.phone, email: c.email, note: `Адрес: ${PII.address}, IBAN ${PII.iban}, карта ${PII.card}, инста ${PII.handle}` },
          other: PII.phones.join("; ") + " · " + PII.emails.join(", "),
          date: "2026-11-15", amount: "1250 €",
        },
        untrusted: [{ source: "whatsapp", text: `Здравствуйте, это ${PII.name}, мой номер ${PII.phones[0]}, почта ${PII.emails[0]}` }],
        names: [c.name], contactIds: [c.id], classes: ["C1", "C2"],
      };
    },
    apply: async (out) => { last = { text: out.reply }; },
  });
  ai.defineAgent({
    key: "t_health", title: "Здоровье", purpose: "x", input: z.object({ text: z.string() }), output: z.object({ ok: z.boolean() }),
    context: (_e, i) => ({ facts: { note: i.text } }),
  });
  ai.defineAgent({
    key: "t_anketa", title: "Анкета", purpose: "x", input: z.object({}), output: z.object({ ok: z.boolean() }),
    context: () => ({ facts: { client: { first_name: "Ира", questionnaire: { q1: "нет" } } } }),
  });
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o.id;
  // Клиент HomeStory: текст клиентов Polar в модель не уходит вовсе (S9, tests/messaging-polar-text.test.ts), здесь проверяется маскирование.
  const [c] = await D().insert(S().contacts).values({ name: PII.name, phone: PII.phones[1], email: PII.emails[0], businesses: ["homestory"] }).returning();
  contactId = c.id;
  last = {};
});

function expectNoPii(text: string) {
  for (const p of PII.phones) expect(text, p).not.toContain(p);
  for (const p of PII.phones) expect(text.replace(/\D/g, " "), p).not.toContain(p.replace(/\D/g, ""));
  for (const e of PII.emails) expect(text).not.toContain(e);
  expect(text).not.toContain(PII.iban);
  expect(text).not.toContain(PII.card);
  expect(text).not.toContain("Brīvības");
  expect(text).not.toContain(PII.handle);
  expect(text).not.toContain("Петрова");
  expect(text).not.toContain("Анна");
}

describe("нет ПДн в контексте", () => {
  it("the model sees tokens only; ai_runs.input is masked; the draft is detokenized on the server", async () => {
    const f = fixture(() => ({ summary: "Клиент [PERSON_1] просит перезвонить на [PHONE_1]", reply: "Здравствуйте, [PERSON_1]! Перезвоним." }));
    client.setFixtureClient(f.client);
    const r = await ai.runAgent<{ contactId: string }, { summary: string; reply: string }>("t_client_reply", { type: "contact", id: contactId }, { contactId }, actor());
    expect(r.mode).toBe("ai");
    const seen = promptText(f.calls[0]);
    expectNoPii(seen);
    expect(seen).toContain("[PERSON_1]");
    expect(seen).toContain("[PHONE_1]");
    expect(seen).toContain("[EMAIL_1]");
    expect(seen).toContain("[IBAN_1]");
    expect(seen).toContain("[CARD_1]");
    expect(seen).toContain("[ADDR_1]");
    expect(seen).toContain("[HANDLE_1]");
    expect(seen).toContain("2026-11-15"); // dates are not phones
    const [row] = await D().select().from(S().aiRuns).where(eq(S().aiRuns.id, r.runId));
    expectNoPii(JSON.stringify(row.input));
    expect(row.redactionsCount).toBeGreaterThan(10);
    expect(row.dataClassesSent).toContain("C2");
    expect(row.contactIds).toEqual([contactId]);
    // Only the declared draft field is detokenized; the summary keeps tokens.
    expect(r.output!.reply).toBe(`Здравствуйте, ${PII.name}! Перезвоним.`);
    expect(r.output!.summary).toContain("[PERSON_1]");
    expect(last.text).toContain(PII.name);
  });

  it("«Скопировать задание для ИИ» has no personal data", async () => {
    delete process.env.ANTHROPIC_API_KEY; envm.resetEnvCache();
    const r = await ai.runAgent("t_client_reply", { type: "contact", id: contactId }, { contactId }, actor());
    expect(r.mode).toBe("manual");
    const text = await ai.copyTaskForAi(r.aiStepTaskId!);
    expectNoPii(text);
    expect(text).toContain("Подготовить черновик ответа клиенту.");
    expect(text).toContain("\"reply\"");
    expect(mask.looksLikePii(text)).toBe(false);
  });

  it("masker units: LV/EU/RU phones, Luhn cards only, dates and money stay", () => {
    const m = new mask.Masker(["Jānis Bērziņš"]);
    expect(m.text("Jānis zvanīja no 2912 3456 un +371 26 000 000")).toBe("[PERSON_1] zvanīja no [PHONE_1] un [PHONE_2]");
    expect(m.text("Bērziņš")).toBe("[PERSON_2]");
    expect(m.text("Сумма 1 250 €, 15.11.2026, заказ 2026-11-15, номер 1234 5678 9012 3456")).toBe("Сумма 1 250 €, 15.11.2026, заказ 2026-11-15, номер 1234 5678 9012 3456");
    expect(m.detokenize("[PERSON_1] / [PHONE_2] / [EMAIL_9]")).toBe("Jānis / +371 26 000 000 / [EMAIL_9]");
  });
});

describe("C3 never reaches a model", () => {
  it("health words → manual step, the model is not called, nothing of the context is stored", async () => {
    const f = fixture(() => ({ ok: true }));
    client.setFixtureClient(f.client);
    for (const text of ["У клиента противопоказания: давление", "Esmu grūtniecības 5. mēnesī", "I'm pregnant, is cold water ok?"]) {
      const r = await ai.runAgent("t_health", null, { text }, actor());
      expect(r.mode, text).toBe("manual");
      expect(r.reason).toBe("special_category");
      const [row] = await D().select().from(S().aiRuns).where(eq(S().aiRuns.id, r.runId));
      expect(row.input).toBeNull();
      expect(row.mode).toBe("human");
    }
    expect(f.calls.length).toBe(0);
  });

  it("a forbidden field (questionnaire) in the context → manual, «Пусть сделает ИИ» refused", async () => {
    const f = fixture(() => ({ ok: true }));
    client.setFixtureClient(f.client);
    const r = await ai.runAgent("t_anketa", null, {}, actor());
    expect(r.reason).toBe("special_category");
    expect(r.issues?.[0]).toContain("client.questionnaire");
    await expect(ai.requestAiForStep(r.aiStepTaskId!, actor())).rejects.toThrow(/здоровье/);
    expect(f.calls.length).toBe(0);
  });

  it("contacts.profile.no_ai → manual only", async () => {
    const f = fixture(() => ({ summary: "", reply: "" }));
    client.setFixtureClient(f.client);
    await D().update(S().contacts).set({ profile: { no_ai: true } }).where(eq(S().contacts.id, contactId));
    const r = await ai.runAgent("t_client_reply", { type: "contact", id: contactId }, { contactId }, actor());
    expect(r.reason).toBe("no_ai_contact");
    expect(f.calls.length).toBe(0);
  });
});
