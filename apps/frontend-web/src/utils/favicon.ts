import { apiUrl, routes } from '../lib/api';

export const DEFAULT_FAVICON_URL = '/default-favicon.svg';

export const BRANDING_FAVICON_URLS = {
  ico: apiUrl(routes.branding, { name: 'favicon.ico' }),
  icon16: apiUrl(routes.branding, { name: 'favicon-16x16.png' }),
  icon32: apiUrl(routes.branding, { name: 'favicon-32x32.png' }),
  icon48: apiUrl(routes.branding, { name: 'favicon-48x48.png' }),
  icon64: apiUrl(routes.branding, { name: 'favicon-64x64.png' }),
  appleTouch: apiUrl(routes.branding, { name: 'apple-touch-icon.png' }),
} as const;

type FaviconOptions = {
  hrefOverride?: string;
  cacheBuster?: string | number;
};

let persistedFaviconVersion: string | undefined;

const getCurrentFaviconVersion = () => {
  return persistedFaviconVersion;
};

const setCurrentFaviconVersion = (value: string | number | null | undefined) => {
  if (value === undefined || value === null) return;

  persistedFaviconVersion = String(value);
};

const setAttributeIfChanged = (element: Element, name: string, value: string | null) => {
  if (value === null) {
    if (element.hasAttribute(name)) {
      element.removeAttribute(name);
    }
    return;
  }

  if (element.getAttribute(name) !== value) {
    element.setAttribute(name, value);
  }
};

const LINK_SPECS: Array<{
  id: string;
  rel: string;
  href: string;
  type?: string;
  sizes?: string;
}> = [
  { id: 'app-favicon-ico', rel: 'icon', href: BRANDING_FAVICON_URLS.ico, type: 'image/x-icon' },
  { id: 'app-favicon-16', rel: 'icon', href: BRANDING_FAVICON_URLS.icon16, type: 'image/png', sizes: '16x16' },
  { id: 'app-favicon-32', rel: 'icon', href: BRANDING_FAVICON_URLS.icon32, type: 'image/png', sizes: '32x32' },
  { id: 'app-favicon-48', rel: 'icon', href: BRANDING_FAVICON_URLS.icon48, type: 'image/png', sizes: '48x48' },
  { id: 'app-favicon-64', rel: 'icon', href: BRANDING_FAVICON_URLS.icon64, type: 'image/png', sizes: '64x64' },
  { id: 'app-favicon-192', rel: 'icon', href: apiUrl(routes.branding, { name: 'icon-192x192.png' }), type: 'image/png', sizes: '192x192' },
  { id: 'app-favicon-512', rel: 'icon', href: apiUrl(routes.branding, { name: 'icon-512x512.png' }), type: 'image/png', sizes: '512x512' },
  { id: 'app-favicon-apple', rel: 'apple-touch-icon', href: BRANDING_FAVICON_URLS.appleTouch, type: 'image/png', sizes: '180x180' },
] as const;

const withCacheBuster = (url: string, cacheBuster?: string | number) => {
  if (cacheBuster === undefined || cacheBuster === null) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}v=${encodeURIComponent(String(cacheBuster))}`;
};

const ensureLink = (id: string) => {
  let link = document.getElementById(id) as HTMLLinkElement | null;
  if (!link) {
    link = document.createElement('link');
    link.id = id;
    document.head.appendChild(link);
  }
  return link;
};

export const applyBrandingFavicon = (options: FaviconOptions = {}) => {
  if (typeof document === 'undefined') return;

  if (options.hrefOverride === undefined) {
    setCurrentFaviconVersion(options.cacheBuster ?? getCurrentFaviconVersion());
  } else if (options.cacheBuster !== undefined && options.cacheBuster !== null) {
    setCurrentFaviconVersion(options.cacheBuster);
  }

  const cacheBuster = options.hrefOverride ? undefined : (options.cacheBuster ?? getCurrentFaviconVersion());

  for (const spec of LINK_SPECS) {
    const link = ensureLink(spec.id);
    const nextHref = options.hrefOverride ?? withCacheBuster(spec.href, cacheBuster);
    const resolvedNextHref = new URL(nextHref, document.baseURI).href;

    setAttributeIfChanged(link, 'rel', spec.rel);
    if (link.href !== resolvedNextHref) {
      link.href = nextHref;
    }

    if (options.hrefOverride) {
      setAttributeIfChanged(link, 'type', null);
    } else {
      setAttributeIfChanged(link, 'type', spec.type ?? null);
    }

    setAttributeIfChanged(link, 'sizes', spec.sizes ?? null);
  }
};

export const applyDefaultFavicon = () => {
  applyBrandingFavicon({ hrefOverride: DEFAULT_FAVICON_URL });
};
