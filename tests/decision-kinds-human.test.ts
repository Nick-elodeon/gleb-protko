/** Acceptance defect 2: every kind has a human label and a verb on «Да»; no raw `task.stuck` on a card. */
import { describe, it, expect, vi } from "vitest";
import { useTestEnv } from "./setup-db";
useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { publishPost: "p", sendCampaign: "s", renderPost: "r", generatePost: "g" }, enqueue: vi.fn(), boss: vi.fn(), stopBoss: vi.fn() }));
import { KNOWN_KINDS } from "@/lib/approvals/types";
import { registeredKinds, kindSpec } from "@/lib/approvals/registry";
import { verbsFor } from "@/lib/approvals/verbs";
import { kindLabel, safeTitle, KIND_TEXT } from "@/lib/approvals/kind-text";
import { BATCH_SAFE_KINDS } from "@/lib/approvals/effects";

const kinds = [...new Set<string>([...KNOWN_KINDS, ...registeredKinds(), ...BATCH_SAFE_KINDS, ...Object.keys(KIND_TEXT), "task.stuck", "mkt.something", "unknown.kind"])];
const RAW = /[a-z]+\.[a-z_]+/i;
const LATIN_OK = /Instagram|Ads Manager|WhatsApp|Meta|Google/g;

describe("every approval kind is human", () => {
  it.each(kinds)("%s: label without dot or latin, «Да» has a verb", (k) => {
    const label = kindSpec(k).label;
    expect(label).not.toMatch(RAW);
    expect(kindLabel(k)).not.toMatch(RAW);
    expect(kindLabel(k).replace(LATIN_OK, "")).not.toMatch(/[A-Za-z]/);
    for (const ctx of [{}, { instagram: true }, { adsWrite: true, name: "Кампания" }]) {
      const v = verbsFor(k, ctx);
      expect(v.yes).not.toBe("Да");
      expect(v.yes).not.toMatch(RAW);
      expect(v.yes.replace(LATIN_OK, "")).not.toMatch(/[A-Za-z]/);
      expect(v.effect).not.toMatch(/Решение будет выполнено/);
    }
  });
  it("a title that is a raw key is replaced by the label", () => {
    expect(safeTitle("task.stuck", "task.stuck")).toBe("Застрявшая задача");
    expect(safeTitle("task.stuck", "Предложить пакет на 6 человек Андрею")).toBe("Предложить пакет на 6 человек Андрею");
  });
});
