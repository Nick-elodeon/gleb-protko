import { describe, expect, it } from "vitest";
import { canOpenPost } from "@/lib/content/post-access";
import type { CanSession } from "@/lib/auth/can";

const sess = (role: string, businesses: string[]) => ({ userId: "u1", role, businesses, flags: { approve: false, export: false } }) as unknown as CanSession;

describe("post page: business access", () => {
  it("a person of another business gets 404 (no access), a person of the post's business opens it", () => {
    expect(canOpenPost(sess("manager", ["homestory"]), { business: "polar" })).toBe(false);
    expect(canOpenPost(sess("manager", ["polar"]), { business: "polar" })).toBe(true);
    expect(canOpenPost(sess("owner", ["polar", "homestory"]), { business: "polar" })).toBe(true);
    expect(canOpenPost(null, { business: "polar" })).toBe(false);
  });
});
