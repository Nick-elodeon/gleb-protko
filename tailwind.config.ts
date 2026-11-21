import type { Config } from "tailwindcss";

/** Gleb Protko design tokens (SPEC §6). `primary` = ink всегда (--accent); бизнес задаёт только --brand (`brand`). */
export default {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        stone: { DEFAULT: "#F4F5F2", 2: "#ECEEE9", 3: "#E2E5DF" },
        ink: { DEFAULT: "#1D2126", 2: "#3A4047", 950: "#121519", 900: "#1D2126", 800: "#2A3036", 700: "#3A4047", 600: "#4E555D" },
        /* polar/home идут из переменных: настройка «Цвета бренда» (`lib/brand-palette.ts`) меняет только их. Значения по умолчанию — в `:root` (globals.css). */
        polar: { DEFAULT: "rgb(var(--polar) / <alpha-value>)", soft: "rgb(var(--polar-soft) / <alpha-value>)", ice: "#5ED0E6" },
        home: { DEFAULT: "rgb(var(--home) / <alpha-value>)", soft: "rgb(var(--home-soft) / <alpha-value>)", linen: "#C9B89A" },
        primary: { DEFAULT: "rgb(var(--accent) / <alpha-value>)", soft: "rgb(var(--accent) / 0.08)" },
        /* Бренд бизнеса: только полоса rail, точка и чип. Не для кнопок и текста */
        brand: { DEFAULT: "rgb(var(--brand) / <alpha-value>)", soft: "rgb(var(--brand) / 0.10)" },
        /* Поверхности: называем по роли, не по цвету (SPEC §8.1) */
        surface: { DEFAULT: "#F4F5F2", raised: "#FFFFFF", sunken: "#ECEEE9" },
        overlay: "rgb(29 33 38 / 0.3)",
        /* Цвет ИИ: только ✦ и рамка AISuggestion. #6A4BC4 на #F1EDFA ≈ 5.6:1 */
        ai: { DEFAULT: "#6A4BC4", soft: "#F1EDFA" },
        /* Риск — псевдонимы статусных цветов, чтобы ApprovalCard от них не зависела */
        risk: { low: "#2E8B6A", mid: "#B87C12", high: "#C8473B" },
        line: "#E2E4DF",
        /* Граница полей ввода и чекбоксов: 3.22:1 на белом (WCAG 1.4.11). `line` — только разделители */
        "field-line": "#8A9097",
        muted: "#5A6068",
        /* Заливка и иконка статуса: ok / warn / bad. Текст статуса: только *-text (AA) */
        ok: "#2E8B6A",
        "ok-text": "#1F7355",
        warn: "#B87C12",
        "warn-text": "#8F5F0A",
        bad: "#C8473B",
        "bad-text": "#B3362C",
        /* DEPRECATED: отдельного синего «info» нет (SPEC §6.1: «в процессе» = ink-2 + ●). Псевдоним ink-2 убрать,
           когда П2–П10 заменят text-info/bg-info (см. audit/05-requests.md). */
        info: "#3A4047",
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
      /* Шкала SPEC §6.2: display · title · h · body · small · micro. Телефонные размеры display/title — через CSS-переменные (globals.css). */
      fontSize: {
        display: ["var(--fs-display)", { lineHeight: "var(--lh-display)", fontWeight: "700" }],
        title: ["var(--fs-title)", { lineHeight: "var(--lh-title)", fontWeight: "700" }],
        h: ["17px", { lineHeight: "24px", fontWeight: "600" }],
        body: ["15px", { lineHeight: "22px" }],
        small: ["13px", { lineHeight: "18px" }],
        micro: ["12px", { lineHeight: "16px", fontWeight: "500" }],
        /* старые имена, пока их не заменили в чужих файлах */
        label: ["12px", "16px"], caption: ["13px", "18px"], panel: ["17px", "24px"], entity: ["20px", "28px"],
      },
      /* Слои: 10 sticky · 30 FAB · 40 Sheet и нижняя навигация · 50 меню · 60 диалог · 70 тост */
      zIndex: { sticky: "10", fab: "30", sheet: "40", menu: "50", "sheet-phone": "55", dialog: "60", toast: "70" },
      transitionDuration: { fast: "150ms", panel: "200ms" },
      width: { sheet: "720px" },
      maxWidth: { sheet: "720px" },
    },
  },
  plugins: [],
} satisfies Config;
