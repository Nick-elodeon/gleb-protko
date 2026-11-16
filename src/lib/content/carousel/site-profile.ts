/** Brand profile from the brand's own website (row 56, behind `content.knowledge`): suggestions only, nothing is saved before the person confirms. */
import { fetchWeb, fetchErrorText, HTML_ACCEPT } from "./net";
import { parseBrandSiteProfile, type BrandSiteProfile } from "./evidence";
import { UserError } from "@/lib/crm/errors";

export async function fetchBrandProfile(siteUrl: string): Promise<BrandSiteProfile> {
  let url: URL;
  try { url = new URL(/^https?:\/\//iu.test(siteUrl) ? siteUrl : `https://${siteUrl}`); } catch { throw new UserError("Адрес сайта не похож на ссылку.", 422); }
  try {
    const page = await fetchWeb(url.toString(), { accept: HTML_ACCEPT, maxBytes: 2_000_000 });
    if (!page.ok) throw new UserError(`Сайт ответил ${page.status}: профиль не собрать.`, 409);
    return parseBrandSiteProfile(page.text(), page.finalUrl);
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError(fetchErrorText(e), 409);
  }
}
