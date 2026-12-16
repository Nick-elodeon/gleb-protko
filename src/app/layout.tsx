import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { initLocale } from "@/i18n/server";
import { I18nProvider } from "@/i18n/provider";
import { getSetting } from "@/lib/settings";
import { normalizePalette, paletteCss } from "@/lib/brand-palette";

const onest = localFont({
  src: [
    { path: "./fonts/Onest-400.woff2", weight: "400" },
    { path: "./fonts/Onest-500.woff2", weight: "500" },
    { path: "./fonts/Onest-600.woff2", weight: "600" },
    { path: "./fonts/Onest-700.woff2", weight: "700" },
  ],
  variable: "--font-onest",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Gleb Protko", description: "Панель управления Polar Recovery Club и HomeStory",
  // 0058: the panel installs on a phone («На экран Домой»); the manifest itself is src/app/manifest.ts
  icons: { apple: "/icons/apple-touch-icon.png" }, appleWebApp: { capable: true, title: "Gleb Protko", statusBarStyle: "default" },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#F4F5F2" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await initLocale();
  // Цвета брендов (Q1): «Как сейчас» не добавляет ничего. Без базы (сборка, ошибка) — тоже «как сейчас».
  const palette = normalizePalette(await getSetting("brand.palette").catch(() => "current"));
  const css = paletteCss(palette);
  return (
    <html lang={locale} className={onest.variable} {...(css ? { "data-palette": palette } : {})}>
      {css && <head><style dangerouslySetInnerHTML={{ __html: css }} /></head>}
      <body className="font-sans antialiased"><I18nProvider locale={locale}>{children}</I18nProvider></body>
    </html>
  );
}
