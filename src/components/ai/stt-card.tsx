"use client";
/** «Распознавание речи (голосовой ввод)»: сервис (ElevenLabs по умолчанию / OpenAI), ключ (владелец вводит сам, потом виден только хвост), «Проверить», «Отключить». */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { StatusPill } from "@/components/ui/status-pill";
import { useStepUp } from "@/components/security/step-up";
import { saveSttKeyAction, clearSttKeyAction, checkSttAction, type SettingsResult } from "@/app/(app)/autopilot/ai/actions";
import type { SttStatus } from "@/lib/stt-config";

const NAME = { elevenlabs: "ElevenLabs", openai: "OpenAI" } as const;
const fmtAt = (iso: string) => new Date(iso).toLocaleString("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function SttCard({ canEdit, status }: { canEdit: boolean; status: SttStatus }) {
  const [provider, setProvider] = useState<"elevenlabs" | "openai">(status.provider ?? "elevenlabs");
  const [key, setKey] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const toast = useToast();
  const router = useRouter();
  const { guard, dialog } = useStepUp();

  function act(fn: () => Promise<SettingsResult>, after?: () => void) {
    start(async () => {
      const r = await guard(fn, (x) => !x.ok && !!x.stepUp);
      if (r.ok) { toast.ok(r.message ?? "Сохранено"); setResult(null); after?.(); router.refresh(); } else toast.show({ text: r.error, tone: "bad" });
    });
  }
  function check() {
    start(async () => {
      const r = await checkSttAction();
      setResult({ ok: r.ok, text: r.ok ? r.message : r.error });
      router.refresh();
    });
  }

  const own = status.source === "settings";
  return (
    <section aria-label="Распознавание речи" className="card space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-panel font-semibold text-ink">Распознавание речи (голосовой ввод)</h2>
        {status.unreadable ? <StatusPill tone="problem">Ключ не читается</StatusPill>
          : status.connected ? <StatusPill tone="done">Подключено{status.provider ? ` · ${NAME[status.provider]}` : ""}</StatusPill>
          : <StatusPill tone="muted">Не подключено</StatusPill>}
      </div>
      <p className="text-body text-muted">
        {status.unreadable ? "Сохранённый ключ не читается (сменился секрет сервера) — введите его заново."
          : status.connected ? (own
            ? `Ключ ${status.hint ?? "…"} хранится зашифрованным${status.setAt ? `, сохранён ${fmtAt(status.setAt)}` : ""}. Целиком его больше не видно никому.`
            : `Ключ …${status.hint ?? ""} задан в настройках сервера. Ключ, сохранённый здесь, будет главнее.`)
          : "Нужно для кнопки «микрофон» в панели и для голосовых сообщений в Telegram. Без ключа всё работает, только голос не расшифровывается — пишите текстом."}
        {" "}Запись уходит во внешний сервис; для Polar — только если это разрешено в настройках облачного звука.
      </p>
      {own && status.checkedAt && <p className="text-caption text-muted">Последняя проверка {fmtAt(status.checkedAt)}: {status.health === "ok" ? "работает" : status.health === "broken" ? "ошибка" : "—"}.</p>}
      {result && <p role="status" className={result.ok ? "text-body text-ok-text" : "text-body text-bad-text"}>{result.text}</p>}
      {canEdit && (
        <>
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); act(() => saveSttKeyAction(provider, key), () => setKey("")); }}>
            <fieldset className="flex flex-wrap gap-4">
              <legend className="sr-only">Сервис распознавания</legend>
              {(["elevenlabs", "openai"] as const).map((p) => (
                <label key={p} className="flex min-h-[44px] items-center gap-2 text-body">
                  <input type="radio" name="stt-provider" value={p} checked={provider === p} onChange={() => setProvider(p)} />
                  {NAME[p]}{p === "elevenlabs" ? " (рекомендуется)" : ""}
                </label>
              ))}
            </fieldset>
            <div className="flex flex-wrap gap-2">
              <label htmlFor="stt-key" className="sr-only">Ключ {NAME[provider]}</label>
              <input id="stt-key" type="password" autoComplete="off" spellCheck={false} className="input max-w-[420px] flex-1" placeholder={provider === "openai" ? "sk-…" : "Ключ ElevenLabs"} value={key} onChange={(e) => setKey(e.target.value)} />
              <button type="submit" className="btn-primary min-h-[44px]" disabled={pending || key.trim().length < 12}>{own ? "Заменить ключ" : "Сохранить ключ"}</button>
            </div>
          </form>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-ghost min-h-[44px]" disabled={pending || !status.connected} onClick={check}>Проверить</button>
            {own && <button type="button" className="btn-danger min-h-[44px]" disabled={pending} onClick={() => act(() => clearSttKeyAction())}>Отключить</button>}
          </div>
        </>
      )}
      {dialog}
    </section>
  );
}
