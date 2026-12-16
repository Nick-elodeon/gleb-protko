/** 0058: section toggles narrow `can()` for nav.*, presets map to existing roles, working hours / vacation / night / DST (pure, no database). */
import { describe, it, expect } from "vitest";
import { can, MATRIX, type CanSession } from "@/lib/auth/can";
import { cleanSections, sectionsVerdict } from "@/lib/auth/sections";
import { PRESETS, PRESET_IDS } from "@/lib/team/presets";
import { roleForJob } from "@/lib/crm/team";
import { HOMESTORY_HOURS, POLAR_HOURS, hoursEnd, normalizeVacations, normalizeWeek, riga, stateAt, type ShiftConfig } from "@/lib/team/shift";

const sess = (over: Partial<CanSession>): CanSession => ({
  userId: "u1", role: "manager", name: "x", job: "manager", businesses: ["homestory"], flags: { finance: false, health: false, export: false, approve: false },
  approveLimitCents: null, features: {}, sections: null, ...over,
} as CanSession);

describe("section toggles", () => {
  it("no sections: the role matrix decides alone (nothing changes)", () => {
    const m = sess({});
    for (const a of Object.keys(MATRIX).filter((x) => x.startsWith("nav."))) expect(can(m, a as never)).toBe(can({ ...m, sections: undefined }, a as never));
    expect(can(m, "nav.inbox")).toBe(true);
    expect(can(m, "nav.orders")).toBe(true);
  });
  it("allow only narrows: a manager with [inbox, tasks] loses orders and clients", () => {
    const m = sess({ sections: { allow: ["inbox", "tasks"] } });
    expect(can(m, "nav.inbox")).toBe(true);
    expect(can(m, "nav.tasks")).toBe(true);
    expect(can(m, "nav.orders")).toBe(false);
    expect(can(m, "nav.clients")).toBe(false);
    expect(can(m, "nav.today")).toBe(true); // always on
  });
  it("allow never widens: staff has no money/clients even when the toggle is on", () => {
    const m = sess({ role: "staff", job: "master", sections: { allow: ["money", "clients", "orders", "settings"] } });
    expect(can(m, "nav.money")).toBe(false);
    expect(can(m, "nav.clients")).toBe(false);
    expect(can(m, "nav.orders")).toBe(true);
  });
  it("grant gives only the safe list, and the business still has to match", () => {
    const base = { role: "staff" as const, job: "master" as const };
    expect(can(sess({ ...base, sections: { allow: ["inbox"], grant: ["inbox"] } }), "nav.inbox")).toBe(true);
    expect(can(sess({ ...base, sections: { allow: ["inbox"] } }), "nav.inbox")).toBe(false);
    // money / settings can never be granted
    expect(can(sess({ ...base, sections: { allow: ["money"], grant: ["money"] } }), "nav.money")).toBe(false);
    // bookings is Polar: a HomeStory-only person does not get it by a toggle
    expect(can(sess({ ...base, sections: { allow: ["bookings"], grant: ["bookings"] } }), "nav.bookings")).toBe(false);
    expect(can(sess({ ...base, businesses: ["polar"], sections: { allow: ["bookings"], grant: ["bookings"] } }), "nav.bookings")).toBe(true);
    // a viewer is never widened
    expect(can(sess({ role: "viewer", sections: { allow: ["inbox"], grant: ["inbox"] } }), "nav.inbox")).toBe(false);
  });
  it("the owner is never narrowed", () => {
    const o = sess({ role: "owner", businesses: ["polar", "homestory"], sections: { allow: [] } });
    expect(can(o, "nav.money")).toBe(true);
    expect(can(o, "nav.settings")).toBe(true);
    expect(sectionsVerdict({ role: "owner", businesses: [], sections: { allow: [] } }, "money", true)).toBe(true);
  });
  it("toggles do not touch non-menu actions", () => {
    const m = sess({ sections: { allow: [] } });
    expect(can(m, "entity.read", { type: "task" })).toBe(can(sess({}), "entity.read", { type: "task" }));
  });
  it("cleanSections drops unknown keys and non-grantable grants", () => {
    expect(cleanSections({ allow: ["inbox", "evil", "money"], grant: ["money", "inbox"] })).toEqual({ allow: ["inbox", "money"], grant: ["inbox"] });
    expect(cleanSections(null)).toBeNull();
    expect(cleanSections({ allow: "x" })).toBeNull();
  });
});

describe("role presets", () => {
  it("every preset maps to an existing role/job and sane flags", () => {
    expect(PRESET_IDS.length).toBe(7);
    for (const id of PRESET_IDS) {
      const p = PRESETS[id];
      expect(["owner", "admin", "manager", "master", "smm"]).toContain(p.job);
      expect(["owner", "manager", "staff"]).toContain(roleForJob(p.job));
      expect(p.businesses.length).toBeGreaterThan(0);
      if (id !== "owner") expect(p.flags).toEqual({ finance: false, health: false, export: false, approve: false });
    }
    expect(PRESETS.owner.invitable).toBe(false);
    expect(PRESETS.admin_polar.businesses).toEqual(["polar"]);
    expect(roleForJob(PRESETS.installer.job)).toBe("staff");
    expect(roleForJob(PRESETS.estimator.job)).toBe("manager");
  });
  it("a preset never gives the seamstress or the installer money, and the estimator sees no inbox", () => {
    for (const id of ["installer", "seamstress"] as const) {
      const p = PRESETS[id];
      const m = sess({ role: roleForJob(p.job), job: p.job, businesses: p.businesses, sections: p.sections });
      expect(can(m, "nav.money")).toBe(false);
      expect(can(m, "nav.orders")).toBe(true);
    }
    const e = PRESETS.estimator;
    expect(can(sess({ role: "manager", job: e.job, sections: e.sections }), "nav.inbox")).toBe(false);
    const a = PRESETS.admin_polar;
    const adm = sess({ role: roleForJob(a.job), job: a.job, businesses: a.businesses, sections: a.sections });
    expect(can(adm, "nav.bookings")).toBe(true);
    expect(can(adm, "nav.orders")).toBe(false);
  });
});

const cfg = (over: Partial<ShiftConfig> = {}): ShiftConfig => ({ active: true, businesses: ["homestory"], mode: "business", week: {}, vacations: [], ...over });
const weeks = { homestory: HOMESTORY_HOURS, polar: POLAR_HOURS };
const at = (iso: string) => new Date(iso);

describe("on shift", () => {
  it("HomeStory hours: Mon–Fri 9–18, Sat 10–14, Sun off (Riga time, winter UTC+2)", () => {
    expect(stateAt(cfg(), weeks, at("2026-12-14T07:30:00Z"))).toEqual({ state: "on", until: "18:00" }); // Mon 09:30 Riga
    expect(stateAt(cfg(), weeks, at("2026-12-14T16:00:00Z")).state).toBe("off"); // Mon 18:00 exactly = over
    expect(stateAt(cfg(), weeks, at("2026-12-14T06:59:00Z")).state).toBe("off"); // 08:59
    expect(stateAt(cfg(), weeks, at("2026-12-19T09:00:00Z"))).toEqual({ state: "on", until: "14:00" }); // Sat 11:00
    expect(stateAt(cfg(), weeks, at("2026-12-20T10:00:00Z")).state).toBe("off"); // Sun
  });
  it("Polar daily 8–22; a person of both businesses is on while either is open", () => {
    expect(stateAt(cfg({ businesses: ["polar"] }), weeks, at("2026-12-20T10:00:00Z"))).toEqual({ state: "on", until: "22:00" });
    expect(stateAt(cfg({ businesses: ["homestory", "polar"] }), weeks, at("2026-12-14T17:00:00Z"))).toEqual({ state: "on", until: "22:00" }); // Mon 19:00
  });
  it("own shifts replace the business hours; a day off is off", () => {
    const own = cfg({ mode: "own", week: { mon: ["14:00", "22:00"], tue: null } });
    expect(stateAt(own, weeks, at("2026-12-14T10:00:00Z")).state).toBe("off"); // Mon 12:00
    expect(stateAt(own, weeks, at("2026-12-14T13:00:00Z"))).toEqual({ state: "on", until: "22:00" }); // Mon 15:00
    expect(stateAt(own, weeks, at("2026-12-15T13:00:00Z")).state).toBe("off");
  });
  it("vacation wins over everything, inclusive of both dates, and reports the end date", () => {
    const v = cfg({ vacations: [{ from: "2026-12-22", to: "2027-01-05" }] });
    expect(stateAt(v, weeks, at("2026-12-22T09:00:00Z"))).toEqual({ state: "vacation", until: "2027-01-05" });
    expect(stateAt(v, weeks, at("2027-01-05T09:00:00Z")).state).toBe("vacation"); // Tue 11:00 Riga
    expect(stateAt(v, weeks, at("2027-01-06T09:00:00Z")).state).toBe("on"); // Wed
    expect(stateAt(v, weeks, at("2026-12-21T09:00:00Z")).state).toBe("on");
    // the vacation date is a Riga date: 23:30 UTC on 21 Dec is already 22 Dec in Riga
    expect(stateAt(v, weeks, at("2026-12-21T23:30:00Z")).state).toBe("vacation");
  });
  it("a disabled person is never on shift", () => {
    expect(stateAt(cfg({ active: false }), weeks, at("2026-12-14T09:00:00Z"))).toEqual({ state: "disabled" });
  });
  it("night shift 22:00–06:00 runs past midnight (Fri night belongs to Saturday morning)", () => {
    const night = cfg({ mode: "own", week: { fri: ["22:00", "06:00"] } });
    expect(stateAt(night, weeks, at("2026-12-18T21:30:00Z"))).toEqual({ state: "on", until: "06:00" }); // Fri 23:30
    expect(stateAt(night, weeks, at("2026-12-19T02:00:00Z"))).toEqual({ state: "on", until: "06:00" }); // Sat 04:00
    expect(stateAt(night, weeks, at("2026-12-19T04:00:00Z")).state).toBe("off"); // Sat 06:00
    expect(stateAt(night, weeks, at("2026-12-18T19:00:00Z")).state).toBe("off"); // Fri 21:00
    expect(hoursEnd({ mon: ["22:00", "06:00"] }, "tue", 5 * 60)).toEqual({ until: "06:00", endsToday: true });
  });
  it("DST: the shift follows the wall clock on the 23-hour and 25-hour days", () => {
    // 2027-03-28: clocks go 03:00 → 04:00 in Riga. A Sunday 02:00–05:00 night-ish shift stays «on» across the gap by wall-clock time.
    const own = cfg({ mode: "own", week: { sun: ["01:00", "05:00"] } });
    expect(stateAt(own, weeks, at("2027-03-27T23:30:00Z")).state).toBe("on"); // 01:30 EET
    expect(stateAt(own, weeks, at("2027-03-28T01:30:00Z")).state).toBe("on"); // 04:30 EEST (03:30 EET never existed)
    expect(stateAt(own, weeks, at("2027-03-28T02:30:00Z")).state).toBe("off"); // 05:30 EEST
    // 08:30 Riga on the first summer Monday is 05:30Z (UTC+3), not 06:30Z: business hours still open at 09:00 local
    expect(stateAt(cfg(), weeks, at("2027-03-29T05:59:00Z")).state).toBe("off"); // 08:59 EEST
    expect(stateAt(cfg(), weeks, at("2027-03-29T06:00:00Z")).state).toBe("on"); // 09:00 EEST
    // 2026-10-25: clocks go 04:00 → 03:00; the 03:30 hour happens twice, the shift 03:00–06:00 covers both
    const fall = cfg({ mode: "own", week: { sun: ["03:00", "06:00"] } });
    expect(stateAt(fall, weeks, at("2026-10-25T00:30:00Z")).state).toBe("on"); // 03:30 EEST
    expect(stateAt(fall, weeks, at("2026-10-25T01:30:00Z")).state).toBe("on"); // 03:30 EET (second time)
    expect(riga(at("2026-10-25T01:30:00Z")).min).toBe(3 * 60 + 30);
  });
  it("normalizers drop garbage", () => {
    expect(normalizeWeek({ mon: ["9:00", "18:00"], tue: ["09:00", "18:00"], wed: null, thu: ["10:00", "10:00"], foo: ["09:00", "10:00"] })).toEqual({ tue: ["09:00", "18:00"], wed: null });
    expect(normalizeVacations([{ from: "2026-12-05", to: "2026-12-01" }, { from: "2026-12-01", to: "2026-12-05" }, { from: "x", to: "y" }])).toEqual([{ from: "2026-12-01", to: "2026-12-05" }]);
  });
});
