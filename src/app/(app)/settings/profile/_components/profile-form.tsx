"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { copyText } from "@/components/inbox/thread";
import { Icon } from "@/components/ui";

const MODES = [
  { value: "instant", label: "Сразу", hint: "Каждое уведомление приходит сразу" },
  { value: "important", label: "Только упоминания и назначения", hint: "Комментарии и прочее остаются в «Решениях»" },
  { value: "hourly", label: "Раз в час", hint: "Одно сообщение со всем, что накопилось" },
];
const LANGS = [{ v: "ru", l: "Русский" }, { v: "lv", l: "Latviešu" }, { v: "en", l: "English" }];

/** «Привязать Telegram»: ссылка t.me/<bot>?start=<код> и код (10 мин, одноразовый); честная плашка без токена бота. */
export function TelegramLink({ linked, configured }: { linked: boolean; configured: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [code, setCode] = useState<{ code: string; url: string | null; bot: string | null; expiresAt: string } | null>(null);
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!code) return;
    const tick = () => setLeft(Math.max(0, Math.round((new Date(code.expiresAt).getTime() - Date.now()) / 1000)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [code]);

  if (!configured) {
    return (
      <div role="status" className="flex gap-3 rounded-xl border border-warn/30 bg-warn/[0.06] p-4 text-sm">
        <Icon name="alert" className="mt-0.5 h-5 w-5 shrink-0 text-warn-text" />
        <div className="min-w-0 space-y-1">
          <p className="font-semibold">Telegram не подключён</p>
          <p className="text-ink-2">Бот ещё не настроен, поэтому чат привязать нельзя.</p>
          <p className="text-ink-2">Пока уведомления — в «Решениях» в меню.</p>
          <details className="text-xs text-muted">
            <summary className="min-h-[44px] cursor-pointer py-2">Для настройщика</summary>
            <p>Создать бота у @BotFather, добавить на сервер ключ доступа, секрет и имя бота,</p>
            <p>затем в Настройках нажать «Подключить вебхук». Тогда здесь появится кнопка.</p>
          </details>
        </div>
      </div>
    );
  }
  if (linked) {
    return (
      <div className="card flex flex-wrap items-center gap-3 p-4 text-sm">
        <span className="h-2.5 w-2.5 rounded-full bg-ok" />
        <span className="flex-1 font-semibold">Telegram привязан: назначения и упоминания приходят туда</span>
        <button type="button" className="btn-quiet min-h-[44px] text-bad-text" disabled={busy} onClick={() => run(async () => {
          try { await api("/api/me/telegram-link", { method: "DELETE" }); toast.ok("Telegram отвязан"); router.refresh(); } catch (e) { toast.error(e, "Не удалось отвязать"); }
        })}>Отвязать</button>
      </div>
    );
  }
  const issue = () => run(async () => {
    try { setCode(await api("/api/me/telegram-link", { method: "POST" })); } catch (e) { toast.error(e, "Не удалось получить код"); }
  });
  return (
    <div className="card space-y-3 p-4 text-sm">
      <p>Сюда придут назначения и упоминания с кнопками «Готово / Завтра / Открыть».</p>
      <p className="text-muted">Ответ на уведомление станет комментарием.</p>
      {!code || left === 0 ? (
        <button type="button" className="btn-primary min-h-[48px] w-full sm:w-auto" disabled={busy} onClick={issue}>{code ? "Получить новый код" : "Привязать Telegram"}</button>
      ) : (
        <div className="space-y-2">
          {code.url && <a href={code.url} target="_blank" rel="noreferrer" className="btn-primary min-h-[48px] w-full sm:w-auto">Открыть бота{code.bot ? ` @${code.bot}` : ""}</a>}
          <p>Или отправьте боту: <button type="button" className="num rounded-lg bg-stone-2 px-2 py-1 font-semibold" onClick={async () => toast.show({ text: (await copyText(`/start ${code.code}`)) ? "Скопировано" : "Выделите текст вручную", tone: "ok" })}>/start {code.code}</button></p>
          <p className="text-xs text-muted">Код одноразовый, действует ещё {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}. После привязки обновите страницу.</p>
        </div>
      )}
    </div>
  );
}

export function ProfileForm({ me }: { me: { name: string; locale: string; notifyMode: string; quietHours: { from: string; to: string } | null } }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [f, setF] = useState({ name: me.name, locale: me.locale, notifyMode: me.notifyMode, quiet: !!me.quietHours, from: me.quietHours?.from ?? "22:00", to: me.quietHours?.to ?? "08:00" });
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      try {
        await api("/api/me", { method: "PATCH", body: { name: f.name, locale: f.locale, notifyMode: f.notifyMode, quietHours: f.quiet ? { from: f.from, to: f.to } : null } });
        toast.ok("Профиль сохранён"); router.refresh();
      } catch (x) { toast.error(x, "Не удалось сохранить профиль"); }
    });
  };
  return (
    <form onSubmit={save} className="space-y-6">
      <section className="space-y-2">
        <h2 className="h2">Уведомления</h2>
        <div className="card divide-y divide-line">
          {MODES.map((m) => (
            <label key={m.value} className="flex min-h-[56px] cursor-pointer items-center gap-3 px-4 py-2.5">
              <input type="radio" name="mode" className="h-5 w-5" checked={f.notifyMode === m.value} onChange={() => setF({ ...f, notifyMode: m.value })} />
              <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{m.label}</span><span className="block text-xs text-muted">{m.hint}</span></span>
            </label>
          ))}
          <div className="space-y-2 px-4 py-3">
            <label className="flex min-h-[44px] items-center gap-3 text-sm font-semibold"><input type="checkbox" className="h-5 w-5" checked={f.quiet} onChange={(e) => setF({ ...f, quiet: e.target.checked })} />Тихие часы</label>
            <div className={clsx("flex flex-wrap items-center gap-2 text-sm", !f.quiet && "opacity-50")}>
              <span>не беспокоить с</span>
              <input type="time" aria-label="Тихие часы: с" className="input w-32" disabled={!f.quiet} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
              <span>до</span>
              <input type="time" aria-label="Тихие часы: до" className="input w-32" disabled={!f.quiet} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
              <span className="text-xs text-muted">(время Риги; накопленное придёт после)</span>
            </div>
          </div>
        </div>
      </section>
      <section className="space-y-2">
        <h2 className="h2">Вы</h2>
        <div className="card grid gap-3 p-4 sm:grid-cols-2">
          <label className="block"><span className="label">Имя</span><input required maxLength={80} className="input w-full" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="block"><span className="label">Язык интерфейса</span>
            <select className="input w-full" value={f.locale} onChange={(e) => setF({ ...f, locale: e.target.value })}>{LANGS.map((l) => <option key={l.v} value={l.v}>{l.l}</option>)}</select>
            <span className="mt-1 block text-xs text-muted">Latviešu: главные экраны, бот и письма. Редкие разделы пока на русском.</span></label>
        </div>
      </section>
      <button className="btn-primary min-h-[48px] w-full sm:w-auto" disabled={busy}>{busy ? "…" : "Сохранить"}</button>
    </form>
  );
}
