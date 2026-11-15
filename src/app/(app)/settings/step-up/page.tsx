import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { PageHeader } from "@/components/ui";
import { StepUpForm } from "./step-up-form";

export const dynamic = "force-dynamic";

/** Step-up page for downloads (`/api/export/*`): code → back to `next` (an internal path only). */
export default async function StepUpPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  const { next } = await searchParams;
  const safe = next && /^\/(?!\/|\\)[\w\-/.?=&%]*$/.test(next) ? next : "/settings";
  return (
    <div className="page-form space-y-6">
      <PageHeader title="Подтвердите кодом" back={{ href: "/settings/data", label: "Данные" }} sub="Выгрузка данных клиентов требует кода из приложения-аутентификатора." />
      <StepUpForm next={safe} />
    </div>
  );
}
