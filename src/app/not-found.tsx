import { NotFoundView } from "@/components/shell/not-found-view";

/** Outside the panel (not signed in, public pages). Inside the panel the `(app)` one renders, with the menu. */
export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-lg items-center px-4 py-10">
      <NotFoundView className="w-full" />
    </main>
  );
}
