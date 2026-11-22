import { NotFoundView } from "@/components/shell/not-found-view";

/** «Такой страницы нет» inside the panel shell (menu, top bar): a signed-in person keeps the way back. */
export default function AppNotFound() {
  return (
    <div className="mx-auto max-w-lg py-6">
      <NotFoundView />
    </div>
  );
}
