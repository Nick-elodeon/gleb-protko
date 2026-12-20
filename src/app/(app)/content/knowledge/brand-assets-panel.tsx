"use client";
/** «Шрифты» and «Фото» of the brand (package C, rows 27–29). */
import { useCallback, useEffect, useState } from "react";
import clsx from "clsx";
import { api, errorMessage } from "@/lib/api-client";
import { useConfirm } from "@/components/ui/confirm";
import { t } from "@/i18n";

type Font = { id: string; family: string; weight: number; italic: boolean; alias: string; scripts?: string[]; missing?: string[]; fileName?: string };
type Photo = { id: string; title: string; hasPeople: boolean; aiAllowed: boolean; url: string };
const btn = "inline-flex min-h-[44px] items-center justify-center rounded-lg border border-line bg-white px-3 text-sm font-semibold hover:bg-bg disabled:opacity-40";

export function BrandAssetsPanel({ kind, business, owner }: { kind: "fonts" | "photos"; business: "polar" | "homestory"; owner: boolean }) {
  const [fonts, setFonts] = useState<{ bundled: { family: string }[]; brand: Font[] } | null>(null);
  const [photos, setPhotos] = useState<Photo[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [license, setLicense] = useState(false);
  const [people, setPeople] = useState(false);
  const { ask, dialog } = useConfirm();

  const load = useCallback(async () => {
    try {
      if (kind === "fonts") setFonts(await api(`/api/content/editor/fonts?business=${business}`));
      else setPhotos((await api<{ photos: Photo[] }>(`/api/content/editor/photos?business=${business}`)).photos);
    } catch (e) { setErr(errorMessage(e)); }
  }, [kind, business]);
  useEffect(() => { setErr(null); setMsg(null); load(); }, [load]);

  async function send(url: string, files: FileList | null, extra: Record<string, string>) {
    if (!files?.length) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const fd = new FormData(); fd.append("business", business); Object.entries(extra).forEach(([k, v]) => fd.append(k, v)); Array.from(files).forEach((f) => fd.append("file", f));
      const res = await fetch(url, { method: "POST", body: fd });
      const j = await res.json().catch(() => ({}));
      if (j.errors?.length) setErr(j.errors.map((x: { name: string; error: string }) => `${x.name}: ${x.error}`).join(" "));
      else if (!res.ok) throw new Error(j.error ?? "Не удалось загрузить");
      if (res.ok) setMsg(kind === "fonts" ? ((j.warnings as string[] | undefined)?.join(" ") || "Шрифт добавлен.") : "Фото добавлено.");
      await load();
    } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  }
  async function call(m: "PATCH" | "DELETE", url: string, body?: unknown, ok?: string) {
    setBusy(true); setErr(null); setMsg(null);
    try { await api(url, { method: m, ...(body ? { body } : {}) }); if (ok) setMsg(ok); await load(); } catch (e) { setErr(errorMessage(e)); }
    setBusy(false);
  }
  async function toggleAi(p: Photo) {
    if (p.aiAllowed) return call("PATCH", "/api/content/editor/photos", { action: "ai", id: p.id, business, allowed: false }, "ИИ больше не видит это фото.");
    if (!(await ask({ title: t("common.confirm.photoAi.title"), text: t("common.confirm.photoAi.text"), ok: t("common.confirm.photoAi.ok"), no: t("common.confirm.photoAi.no") }))) return;
    if (p.hasPeople && !(await ask({ title: t("common.confirm.people.title"), text: t("common.confirm.people.text"), ok: t("common.confirm.people.ok"), no: t("common.confirm.people.no") }))) return;
    return call("PATCH", "/api/content/editor/photos", { action: "ai", id: p.id, business, allowed: true, confirm: true, ...(p.hasPeople ? { peopleConsent: true } : {}) }, "Фото доступно ИИ.");
  }

  return (
    <div className="space-y-4">
      {dialog}
      {err && <p role="alert" className="rounded-lg border border-bad/30 bg-bad/5 px-3 py-2 text-sm">{err}</p>}
      {msg && <p role="status" className="rounded-lg border border-ok/30 bg-ok/5 px-3 py-2 text-sm">{msg}</p>}
      {kind === "fonts" && (
        <>
          <div className="card space-y-2 p-4">
            <h2 className="font-bold">Свой шрифт</h2>
            <p className="text-sm text-muted">TTF, OTF или WOFF до 5 МБ, не больше 12 на бренд. Шрифт должен содержать кириллицу и латышские буквы (ā č ē ģ ī ķ ļ ņ š ū ž), иначе мы предупредим. WOFF2 и вариативные шрифты пока не поддерживаются.</p>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={license} onChange={(e) => setLicense(e.target.checked)} />У меня есть право использовать этот шрифт в публикациях бренда</label>
            <label className={clsx(btn, "cursor-pointer", !license && "pointer-events-none opacity-40")}>Выбрать файл шрифта<input type="file" hidden accept=".ttf,.otf,.woff" disabled={!license || busy} onChange={(e) => { send("/api/content/editor/fonts", e.target.files, { license: "1" }); e.target.value = ""; }} /></label>
          </div>
          <div className="card space-y-2 p-4">
            <h2 className="font-bold">Шрифты бренда</h2>
            {fonts?.brand.length ? <ul className="space-y-2">{fonts.brand.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-2 text-sm">
                <span><b>{f.family}</b> · {f.weight >= 600 ? "жирный" : "обычный"}{f.italic ? " курсив" : ""}</span>
                <button className={btn} disabled={busy} onClick={async () => (await ask({ title: t("common.confirm.fontDel.title"), text: t("common.confirm.fontDel.text"), ok: t("common.confirm.fontDel.ok"), no: t("common.confirm.fontDel.no"), danger: true })) && call("DELETE", `/api/content/editor/fonts?business=${business}&id=${f.id}`, undefined, "Шрифт удалён.")}>Удалить</button>
              </li>))}</ul> : <p className="text-sm text-muted">Своих шрифтов пока нет.</p>}
            <h3 className="pt-2 text-sm font-bold">Бесплатные шрифты (уже подключены)</h3>
            <p className="text-sm text-muted">{fonts?.bundled.map((f) => f.family).join(", ") ?? "…"}. Все поддерживают кириллицу и латышский.</p>
          </div>
        </>
      )}
      {kind === "photos" && (
        <>
          <div className="card space-y-2 p-4">
            <h2 className="font-bold">Свои фото</h2>
            <p className="text-sm text-muted">JPEG, PNG, WebP или HEIC до 15 МБ. Место съёмки и данные камеры удаляются. По умолчанию ИИ эти фото не видит.</p>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={people} onChange={(e) => setPeople(e.target.checked)} />На этих фото есть люди</label>
            <label className={clsx(btn, "cursor-pointer")}>Загрузить фото<input type="file" hidden multiple accept="image/jpeg,image/png,image/webp,image/heic,image/heif" disabled={busy} onChange={(e) => { send("/api/content/editor/photos", e.target.files, people ? { people: "1" } : {}); e.target.value = ""; }} /></label>
          </div>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {photos?.map((p) => (
              <li key={p.id} className="card space-y-2 p-2">
                <img src={p.url} alt={p.title} className="aspect-square w-full rounded-lg object-cover" />
                <div className="truncate text-sm font-semibold">{p.title}</div>
                <label className="flex items-center gap-2 text-xs"><input type="checkbox" className="h-5 w-5" checked={p.hasPeople} disabled={busy} onChange={(e) => call("PATCH", "/api/content/editor/photos", { action: "people", id: p.id, business, hasPeople: e.target.checked })} />Люди на фото</label>
                {owner ? <label className="flex items-center gap-2 text-xs font-semibold"><input type="checkbox" className="h-5 w-5" checked={p.aiAllowed} disabled={busy} onChange={() => toggleAi(p)} />Можно показывать ИИ</label>
                  : <p className="text-xs text-muted">{p.aiAllowed ? "ИИ разрешён владельцем" : "ИИ не видит это фото"}</p>}
                <button className={clsx(btn, "w-full text-xs")} disabled={busy} onClick={async () => (await ask({ title: t("common.confirm.photoDel.title"), ok: t("common.confirm.photoDel.ok"), no: t("common.confirm.photoDel.no"), danger: true })) && call("DELETE", `/api/content/editor/photos?business=${business}&id=${p.id}`, undefined, "Фото удалено.")}>Удалить</button>
              </li>))}
            {photos && !photos.length && <li className="col-span-full text-sm text-muted">Фото пока нет.</li>}
          </ul>
        </>
      )}
    </div>
  );
}
