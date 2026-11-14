import { PageHeader } from "@/components/ui";
import { getSession } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { getConfirmText } from "@/lib/crm/bookings";
import { ScheduleForm } from "@/components/bookings/schedule-form";

export const dynamic = "force-dynamic";

export default async function SchedulePage() {
  const [session, resources, hours, services, passTypes, noShowPolicy, hoursConfirmed, confirmText] = await Promise.all([
    getSession(), getSetting("polar.resources"), getSetting("polar.hours"), getSetting("polar.services"), getSetting("polar.passTypes"),
    getSetting("polar.noShowPolicy"), getSetting("polar.hoursConfirmed"), getConfirmText(),
  ]);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Расписание Polar" back={{ href: "/settings", label: "Настройки" }} sub="Ресурсы, часы, услуги и абонементы. Всё, что здесь задано, подставляется в форму записи." />
      {!hoursConfirmed && (
        <p role="status" className="mb-4 rounded-xl border border-warn/30 bg-warn/[0.06] p-3 text-sm text-ink-2"><b className="text-ink">Проверьте значения.</b> Часы 08:00–22:00, по одному месту на ресурс и длительность 60 минут подставлены по умолчанию. Исправьте и отметьте «Часы и вместимость проверены».</p>
      )}
      <ScheduleForm canEdit={session?.role === "owner"} initial={{ resources, hours, services, passTypes, noShowPolicy, confirmText, hoursConfirmed }} />
    </div>
  );
}
