import type { MetadataRoute } from "next";

/** The panel installs on a phone («На экран Домой»): own window, own icon, opens on the inbox. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Gleb Protko", short_name: "Gleb Protko", description: "Панель управления Polar Recovery Club и HomeStory",
    start_url: "/inbox", scope: "/", display: "standalone", background_color: "#F4F5F2", theme_color: "#F4F5F2", lang: "ru",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
