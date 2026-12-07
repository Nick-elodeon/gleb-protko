import { describe, expect, it, beforeEach } from "vitest";
import { creditRefusal, noCreditNow, _resetNoCredit, REFUSAL_TEXT } from "@/lib/ai/gateway";

describe("an AI account without money", () => {
  beforeEach(() => _resetNoCredit());
  it("Anthropic «credit balance is too low» becomes a plain refusal and holds for the next calls", () => {
    const e = new Error('400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}');
    expect(noCreditNow("anthropic")).toBeNull();
    expect(creditRefusal("anthropic", e)).toBe("no_credit");
    expect(noCreditNow("anthropic")).toBe("no_credit");
    expect(noCreditNow("gemini")).toBeNull();
    expect(REFUSAL_TEXT.no_credit).toMatch(/закончились деньги/u);
  });
  it("Gemini 402 RESOURCE_EXHAUSTED likewise; an ordinary error does not count", () => {
    expect(creditRefusal("gemini", new Error("402 RESOURCE_EXHAUSTED: prepayment credits are depleted"))).toBe("no_credit_gemini");
    expect(creditRefusal("anthropic", new Error("overloaded_error"))).toBeNull();
  });
});
