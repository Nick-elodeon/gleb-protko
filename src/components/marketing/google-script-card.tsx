// lint-copy-disable-file: технические подсказки подключения (внутри «Для исполнителя»/«?»), длинные строки старые
import { scriptFreshness, STALE_HOURS } from "@/lib/ads/google-script/payload";
import { CopyGoogleScript } from "./copy-google-script";
import { TechFold, AskExecutor } from "@/components/ui/tech-fold";

type Acc = { externalId: string; name: string; lastIngestAt: string | null; lastDay: string | null };

const when = (iso: string, now: Date) => {
  const m = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000));
  return m < 1 ? "только что" : m < 60 ? `${m} мин назад` : m < 1440 ? `${Math.round(m / 60)} ч назад` : `${Math.round(m / 1440)} дн. назад`;
};

/** «Google Ads через скрипт» (server component, no secrets: only whether the key is set and when the last ingest came). */
export function GoogleScriptCard({ enabled, accounts, now }: { enabled: boolean; accounts: Acc[]; now: string }) {
  const at = new Date(now);
  return (
    <section className="card space-y-3 p-4" aria-labelledby="gscript-h">
      <div>
        <h2 id="gscript-h" className="font-semibold">Расход Google: отчёт из кабинета</h2>
        <p className="text-xs text-muted">Без выдачи доступа: небольшая программа внутри кабинета Google Ads раз в час присылает сюда статистику.</p>
      </div>
      {!enabled && <div role="status" className="space-y-2 rounded-xl border border-line px-3 py-2 text-sm"><p>Приём отчёта выключен. Включает исполнитель, один раз.</p><AskExecutor /></div>}
      {enabled && accounts.length === 0 && <p role="status" className="rounded-xl border border-line px-3 py-2 text-sm">Приём включён. Данных из кабинета ещё не было: исполнителю нужно выполнить шаги ниже.</p>}
      {accounts.map((a) => {
        const f = scriptFreshness(a.lastIngestAt, at);
        return (
          <p key={a.externalId} role={f.state === "fresh" ? "status" : "alert"} className={`rounded-xl border px-3 py-2 text-sm ${f.state === "fresh" ? "border-line" : "border-warn/40 bg-warn/[0.07]"}`}>
            <span className="font-semibold">{a.name}</span> · {f.state === "never" ? "данных ещё не было" : `последняя загрузка ${when(a.lastIngestAt!, at)}${a.lastDay ? `, последний день ${a.lastDay}` : ""}`}
            {f.state === "stale" && <> · <span className="font-semibold">данные устарели (больше {STALE_HOURS} ч): проверьте, что скрипт включён и расписание «каждый час» работает</span></>}
          </p>
        );
      })}
      <TechFold title="Для исполнителя: как подключить">
        {enabled && <CopyGoogleScript />}
        <ol className="list-decimal space-y-1 pl-5 text-ink-2">
          <li>В настройках сервера (.env) создайте переменную <code>GOOGLE_SCRIPT_INGEST_KEY</code> (значение: <code>openssl rand -hex 32</code>), перезапустите web и worker.</li>
          <li>Google Ads → Инструменты → Массовые действия → Скрипты → «+» → новый скрипт.</li>
          <li>Нажмите «Скопировать скрипт для Google Ads» выше и вставьте всё в редактор, заменив стандартный текст. Адрес и ключ уже внутри.</li>
          <li>«Авторизовать», затем «Предварительный просмотр» и проверьте журнал.</li>
          <li>Расписание: «Каждый час». Подробно: <code>docs/runbooks/google-ads-script.md</code>.</li>
        </ol>
      </TechFold>
    </section>
  );
}
