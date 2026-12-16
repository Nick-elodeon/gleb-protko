/**
 * Coefficients and thresholds of the smart estimate model, storable as `EstimateRules.smart` (saveRules) and validated by
 * `SmartRules`. No prices here: every price comes from the catalog (see ./catalog.ts). Evidence for each number:
 * office/smety/F-model.md (counts over the 299 real sheets of Tame.xlsx).
 */
import { z } from "zod";
import PLACES from "./places.json";

const role = z.enum(["tulle", "curtain", "blackout", "velvet"]);
const m = z.number().min(0).max(20);

export const SmartFamily = z.object({
  key: z.string().min(1).max(40),
  /** Regular expression (string) tested on the fabric name, lower case without diacritics. */
  pattern: z.string().min(1).max(200),
  role,
  /** Tallest finished height cut «по ширине» (railroaded); absent = never (MV velvet, roll 1.40). */
  maxH: m.optional(),
  /** Width of one drop when cut by height, m. */
  dropWidth: m,
  /** Sewing rate: catalog code `work:<workKey>` (default by role: tulle → tulle, dense → dense, velvet → velvet). */
  workKey: z.string().max(40).optional(),
  /** Tape label written in «Veids» («1:2, 7cm», «Elīza»); its price is the catalog tape of that name. */
  tapeLabel: z.string().max(60).optional(),
  passes: z.number().int().min(1).max(12).optional(),
  ratio: z.number().min(1).max(4).optional(),
  dropAllowance: m.optional(),
  /** Width-cut allowance per window, m (default by fabric weight: light 0.18, dense 0.26). */
  allowance: m.optional(),
  ceilDrops: z.boolean().optional(),
  /** Height range where both cuts are seen: the UI asks. */
  ambiguous: z.tuple([m, m]).optional(),
  /** A patterned fabric (owner 16.12): it has a repeat → +0.50 m once to its metres (registry slot «fabric.repeat»). */
  patterned: z.boolean().optional(),
});
export type SmartFamily = z.infer<typeof SmartFamily>;

export const SmartProfile = z.object({
  key: z.string().min(1).max(40),
  pattern: z.string().min(1).max(200),
  /** «Veids» of the Sliede line; price = catalog `rail:<key>`. */
  veids: z.string().max(60),
  /** Bracket «Veids»; price = catalog `bracket:<bracket>`; absent = no brackets by default (Cabin). */
  bracket: z.string().max(40).optional(),
  bracketVeids: z.string().max(60).optional(),
});
export type SmartProfile = z.infer<typeof SmartProfile>;

const blindType = z.enum(["koka", "plise", "kasete", "rullo", "alu", "zebra", "vert", "other"]);
export const SmartRules = z.object({
  version: z.string().max(40),
  families: z.array(SmartFamily).max(200),
  /** Defaults when no family matches. */
  roleDefaults: z.record(role, SmartFamily.omit({ key: true, pattern: true, role: true })),
  roleRatio: z.record(role, z.number().min(1).max(4)),
  rolePanels: z.record(role, z.union([z.literal(1), z.literal(2)])),
  rolePasses: z.record(role, z.number().int().min(1).max(12)),
  allowance: z.object({ light: m, dense: m }),
  dropAllowance: m,
  /** Top of a drop (tape fold) when the bottom is a stated double hem: drop allowance = top + 2 × hem (passes-5 drop sheets: 0.3 in 22 of 38). */
  topAllowance: m.default(0.1),
  /** Horizontal seams of the tape (top) and of a double hem (bottom): «двойной подгиб» → tape 2 + hem 3 = 5 (88 sheet lines × 5). */
  tapePasses: z.number().int().min(1).max(6).default(2),
  doubleHemPasses: z.number().int().min(1).max(6).default(3),
  dropTolerance: z.number().min(0).max(1),
  tapeExtraPerPiece: m,
  hooksPerM: z.number().min(0).max(100),
  roman: z.object({ allowance: m, step: z.number().min(0.01).max(1), tallH: m, chainEx: z.object({ gold: m, black: m }) }),
  bracketsPerM: z.number().min(0).max(10),
  /**
   * «Кронштейны отдельной строкой» («Правила», owner 16.12: he removed «Kronšteini» from every estimate): true → a KS / U / Alex / CRS
   * cornice gets its «Kronšteini» row (and the question about it); absent / false → none, unless the description names brackets.
   */
  bracketsLine: z.boolean().optional(),
  profiles: z.array(SmartProfile).max(60),
  /** Blind price hints (no supplier grid in the data): €/m² by area band (upper bound m², null = above) and a minimum, €. */
  blinds: z.record(blindType, z.object({ name: z.string().max(60), perM2: z.array(z.tuple([z.number().nullable(), z.number().min(0)])).min(1).max(8), min: z.number().min(0) })),
  /** Delivery zones by place stems (lower case, no diacritics). */
  places: z.object({ near: z.array(z.string().max(40)).max(300), riga: z.array(z.string().max(40)).max(300), none: z.array(z.string().max(40)).max(50) }),
  /** Words replaced before matching profiles («чёрный КС» → «melns ks»). */
  synonyms: z.record(z.string().max(40), z.string().max(40)),
});
export type SmartRules = z.infer<typeof SmartRules>;

export const DEFAULT_SMART_RULES: SmartRules = {
  version: "smart-2026-12-08",
  // tallest width-cut / lowest drop-cut H per family in the sheets: Peri 3.54/—, Yildiz 3.095/—, Blek 2.90/2.96, Deko 3.05/2.97,
  // Dessi 3.15/3.23, Gerster 3.03/3.33, Keep 3.12/3.08, Angelo 2.76/2.83, Elara 2.80/3.05, IKS 3.09/2.92, Draper 3.52/3.38
  families: [
    { key: "peri", pattern: "^peri", role: "tulle", maxH: 3.6, dropWidth: 3.0, workKey: "peri", tapeLabel: "1:2, 7cm" },
    { key: "yildiz", pattern: "^yildiz", role: "tulle", maxH: 3.1, dropWidth: 3.1 },
    { key: "vual", pattern: "^(keep )?vual", role: "tulle", maxH: 3.1, dropWidth: 3.0 },
    { key: "sade", pattern: "^sade", role: "tulle", maxH: 3.1, dropWidth: 3.0 },
    { key: "goksu", pattern: "^goksu", role: "tulle", maxH: 3.1, dropWidth: 3.0 },
    { key: "woal", pattern: "^woal", role: "tulle", maxH: 3.15, dropWidth: 3.0, workKey: "woal", tapeLabel: "15cm", passes: 8, ratio: 2.5 },
    { key: "gerster", pattern: "^gerster", role: "tulle", maxH: 3.15, dropWidth: 3.0 },
    { key: "dessi", pattern: "^(dessi|hermes)", role: "tulle", maxH: 3.15, dropWidth: 3.0 },
    { key: "keep", pattern: "^keep", role: "tulle", maxH: 3.12, dropWidth: 3.0, ambiguous: [3.05, 3.12] },
    { key: "blek", pattern: "^blek", role: "blackout", maxH: 2.9, dropWidth: 2.95 },
    { key: "deko", pattern: "^deko", role: "blackout", maxH: 2.96, dropWidth: 3.0, workKey: "deko", tapeLabel: "Elīza", ambiguous: [2.9, 3.05] },
    { key: "mv", pattern: "^(mv|magic vel)", role: "velvet", dropWidth: 1.4 },
    { key: "velvet", pattern: "^(margo.*vel|.*velvet)", role: "velvet", maxH: 2.5, dropWidth: 2.8 },
    { key: "luxe", pattern: "^luxe vel", role: "velvet", maxH: 2.8, dropWidth: 2.8 },
    { key: "draper", pattern: "^draper", role: "curtain", maxH: 3.35, dropWidth: 3.1, workKey: "draper", tapeLabel: "1:2", passes: 5, dropAllowance: 0.3, allowance: 0.7 },
    { key: "angelo", pattern: "^(elara|angelo)", role: "blackout", maxH: 2.8, dropWidth: 2.8 },
    // IKS 968A is patterned (owner 16.12, смета №439: main fabric 6.90 + 0.50 repeat = 7.40); otherwise as the IKS family
    { key: "iks968", pattern: "^iks\\s*968", role: "curtain", maxH: 3.09, dropWidth: 2.8, ambiguous: [2.9, 3.1], patterned: true },
    { key: "iks", pattern: "^(iks|10[2-5]\\d\\b)", role: "curtain", maxH: 3.09, dropWidth: 2.8, ambiguous: [2.9, 3.1] },
    { key: "client", pattern: "^klienta", role: "curtain", maxH: 2.95, dropWidth: 2.8 },
  ],
  roleDefaults: {
    tulle: { maxH: 3.1, dropWidth: 3.0 },
    curtain: { maxH: 2.95, dropWidth: 2.8, ambiguous: [2.7, 3.05] },
    blackout: { maxH: 2.95, dropWidth: 2.8, ambiguous: [2.7, 3.05] },
    velvet: { dropWidth: 1.4 },
  },
  // owner decision 08.12: dense 1:2 when not said (data: Blek 31 vs 16, other dense 1:1.5 53 vs 43), tulle one panel (202 vs 146)
  roleRatio: { tulle: 2, curtain: 2, blackout: 2, velvet: 2 },
  rolePanels: { tulle: 1, curtain: 2, blackout: 2, velvet: 2 },
  rolePasses: { tulle: 2, curtain: 3, blackout: 3, velvet: 3 },
  allowance: { light: 0.18, dense: 0.26 },
  dropAllowance: 0.2,
  topAllowance: 0.1,
  tapePasses: 2,
  doubleHemPasses: 3,
  dropTolerance: 0.2,
  tapeExtraPerPiece: 0.1,
  hooksPerM: 15,
  // allowance 0.32 = the owner's figure (смета №427 «(2,70+0,32) × 2»); replay of 160 sheet rows: 0.32 → 75 exact, 0.33 → 76; with the narrow-roll rule 0.32 → 78
  roman: { allowance: 0.32, step: 0.05, tallH: 2.5, chainEx: { gold: 4.03, black: 5.75 } },
  bracketsPerM: 2,
  profiles: [
    // DS / CKS (owner 15.12: «дс → DS, цкс → CKS»): no catalog price yet → the rail line is marked «needs price»
    { key: "cks", pattern: "(^|[^a-z])cks", veids: "CKS" },
    { key: "ds", pattern: "(^|[^a-z])ds([^a-z]|$)", veids: "DS" },
    { key: "ks_black", pattern: "ks.*(melns|melna|black)|(melns|black).*ks", veids: "KS, melns", bracket: "ks_black", bracketVeids: "10cm, melni" },
    { key: "ks_white", pattern: "ks|forest", veids: "KS, balts", bracket: "ks_white", bracketVeids: "10cm, balts" },
    { key: "cabin", pattern: "cabin", veids: "Cabin, melns" },
    { key: "u", pattern: "^u\\b|u[ -]?profil", veids: "U, balts", bracket: "ks_white", bracketVeids: "10cm, balts" },
    { key: "alex_gold", pattern: "alex.*(zelt|gold)", veids: "Alex, zelts", bracket: "ks_white", bracketVeids: "10cm" },
    { key: "alex", pattern: "alex", veids: "Alex, balts", bracket: "ks_white", bracketVeids: "10cm, balts" },
    { key: "crs28", pattern: "crs.*28", veids: "CRS, 28mm", bracket: "crs", bracketVeids: "16cm, CRS" },
    { key: "crs20", pattern: "crs", veids: "CRS, 20mm", bracket: "crs", bracketVeids: "16cm, CRS" },
  ],
  blinds: {
    koka: { name: "Koka žalūzija", perM2: [[0.8, 193], [1.5, 148], [3, 133], [null, 115]], min: 84 },
    plise: { name: "Plisētas žalūzijas", perM2: [[0.8, 147], [1.5, 89], [null, 69]], min: 59 },
    kasete: { name: "Kasešu žalūzija", perM2: [[0.8, 122], [1.5, 52], [null, 51]], min: 50 },
    rullo: { name: "Rullo žalūzija", perM2: [[1.5, 108], [3, 63], [null, 81]], min: 93 },
    alu: { name: "Alumīnija žalūzija", perM2: [[null, 65]], min: 64 },
    zebra: { name: "D/N žalūzija", perM2: [[null, 75]], min: 62 },
    vert: { name: "Vertikālā žalūzija", perM2: [[null, 60]], min: 60 },
    other: { name: "Žalūzija", perM2: [[null, 100]], min: 50 },
  },
  places: { near: PLACES.near, riga: PLACES.riga, none: PLACES.none },
  synonyms: PLACES.synonyms,
};

/** Stored rules over the defaults: valid stored value wins per top-level key; invalid input → defaults (never throws). */
export function smartRulesOf(stored: unknown): SmartRules {
  if (!stored || typeof stored !== "object") return DEFAULT_SMART_RULES;
  const merged = { ...DEFAULT_SMART_RULES, ...(stored as Record<string, unknown>) };
  const r = SmartRules.safeParse(merged);
  if (r.success) return r.data;
  // keep the keys that are valid on their own
  const out: Record<string, unknown> = { ...DEFAULT_SMART_RULES };
  for (const [k, v] of Object.entries(stored as Record<string, unknown>)) {
    const field = (SmartRules.shape as Record<string, z.ZodType>)[k];
    if (field && field.safeParse(v).success) out[k] = v;
  }
  return out as SmartRules;
}

export type CompiledFamily = SmartFamily & { re: RegExp };
export type CompiledProfile = SmartProfile & { re: RegExp };
export type Compiled = SmartRules & { fam: CompiledFamily[]; prof: CompiledProfile[] };

const safeRe = (p: string) => { try { return new RegExp(p, "u"); } catch { return /$^/; } };
export function compileRules(r: SmartRules): Compiled {
  return { ...r, fam: r.families.map((f) => ({ ...f, re: safeRe(f.pattern) })), prof: r.profiles.map((p) => ({ ...p, re: safeRe(p.pattern) })) };
}
