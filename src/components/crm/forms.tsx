"use client";
import { MicButton, insertAt } from "@/components/ui/mic-button";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { useToast } from "@/components/ui/toast";
import { api as request, errorMessage, ApiError } from "@/lib/api-client";
import { useSubmit, useClientKey } from "./use-submit";
import { t as tl } from "@/i18n";

/** Kept for existing callers (orders, campaigns): `api(url, method, body)` -> JSON, throws Error with a readable Russian text. */
export async function api(url: string, method: string, body?: unknown) {
  return (await request<Record<string, unknown>>(url, { method, body })) ?? {};
}

type Dup = { id: string; name: string; phone: string | null; email: string | null };

export const SOURCES = (): [string, string][] => [
  ["phone", tl("clients.common.zvonok")], ["whatsapp", "WhatsApp"], ["instagram", "Instagram"], ["telegram", "Telegram"], ["email", tl("clients.common.pochta")], ["web", tl("clients.common.sayt")], ["sms", "SMS"],
];

/** Warns «такой клиент уже есть» while a phone / email is typed. */
export function useDuplicateCheck(phone: string, email: string, ig = "", excludeId?: string) {
  const [dups, setDups] = useState<Dup[]>([]);
  useEffect(() => {
    const p = phone.replace(/\D/g, "").length >= 8 ? phone : "", e = /\S+@\S+\.\S+/.test(email) ? email : "";
    if (!p && !e && !ig) { setDups([]); return; }
    const t = setTimeout(async () => {
      try {
        const r = await request<{ duplicates: Dup[] }>(`/api/contacts?${new URLSearchParams({ ...(p ? { phone: p } : {}), ...(e ? { email: e } : {}), ...(ig ? { ig } : {}) })}`);
        setDups(r.duplicates.filter((d) => d.id !== excludeId));
      } catch { setDups([]); }
    }, 350);
    return () => clearTimeout(t);
  }, [phone, email, ig, excludeId]);
  return dups;
}

export function DuplicateWarning({ dups, confirmed, onConfirm }: { dups: Dup[]; confirmed?: boolean; onConfirm?: (v: boolean) => void }) {
  if (!dups.length) return null;
  return (
    <div role="alert" className="rounded-lg border border-warn/30 bg-warn/10 px-3 py-2.5 text-sm">
      <div className="font-semibold text-warn-text">{tl("clients.forms.pohozhiyKlientUzheEst")}</div>
      <ul className="mt-1 space-y-0.5">
        {dups.map((d) => (
          <li key={d.id}><Link href={`/crm/contacts/${d.id}`} className="font-medium text-primary hover:underline">{d.name || tl("clients.common.bezImeni")}</Link>{d.phone && <span className="num text-muted">, {d.phone}</span>}{d.email && <span className="text-muted">, {d.email}</span>}</li>
        ))}
      </ul>
      {onConfirm && (
        <label className="mt-2 flex items-center gap-2 text-small"><input type="checkbox" className="h-4 w-4 accent-[rgb(var(--accent))]" checked={!!confirmed} onChange={(e) => onConfirm(e.target.checked)} />{tl("clients.forms.etoDrugoyChelovekSozdat")}</label>
      )}
    </div>
  );
}

export function NewContactForm({ defaultBiz }: { defaultBiz: "polar" | "homestory" | null }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const key = useClientKey();
  const [f, setF] = useState({ business: defaultBiz ?? "", name: "", phone: "", email: "", igUsername: "", language: "lv", source: "phone" });
  const [err, setErr] = useState<string | null>(null);
  const [allow, setAllow] = useState(false);
  const dups = useDuplicateCheck(f.phone, f.email, f.igUsername.replace(/^@/, ""));
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const blocked = dups.length > 0 && !allow;
  return (
    <form className="card mb-6 grid gap-3 p-4 md:grid-cols-6" onSubmit={(e) => {
      e.preventDefault(); setErr(null);
      if (blocked) { setErr(tl("clients.common.takoyKlientUzheEst")); return; }
      void run(async () => {
        try {
          const r = await request<{ contact: { id: string } }>("/api/contacts", { method: "POST", body: { ...f, allowDuplicate: allow, clientKey: key.get() } });
          key.renew(); toast.ok(tl("clients.forms.klientSozdan")); router.push(`/crm/contacts/${r.contact.id}`);
        } catch (x) { setErr(errorMessage(x)); }
      });
    }}>
      <div className="flex items-center justify-between md:col-span-6"><h2 className="h2">{tl("clients.common.novyyKontakt")}</h2><Link href="/crm/contacts" className="btn-quiet" aria-label={tl("clients.forms.zakrytFormu")}><Icon name="x" className="h-4 w-4" /></Link></div>
      <label className="md:col-span-2"><span className="label">{tl("common.more.biznes")}</span>
        <select required className="input" value={f.business} onChange={set("business")}><option value="" disabled>{tl("clients.forms.vyberite")}</option><option value="polar">Polar</option><option value="homestory">HomeStory</option></select></label>
      <label className="md:col-span-2"><span className="label">{tl("common.common.imya")}</span><input required maxLength={120} autoComplete="off" className="input" value={f.name} onChange={set("name")} /></label>
      <label className="md:col-span-2"><span className="label">{tl("common.common.telefon")}</span><input className="input" maxLength={30} inputMode="tel" autoComplete="off" placeholder="+371 2000 0000" value={f.phone} onChange={set("phone")} /></label>
      <label className="md:col-span-2"><span className="label">{tl("common.common.pochta")}</span><input type="email" maxLength={120} className="input" value={f.email} onChange={set("email")} /></label>
      <label className="md:col-span-2"><span className="label">Instagram</span><input className="input" maxLength={60} placeholder="@" value={f.igUsername} onChange={set("igUsername")} /></label>
      <label className="md:col-span-1"><span className="label">{tl("clients.common.yazyk")}</span><select className="input" value={f.language} onChange={set("language")}><option value="lv">LV</option><option value="ru">RU</option><option value="en">EN</option></select></label>
      <label className="md:col-span-1"><span className="label">{tl("clients.forms.otkuda")}</span><select className="input" value={f.source} onChange={set("source")}>{SOURCES().map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
      <div className="md:col-span-6"><DuplicateWarning dups={dups} confirmed={allow} onConfirm={setAllow} /></div>
      <div className="md:col-span-6"><button disabled={busy || blocked} className="btn-primary w-full md:w-auto">{busy ? tl("common.common.sozdayu") : tl("clients.forms.sozdatKontakt")}</button></div>
      {err && <p role="alert" className="text-sm text-bad-text md:col-span-6">{err}</p>}
    </form>
  );
}

type Biz = "polar" | "homestory";
export function ContactEditor({ id, note, tags, consent, fields }: {
  id: string; note: string; tags: string[]; consent: Record<string, string>;
  fields: { name: string; phone: string; email: string; igUsername: string; address: string; language: string; businesses: Biz[] };
}) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [d, setD] = useState(fields);
  const [n, setN] = useState(note);
  const [t, setT] = useState(tags.join(", "));
  const [c, setC] = useState({ whatsapp: !!consent.whatsapp, email: !!consent.email, sms: !!consent.sms, telegram: !!consent.telegram });
  const [err, setErr] = useState<string | null>(null);
  const [allow, setAllow] = useState(false);
  const dups = useDuplicateCheck(d.phone !== fields.phone ? d.phone : "", d.email !== fields.email ? d.email : "", "", id);
  const dirty = n !== note || t !== tags.join(", ") || Object.entries(c).some(([k, v]) => v !== !!consent[k]) || JSON.stringify(d) !== JSON.stringify(fields);
  const setF = (k: keyof typeof d) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setD({ ...d, [k]: e.target.value });
  const toggleBiz = (b: Biz) => setD({ ...d, businesses: d.businesses.includes(b) ? d.businesses.filter((x) => x !== b) : [...d.businesses, b] });
  const save = () => run(async () => {
    setErr(null);
    try {
      await request(`/api/contacts/${id}`, { method: "PATCH", body: {
        name: d.name, phone: d.phone || null, email: d.email || null, igUsername: d.igUsername || null, address: d.address || null, language: d.language,
        ...(d.businesses.length ? { businesses: d.businesses } : {}), note: n, tags: t.split(",").map((x) => x.trim()).filter(Boolean), consent: c, allowDuplicate: allow,
      } });
      toast.ok(tl("common.common.sohraneno")); setAllow(false); router.refresh();
    } catch (e) { setErr(errorMessage(e)); if (e instanceof ApiError && e.kind === "conflict") setAllow(false); }
  });
  return (
    <div className="space-y-4">
      <div className="grid gap-3">
        <label><span className="label">{tl("common.common.imya")}</span><input className="input" maxLength={120} value={d.name} onChange={setF("name")} /></label>
        <label><span className="label">{tl("common.common.telefon")}</span><input className="input" inputMode="tel" maxLength={30} value={d.phone} onChange={setF("phone")} placeholder="+371…" /></label>
        <label><span className="label">{tl("common.common.pochta")}</span><input className="input" type="email" maxLength={120} value={d.email} onChange={setF("email")} /></label>
        <div className="grid grid-cols-2 gap-3">
          <label><span className="label">Instagram</span><input className="input" maxLength={60} value={d.igUsername} onChange={setF("igUsername")} placeholder="@" /></label>
          <label><span className="label">{tl("clients.common.yazyk")}</span><select className="input" value={d.language} onChange={setF("language")}><option value="lv">LV</option><option value="ru">RU</option><option value="en">EN</option></select></label>
        </div>
        <label><span className="label">{tl("common.common.adres")}</span><input className="input" maxLength={300} value={d.address} onChange={setF("address")} /></label>
        <fieldset><legend className="label">{tl("clients.forms.biznesKlienta")}</legend>
          <div className="flex gap-2">{(["polar", "homestory"] as const).map((b) => (
            <label key={b} className={clsx("chip cursor-pointer border py-1", d.businesses.includes(b) ? "border-primary/30 bg-primary/10 text-primary" : "border-line bg-white text-muted")}>
              <input type="checkbox" className="sr-only" checked={d.businesses.includes(b)} onChange={() => toggleBiz(b)} />{b === "polar" ? "Polar" : "HomeStory"}
            </label>))}</div>
        </fieldset>
      </div>
      <DuplicateWarning dups={dups} confirmed={allow} onConfirm={setAllow} />
      <label className="block"><span className="label">{tl("common.common.zametka")}</span><textarea rows={4} maxLength={4000} className="input" value={n} onChange={(e) => setN(e.target.value)} placeholder={tl("clients.forms.chtoVazhnoPomnitO")} /></label>
      <MicButton business={d.businesses[0]} onText={(said) => setN((v) => insertAt(v, said, v.length, v.length).value.slice(0, 4000))} />
      <label className="block"><span className="label">{tl("clients.forms.tegiCherezZapyatuyu")}</span><input className="input" value={t} onChange={(e) => setT(e.target.value)} placeholder={tl("clients.forms.vipDizayner")} /></label>
      <fieldset>
        <legend className="label">{tl("clients.forms.soglasieNaRassylki")}</legend>
        <div className="flex flex-wrap gap-2">
          {(["whatsapp", "email", "sms", "telegram"] as const).map((k) => (
            <label key={k} className={clsx("chip cursor-pointer border py-1", c[k] ? "border-ok/30 bg-ok/10 text-ok-text" : "border-line bg-white text-muted")}>
              <input type="checkbox" className="sr-only" checked={c[k]} onChange={(e) => setC({ ...c, [k]: e.target.checked })} />
              {c[k] && <Icon name="check" className="h-3 w-3" />}{k === "whatsapp" ? "WhatsApp" : k === "email" ? tl("common.common.pochta") : k === "sms" ? "SMS" : "Telegram"}
            </label>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-muted">{tl("clients.forms.otmechayteTolkoPriYavnom")}</p>
      </fieldset>
      <button disabled={!dirty || busy || (dups.length > 0 && !allow)} className="btn-primary w-full sm:w-auto" onClick={save}>{busy ? tl("common.common.sohranyayu") : tl("common.common.sohranit")}</button>
      {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
    </div>
  );
}

export function TaskCheck({ id, done, title, sub, overdue }: { id: string; done: boolean; title: string; sub?: string; overdue?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [d, setD] = useState(done);
  return (
    <label className="flex min-h-[48px] cursor-pointer items-start gap-3 px-4 py-3 hover:bg-stone/60">
      <input type="checkbox" checked={d} className="mt-0.5 h-5 w-5 accent-[rgb(var(--accent))]" onChange={async (e) => {
        const v = e.target.checked;
        setD(v);
        try { await request(`/api/tasks/${id}`, { method: "PATCH", body: { done: v } }); router.refresh(); }
        catch (x) { setD(!v); toast.error(x, tl("clients.forms.neUdalosOtmetitZadachu")); }
      }} />
      <span className="min-w-0 flex-1">
        <span className={clsx("block text-sm font-medium", d && "text-muted line-through")}>{title}</span>
        {sub && <span className={clsx("block text-xs", overdue && !d ? "font-semibold text-bad-text" : "text-muted")}>{sub}</span>}
      </span>
    </label>
  );
}
