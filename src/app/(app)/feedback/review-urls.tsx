"use client";
import { useState } from "react";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import { setReviewUrlAction } from "./actions";

/** Owner only: the Google review link of each business (shown to every client after the rating; empty = not shown). */
export function ReviewUrls({ urls }: { urls: { polar: string; homestory: string } }) {
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [v, setV] = useState(urls);
  const save = (b: "polar" | "homestory") => run(async () => {
    const r = await setReviewUrlAction(b, v[b]);
    if (r.ok) toast.ok("Ссылка сохранена"); else toast.error(new Error(r.error));
  });
  return (
    <details className="card mt-6 p-4">
      <summary className="min-h-[44px] cursor-pointer text-sm font-semibold leading-[44px]">Ссылки на отзывы в Google</summary>
      <p className="sub mb-3">Её увидит каждый, кто поставил оценку. Пока ссылка пуста, кнопки «Оставить отзыв в Google» на странице оценки нет.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {(["polar", "homestory"] as const).map((b) => (
          <div key={b}>
            <label className="label" htmlFor={`gurl-${b}`}>{b === "polar" ? "Polar Recovery Club" : "HomeStory"}</label>
            <div className="flex gap-2">
              <input id={`gurl-${b}`} className="input min-h-[44px]" inputMode="url" maxLength={300} value={v[b]} onChange={(e) => setV({ ...v, [b]: e.target.value })} placeholder="https://g.page/r/…" />
              <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => save(b)}>Сохранить</button>
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}
