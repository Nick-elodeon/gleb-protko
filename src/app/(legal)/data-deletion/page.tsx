import type { Metadata } from "next";
import { headers } from "next/headers";
import { LegalDocument } from "@/lib/legal/render";
import { legalContent } from "@/lib/legal/content";
import { resolveLegalLang } from "@/lib/legal/lang";

type Props = { searchParams: Promise<{ lang?: string | string[]; code?: string | string[] }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const lang = resolveLegalLang((await searchParams).lang, (await headers()).get("accept-language"));
  return { title: `${legalContent(lang).deletion.title} · HomeStory` };
}

/** Instructions for everyone; with `?code=` (the confirmation code of Meta's deletion callback) it also shows the status of that request. */
export default async function Page({ searchParams }: Props) {
  const sp = await searchParams;
  const lang = resolveLegalLang(sp.lang, (await headers()).get("accept-language"));
  const code = Array.isArray(sp.code) ? sp.code[0] : sp.code;
  return <LegalDocument kind="deletion" lang={lang} code={code} />;
}
