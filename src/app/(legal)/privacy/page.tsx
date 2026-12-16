import type { Metadata } from "next";
import { headers } from "next/headers";
import { LegalDocument } from "@/lib/legal/render";
import { legalContent } from "@/lib/legal/content";
import { resolveLegalLang } from "@/lib/legal/lang";

type Props = { searchParams: Promise<{ lang?: string | string[] }> };

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const lang = resolveLegalLang((await searchParams).lang, (await headers()).get("accept-language"));
  return { title: `${legalContent(lang).privacy.title} · HomeStory` };
}

export default async function Page({ searchParams }: Props) {
  const lang = resolveLegalLang((await searchParams).lang, (await headers()).get("accept-language"));
  return <LegalDocument kind="privacy" lang={lang} />;
}
