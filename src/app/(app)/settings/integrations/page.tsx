// lint-copy-disable-file: технические подсказки подключения (внутри «Для исполнителя»/«?»), длинные строки старые
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import Link from "next/link";
import { PageHeader } from "@/components/ui";
import { ConnectionsPanel } from "@/components/content/connections-panel";
import { legacyInstagram, listConnections } from "@/lib/content/publish/connections";
import { oauthStatus } from "@/lib/content/publish/oauth";

export const dynamic = "force-dynamic";

export default async function Integrations({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  const sp = await searchParams;
  const head = <PageHeader title="Соцсети и публикации" back={{ href: "/settings", label: "Настройки" }} />;
  if (!can(s, "content.write", {})) return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-sm text-muted">Раздел для сотрудников, которые ведут контент.</div></div>;
  const items = await listConnections({ businesses: s.businesses });
  const flash = sp.error ? sp.error.slice(0, 300) : sp.ok ? "Аккаунты найдены. Привяжите их к бренду ниже." : null;
  return (
    <div className="page-form space-y-5">
      {head}
      {can(s, "integration.manage", {}) && <Link href="/marketing/connections" className="card block p-4 text-sm"><span className="font-semibold">Рекламный кабинет Meta</span><span className="block text-muted">Доступ к кабинету, кабинеты и привязка к бизнесам: «Маркетинг → Подключения».</span></Link>}
      <p className="text-sm text-muted">Здесь подключаются Facebook-страницы, Instagram и Threads. Без подключения всё работает вручную: пост получает готовый пакет для публикации.</p>
      <ConnectionsPanel items={items} canConnect={can(s, "content.connect", {})} oauth={oauthStatus()} legacy={await legacyInstagram()} flash={flash} />
    </div>
  );
}
