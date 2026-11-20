import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { initLocale } from "@/i18n/server";
import { I18nProvider } from "@/i18n/provider";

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

export const metadata: Metadata = { title: "Gleb Protko", description: "Панель управления Polar Recovery Club и HomeStory" };
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#F4F5F2" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await initLocale();
  return (
    <html lang={locale} className={onest.variable}>
      <body className="font-sans antialiased"><I18nProvider locale={locale}>{children}</I18nProvider></body>
    </html>
  );
}
