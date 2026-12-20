"use client";
import { useEffect, useRef, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { addToText } from "@/lib/content/keep-input";
import { BrandAssetsPanel } from "./brand-assets-panel";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { EntriesPanel, type EntriesTab } from "./entries-panel";
import { t as tl } from "@/i18n";
import type { StylePack } from "@/lib/content/style-pack";
import { BrandStyleEditor } from "@/components/content/brand-style-card";

type Kit = { name: string; handle: string; address: string; websiteUrl: string | null; bookingUrl: string; palette: string[]; logoAssetId: string | null; tone: string; rules: string[]; forbiddenClaims: string; about: string; hashtags: string[];
  /** The brand style pack in force (summary only). */
  style?: StylePack;
  styleCustomized?: boolean; styleOwnerSections?: string[]; aiNotes?: string };
type Learned = {
  status: string; error: string | null; applied?: number | null; finishedAt: string | null;
  versions: { v: number; at: string; source: "ai" | "rules"; posts: number; label: string; summary: string; bestCommon: string; best: { permalink: string | null; likes: number; comments: number; type: string }[]; colors: string[] }[];
};
type Readiness = { ready: boolean; done: number; required: number; items: { key: string; done: boolean; required: boolean; label: string; hint: string }[] };
type Source = { id: string; kind: string; url: string | null; title: string; status: string; error: string | null; itemCount: number };
type Item = { id: string; title: string; status: string; priceCents: number | null; url: string | null; category: string | null };
type Counts = { candidate: number; active: number; hidden: number; gone: number; activePriced: number };
const STATUS: Record<string, string> = { get candidate() { return tl("content.knowledgeView.kandidat"); }, get active() { return tl("content.knowledgeView.podtverzhden"); }, get hidden() { return tl("content.knowledgeView.skryt"); }, get gone() { return tl("content.knowledgeView.snyat"); } };
const SRC_STATUS: Record<string, string> = { get idle() { return tl("content.knowledgeView.zhdet"); }, get crawling() { return tl("content.knowledgeView.idetObhod"); }, get done() { return tl("content.knowledgeView.gotovo"); }, get failed() { return tl("content.knowledgeView.oshibka"); } };

const READY_JUMP: Record<string, { tab: "brand" | "catalog"; field?: string; href?: string } | undefined> = {
  style: { tab: "brand", field: "k-p" }, voice: { tab: "brand", field: "k-r" }, context: { tab: "brand", field: "k-ab" }, contacts: { tab: "brand", field: "k-a" },
  catalog: { tab: "catalog" }, publishing: { tab: "brand", href: "/settings/integrations" },
};

export function KnowledgeView(p: { canWrite: boolean; editor?: boolean; owner?: boolean; initialTab?: string; business: "polar" | "homestory"; businesses: ("polar" | "homestory")[]; kit: Kit; readiness: Readiness; tones: { id: string; label: string; text: string }[]; sources: Source[]; items: Item[]; counts: Counts; logos: { id: string; key: string }[]; learned?: Learned }) {
  const router = useRouter();
  const [tab, setTab] = useState<"brand" | EntriesTab | "catalog" | "fonts" | "photos">((["brand", "document", "rule", "lesson", "design", "catalog", "fonts", "photos"] as const).find((t) => t === p.initialTab) ?? "brand");
  const [kit, setKit] = useState({ ...p.kit, rulesText: p.kit.rules.join("\n"), paletteText: p.kit.palette.join(", "), aiNotes: p.kit.aiNotes ?? "" });
  // audit 09.12 P1-12: unsaved brand edits are never lost silently (another brand chip, another section, reload / close)
  const formOf = (k: { name: string; handle: string; address: string; websiteUrl: string | null; tone: string; about: string; forbiddenClaims: string; logoAssetId: string | null; rulesText: string; paletteText: string; aiNotes: string }) =>
    JSON.stringify([k.name, k.handle, k.address, k.websiteUrl ?? "", k.tone, k.about, k.forbiddenClaims, k.logoAssetId, k.rulesText.trim(), k.paletteText.trim(), k.aiNotes]);
  const toForm = (k: Kit) => ({ ...k, rulesText: k.rules.join("\n"), paletteText: k.palette.join(", "), aiNotes: k.aiNotes ?? "" });
  // what the server holds now (it normalises url / rules / palette on save): compared with the form, not the page's first props
  const [savedSnap, setSavedSnap] = useState(() => formOf(toForm(p.kit)));
  useEffect(() => { setSavedSnap(formOf(toForm(p.kit))); }, [p.kit]);
  const dirty = formOf(kit) !== savedSnap;
  const [leave, setLeave] = useState<string | null>(null);
  const leaving = useRef(false);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { if (leaving.current) return; e.preventDefault(); e.returnValue = ""; };
    const link = (e: MouseEvent) => {
      const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const href = a.getAttribute("href") ?? "";
      if (!href || href.startsWith("#")) return;
      e.preventDefault(); e.stopPropagation();
      setLeave(href);
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", link, true);
    return () => { window.removeEventListener("beforeunload", warn); document.removeEventListener("click", link, true); };
  }, [dirty]);
  /** The person decided (saved or dropped): leave without asking again. */
  const go = (href: string) => { setLeave(null); leaving.current = true; window.location.assign(href); };
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [site, setSite] = useState("");
  const [doc, setDoc] = useState("");
  const [manual, setManual] = useState({ title: "", price: "" });
  const [filter, setFilter] = useState("candidate");
  const [logos, setLogos] = useState(p.logos);
  async function uploadLogo(f: File) {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const fd = new FormData(); fd.append("business", p.business); fd.append("file", f);
      const res = await fetch("/api/content/brand/logo", { method: "POST", body: fd });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? tl("content.knowledgeView.neUdalosZagruzitLogotip"));
      setLogos((l) => [j.logo, ...l]);
      setKit((k) => ({ ...k, logoAssetId: j.logo.id }));
      setMsg(tl("content.knowledgeView.logotipZagruzhenIVybran"));
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }
  const q = `?business=${p.business}`;
  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true); setErr(null); setMsg(null);
    try { await fn(); setMsg(ok); router.refresh(); } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  }
  const saveKit = () => run(() => putKit(), tl("content.knowledgeView.firmennyyStilSohranen"));
  const putKit = async () => {
    const r = await api<{ kit: Kit }>(`/api/content/brand${q}`, { method: "PUT", body: {
    name: kit.name, handle: kit.handle, address: kit.address, websiteUrl: kit.websiteUrl || null, tone: kit.tone, about: kit.about, forbiddenClaims: kit.forbiddenClaims, logoAssetId: kit.logoAssetId,
    rules: kit.rulesText.split(/\r?\n/u).map((x) => x.trim()).filter(Boolean), palette: kit.paletteText.split(/[\s,;]+/u).filter(Boolean), aiNotes: kit.aiNotes,
  } });
    // the saved (normalised) values become the form and the reference: «Есть несохранённые изменения» goes away
    const saved = toForm(r.kit);
    setKit((k) => ({ ...k, ...saved }));
    setSavedSnap(formOf(saved));
  };
  const profile = () => run(async () => {
    const r = await api<{ profile: { name: string | null; description: string | null; themeColor: string | null; contacts: { address: string | null } } }>(`/api/content/brand${q}`, { method: "POST", body: { business: p.business, url: kit.websiteUrl ?? "" } });
    setKit((k) => ({ ...k, about: k.about || r.profile.description || "", address: k.address || r.profile.contacts.address || "", paletteText: k.paletteText || r.profile.themeColor || "" }));
  }, tl("content.knowledgeView.predlozheniyaSSaytaPodstavleny"));
  /** a readiness item opens the place where it is fixed: its tab, then its field */
  const jump = (to: typeof tab, field?: string) => {
    setTab(to);
    if (field) setTimeout(() => { const el = document.getElementById(field); el?.scrollIntoView?.({ block: "center", behavior: "smooth" }); el?.focus?.(); }, 60);
  };
  const items = p.items.filter((i) => filter === "all" || i.status === filter);
  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className="space-y-4" data-testid="knowledge">
      <div className="flex flex-wrap items-center gap-2">
        {p.businesses.length > 1 && p.businesses.map((b) => <a key={b} href={`/content/knowledge?business=${b}`} className={clsx("chip border px-3 py-1.5", b === p.business ? "border-primary bg-primary text-white" : "border-line bg-white")}>{b === "polar" ? "Polar" : "HomeStory"}</a>)}
        <span className={clsx("ml-auto text-sm font-bold", p.readiness.ready ? "text-ok-text" : "text-warn-text")} data-testid="readiness">{tl("content.knowledgeView.gotovnostIz", { done: p.readiness.done, required: p.readiness.required })}</span>
      </div>
      <ul className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3" data-testid="readiness-items">
        {p.readiness.items.map((i) => {
          const to = READY_JUMP[i.key];
          const body = <><b>{i.done ? "✓" : "○"} {i.label}</b>{!i.done && <div className="text-muted">{i.hint}{to ? <span className="ml-1 font-semibold text-primary">{tl("content.brandCard.readyDo")}</span> : null}</div>}</>;
          const cls = clsx("block w-full rounded-lg border px-3 py-2 text-left text-xs", i.done ? "border-ok/30 bg-ok/5" : "border-line bg-white", !i.done && to && "hover:bg-stone-2");
          return <li key={i.key}>{!i.done && to?.href ? <a href={to.href} className={cls} data-testid={`ready-${i.key}`}>{body}</a>
            : !i.done && to ? <button type="button" className={cls} data-testid={`ready-${i.key}`} onClick={() => jump(to.tab, to.field)}>{body}</button>
            : <div className={cls}>{body}</div>}</li>;
        })}
      </ul>
      <nav className="flex gap-1 overflow-x-auto border-b border-line" role="tablist" aria-label={tl("content.knowledgeView.razdely")}>
        {([["brand", tl("content.knowledgeView.firmennyyStil")], ["document", tl("content.knowledgeView.dokumenty")], ["rule", tl("content.knowledgeView.pravila")], ["lesson", tl("content.knowledgeView.uroki")], ["design", tl("content.knowledgeView.urokiDizayna")], ["catalog", tl("content.knowledgeView.katalog")], ...(p.editor ? [["fonts", tl("content.knowledgeView.shrifty")], ["photos", tl("content.knowledgeView.foto")]] as const : [])] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={clsx("-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-semibold", tab === k ? "border-primary text-ink" : "border-transparent text-muted")}>{l}</button>)}
      </nav>
      {err && <p role="alert" className="text-sm font-semibold text-bad-text">{err}</p>}
      {msg && <p role="status" className="text-sm font-semibold text-ok-text">{msg}</p>}

      {tab === "brand" && (
        <div className="card grid gap-4 p-4 md:grid-cols-2">
          <div className="space-y-3">
            <div><label className="label" htmlFor="k-name">{tl("content.knowledgeView.nazvanie")}</label><input id="k-name" className="input" value={kit.name} onChange={(e) => setKit({ ...kit, name: e.target.value })} /></div>
            <div><label className="label" htmlFor="k-site">{tl("content.knowledgeView.saytHttps")}</label>
              <div className="flex gap-2"><input id="k-site" className="input" value={kit.websiteUrl ?? ""} onChange={(e) => setKit({ ...kit, websiteUrl: e.target.value })} placeholder="https://example.lv" />
                <button type="button" className="btn-ghost whitespace-nowrap" disabled={busy || !kit.websiteUrl} onClick={profile}>{tl("content.knowledgeView.zapolnitSSayta")}</button></div></div>
            <div className="grid grid-cols-2 gap-2">
              <div><label className="label" htmlFor="k-h">Instagram</label><input id="k-h" className="input" value={kit.handle} onChange={(e) => setKit({ ...kit, handle: e.target.value })} /></div>
              <div><label className="label" htmlFor="k-a">{tl("content.knowledgeView.adres")}</label><input id="k-a" className="input" value={kit.address} onChange={(e) => setKit({ ...kit, address: e.target.value })} /></div>
            </div>
            <div><label className="label" htmlFor="k-p">{tl("content.knowledgeView.cvetaBrendaHexDo")}</label><input id="k-p" className="input" value={kit.paletteText} onChange={(e) => setKit({ ...kit, paletteText: e.target.value })} placeholder="#1E2022, #F2C94C" />
              <div className="mt-1 flex gap-1">{kit.paletteText.split(/[\s,;]+/u).filter((c) => /^#[\da-f]{6}$/iu.test(c)).map((c) => <span key={c} className="h-6 w-6 rounded border border-line" style={{ background: c }} title={c} />)}</div></div>
            <div><span className="label">{tl("content.knowledgeView.logotip")}</span>
              <div className="flex flex-wrap items-center gap-1.5">{logos.map((l) => <button key={l.id} type="button" onClick={() => setKit({ ...kit, logoAssetId: kit.logoAssetId === l.id ? null : l.id })} className={clsx("h-12 w-12 overflow-hidden rounded border bg-stone-2", kit.logoAssetId === l.id ? "ring-2 ring-primary" : "border-line")} aria-label={tl("content.knowledgeView.vybratLogotip")}><img src={`/api/files/${l.key}`} alt="" className="h-full w-full object-contain" /></button>)}
                <label className={clsx("btn-ghost cursor-pointer px-3", busy && "pointer-events-none opacity-50")}>{tl("content.knowledgeView.zagruzitLogotip")}
                  <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml,.svg" className="sr-only" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void uploadLogo(f); }} /></label></div>
              <p className="mt-1 text-xs text-muted">{logos.length ? tl("content.knowledgeView.nazhmiteNaKartinkuChtoby") : tl("content.knowledgeView.logotipaPokaNetZagruzite")}{tl("content.knowledgeView.luchsheVsegoPngS")}</p></div>
          </div>
          <div className="space-y-3">
            <div><span className="label">{tl("content.knowledgeView.ton")}</span>
              <div className="mb-1.5 flex flex-wrap gap-1.5">{p.tones.map((t) => <button key={t.id} type="button" onClick={() => setKit((k) => ({ ...k, tone: addToText(k.tone, t.text) }))} title={tl("content.wp3.toneAddHint")} className="chip border border-line bg-white px-2.5 py-1 text-xs hover:bg-stone-2">+ {t.label}</button>)}</div>
              <textarea className="input resize-y" rows={3} value={kit.tone} onChange={(e) => setKit({ ...kit, tone: e.target.value })} aria-label={tl("content.knowledgeView.ton")} /></div>
            <div><label className="label" htmlFor="k-r">{tl("content.knowledgeView.pravilaPoOdnomuV")}</label><textarea id="k-r" className="input resize-y" rows={3} value={kit.rulesText} onChange={(e) => setKit({ ...kit, rulesText: e.target.value })} /></div>
            <div><label className="label" htmlFor="k-f">{tl("content.knowledgeView.chegoNelzyaObeschat")}</label><textarea id="k-f" className="input resize-y" rows={2} value={kit.forbiddenClaims} onChange={(e) => setKit({ ...kit, forbiddenClaims: e.target.value })} /></div>
            <div><label className="label" htmlFor="k-ab">{tl("content.knowledgeView.oBrendeZnakovDlya")}</label><textarea id="k-ab" className="input resize-y" rows={3} value={kit.about} onChange={(e) => setKit({ ...kit, about: e.target.value })} /></div>
          </div>
          <div className="rounded-xl border border-line bg-stone-2/40 p-3 md:col-span-2" data-testid="brand-style" id="brand-style">
            <div className="flex flex-wrap items-center gap-2">
              <b className="text-sm">{tl("content.knowledgeView.stilBrenda")}</b>
              <span className="text-xs text-muted">{p.kit.style?.label ?? ""}{p.kit.styleCustomized ? tl("content.knowledgeView.estVashiPravki") : ""}</span>
            </div>
            {p.kit.style ? (
              <div className="mt-2 grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <BrandStyleEditor key={p.business + (p.kit.style.label)} business={p.business} brandName={p.kit.name}
                  data={{ style: p.kit.style, customized: Boolean(p.kit.styleCustomized), ownerSections: p.kit.styleOwnerSections ?? [], canWrite: p.canWrite, name: p.kit.name,
                    learned: { status: p.learned?.status ?? "idle", error: p.learned?.error, applied: p.learned?.applied, finishedAt: p.learned?.finishedAt, versions: (p.learned?.versions ?? []).map((v) => ({ v: v.v, at: v.at, source: v.source, posts: v.posts, label: v.label })) } }}
                  sample={tl("content.brandCard.sample")} onSaved={() => router.refresh()}
                  onLearn={() => void run(() => api(`/api/content/brand/style${q}`, { method: "POST", body: { action: "learn" } }), tl("content.knowledgeView.izuchenieStilyaPostavlenoV"))} />
                <div>
              <p className="mt-1 text-xs text-muted">{tl("content.knowledgeView.novyeKaruseliIRoliki")}</p>
              <p className="mt-1 text-xs text-muted">{tl("content.knowledgeView.lyuboySlaydIRolik")}</p>
              <p className="mt-1 text-xs text-muted">{tl("content.knowledgeView.stilIzuchaetsyaPoInstagram")}</p>
              {(() => {
                const L = p.learned, cur = L?.versions.find((v) => v.v === (L.applied ?? L.versions[0]?.v)) ?? (L?.applied === null ? undefined : L?.versions[0]);
                return (
                  <div className="mt-2 space-y-1.5 text-xs" data-testid="style-learned">
                    <div className="flex flex-wrap items-center gap-2">
                      <b>{tl("content.knowledgeView.izuchenoPoInstagram")}</b>
                      {L?.status === "running" ? <span className="text-warn-text">{tl("content.knowledgeView.idetIzuchenie")}</span> : cur ? <span>{tl("content.knowledgeView.postov", { label: cur.label, posts: cur.posts })}{cur.source === "ai" ? tl("content.common.ii") : tl("content.knowledgeView.bezIiTolkoCveta")}</span> : <span className="text-muted">{tl("content.knowledgeView.escheNetZapustitsyaSamo")}</span>}
                      <button type="button" className="font-bold text-primary" disabled={busy || L?.status === "running"} data-testid="learn-style"
                        onClick={() => run(() => api(`/api/content/brand/style${q}`, { method: "POST", body: { action: "learn" } }), tl("content.knowledgeView.izuchenieStilyaPostavlenoV"))}>{tl("content.knowledgeView.obnovit")}</button>
                    </div>
                    {L?.status === "failed" && L.error && <p className="text-bad-text">{L.error}</p>}
                    {cur && <p>{cur.summary}</p>}
                    {cur?.bestCommon && <p><b>{tl("content.knowledgeView.luchshiePosty")}</b> {cur.bestCommon}</p>}
                    {cur && cur.best.length > 0 && <p className="flex flex-wrap gap-2">{cur.best.map((b, i) => b.permalink ? <a key={i} href={b.permalink} target="_blank" rel="noreferrer" className="text-primary underline">{b.type} ♥{b.likes} 💬{b.comments}</a> : null)}</p>}
                    {L && L.versions.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5"><span className="text-muted">{tl("content.knowledgeView.versii")}</span>
                        {L.versions.map((v) => <button key={v.v} type="button" disabled={busy} className={clsx("chip border px-2 py-0.5", (L.applied ?? L.versions[0]?.v) === v.v && L.applied !== null ? "border-primary bg-primary/10" : "border-line bg-white")} title={v.label}
                          onClick={() => run(async () => { const r = await api<{ kit: { palette: string[] } }>(`/api/content/brand/style${q}`, { method: "POST", body: { action: "apply", learned: v.v } }); setKit((k) => ({ ...k, paletteText: r.kit.palette.join(", ") })); }, tl("content.knowledgeView.vSileIzuchennyyStil", { v: v.v }))}>v{v.v} {v.at.slice(0, 10)}</button>)}
                        <button type="button" disabled={busy} className={clsx("chip border px-2 py-0.5", L.applied === null ? "border-primary bg-primary/10" : "border-line bg-white")}
                          onClick={() => run(async () => { const r = await api<{ kit: { palette: string[] } }>(`/api/content/brand/style${q}`, { method: "POST", body: { action: "apply", learned: null } }); setKit((k) => ({ ...k, paletteText: r.kit.palette.join(", ") })); }, tl("content.knowledgeView.vSileStilPo"))}>{tl("content.knowledgeView.poUmolchaniyu")}</button>
                      </div>
                    )}
                    {p.kit.styleOwnerSections && p.kit.styleOwnerSections.length > 0 && <p className="text-muted">{tl("content.knowledgeView.vashiPravkiIzuchenieIh", { styleOwnerSections: p.kit.styleOwnerSections.join(", ") })}</p>}
                  </div>
                );
              })()}
              <button type="button" className="btn-ghost mt-2" disabled={busy} data-testid="apply-brand-style"
                onClick={() => run(async () => { const r = await api<{ kit: { palette: string[] } }>(`/api/content/brand/style${q}`, { method: "POST", body: { action: "apply" } }); setKit((k) => ({ ...k, paletteText: r.kit.palette.join(", ") })); }, tl("content.knowledgeView.stilBrendaPrimenenVashi"))}>{tl("content.knowledgeView.sbrositMoiPravkiStilya")}</button>
                </div>
              </div>
            ) : (
              <div className="mt-2 space-y-2 text-sm" data-testid="brand-style-none">
                <p>{tl("content.brandCard.noStyle")}</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn-primary min-h-[44px]" disabled={busy || !p.canWrite} data-testid="learn-style" onClick={() => run(() => api(`/api/content/brand/style${q}`, { method: "POST", body: { action: "learn" } }), tl("content.knowledgeView.izuchenieStilyaPostavlenoV"))}>{tl("content.brandCard.learn.go")}</button>
                  <button type="button" className="btn-ghost min-h-[44px]" disabled={busy || !p.canWrite} onClick={() => run(() => api(`/api/content/brand/style${q}`, { method: "POST", body: { action: "apply" } }), tl("content.knowledgeView.stilBrendaPrimenenVashi"))}>{tl("content.brandCard.noStyleDefault")}</button>
                </div>
              </div>
            )}
          </div>
          <div className="md:col-span-2"><label className="label" htmlFor="k-ai">{tl("content.knowledgeView.pravkiDlyaIi")}</label>
            <textarea id="k-ai" className="input resize-y" rows={3} maxLength={2000} value={kit.aiNotes} onChange={(e) => setKit({ ...kit, aiNotes: e.target.value })} data-testid="ai-notes"
              placeholder={tl("content.knowledgeView.naprimerMensheTekstaNa")} />
            <p className="mt-1 text-xs text-muted">{tl("content.knowledgeView.uchityvayutsyaVKaruselyahPodpisyah")}</p>
            <p className="mt-1 text-xs text-muted">{tl("content.knowledgeView.novoeIzuchenieStilyaIh")}</p></div>
          <div className="md:col-span-2 flex flex-wrap items-center gap-3"><button className="btn-primary" disabled={busy} onClick={saveKit}>{tl("content.knowledgeView.sohranitBrendKit")}</button>{dirty && <span className="text-xs font-semibold text-warn-text" data-testid="kit-dirty">{tl("content.wp3.kitUnsaved")}</span>}</div>
        </div>
      )}

      {(tab === "document" || tab === "rule" || tab === "lesson" || tab === "design") && <EntriesPanel business={p.business} canWrite={p.canWrite} tab={tab} />}

      {(tab === "fonts" || tab === "photos") && p.editor && <BrandAssetsPanel kind={tab} business={p.business} owner={Boolean(p.owner)} />}
      {tab === "catalog" && (
        <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="card space-y-2 p-4">
              <div className="h2">{tl("content.knowledgeView.istochniki")}</div>
              <ul className="space-y-1 text-xs">{p.sources.map((s) => <li key={s.id} className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate">{s.url ?? s.title}</span><span className="text-muted">{SRC_STATUS[s.status] ?? s.status} · {s.itemCount}</span>{s.kind === "site" && <button className="font-bold text-primary" disabled={busy} onClick={() => run(() => api(`/api/content/catalog${q}`, { method: "POST", body: { action: "crawl", sourceId: s.id } }), tl("content.knowledgeView.obhodPostavlenVOchered"))}>{tl("content.knowledgeView.oboyti")}</button>}</li>)}{p.sources.some((s) => s.error) && <li className="text-bad-text">{p.sources.find((s) => s.error)?.error}</li>}</ul>
              <input className="input" placeholder={tl("content.knowledgeView.httpsMagazinLv")} value={site} onChange={(e) => setSite(e.target.value)} aria-label={tl("content.knowledgeView.adresSaytaDlyaKataloga")} />
              <button className="btn-ghost w-full" disabled={busy || !site.trim()} onClick={() => run(async () => { await api(`/api/content/catalog${q}`, { method: "POST", body: { action: "add_site", url: site } }); setSite(""); }, tl("content.knowledgeView.saytDobavlenObhodIdet"))}>{tl("content.knowledgeView.dobavitSaytIOboyti")}</button>
            </div>
            <div className="card space-y-2 p-4">
              <div className="h2">{tl("content.knowledgeView.praysListTekstom")}</div>
              <textarea className="input resize-y" rows={4} placeholder={tl("content.knowledgeView.svechaAromatnayaPledLnyanoy")} value={doc} onChange={(e) => setDoc(e.target.value)} aria-label={tl("content.knowledgeView.tekstPraysLista")} />
              <button className="btn-ghost w-full" disabled={busy || doc.trim().length < 3} onClick={() => run(async () => { await api(`/api/content/catalog${q}`, { method: "POST", body: { action: "import", text: doc } }); setDoc(""); }, tl("content.knowledgeView.poziciiDobavlenyKandidatami"))}>{tl("content.knowledgeView.zagruzit")}</button>
            </div>
            <div className="card space-y-2 p-4">
              <div className="h2">{tl("content.knowledgeView.dobavitPoziciyu")}</div>
              <input className="input" placeholder={tl("content.knowledgeView.nazvanie")} value={manual.title} onChange={(e) => setManual({ ...manual, title: e.target.value })} aria-label={tl("content.knowledgeView.nazvaniePozicii")} />
              <input className="input" placeholder={tl("content.knowledgeView.cenaNaprimer")} value={manual.price} onChange={(e) => setManual({ ...manual, price: e.target.value })} aria-label={tl("content.knowledgeView.cenaPozicii")} />
              <button className="btn-ghost w-full" disabled={busy || !manual.title.trim()} onClick={() => run(async () => { await api(`/api/content/catalog${q}`, { method: "POST", body: { action: "add_item", ...manual, price: manual.price || null } }); setManual({ title: "", price: "" }); }, tl("content.knowledgeView.poziciyaDobavlena"))}>{tl("content.common.dobavit")}</button>
            </div>
          </div>
          <div className="card p-4">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              {(["candidate", "active", "hidden", "all"] as const).map((f) => <button key={f} onClick={() => setFilter(f)} className={clsx("chip border px-2.5 py-1 text-xs", filter === f ? "border-primary bg-primary text-white" : "border-line bg-white")}>{f === "all" ? tl("content.knowledgeView.vse") : STATUS[f]}{f !== "all" ? ` · ${p.counts[f]}` : ""}</button>)}
              <span className="ml-auto flex gap-2">
                <button className="btn-ghost px-3 py-1 text-xs" disabled={busy || !sel.length} onClick={() => run(async () => { await api(`/api/content/catalog${q}`, { method: "POST", body: { action: "bulk", ids: sel, patch: { status: "active" } } }); setSel([]); }, tl("content.knowledgeView.podtverzhdenoEtiPoziciiVidit"))}>{tl("content.knowledgeView.podtverdit", { length: sel.length })}</button>
                <button className="btn-ghost px-3 py-1 text-xs" disabled={busy || !sel.length} onClick={() => run(async () => { await api(`/api/content/catalog${q}`, { method: "POST", body: { action: "bulk", ids: sel, patch: { status: "hidden" } } }); setSel([]); }, tl("content.knowledgeView.skryto"))}>{tl("content.knowledgeView.skryt2")}</button>
              </span>
            </div>
            <p className="mb-1 text-xs text-muted">{tl("content.knowledgeView.karuselIspolzuetTolkoPodtverzhdennye")}</p>
            <p className="mb-2 text-xs text-muted">{tl("content.knowledgeView.skidkaPopadetVSlayd")}</p>
            <ul className="divide-y divide-line text-sm" data-testid="catalog-items">
              {items.length === 0 && <li className="py-3 text-muted">{tl("content.knowledgeView.zdesPokaNichegoNet")}</li>}
              {items.map((i) => <li key={i.id} className="flex items-center gap-2 py-1.5"><input type="checkbox" checked={sel.includes(i.id)} onChange={() => toggle(i.id)} aria-label={tl("content.knowledgeView.vybrat", { title: i.title })} /><span className="min-w-0 flex-1 truncate">{i.title}</span><span className="text-xs text-muted">{i.priceCents != null ? `${(i.priceCents / 100).toFixed(2)} €` : tl("content.knowledgeView.bezCeny")}</span><span className="chip border border-line px-1.5 text-micro">{STATUS[i.status] ?? i.status}</span></li>)}
            </ul>
          </div>
        </div>
      )}
      <Dialog open={leave !== null} onClose={() => setLeave(null)} size="sm" title={tl("content.wp3.leaveTitle")} description={tl("content.wp3.leaveText")}
        footer={<>
          <button type="button" className="btn-quiet min-h-[44px]" disabled={busy} onClick={() => setLeave(null)}>{tl("content.wp3.leaveStay")}</button>
          <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => leave && go(leave)}>{tl("content.wp3.leaveDrop")}</button>
          <button type="button" className="btn-primary min-h-[44px]" disabled={busy} onClick={async () => {
            const href = leave; if (!href) return;
            setBusy(true); setErr(null);
            try { await putKit(); go(href); } catch (e) { setErr(errorMessage(e)); setLeave(null); setBusy(false); }
          }}>{tl("content.wp3.leaveSave")}</button>
        </>} />
    </div>
  );
}
