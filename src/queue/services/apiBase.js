// The one place the backend URL is decided. Set VITE_API_URL at build time
// (e.g. http://10.90.4.2:5000). Without it: localhost in dev, and in a
// production build the page's own origin (works when /api is proxied).
const configuredBase = import.meta.env.VITE_API_URL;

if (!configuredBase && import.meta.env.PROD) {
  console.warn("VITE_API_URL was not set at build time; using this page's origin for the API.");
}

const defaultBase = import.meta.env.DEV
  ? "http://localhost:5000"
  : window.location.origin;

export const API_BASE_URL = String(
  configuredBase || defaultBase
).replace(/\/+$/, "");

export const API_URL = `${API_BASE_URL}/api`;

export function brandingMediaUrl(url, kind, version) {
  if (!url || !/^https:\/\/firebasestorage\.googleapis\.com\//i.test(url)) return url;
  const suffix = kind === 'loginBackground' ? 'background' : 'logo';
  return `${API_URL}/branding/media/${suffix}${version ? `?v=${encodeURIComponent(version)}` : ''}`;
}
