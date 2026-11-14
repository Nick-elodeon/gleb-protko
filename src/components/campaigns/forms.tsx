"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api } from "@/components/crm/forms";
import { BizDot } from "@/components/ui";

type Seg = { inactiveDays?: number; minVisits?: number; tags?: string[]; hasOrderKind?: "cleaning" | "sewing"; language?: "lv" | "ru" | "en" };
const PRESETS: Record<string, { business: "polar" | "homestory"; name: string; seg: Seg; text: string }> = {
  winback: { business: "polar", name: "Возврат гостей", seg: { inactiveDays: 30, minVisits: 2 }, text: "{имя}, давно не виделись в Polar! На этой неделе есть свободные слоты в купели и сауне. Запись: https://prc.altegio.me/company/1359921/personal/select-services" },
  cleaning: { business: "homestory", name: "Сезонная химчистка", seg: { hasOrderKind: "cleaning" }, text: "{имя}, весна — лучшее время освежить шторы. Заберём, почистим и повесим обратно. Ответьте на это сообщение, и мы предложим дату." },
};

export function CampaignWizard({ scope, preset }: { scope: "all" | "polar" | "homestory"; preset?: string }) {
  const router = useRouter();
  const p = preset ? PRESETS[preset] : undefined;
  const [business, setBusiness] = useState<"polar" | "homestory" | "">(p?.business ?? (scope === "all" ? "" : scope));
  const [name, setName] = useState(p?.name ?? "");
  const [seg, setSeg] = useState<Seg>(p?.seg ?? {});
  const [channel, setChannel] = useState<"whatsapp" | "email" | "telegram">("whatsapp");
  const [text, setText] = useState(p?.text ?? "");
  const [count, setCount] = useState<{ n: number; sample: string[] } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!business) return;
    const t = setTimeout(async () => {
      try {
        const r = await api("/api/campaigns", "POST", { business, name: name || "черновик", channel, segment: seg, text: text || ".", preview: true }) as { recipients: number; sample: string[] };
        setCount({ n: r.recipients, sample: r.sample });
      } catch { setCount(null); }
    }, 250);
    return () => clearTimeout(t);
  }, [business, seg, channel, name, text]);
  const num = (v: string) => (v ? Number(v) : undefined);
  const create = async (sendNow: boolean) => {
    setErr(null);
    try {
      const r = await api("/api/campaigns", "POST", { business, name, channel, segment: seg, text }) as { campaign: { id: string } };
      if (sendNow) await api(`/api/campaigns/${r.campaign.id}`, "POST");
      router.push("/campaigns");
    } catch (e) { setErr((e as Error).message); setConfirm(false); }
  };
  const step = (n: number, title: string, children: React.ReactNode, disabled = false) => (
    <section className={clsx("card p-5", disabled && "pointer-events-none opacity-50")}>
      <h2 className="mb-4 flex items-center gap-2.5 font-semibold"><span className="num flex h-6 w-6 items-center justify-center rounded-full bg-ink text-xs text-white">{n}</span>{title}</h2>
      {children}
    </section>
  );
  return (
    <div className="space-y-4">
      {step(1, "Кому", (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2 flex gap-2">
            {(["polar", "homestory"] as const).map((b) => (
              <button key={b} type="button" onClick={() => setBusiness(b)} className={clsx("flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold", business === b ? "border-primary bg-primary/[0.06]" : "border-line hover:bg-stone")}>
                <BizDot biz={b} />{b === "polar" ? "Polar Recovery Club" : "HomeStory"}
              </button>
            ))}
          </div>
          {business === "polar" && <>
            <label><span className="label">Не были дольше, дней</span><input type="number" min={1} className="input num" value={seg.inactiveDays ?? ""} onChange={(e) => setSeg({ ...seg, inactiveDays: num(e.target.value) })} /></label>
            <label><span className="label">Визитов не меньше</span><input type="number" min={0} className="input num" value={seg.minVisits ?? ""} onChange={(e) => setSeg({ ...seg, minVisits: num(e.target.value) })} /></label>
          </>}
          {business === "homestory" && <label><span className="label">Были заказы</span>
            <select className="input" value={seg.hasOrderKind ?? ""} onChange={(e) => setSeg({ ...seg, hasOrderKind: (e.target.value || undefined) as Seg["hasOrderKind"] })}>
              <option value="">Любые клиенты</option><option value="cleaning">Химчистка</option><option value="sewing">Пошив</option></select></label>}
          <label><span className="label">Язык</span><select className="input" value={seg.language ?? ""} onChange={(e) => setSeg({ ...seg, language: (e.target.value || undefined) as Seg["language"] })}>
            <option value="">Любой</option><option value="lv">Латышский</option><option value="ru">Русский</option><option value="en">Английский</option></select></label>
          <label><span className="label">Теги через запятую</span><input className="input" value={seg.tags?.join(", ") ?? ""} onChange={(e) => setSeg({ ...seg, tags: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} placeholder="vip" /></label>
          <div className="sm:col-span-2 rounded-lg bg-stone px-3 py-2.5 text-sm">
            {count ? <><span className="num font-semibold">{count.n}</span> получателей с согласием на этот канал{count.sample.length > 0 && <span className="text-muted">: {count.sample.join(", ")}{count.n > count.sample.length ? "…" : ""}</span>}</> : "Выберите направление, чтобы посчитать аудиторию"}
          </div>
        </div>
      ))}
      {step(2, "Что отправить", (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <label><span className="label">Название (для вас)</span><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Например, возврат гостей ноябрь" /></label>
            <label><span className="label">Канал</span><select className="input" value={channel} onChange={(e) => setChannel(e.target.value as typeof channel)}><option value="whatsapp">WhatsApp</option><option value="email">Почта</option><option value="telegram">Telegram</option></select></label>
          </div>
          <label className="block"><span className="label">Текст. {"{имя}"} подставится само</span><textarea rows={5} className="input" value={text} onChange={(e) => setText(e.target.value)} /></label>
          {channel === "whatsapp" && <p className="text-xs text-muted">Рекламные сообщения в WhatsApp вне 24-часового окна уходят только как утверждённые Meta шаблоны категории «Маркетинг» и оплачиваются за каждое сообщение.</p>}
          <div className="rounded-xl bg-[#E7F3EC] p-3"><div className="ml-auto max-w-[80%] whitespace-pre-wrap rounded-xl rounded-br-sm bg-white px-3 py-2 text-sm shadow-sm">{text.replace(/\{имя\}/g, count?.sample[0]?.split(" ")[0] ?? "Анна") || "Предпросмотр сообщения"}</div></div>
        </div>
      ), !business)}
      {err && <p className="text-sm text-bad">{err}</p>}
      <div className="flex flex-wrap gap-2">
        <button disabled={!business || !name || !text} onClick={() => create(false)} className="btn-ghost">Сохранить черновик</button>
        <button disabled={!business || !name || !text || !count?.n} onClick={() => setConfirm(true)} className="btn-primary">Отправить сейчас</button>
      </div>
      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 p-4" onClick={() => setConfirm(false)}>
          <div role="dialog" className="w-full max-w-md rounded-2xl bg-white p-5 shadow-pop" onClick={(e) => e.stopPropagation()}>
            <h2 className="text-lg font-semibold">Отправить {count?.n} получателям?</h2>
            <p className="mt-1 text-sm text-muted">Рассылку нельзя отменить после отправки. Сообщения уйдут с 09:00 до 20:00 по Риге.</p>
            <div className="mt-5 flex justify-end gap-2"><button className="btn-quiet" onClick={() => setConfirm(false)}>Отмена</button><button className="btn-primary" onClick={() => create(true)}>Отправить</button></div>
          </div>
        </div>
      )}
    </div>
  );
}

export function AutomationRow({ a }: { a: { id: string; name: string; text: string; enabled: boolean; trigger: string; param: string; sent30d: number; business: "polar" | "homestory" } }) {
  const router = useRouter();
  const [on, setOn] = useState(a.enabled);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(a.text);
  const when: Record<string, string> = { booking_before: `за ${a.param} ч до визита`, visit_after: `через ${a.param} ч после визита`, inactive: `${a.param} дней без визита`, lead_new: "сразу после новой заявки", order_done_after: `через ${a.param} дней после химчистки` };
  return (
    <li className={clsx("px-4 py-3 rail", a.business === "polar" ? "rail-polar" : "rail-homestory")}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <button onClick={() => setOpen(!open)} className="text-left text-sm font-semibold hover:text-primary">{a.name}</button>
          <div className="text-xs text-muted">{when[a.trigger] ?? a.trigger}, отправлено за 30 дней: <span className="num">{a.sent30d}</span></div>
        </div>
        <label className="relative inline-flex cursor-pointer items-center" title={on ? "Включено" : "Выключено"}>
          <input type="checkbox" className="peer sr-only" checked={on} onChange={async (e) => { setOn(e.target.checked); await api(`/api/automations/${a.id}`, "PATCH", { enabled: e.target.checked }).catch(() => setOn(!e.target.checked)); router.refresh(); }} />
          <span className="h-6 w-10 rounded-full bg-stone-3 transition-colors peer-checked:bg-ok peer-focus-visible:ring-2 peer-focus-visible:ring-primary/40" />
          <span className="absolute left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform peer-checked:translate-x-4" />
          <span className="sr-only">{a.name}</span>
        </label>
      </div>
      {open && (
        <div className="mt-3 space-y-2">
          <textarea rows={3} className="input" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn-primary py-1.5 text-[13px]" disabled={text === a.text} onClick={async () => { await api(`/api/automations/${a.id}`, "PATCH", { text }); router.refresh(); }}>Сохранить текст</button>
        </div>
      )}
    </li>
  );
}

export function TemplateForm({ scope }: { scope: "all" | "polar" | "homestory" }) {
  const router = useRouter();
  const [f, setF] = useState({ business: scope === "all" ? "polar" : scope, title: "", text: "" });
  return (
    <form className="card grid gap-3 p-4 sm:grid-cols-[160px_1fr]" onSubmit={async (e) => { e.preventDefault(); await api("/api/templates", "POST", f); setF({ ...f, title: "", text: "" }); router.refresh(); }}>
      <select className="input" value={f.business} onChange={(e) => setF({ ...f, business: e.target.value as "polar" })}><option value="polar">Polar</option><option value="homestory">HomeStory</option></select>
      <input required className="input" placeholder="Название, например «Адрес и как добраться»" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      <textarea required rows={2} className="input sm:col-span-2" placeholder="Текст шаблона. {имя} подставится само" value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} />
      <div className="sm:col-span-2"><button className="btn-primary">Добавить шаблон</button></div>
    </form>
  );
}
