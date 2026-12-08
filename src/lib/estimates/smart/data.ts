/**
 * Shipped fallback data of the smart estimate. Coefficients and thresholds live in ./rules.ts (DEFAULT_SMART_RULES, storable as
 * `EstimateRules.smart`); every sell price comes from the catalog (./catalog.ts). Only the Tkalns scan of the roman mechanism
 * matrix stays here, for when the catalog has no `roman_mech` item.
 *
 * Tkalns «Romiešu paceļamā sistēma ar slēgto kaseti, ar baltām ribām 4 mm», € ex VAT (01.08.2022): rows = height bands up to
 * 130 / 160 / … / 340 cm, columns = widths 80…300 cm. Sell = ceil(cell × tkalnsMarkup 2.42) (85/134 exact, D §2.1).
 */
export const ROMAN_WIDTHS_FALLBACK = [80, 90, 100, 110, 120, 130, 140, 150, 160, 180, 200, 220, 240, 260, 280, 300];
export const ROMAN_HEIGHTS_FALLBACK = [130, 160, 190, 220, 250, 280, 310, 340];
export const ROMAN_MATRIX_FALLBACK: number[][] = [
  [21.99, 22.99, 27.29, 28.34, 29.91, 30.97, 32.04, 36.23, 37.25, 39.95, 45.21, 47.23, 49.42, 52.01, 54.61, 59.89],
  [22.43, 23.46, 27.74, 28.87, 30.44, 31.55, 32.63, 36.85, 37.93, 40.66, 46.0, 48.12, 50.32, 52.98, 55.66, 61.0],
  [22.83, 23.9, 28.21, 29.37, 31.02, 32.1, 33.22, 37.46, 38.58, 41.37, 46.81, 48.97, 51.22, 53.93, 56.71, 62.1],
  [23.25, 26.3, 28.68, 29.89, 31.55, 32.65, 33.79, 38.07, 39.25, 42.08, 47.62, 49.83, 52.1, 54.9, 57.77, 63.23],
  [23.69, 26.8, 29.15, 30.42, 32.07, 33.24, 34.39, 38.69, 39.91, 42.79, 48.42, 50.67, 53.03, 55.89, 58.81, 64.33],
  [24.12, 27.27, 29.62, 30.92, 32.63, 33.83, 34.98, 39.27, 40.56, 43.53, 49.22, 51.51, 53.92, 56.85, 59.85, 65.46],
  [24.55, 27.78, 30.11, 31.44, 33.18, 34.43, 35.57, 39.91, 41.22, 44.24, 49.99, 52.37, 54.76, 57.81, 60.89, 66.56],
  [24.96, 28.27, 30.56, 31.95, 33.73, 35.02, 36.17, 40.53, 41.92, 44.97, 50.81, 53.21, 55.61, 58.77, 61.94, 67.67],
];
