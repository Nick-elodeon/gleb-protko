/** Meta App Review: the reviewer account (manager preset narrowed to «Входящие») opens the inbox and nothing else. */
import { describe, expect, it } from "vitest";
import { can, type CanSession } from "@/lib/auth/can";

const reviewer = (over: Partial<CanSession> = {}): CanSession => ({
  userId: "r1", role: "manager", name: "Meta reviewer", job: "manager", businesses: ["homestory"],
  flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {}, sections: { allow: ["inbox"] }, ...over,
} as CanSession);

describe("reviewer account", () => {
  it("manager + sections [inbox]: inbox yes, the rest of the menu no", () => {
    const s = reviewer();
    expect(can(s, "nav.inbox")).toBe(true);
    for (const n of ["clients", "orders", "bookings", "money", "marketing", "settings", "tasks"] as const) expect(can(s, `nav.${n}`)).toBe(false);
    expect(can(s, "nav.today")).toBe(true);
  });
  it("staff with the inbox granted also works; a viewer can never get the inbox", () => {
    expect(can(reviewer({ role: "staff", job: "master", sections: { allow: ["inbox"], grant: ["inbox"] } }), "nav.inbox")).toBe(true);
    expect(can(reviewer({ role: "viewer", job: "master", sections: { allow: ["inbox"], grant: ["inbox"] } }), "nav.inbox")).toBe(false);
  });
});
