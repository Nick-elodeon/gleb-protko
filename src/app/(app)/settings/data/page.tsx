import { getSession } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { ImportPanel } from "@/components/settings/import-panel";

export const dynamic = "force-dynamic";
const EXPORTS = [["contacts", "Контакты"], ["orders", "Заказы"], ["payments", "Платежи"], ["bookings", "Записи Polar"]] as const;

export default async function Data() {
  const s = await getSession();
  const head = <PageHeader title="Данные: импорт и экспорт" back={{ href: "/settings", label: "Настройки" }} />;
  if (s?.role !== "owner") return <div className="mx-auto max-w-3xl">{head}<div className="card px-5 py-8 text-center text-sm text-muted">Импорт и экспорт доступны только владельцу: в файлах личные данные клиентов.</div></div>;
  return (
    <div className="mx-auto max-w-3xl space-y-8">
      {head}
      <section className="space-y-3"><h2 className="h2">Импорт контактов</h2>
        <p className="text-sm text-muted">Столбцы распознаются по названиям на русском, латышском и английском: имя, телефон, почта, Instagram, адрес, теги, согласие. Существующие клиенты (по телефону или почте) не перезаписываются: добавляются только недостающие данные. До 2000 строк за раз.</p>
        <ImportPanel /></section>
      <section className="space-y-3"><h2 className="h2">Экспорт</h2>
        <p className="text-sm text-muted">Файлы CSV с разделителем «;», открываются в Excel с правильными буквами.</p>
        <div className="flex flex-wrap gap-2">{EXPORTS.map(([k, l]) => <a key={k} href={`/api/export/${k}`} className="btn-ghost min-h-[44px]">{l}</a>)}</div></section>
    </div>
  );
}
