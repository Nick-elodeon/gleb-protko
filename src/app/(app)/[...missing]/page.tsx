import { notFound } from "next/navigation";

/**
 * Any address the panel does not have (`/clients`, a mistyped link): without this catch-all Next renders the ROOT `not-found.tsx`, outside the shell
 * (no menu). Here `notFound()` renders `(app)/not-found.tsx` inside the panel layout, status 404. Real routes always win over a catch-all.
 */
export default function Missing(): never {
  notFound();
}
