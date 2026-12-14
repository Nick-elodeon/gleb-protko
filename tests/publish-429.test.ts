import { describe, it, expect } from "vitest";
import { classify } from "@/lib/content/publish/deliveries";
import { IgError } from "@/lib/instagram";
import { MetaApiError } from "@/lib/integrations/http";

// 14.12: the 08:00 story failed for good on «HTTP 429» with no error body (IG + FB) — a refused request is safe to retry
describe("HTTP 429 is a rate limit: retry later, not a failure", () => {
  it("Instagram 429 without a body, at submit", () => {
    const c = classify(new IgError("Instagram API HTTP 429", undefined, undefined, false, 429), true);
    expect(c).toMatchObject({ kind: "retry_safe", code: "rate_limited" });
  });
  it("Facebook 429 without a body, at submit", () => {
    const c = classify(new MetaApiError("HTTP 429", 429), true);
    expect(c).toMatchObject({ kind: "retry_safe", code: "rate_limited" });
  });
});
