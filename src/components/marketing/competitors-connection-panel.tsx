"use client";
// lint-copy-disable-file: технические подсказки подключения (внутри «Для исполнителя»/«?»), длинные строки старые
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { StatusPill, useToast } from "@/components/ui/index";
import { useStepUp } from "@/components/security/step-up";
import { DateInput } from "@/components/ui/date-input";

type Cred = { status: string; health: string; secretHint: string | null } | null;
type Json = Record<string, unknown> & { error?: string; stepUp?: boolean };
export type SerpPanelProps = { serp: Cred; provider: { key: string; label: string; tosUrl: string } | null; providers: { key: string; label: string; tosUrl: string }[]; limitUsd: number; spentUsd: number; monthLabel: string; tos: { checkedAt: string; note: string } | null; adLibrary: Cred; today: string };

/** «Подключения → Конкуренты»: the SERP provider login and the Ad Library token are entered HERE by the owner (step-up first); they never reach the browser again, only a hint. */
export function CompetitorsConnectionPanel(p: SerpPanelProps) {
  const router = useRouter(); const toast = useToast(); const { guard, dialog } = useStepUp(); const [pending, start] = useTransition();
  const [prov, setProv] = useState(p.providers[0]?.key ?? ""); const [login, setLogin] = useState(""); const [pass, setPass] = useState(""); const [limit, setLimit] = useState(String(p.limitUsd)); const [tosDate, setTosDate] = useState(p.tos?.checkedAt ?? p.today); const [token, setToken] = useState("");
  async function post(url: string, body: object) {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { ok: r.ok, status: r.status, j: (await r.json().catch(() => ({}))) as Json };
  }
  const secure = (url: string, body: object) => guard(() => post(url, body), (r) => r.status === 403 && r.j.stepUp === true);
  const run = (url: string, body: object, ok: string, secured: boolean, after?: () => void) => start(async () => {
    const r = secured ? await secure(url, body) : await post(url, body);
    if (!r.ok) { toast.show({ text: r.j.error ?? "Не получилось: сервер ответил ошибкой", tone: "bad" }); return; }
    after?.(); toast.ok(ok); router.refresh();
  });
  const SERP = "/api/integrations/serp"; const AL = "/api/integrations/meta-ad-library";
  const live = p.serp?.status === "active";
  const pickedTos = p.providers.find((x) => x.key === prov)?.tosUrl;
  return (
    <div className="space-y-5">
      <section className="card space-y-3 p-4" aria-labelledby="serp-h">
        <div className="flex flex-wrap items-center gap-2"><h2 id="serp-h" className="text-lg font-semibold">Выдача Google (конкуренты)</h2>
          {p.serp ? <StatusPill tone={live ? "done" : "problem"}>{live ? "Работает" : "Нужно переподключить"}</StatusPill> : <StatusPill tone="muted">Не подключено</StatusPill>}</div>
        <p className="text-sm text-muted">Снимки выдачи по вашим ключам берёт платный поставщик данных. Расход за {p.monthLabel}: ${p.spentUsd} из лимита ${p.limitUsd}. Дошли до лимита: снимки останавливаются до следующего месяца, мы напишем.</p>
        {p.serp && <p className="text-sm">Поставщик: {p.provider?.label ?? "—"}, ключ {p.serp.secretHint ?? "…"}. Условия использования проверены: {p.tos ? p.tos.checkedAt : "не отмечено"}.</p>}
        {!live && (
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run(SERP, { action: "connect", provider: prov, login, password: pass, monthlyLimitUsd: Number(limit) || undefined, tosCheckedAt: tosDate }, "Подключено и проверено", true, () => setPass("")); }}>
            <label className="block text-xs text-muted" htmlFor="sp-prov">Поставщик</label>
            <select id="sp-prov" className="input w-full" value={prov} onChange={(e) => setProv(e.target.value)}>{p.providers.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
            {pickedTos && <p className="text-xs text-muted">Прочитайте условия использования: <a className="underline" href={pickedTos} target="_blank" rel="noopener noreferrer">{pickedTos}</a> и отметьте дату проверки.</p>}
            <label className="block text-xs text-muted" htmlFor="sp-login">Логин API</label><input id="sp-login" className="input w-full" autoComplete="off" value={login} onChange={(e) => setLogin(e.target.value)} required />
            <label className="block text-xs text-muted" htmlFor="sp-pass">Пароль API</label><input id="sp-pass" className="input w-full" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} required />
            <label className="block text-xs text-muted" htmlFor="sp-lim">Лимит на месяц, $</label><input id="sp-lim" className="input w-full" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />
            <label className="block text-xs text-muted" htmlFor="sp-tos">Дата проверки условий</label><DateInput id="sp-tos" className="input" value={tosDate} onChange={(e) => setTosDate(e.target.value)} required />
            <button className="btn-primary min-h-[44px]" type="submit" disabled={pending}>Подключить</button>
          </form>
        )}
        {live && (
          <div className="flex flex-wrap items-end gap-2">
            <div><label className="block text-xs text-muted" htmlFor="sp-lim2">Лимит на месяц, $</label><input id="sp-lim2" className="input" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} /></div>
            <button className="btn min-h-[44px]" disabled={pending} onClick={() => run(SERP, { action: "limit", monthlyLimitUsd: Number(limit) }, "Лимит сохранён", false)}>Сохранить лимит</button>
            <button className="btn min-h-[44px]" disabled={pending} onClick={() => run(SERP, { action: "probe" }, "Пробный снимок сделан: он тоже считается в расход", false)}>Пробный снимок</button>
            {p.provider && <button className="btn min-h-[44px]" disabled={pending} onClick={() => run(SERP, { action: "tos", provider: p.provider!.key, checkedAt: p.today }, "Дата проверки условий обновлена", false)}>Условия проверены</button>}
            <button className="btn-ghost min-h-[44px]" disabled={pending} onClick={() => run(SERP, { action: "disconnect" }, "Отключено", true)}>Отключить</button>
          </div>
        )}
      </section>
      <section className="card space-y-3 p-4" aria-labelledby="al-h">
        <div className="flex flex-wrap items-center gap-2"><h2 id="al-h" className="text-lg font-semibold">Библиотека рекламы Meta</h2>{p.adLibrary ? <StatusPill tone={p.adLibrary.status === "active" ? "done" : "problem"}>{p.adLibrary.status === "active" ? "Работает" : "Нужно переподключить"}</StatusPill> : <StatusPill tone="muted">Ручной режим</StatusPill>}</div>
        <p className="text-sm text-muted">Без ключа доступа экран работает вручную: ссылка на публичную библиотеку и поле для наблюдений. Ключ выдаётся после подтверждения личности в Facebook (facebook.com/ID). Только публичные данные.</p>
        {p.adLibrary ? <button className="btn-ghost min-h-[44px]" disabled={pending} onClick={() => run(AL, { action: "disconnect" }, "Отключено", true)}>Отключить</button> : (
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run(AL, { action: "connect", token }, "Ключ сохранён", true, () => setToken("")); }}>
            <label className="block text-xs text-muted" htmlFor="al-tok">Ключ доступа</label><input id="al-tok" className="input w-full" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} minLength={20} required />
            <button className="btn-primary min-h-[44px]" type="submit" disabled={pending}>Подключить</button>
          </form>
        )}
      </section>
      {dialog}
    </div>
  );
}
