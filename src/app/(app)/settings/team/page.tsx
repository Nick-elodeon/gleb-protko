import { asc } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { publicUser } from "@/lib/crm/team";
import { PageHeader } from "@/components/ui";
import { TeamPanel } from "@/components/settings/team-panel";

export const dynamic = "force-dynamic";

export default async function Team() {
  const s = await getSession();
  const head = <PageHeader title="Команда" back={{ href: "/settings", label: "Настройки" }} sub="Кто входит в панель и что может." />;
  if (s?.role !== "owner") return <div className="mx-auto max-w-3xl">{head}<div className="card px-5 py-8 text-center text-sm text-muted">Управлять командой может только владелец.</div></div>;
  const users = (await db().select().from(schema.users).orderBy(asc(schema.users.createdAt))).map(publicUser);
  return (
    <div className="mx-auto max-w-3xl">
      {head}
      <p className="mb-4 text-sm text-muted">Владелец видит всё и управляет настройками. Сотрудник работает с клиентами, заказами и задачами. «Только просмотр» ничего не меняет.</p>
      <TeamPanel users={users} meId={s.userId} />
    </div>
  );
}
