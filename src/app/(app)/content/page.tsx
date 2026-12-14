import { redirect } from "next/navigation";

/** «Контент» opens «План» — round 8: one view, the calendar with «Предложения ИИ» under it (no remembered view any more). */
export default function Content() { redirect("/content/plan"); }
