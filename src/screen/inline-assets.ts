// Files embedded in a picture of the plugin or sent with a code part's look.
import { assetFontFamilies, isFontAsset, type AssetMeta } from '../work/ui.ts';
import type { AssetUrl } from './css.ts';

export function workFontUrls(
  assets: Record<string, AssetMeta>,
  url: AssetUrl,
): Record<string, string> {
  const families: Record<string, string> = {};
  for (const asset of Object.values(assets)) {
    if (!isFontAsset(asset)) continue;
    const file = url(asset.id);
    if (file)
      for (const family of assetFontFamilies(asset.id)) families[family.toLowerCase()] = file;
  }
  return families;
}

export async function toDataUrl(blob: Blob): Promise<string> {
  return await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

export class Inliner {
  private urls = new Map<string, Promise<string | null>>();
  /** A data: URL for a picture or font (null when it cannot be read). */
  data(url: string, base = document.baseURI): Promise<string | null> {
    if (url.startsWith('data:')) return Promise.resolve(url);
    let abs: string;
    try {
      abs = new URL(url, base).href;
    } catch {
      return Promise.resolve(null);
    }
    let p = this.urls.get(abs);
    if (!p) {
      p = fetch(abs, { mode: 'same-origin' })
        .then(r => (r.ok ? r.blob() : null))
        .then(b => (b ? toDataUrl(b) : null))
        .catch(() => null);
      this.urls.set(abs, p);
    }
    return p;
  }
}

/** The @font-face rules (with their files inlined) for the families the copy uses. */
export async function fontCss(
  families: Set<string>,
  inliner: Inliner,
  extra: Record<string, string>,
): Promise<string> {
  const rules: string[] = [];
  const names = new Set([...families].map(name => name.toLowerCase()));
  const wanted = (family: string) => names.has(family.replace(/^["']|["']$/g, '').toLowerCase());
  for (const sheet of Array.from(document.styleSheets)) {
    let list: CSSRuleList;
    try {
      list = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of Array.from(list)) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      if (!wanted(rule.style.getPropertyValue('font-family'))) continue;
      const base = sheet.href ?? document.baseURI;
      // The bundled faces list WOFF2 first, then WOFF for the same face. Embed one working source.
      const src = rule.style.getPropertyValue('src');
      for (const m of src.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) {
        const data = await inliner.data(m[2]!, base);
        if (data) {
          rules.push(rule.cssText.replace(src, () => `url("${data}")`));
          break;
        }
      }
    }
  }
  for (const [family, url] of Object.entries(extra)) {
    if (!wanted(family)) continue;
    const data = await inliner.data(url);
    if (data) rules.push(`@font-face{font-family:"${family}";src:url("${data}")}`);
  }
  return rules.join('\n');
}
