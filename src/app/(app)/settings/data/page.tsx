import { getSession } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import Link from "next/link";
import { ImportPanel } from "@/components/settings/import-panel";

export const dynamic = "force-dynamic";
const EXPORTS = [["contacts", "Клиенты"], ["orders", "Заказы"], ["payments", "Платежи"], ["bookings", "Записи Polar"]] as const;

export default async function Data() {
  const s = await getSession();
  const head = <PageHeader title="Данные: импорт и экспорт" back={{ href: "/settings", label: "Настройки" }} />;
  if (s?.role !== "owner") return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-sm text-muted">Импорт и экспорт доступны только владельцу: в файлах личные данные клиентов.</div></div>;
  return (
    <div className="page-form space-y-8">
      {head}
      <section className="space-y-3"><h2 className="h2">Импорт клиентов</h2>
        <p className="text-sm text-muted">Столбцы распознаются по названиям на русском, латышском и английском: имя, телефон, почта, Instagram, адрес, теги, согласие. Существующие клиенты (по телефону или почте) не перезаписываются: добавляются только недостающие данные. До 2000 строк за раз.</p>
        <ImportPanel /></section>
      <section className="space-y-3"><h2 className="h2">Экспорт</h2>
        <p className="text-sm text-muted">Файлы CSV с разделителем «;», открываются в Excel с правильными буквами.</p>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">{EXPORTS.map(([k, l]) => <a key={k} href={`/api/export/${k}`} className="btn-ghost min-h-[44px]">{l}</a>)}</div></section>
      <section className="space-y-3"><h2 className="h2">Данные клиентов: запросы и сроки хранения</h2>
        <p className="text-sm text-muted">Журнал запросов клиентов на выгрузку и стирание, сроки хранения и ночной отчёт. Мастер выгрузки и удаления открывается из карточки клиента.</p>
        <Link href="/settings/data/privacy" className="btn-ghost min-h-[44px]">Открыть</Link></section>
    </div>
  );
}
