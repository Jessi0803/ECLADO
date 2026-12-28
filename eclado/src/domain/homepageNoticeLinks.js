export const HOMEPAGE_NOTICE_LINK_MAX_LENGTH = 2048;
const storefrontOrigin = 'https://ecladotaiwan.com';
const storefrontWwwOrigin = 'https://www.ecladotaiwan.com';

// An empty link uses the storefront default. null means the supplied link is invalid.
export function normalizeHomepageNoticeHref(value, currentOrigin = globalThis.location?.origin) {
  if (value == null) return '';
  if (typeof value !== 'string') return null;
  const input = value.trim();
  if (!input) return '';
  if (input.length > HOMEPAGE_NOTICE_LINK_MAX_LENGTH || /[\\\u0000-\u0020\u007f]/.test(input)
    || input.startsWith('//') || (!input.startsWith('/') && !/^https?:\/\//i.test(input))) return null;

  let url;
  try {
    url = new URL(input, storefrontOrigin);
  } catch {
    return null;
  }
  if (![storefrontOrigin, storefrontWwwOrigin, currentOrigin].includes(url.origin) || url.username || url.password) return null;

  const path = url.pathname + url.search + url.hash;
  // An absolute URL with a double-slash path must not become a network-path reference.
  return /^\/(?:\/|%2f|%5c)/i.test(path) || path.length > HOMEPAGE_NOTICE_LINK_MAX_LENGTH ? null : path;
}
