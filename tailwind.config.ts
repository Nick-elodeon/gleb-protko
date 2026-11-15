import type { Config } from "tailwindcss";

/** Gleb Protko design tokens. `primary` follows the active business (CSS var --accent). */
export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        stone: { DEFAULT: "#F4F5F2", 2: "#ECEEE9", 3: "#E2E5DF" },
        ink: { DEFAULT: "#1D2126", 2: "#3A4047", 950: "#121519", 900: "#1D2126", 800: "#2A3036", 700: "#3A4047", 600: "#4E555D" },
        polar: { DEFAULT: "#1E6FD9", soft: "#E6F0FC", ice: "#5ED0E6" },
        home: { DEFAULT: "#3D6B52", soft: "#E6EFE9", linen: "#C9B89A" },
        primary: { DEFAULT: "rgb(var(--accent) / <alpha-value>)", soft: "rgb(var(--accent) / 0.08)" },
        /* Поверхности: называем по роли, не по цвету (SPEC §8.1) */
        surface: { DEFAULT: "#F4F5F2", raised: "#FFFFFF", sunken: "#ECEEE9" },
        overlay: "rgb(29 33 38 / 0.3)",
        /* Цвет ИИ: только ✦ и рамка AISuggestion. #6A4BC4 на #F1EDFA ≈ 5.6:1 */
        ai: { DEFAULT: "#6A4BC4", soft: "#F1EDFA" },
        /* Риск — псевдонимы статусных цветов, чтобы ApprovalCard от них не зависела */
        risk: { low: "#2E8B6A", mid: "#B87C12", high: "#C8473B" },
        line: "#E2E4DF",
        muted: "#5A6068",
        ok: "#2E8B6A",
        warn: "#B87C12",
        bad: "#C8473B",
        info: "#4B5BA8",
      },
      fontFamily: {
        sans: ["var(--font-onest)", "system-ui", "sans-serif"],
        display: ["var(--font-onest)", "system-ui", "sans-serif"],
      },
      /* Радиусы: 6 чипы · 10 поля/кнопки · 12 карточки · 18 панели и листы */
      borderRadius: { chip: "6px", field: "10px", xl: "12px", "2xl": "18px", panel: "18px" },
      boxShadow: {
        pop: "0 12px 32px -8px rgba(29,33,38,0.18), 0 2px 6px rgba(29,33,38,0.06)",
        sheet: "-16px 0 40px -12px rgb(29 33 38 / 0.18)",
      },
      /* Типографика: 12 метки · 13 подписи · 14 основной · 15 h2 · 17 заголовок панели · 20 заголовок сущности */
      fontSize: { label: ["12px", "16px"], caption: ["13px", "18px"], panel: ["17px", "24px"], entity: ["20px", "28px"] },
      /* Слои: 10 sticky · 30 FAB · 40 Sheet и нижняя навигация · 50 меню · 60 диалог · 70 тост */
      zIndex: { sticky: "10", fab: "30", sheet: "40", menu: "50", "sheet-phone": "55", dialog: "60", toast: "70" },
      transitionDuration: { fast: "150ms", panel: "200ms" },
      width: { sheet: "720px" },
      maxWidth: { sheet: "720px" },
    },
  },
  plugins: [],
} satisfies Config;
