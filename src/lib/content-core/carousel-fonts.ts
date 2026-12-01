/**
 * Fonts as the carousel design engine sees them (adapter over the editor's catalog, `content/editor/fonts-catalog.ts`):
 * the bundled free families, and a brand's own uploaded font, referenced in a layout by its alias `gpf-<8 hex>`.
 */
import { primaryFamily } from '../content/editor/fonts-catalog';

export { BUNDLED_FONTS, bundledFont, primaryFamily, type BundledFont } from '../content/editor/fonts-catalog';

/** The alias of a brand's own uploaded font (`gpf-…`), or undefined for a bundled / unknown family. */
export function uploadedFontAssetId(cssFamily: string | undefined): string | undefined {
  const family = primaryFamily(cssFamily);
  return family && /^gpf-[0-9a-f]{8}$/u.test(family) ? family : undefined;
}
