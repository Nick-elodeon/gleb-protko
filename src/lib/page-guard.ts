/**
 * Server-side guard of a whole section (segment layout): the menu hides items by `can("nav.<id>")`, and the same check
 * closes the URL itself — a master who types /finance or /crm/contacts lands on his tasks instead of seeing the data.
 */
import { redirect } from "next/navigation";
import { getSession, type Session } from "./auth";
import { can, type NavItem } from "./auth/can";

export async function guardNav(id: NavItem): Promise<Session> {
  const s = await getSession();
  if (!s) redirect("/login");
  if (!can(s, `nav.${id}`)) redirect("/tasks");
  return s;
}
