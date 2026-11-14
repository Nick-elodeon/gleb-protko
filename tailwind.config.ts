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
        ice: { 50: "#F2FAFF", 100: "#E2F4FF", 200: "#BFE6FF", 300: "#8FD3FB", 400: "#5ED0E6", 500: "#2FA8E0", 600: "#1E6FD9" },
        frost: "#EEF0EC",
        glacier: "#5ED0E6",
        fjord: "#1D2126",
        line: "#E2E4DF",
        muted: "#656B72",
        ok: "#2E8B6A",
        warn: "#B87C12",
        bad: "#C8473B",
        info: "#4B5BA8",
      },
      fontFamily: {
        sans: ["var(--font-onest)", "system-ui", "sans-serif"],
        display: ["var(--font-onest)", "system-ui", "sans-serif"],
      },
      borderRadius: { xl: "12px", "2xl": "18px" },
      boxShadow: { pop: "0 12px 32px -8px rgba(29,33,38,0.18), 0 2px 6px rgba(29,33,38,0.06)" },
    },
  },
  plugins: [],
} satisfies Config;
