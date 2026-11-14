import { Suspense } from "react";
import { LoginForm } from "./form";

/** Login: split in two materials, ice on the left, loden on the right, the panel sits on the seam. */
export default function LoginPage() {
  return (
    <div className="relative flex min-h-screen items-center justify-center px-4">
      <div aria-hidden className="absolute inset-0 grid grid-cols-2">
        <div className="bg-[linear-gradient(160deg,#E6F0FC,#C9DEF7)]" />
        <div className="bg-[linear-gradient(200deg,#E6EFE9,#C8D8CD)]" />
      </div>
      <div className="relative w-full max-w-sm rounded-2xl border border-line bg-white p-7 shadow-pop">
        <div className="mb-6">
          <div className="text-[22px] font-bold tracking-[-0.02em] text-ink">Gleb Protko</div>
          <div className="mt-2 flex h-[3px] w-24 overflow-hidden rounded-full"><span className="flex-1 bg-polar" /><span className="flex-1 bg-home" /></div>
          <p className="mt-3 text-sm text-muted">Polar Recovery Club и HomeStory</p>
        </div>
        <Suspense><LoginForm /></Suspense>
      </div>
    </div>
  );
}
