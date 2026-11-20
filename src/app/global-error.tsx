"use client";
import { useEffect } from "react";

/**
 * Сбой самого корня: общий layout не отрисовался, поэтому здесь свой `<html>` и простые встроенные стили (подключённый CSS
 * может не загрузиться). Одно действие: попробовать снова.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  return (
    <html lang="ru">
      <body style={{ margin: 0, minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#F4F5F2", color: "#1D2126", fontFamily: "system-ui, sans-serif" }}>
        <main role="alert" style={{ maxWidth: 440, padding: 24, textAlign: "center" }}>
          <h1 style={{ fontSize: 22, margin: "0 0 8px" }}>Панель не открылась</h1>
          <p style={{ fontSize: 15, lineHeight: 1.5, margin: "0 0 20px", color: "#3A4047" }}>
            Что-то сломалось при загрузке. Ваши данные на месте. Попробуйте ещё раз, а если повторится — назовите исполнителю код ниже.
          </p>
          <button type="button" onClick={reset} style={{ minHeight: 44, padding: "0 20px", fontSize: 15, fontWeight: 600, color: "#fff", background: "#1D2126", border: 0, borderRadius: 10, cursor: "pointer" }}>Попробовать снова</button>
          {error.digest && <p style={{ fontSize: 13, marginTop: 16, color: "#5B6169" }}>Код сбоя: {error.digest}</p>}
        </main>
      </body>
    </html>
  );
}
