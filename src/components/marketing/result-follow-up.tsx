/** «Результат через 3 и 7 дней» (M3-7 ResultFollowUp, `12` §3.7): what the effect check found, honest wording, no promise. */
const RU: Record<string, string> = { better: "Стало лучше", worse: "Стало хуже", unclear: "Разницы не видно", too_little_data: "Пока мало данных" };

export function ResultFollowUp({ verify }: { verify: { d3?: { verdict: string; note?: string }; d7?: { verdict: string; note?: string } } | null }) {
  if (!verify || (!verify.d3 && !verify.d7)) return <p className="text-xs text-muted">Проверим эффект через 3 и 7 дней после применения.</p>;
  return (
    <ul className="space-y-1 text-sm" aria-label="Результат решения">
      {(["d3", "d7"] as const).map((k) => verify[k] && (
        <li key={k}><span className="font-semibold">Через {k === "d3" ? 3 : 7} дн.:</span> {RU[verify[k]!.verdict] ?? verify[k]!.verdict}{verify[k]!.note ? ` (${verify[k]!.note})` : ""}</li>
      ))}
      <li className="text-xs text-muted">Это наблюдение: в те же дни менялись спрос и другие объявления.</li>
    </ul>
  );
}
