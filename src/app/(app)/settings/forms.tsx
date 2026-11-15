"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useStepUp } from "@/components/security/step-up";

async function post(body: unknown) {
  const r = await fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, ...j } as { ok: boolean; error?: string; username?: string; stepUp?: boolean };
}

function Status({ s }: { s: { ok: boolean; text: string } | null }) {
  if (!s) return null;
  return <p role="status" className={`text-sm font-bold ${s.ok ? "text-ok" : "text-bad"}`}>{s.text}</p>;
}

type Slot = { weekday: number; time: string; format: "story" | "post" | "carousel" | "reel" };
type BrandData = {
  name: string; handle: string; bookingUrl: string; address: string; tone: string; forbiddenClaims: string;
  colors: { bg: string; ink: string; ice: string; accent: string; muted: string };
  ctas: { lv: string; ru: string; en: string }; hashtags: string[]; defaultLanguages: ("lv" | "ru" | "en")[]; postingSlots: Slot[]; logoAssetId: string | null;
};
const WD = ["Вс", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];

export function BrandForm({ brand, business = "polar" }: { brand: BrandData; business?: "polar" | "homestory" }) {
  const router = useRouter();
  const [b, setB] = useState(brand);
  const [tags, setTags] = useState(brand.hashtags.join(" "));
  const [s, setS] = useState<{ ok: boolean; text: string } | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);

  async function save() {
    const r = await post({ section: "brand", business, ...b, hashtags: tags.split(/\s+/).filter(Boolean) });
    setS(r.ok ? { ok: true, text: "Сохранено" } : { ok: false, text: r.error ?? "Ошибка" });
    router.refresh();
  }
  async function uploadLogo(f: File) {
    setLogoBusy(true);
    const fd = new FormData(); fd.append("files", f);
    const r = await fetch("/api/assets", { method: "POST", body: fd });
    const j = await r.json(); setLogoBusy(false);
    if (r.ok) setB({ ...b, logoAssetId: j.assets[0].id });
  }

  const set = <K extends keyof BrandData>(k: K, v: BrandData[K]) => setB({ ...b, [k]: v });
  return (
    <div className="card grid grid-cols-1 gap-4 p-4 md:grid-cols-2">
      <div><label className="label">Название</label><input className="input" value={b.name} onChange={(e) => set("name", e.target.value)} /></div>
      <div><label className="label">Instagram</label><input className="input" value={b.handle} onChange={(e) => set("handle", e.target.value)} /></div>
      <div><label className="label">Ссылка на запись</label><input className="input" value={b.bookingUrl} onChange={(e) => set("bookingUrl", e.target.value)} /></div>
      <div><label className="label">Адрес</label><input className="input" value={b.address} onChange={(e) => set("address", e.target.value)} /></div>
      <div className="md:col-span-2"><label className="label">Тон бренда</label><textarea rows={3} className="input" value={b.tone} onChange={(e) => set("tone", e.target.value)} /></div>
      <div className="md:col-span-2"><label className="label">Запрещённые обещания</label><textarea rows={3} className="input" value={b.forbiddenClaims} onChange={(e) => set("forbiddenClaims", e.target.value)} /></div>
      <div className="md:col-span-2 grid grid-cols-3 gap-3">
        {(["lv", "ru", "en"] as const).map((l) => (
          <div key={l}><label className="label">Призыв {l.toUpperCase()}</label><input className="input" value={b.ctas[l]} onChange={(e) => set("ctas", { ...b.ctas, [l]: e.target.value })} /></div>
        ))}
      </div>
      <div className="md:col-span-2"><label className="label">Хэштеги бренда</label><input className="input" value={tags} onChange={(e) => setTags(e.target.value)} /></div>
      <div className="md:col-span-2 flex flex-wrap gap-4">
        {(Object.keys(b.colors) as (keyof BrandData["colors"])[]).map((k) => (
          <label key={k} className="flex items-center gap-2 text-sm"><input type="color" value={b.colors[k]} onChange={(e) => set("colors", { ...b.colors, [k]: e.target.value })} className="h-9 w-9 rounded" />{k}</label>
        ))}
        <label className="flex items-center gap-2 text-sm">
          <span className="btn-ghost py-2">{logoBusy ? "Загружаю…" : b.logoAssetId ? "Логотип загружен ✓" : "Загрузить логотип (PNG)"}</span>
          <input type="file" accept="image/png,image/jpeg" hidden onChange={(e) => e.target.files?.[0] && uploadLogo(e.target.files[0])} />
        </label>
      </div>
      <div className="md:col-span-2">
        <label className="label">Слоты публикаций</label>
        <div className="space-y-1.5">
          {b.postingSlots.map((sl, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <select className="input w-24" value={sl.weekday} onChange={(e) => set("postingSlots", b.postingSlots.map((x, j) => (j === i ? { ...x, weekday: Number(e.target.value) } : x)))}>
                {WD.map((w, n) => <option key={n} value={n}>{w}</option>)}
              </select>
              <input type="time" className="input w-32" value={sl.time} onChange={(e) => set("postingSlots", b.postingSlots.map((x, j) => (j === i ? { ...x, time: e.target.value } : x)))} />
              <select className="input w-36" value={sl.format} onChange={(e) => set("postingSlots", b.postingSlots.map((x, j) => (j === i ? { ...x, format: e.target.value as Slot["format"] } : x)))}>
                <option value="story">Сторис</option><option value="post">Пост</option><option value="carousel">Карусель</option><option value="reel">Reels</option>
              </select>
              <button type="button" className="min-h-[44px] px-3 text-bad" onClick={() => set("postingSlots", b.postingSlots.filter((_, j) => j !== i))} aria-label="Удалить слот">×</button>
            </div>
          ))}
          <button type="button" className="btn-ghost py-2" onClick={() => set("postingSlots", [...b.postingSlots, { weekday: 1, time: "12:00", format: "story" }])}>+ Слот</button>
        </div>
      </div>
      <div className="md:col-span-2 flex items-center gap-3"><button onClick={save} className="btn-primary">Сохранить бренд-кит</button><Status s={s} /></div>
    </div>
  );
}

export function InstagramForm() {
  const router = useRouter();
  const [f, setF] = useState({ igUserId: "", token: "", mode: "instagram" as "instagram" | "facebook" });
  const [s, setS] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form className="card space-y-3 p-4" onSubmit={async (e) => {
      e.preventDefault(); setS(null);
      const r = await post({ section: "instagram", ...f });
      setS(r.ok ? { ok: true, text: `Подключено: @${r.username}` } : { ok: false, text: r.error ?? "Ошибка" });
      if (r.ok) router.refresh();
    }}>
      <div className="h2">Подключить Instagram</div>
      <p className="text-xs text-muted">Business-аккаунт. Токен из Meta for Developers (Instagram API with Instagram Login, права instagram_business_basic + instagram_business_content_publish + instagram_business_manage_insights). Хранится зашифрованным, обновляется автоматически.</p>
      <input className="input" placeholder="Instagram User ID" value={f.igUserId} onChange={(e) => setF({ ...f, igUserId: e.target.value })} required />
      <input className="input" placeholder="Long-lived access token" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} required />
      <select className="input" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value as "instagram" })}>
        <option value="instagram">Instagram Login (graph.instagram.com)</option><option value="facebook">Facebook Login (graph.facebook.com)</option>
      </select>
      <div className="flex items-center gap-3"><button className="btn-primary">Проверить и сохранить</button><Status s={s} /></div>
    </form>
  );
}

export function TelegramWebhook({ appUrl }: { appUrl: string }) {
  const [s, setS] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="card space-y-3 p-4">
      <div className="h2">Telegram-бот</div>
      <p className="text-xs text-muted">Привяжет бота к {appUrl}/api/telegram/webhook. Нужен публичный HTTPS-адрес. Потом напиши боту /start — он покажет твой chat id для TELEGRAM_ALLOWED_CHAT_IDS.</p>
      <div className="flex items-center gap-3">
        <button className="btn-primary" onClick={async () => { const r = await post({ section: "telegram-webhook" }); setS(r.ok ? { ok: true, text: "Webhook установлен" } : { ok: false, text: r.error ?? "Ошибка" }); }}>Установить webhook</button>
        <Status s={s} />
      </div>
    </div>
  );
}

export function PasswordForm() {
  const [pw, setPw] = useState("");
  const [cur, setCur] = useState("");
  const [s, setS] = useState<{ ok: boolean; text: string } | null>(null);
  const { guard, dialog } = useStepUp();
  return (
    <form className="card flex flex-wrap items-center gap-3 p-4" onSubmit={async (e) => {
      e.preventDefault();
      const r = await guard(() => post({ section: "password", current: cur, password: pw }), (x) => !!x.stepUp);
      setS(r.ok ? { ok: true, text: "Пароль изменён" } : { ok: false, text: r.error ?? "Минимум 10 символов" });
      if (r.ok) { setPw(""); setCur(""); }
    }}>
      <input type="password" required className="input w-56" placeholder="Текущий пароль" value={cur} onChange={(e) => setCur(e.target.value)} />
      <input type="password" minLength={10} className="input w-64" placeholder="Новый пароль (10+ символов)" value={pw} onChange={(e) => setPw(e.target.value)} />
      <button className="btn-ghost">Сменить</button><Status s={s} />
      {dialog}
    </form>
  );
}
