import { redirect } from "next/navigation";
// «Маркетинг → Контент» открывает календарь постов; очередь согласований живёт в «Решениях».
export default function Content() { redirect("/content/calendar"); }
