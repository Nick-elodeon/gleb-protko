/**
 * Own material over a montage (b-roll / photo inserts) passes the SAME gate as the «Свой материал» picker (09.12 review H1):
 *  — the material belongs to THIS business (or to none, «Общее»): a file that was already in the other brand's «Материалы» (the upload
 *    found it by SHA-256 and returned that brand's material) is refused, never inserted;
 *  — the organic publication gate (pool/consent.ts) passes on what is about the DATA: rights, hold, sensitive (health), minors, deleted.
 * People in the frame are NOT a reason to refuse an insert (owner 10.12: the montage of Polar and HomeStory may show and use people —
 * no «Есть ли люди в кадре?» question any more): `people_*` codes pass. The publication itself still has its own consent gate.
 * Used by the b-roll route (before a clip is cut, and by the editor after a file is dropped) and by the version save (only the inserts
 * the save ADDS are checked: an older project never stops saving because of a clip made before this rule).
 */
import { checkMaterials } from "@/lib/pool/consent";
import { materialOfAsset } from "@/lib/pool/gate";
import { montageInsertAllowed, type GateCode } from "@/lib/pool/gate-text";
import { HttpError } from "@/lib/auth";
import { t } from "@/i18n";

export type InsertCheck =
  | { ok: true; materialId: string; kind: string; business: string | null }
  | { ok: false; code: GateCode | "not_found" | "other_business"; text: string; materialId?: string; kind?: string; business?: string | null };


export async function insertCheck(assetId: string, business: string): Promise<InsertCheck> {
  const m = await materialOfAsset(assetId);
  if (!m) return { ok: false, code: "not_found", text: t("montage.editor.wp2.gate.missing") };
  if (m.business && m.business !== business) return { ok: false, code: "other_business", text: t("montage.editor.wp2.gate.otherBusiness"), materialId: m.id, kind: m.kind, business: m.business };
  const [c] = await checkMaterials([m.id], "organic");
  const o = c?.outcome;
  if (!o || o.ok || montageInsertAllowed(o.code)) return { ok: true, materialId: m.id, kind: m.kind, business: m.business };
  return { ok: false, code: o.code, text: o.text, materialId: m.id, kind: m.kind, business: m.business };
}

/** Throws 409 with the person's text when a NEW insert of `next` (not in `prev`) fails the gate. */
export async function assertNewInserts(business: string, prev: unknown, next: unknown): Promise<void> {
  const ids = (d: unknown) => (Array.isArray((d as { inserts?: unknown })?.inserts) ? (d as { inserts: Array<{ assetId?: unknown }> }).inserts : [])
    .map((x) => (typeof x?.assetId === "string" ? x.assetId : "")).filter(Boolean);
  const before = new Set(ids(prev));
  for (const id of new Set(ids(next).filter((x) => !before.has(x)))) {
    const r = await insertCheck(id, business);
    if (!r.ok) throw new HttpError(409, t("montage.editor.wp2.gate.insertBlocked", { why: r.text }));
  }
}
