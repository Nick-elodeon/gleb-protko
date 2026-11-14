"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";

export async function api(url: string, method: string, body?: unknown) {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? "Не получилось");
  return j as Record<string, unknown>;
}

export function NewContactForm({ defaultBiz }: { defaultBiz: "polar" | "homestory" | null }) {
  const router = useRouter();
  const [f, setF] = useState({ business: defaultBiz ?? "", name: "", phone: "", email: "", igUsername: "", language: "lv" });
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <form className="card mb-6 grid gap-3 p-4 md:grid-cols-6" onSubmit={async (e) => {
      e.preventDefault(); setErr(null);
      try { const r = await api("/api/contacts", "POST", f) as { contact: { id: string } }; router.push(`/crm/contacts/${r.contact.id}`); }
      catch (x) { setErr((x as Error).message); }
    }}>
      <div className="md:col-span-6 flex items-center justify-between"><h2 className="h2">Новый контакт</h2><a href="/crm/contacts" className="btn-quiet" aria-label="Закрыть"><Icon name="x" className="h-4 w-4" /></a></div>
      <label className="md:col-span-2"><span className="label">Направление</span>
        <select required className="input" value={f.business} onChange={set("business")}><option value="" disabled>Выберите</option><option value="polar">Polar</option><option value="homestory">HomeStory</option></select></label>
      <label className="md:col-span-2"><span className="label">Имя</span><input required className="input" value={f.name} onChange={set("name")} /></label>
      <label className="md:col-span-2"><span className="label">Телефон</span><input className="input" inputMode="tel" placeholder="+371" value={f.phone} onChange={set("phone")} /></label>
      <label className="md:col-span-2"><span className="label">Почта</span><input type="email" className="input" value={f.email} onChange={set("email")} /></label>
      <label className="md:col-span-2"><span className="label">Instagram</span><input className="input" placeholder="@" value={f.igUsername} onChange={set("igUsername")} /></label>
      <label className="md:col-span-1"><span className="label">Язык</span><select className="input" value={f.language} onChange={set("language")}><option value="lv">LV</option><option value="ru">RU</option><option value="en">EN</option></select></label>
      <div className="flex items-end md:col-span-1"><button className="btn-primary w-full">Создать</button></div>
      {err && <p className="text-sm text-bad md:col-span-6">{err}</p>}
    </form>
  );
}

export function ContactEditor({ id, note, tags, consent }: { id: string; note: string; tags: string[]; consent: Record<string, string> }) {
  const router = useRouter();
  const [n, setN] = useState(note);
  const [t, setT] = useState(tags.join(", "));
  const [c, setC] = useState({ whatsapp: !!consent.whatsapp, email: !!consent.email, sms: !!consent.sms, telegram: !!consent.telegram });
  const [state, setState] = useState<"idle" | "saving" | "saved" | string>("idle");
  const dirty = n !== note || t !== tags.join(", ") || Object.entries(c).some(([k, v]) => v !== !!consent[k]);
  return (
    <div className="space-y-4">
      <label className="block"><span className="label">Заметка</span><textarea rows={4} className="input" value={n} onChange={(e) => setN(e.target.value)} placeholder="Что важно помнить о клиенте" /></label>
      <label className="block"><span className="label">Теги через запятую</span><input className="input" value={t} onChange={(e) => setT(e.target.value)} placeholder="vip, дизайнер" /></label>
      <fieldset>
        <legend className="label">Согласие на рассылки</legend>
        <div className="flex flex-wrap gap-2">
          {(["whatsapp", "email", "sms", "telegram"] as const).map((k) => (
            <label key={k} className={clsx("chip cursor-pointer border py-1", c[k] ? "border-ok/30 bg-ok/10 text-ok" : "border-line bg-white text-muted")}>
              <input type="checkbox" className="sr-only" checked={c[k]} onChange={(e) => setC({ ...c, [k]: e.target.checked })} />
              {c[k] && <Icon name="check" className="h-3 w-3" />}{k === "whatsapp" ? "WhatsApp" : k === "email" ? "Почта" : k === "sms" ? "SMS" : "Telegram"}
            </label>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-muted">Отмечайте только при явном согласии клиента. Дата фиксируется в истории.</p>
      </fieldset>
      <button disabled={!dirty || state === "saving"} className="btn-primary" onClick={async () => {
        setState("saving");
        try {
          await api(`/api/contacts/${id}`, "PATCH", { note: n, tags: t.split(",").map((x) => x.trim()).filter(Boolean), consent: c });
          setState("saved"); router.refresh();
        } catch (e) { setState((e as Error).message); }
      }}>{state === "saving" ? "Сохраняю…" : "Сохранить"}</button>
      {state === "saved" && <span className="ml-3 text-sm text-ok">Сохранено</span>}
      {state !== "idle" && state !== "saving" && state !== "saved" && <span className="ml-3 text-sm text-bad">{state}</span>}
    </div>
  );
}

export function TaskCheck({ id, done, title, sub, overdue }: { id: string; done: boolean; title: string; sub?: string; overdue?: boolean }) {
  const router = useRouter();
  const [d, setD] = useState(done);
  return (
    <label className="flex cursor-pointer items-start gap-3 px-4 py-3 hover:bg-stone/60">
      <input type="checkbox" checked={d} className="mt-0.5 h-4 w-4 accent-[rgb(var(--accent))]" onChange={async (e) => {
        setD(e.target.checked);
        try { await api(`/api/tasks/${id}`, "PATCH", { done: e.target.checked }); router.refresh(); } catch { setD(!e.target.checked); }
      }} />
      <span className="min-w-0 flex-1">
        <span className={clsx("block text-sm font-medium", d && "text-muted line-through")}>{title}</span>
        {sub && <span className={clsx("block text-xs", overdue && !d ? "font-semibold text-bad" : "text-muted")}>{sub}</span>}
      </span>
    </label>
  );
}
