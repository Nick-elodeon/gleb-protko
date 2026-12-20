"use client";
import { useState } from "react";
import { errorMessage } from "@/lib/api-client";

/** «Скопировать скрипт»: кладёт в буфер готовый скрипт (адрес и ключ уже внутри) — в Google Ads остаётся вставить. Ключ на экран не выводится. */
export function CopyGoogleScript() {
  const [state, setState] = useState<"idle" | "busy" | "ok" | "err">("idle");
  const [err, setErr] = useState("");
  const copy = async () => {
    setState("busy");
    try {
      const text = fetch("/api/ads/google/script", { cache: "no-store" }).then(async (r) => {
        if (!r.ok) throw new Error((await r.text().catch(() => "")) || `Ошибка ${r.status}`);
        return r.blob();
      });
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((b) => new Blob([b], { type: "text/plain" })) })]);
      } else {
        await navigator.clipboard.writeText(await (await text).text());
      }
      setState("ok");
    } catch (e) {
      setErr(errorMessage(e, "Не получилось"));
      setState("err");
    }
  };
  return (
    <div className="space-y-1">
      <button type="button" className="btn-primary min-h-[44px]" onClick={copy} disabled={state === "busy"}>{state === "busy" ? "Копируем…" : "Скопировать скрипт для Google Ads"}</button>
      {state === "ok" && <p role="status" className="text-sm text-ok-text">Скопировано. В Google Ads: новый скрипт → выделите весь текст в редакторе → вставьте.</p>}
      {state === "err" && <p role="alert" className="text-sm text-bad-text">{err}</p>}
    </div>
  );
}
