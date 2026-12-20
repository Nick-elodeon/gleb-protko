"use client";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api-client";
import { applyEdl, EdlSchema, type Edl } from "@/lib/video-editor/edl";
import type { Ed } from "./ed";
import { t as tl } from "@/i18n";
import { useRouter } from "next/navigation";
import { useBrandCard } from "@/components/content/brand-style-card";

type Result = { mode: "ai" | "manual"; edl: Edl; issues?: string[]; text?: string; framesSent: number; framesRefused: number };
function plural(n: number, one: string, few: string, many: string) {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
}
const FORMATS = { reel: "Reels 9:16", get portrait() { return tl("content.panelEdl.lenta"); }, get square() { return tl("content.panelEdl.kvadrat"); } } as const;

/** Small JPEG frames of the local file (≈1 per second, ≤ 64, 320 px wide). Nothing leaves the browser until «Смонтировать». */
async function sampleFrames(file: File, duration: number, max = 64): Promise<{ t: number; jpeg: string }[]> {
  const url = URL.createObjectURL(file);
  const v = document.createElement("video");
  v.muted = true; v.preload = "auto"; v.src = url;
  try {
    await new Promise<void>((ok, bad) => { v.onloadeddata = () => ok(); v.onerror = () => bad(new Error(tl("content.panelEdl.videoNeOtkrylosDlya"))); });
    const step = Math.max(1, duration / max);
    const c = document.createElement("canvas");
    const k = 320 / Math.max(1, v.videoWidth);
    c.width = 320; c.height = Math.max(2, Math.round(v.videoHeight * k));
    const ctx = c.getContext("2d")!;
    const out: { t: number; jpeg: string }[] = [];
    for (let t = Math.min(0.5, duration / 2); t < duration && out.length < max; t += step) {
      await new Promise<void>((ok) => { v.onseeked = () => ok(); v.currentTime = t; });
      ctx.drawImage(v, 0, 0, c.width, c.height);
      const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/jpeg", 0.62));
      if (!blob) continue;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
      out.push({ t: +t.toFixed(2), jpeg: btoa(bin) });
    }
    return out;
  } finally { URL.revokeObjectURL(url); }
}

/** «ИИ-монтаж»: Claude proposes the cut (EDL) in the brand style; the person edits the draft and applies it to the project. */
export function EdlPanel({ ed }: { ed: Ed }) {
  const router = useRouter();
  const card = useBrandCard({ businessName: () => ed.project.businessName, videoUrl: ed.sourceUrl ?? null, sample: ed.proj.words.slice(0, 6).map((w) => w.text).join(" "), onSaved: () => router.refresh(), compact: true });
  const [goal, setGoal] = useState("");
  const [format, setFormat] = useState<keyof typeof FORMATS>((ed.proj.frame?.format && ed.proj.frame.format !== "source" ? ed.proj.frame.format : ed.brandStyle.frame.format === "source" ? "reel" : ed.brandStyle.frame.format) as keyof typeof FORMATS);
  const [frames, setFrames] = useState(true);
  // Personal CRM (owner 19.11): no people check — frames go to the model when «Показать ИИ кадры» is on.
  const peopleFree = true;
  const [busy, setBusy] = useState<string | null>(null);
  const [res, setRes] = useState<Result | null>(null);
  const [draft, setDraft] = useState<Edl | null>(ed.proj.edl ?? null);
  const [warn, setWarn] = useState<string[]>([]);

  async function run() {
    if (ed.dirty) { const v = await ed.save({ note: tl("content.panelEdl.peredIiMontazhom") }); if (!v) return; }
    setBusy(tl("content.panelEdl.gotovlyuKadry")); setWarn([]);
    try {
      // the server copy may still be downloading (owner 12.12): the frames wait for the whole file, with its percent on the button
      if (frames && peopleFree && !ed.file && ed.sourceLoading) setBusy(ed.sourceLoading);
      const src = frames && peopleFree ? ed.file ?? await ed.needFile() : null;
      if (src) setBusy(tl("content.panelEdl.gotovlyuKadry"));
      const fr = src ? await sampleFrames(src, ed.proj.duration) : [];
      setBusy(fr.length ? tl("content.panelEdl.montiruyuPoKadramI", { length: fr.length }) : tl("content.panelEdl.montiruyuPoRechi"));
      const r = await api<Result>(`/api/video/projects/${ed.projectId}/edl`, { method: "POST", body: { version: ed.savedVersion, goal, format, frames: fr, peopleFree: Boolean(fr.length) && peopleFree } });
      setRes(r); setDraft(r.edl);
      ed.say(r.mode === "ai" ? tl("content.panelEdl.chernovikMontazhaGotovProverte") : (r.text ?? tl("content.panelEdl.iiNedostupenChernovikBez")), r.mode === "ai" ? "ok" : "info");
    } catch (e) { ed.say(errorMessage(e), "bad"); }
    setBusy(null);
  }

  function apply() {
    if (!draft) return;
    const parsed = EdlSchema.safeParse(draft);
    if (!parsed.success) { ed.say(tl("content.panelEdl.chernovikNePrinyat", { path: parsed.error.issues[0]?.path.join("."), message: parsed.error.issues[0]?.message }), "bad"); return; }
    let w: string[] = [];
    ed.setProj((p) => { const r = applyEdl(p, parsed.data, ed.brandStyle); w = r.warnings; return r.doc; });
    setWarn(w);
    ed.say(tl("content.panelEdl.montazhPrimenenKProektu"), "ok");
  }

  const patch = (fn: (d: Edl) => Edl) => setDraft((d) => (d ? fn(structuredClone(d)) : d));
  const num = (v: string) => Math.max(0, Number(v.replace(",", ".")) || 0);
  const kept = draft ? draft.segments.reduce((n, s) => n + Math.max(0, s.out - s.in), 0) : 0;

  return (
    <div className="space-y-4" data-testid="edl-panel">
      <section className="card space-y-2 p-3">
        <h3 className="h2">{tl("content.panelEdl.iiMontazh")}</h3>
        <p className="text-sm" data-testid="edl-style">{tl("content.brandCard.edlStyle")}{" "}
          <button type="button" className="font-semibold text-primary underline" onClick={() => card.show(ed.project.business)} data-testid="edl-style-open">{ed.brandStyle.label}</button></p>
        {card.element}
        <p className="text-xs text-muted">{tl("content.panelEdl.iiChitaetRasshifrovkuI")}</p>
        <p className="text-xs text-muted">{tl("content.panelEdl.esliRazreshiteIiPosmotrit")}</p>
        <label className="block"><span className="label">{tl("content.panelEdl.zadachaRolikaNeobyazatelno")}</span>
          <textarea className="input resize-y" rows={2} maxLength={1500} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder={tl("content.panelEdl.naprimerKorotkiyRolikPro")} /></label>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block"><span className="label">{tl("content.panelEdl.format")}</span>
            <select className="input !w-auto" value={format} onChange={(e) => setFormat(e.target.value as keyof typeof FORMATS)}>{Object.entries(FORMATS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={frames} onChange={(e) => setFrames(e.target.checked)} />{tl("content.panelEdl.pokazatKadryIi")}</label>
        </div>
        {frames && <p className="text-xs text-muted">{tl("content.panelEdl.kadryOtpravlyayutsyaVUmenshennom")}</p>}
        {!ed.file && frames && <p className="text-xs text-warn-text">{ed.sourceLoading || tl("content.panelEdl.videofaylNePodklyuchenNa")}</p>}
        <button type="button" className="btn-primary min-h-[44px]" disabled={!ed.canWrite || Boolean(busy) || !ed.proj.words.length} onClick={() => void run()} data-testid="edl-run">{busy ?? tl("content.panelEdl.smontirovatSIi")}</button>
        {!ed.proj.words.length && <p className="flex flex-wrap items-center gap-2 text-xs text-muted"><span>{tl("content.panelEdl.knopkaZarabotaetKogdaBudet")}</span>{ed.canWrite && <button type="button" className="btn-ghost !min-h-[32px] !px-2" disabled={ed.asr.busy || (!ed.file && !ed.sourceLoading)} onClick={ed.makeCaptions} data-testid="edl-make-words">{tl("montage.list.make")}</button>}</p>}
                {!ed.ai.planner && <p className="text-xs text-muted">{tl("content.panelEdl.iiNePodklyuchenRazdel")}</p>}
        {res && res.framesRefused > 0 && <p className="text-xs text-warn-text">{tl("content.panelEdl.kadryNePokazanyIi")}</p>}
        {res?.issues?.length ? <ul className="text-xs text-warn-text">{res.issues.map((i, k) => <li key={k}>{i}</li>)}</ul> : null}
      </section>

      {draft && (
        <section className="card space-y-3 p-3" data-testid="edl-draft">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="h2 flex-1">{tl("content.panelEdl.chernovikMontazha")}</h3>
            <span className="text-xs text-muted">{tl("content.panelEdl.kusokS", { length: draft.segments.length, kept: kept.toFixed(1), formats: FORMATS[draft.format] })}</span>
          </div>
          {draft.notes && <p className="text-sm">{draft.notes}</p>}
          <div>
            <div className="label">{tl("content.panelEdl.kuskiRolikaSekundyOt")}</div>
            <ul className="space-y-1">
              {draft.segments.map((s, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="w-6 text-muted">{i + 1}</span>
                  <input className="input !w-20" inputMode="decimal" value={s.in} aria-label={tl("content.panelEdl.nachaloKuska", { i: i + 1 })} onChange={(e) => patch((d) => { d.segments[i]!.in = num(e.target.value); return d; })} />
                  <span>—</span>
                  <input className="input !w-20" inputMode="decimal" value={s.out} aria-label={tl("content.panelEdl.konecKuska", { i: i + 1 })} onChange={(e) => patch((d) => { d.segments[i]!.out = num(e.target.value); return d; })} />
                  <button type="button" className="btn-quiet !px-2 text-xs" onClick={() => ed.playRange(s.in, s.out)}>▶</button>
                  {draft.segments.length > 1 && <button type="button" className="btn-quiet !px-2 text-xs text-bad-text" onClick={() => patch((d) => { d.segments.splice(i, 1); return d; })}>{tl("content.panelEdl.ubrat")}</button>}
                  {s.why && <span className="text-xs text-muted">{s.why}</span>}
                </li>
              ))}
            </ul>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block"><span className="label">{tl("content.panelEdl.zagolovokVNachale")}</span>
              <input className="input" maxLength={80} value={draft.intro?.text ?? ""} placeholder={tl("content.panelEdl.bezZagolovka")} onChange={(e) => patch((d) => { d.intro = e.target.value.trim() ? { text: e.target.value, tag: d.intro?.tag, hold: d.intro?.hold ?? 2.6 } : null; return d; })} /></label>
            <label className="block"><span className="label">{tl("content.panelEdl.koncovka")}</span>
              <input className="input" maxLength={160} value={draft.outro?.text ?? ""} placeholder={tl("content.panelEdl.bezKoncovki")} onChange={(e) => patch((d) => { d.outro = e.target.value.trim() ? { text: e.target.value, hold: d.outro?.hold ?? 3 } : null; return d; })} /></label>
            <label className="block"><span className="label">{tl("content.panelEdl.oblozhkaSekunda")}</span>
              <input className="input" inputMode="decimal" value={draft.cover?.time ?? ""} onChange={(e) => patch((d) => { d.cover = { time: num(e.target.value), title: d.cover?.title ?? "" }; return d; })} /></label>
            <label className="block"><span className="label">{tl("content.panelEdl.oblozhkaZagolovok")}</span>
              <input className="input" maxLength={60} value={draft.cover?.title ?? ""} onChange={(e) => patch((d) => { d.cover = { time: d.cover?.time ?? 0, title: e.target.value }; return d; })} /></label>
          </div>
          {draft.plaques.length > 0 && (
            <div>
              <div className="label">{tl("content.panelEdl.plashki")}</div>
              <ul className="space-y-1">{draft.plaques.map((p, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="chip bg-stone text-xs">{p.kind}</span><span className="text-xs text-muted">{tl("content.panelEdl.s", { start: p.start.toFixed(1), end: p.end.toFixed(1) })}</span>
                  <input className="input min-w-[180px] flex-1" maxLength={160} value={p.text} onChange={(e) => patch((d) => { d.plaques[i]!.text = e.target.value; return d; })} aria-label={tl("content.panelEdl.tekstPlashki", { i: i + 1 })} />
                  <button type="button" className="btn-quiet !px-2 text-xs text-bad-text" onClick={() => patch((d) => { d.plaques.splice(i, 1); return d; })}>{tl("content.panelEdl.ubrat")}</button>
                </li>))}</ul>
            </div>
          )}
          <p className="text-xs text-muted">{tl("content.panelEdl.titry")}{draft.subtitles.enabled ? tl("content.panelEdl.da", { length: draft.subtitles.lines.length ? tl("content.panelEdl.kartochekPoSmyslu", { length: draft.subtitles.lines.length }) : tl("content.panelEdl.poStilyuBrenda"), length2: draft.subtitles.emphasis.length ? tl("content.panelEdl.vydelit", { emphasis: draft.subtitles.emphasis.join(", ") }) : "" }) : tl("content.panelEdl.net")}{tl("content.panelEdl.naezdov", { length: draft.zooms.length })}{draft.music ? tl("content.panelEdl.muzyka", { volume: Math.round(draft.music.volume * 100), duck: draft.music.duck ? tl("content.panelEdl.tishePodRech") : "", mood: draft.music.mood ? ` (${draft.music.mood})` : "" }) : ""}</p>
          <button type="button" className="btn-primary min-h-[44px]" disabled={!ed.canWrite} onClick={apply} data-testid="edl-apply">{tl("content.panelEdl.primenitKProektu")}</button>
          {warn.length > 0 && <ul className="text-xs text-warn-text">{warn.map((w, k) => <li key={k}>{w}</li>)}</ul>}
        </section>
      )}
    </div>
  );
}
