import { notFound } from "next/navigation";
import { ToastProvider } from "@/components/ui/toast";
import { Demo } from "./demo";

export const dynamic = "force-dynamic";
export const metadata = { title: "UI-кит · только для разработки" };

/** Витрина компонентов волны 0 (0B.2). В проде не существует. */
export default function DevUi() {
  if (process.env.NODE_ENV === "production") notFound();
  return <ToastProvider><Demo /></ToastProvider>;
}
