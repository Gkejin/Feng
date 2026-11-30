export type CspSurface = 'app' | 'app-meta' | 'plugin-resource' | 'plugin-iframe';

const COMMON = [
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "img-src 'self' data:",
];

/** 三处 CSP 的单一来源：iframe 是 sandbox 独立文档，脚本只放行本来源，不内联。 */
export function buildCsp(surface: CspSurface): string {
  if (surface === 'app') {
    return [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "connect-src 'self'",
      'frame-src plugin:',
      ...COMMON,
      "frame-ancestors 'none'",
    ].join('; ');
  }
  if (surface === 'plugin-iframe') {
    return [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "connect-src 'none'",
      ...COMMON,
    ].join('; ');
  }
  // 插件资源要能被本应用 iframe 装载：既不能写 frame-ancestors 'none'，
  // meta 里的 frame-ancestors 也会被 Chromium 忽略，因此这里统一不带。
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "connect-src 'self'",
    'frame-src plugin:',
    ...COMMON,
  ].join('; ');
}

export const APP_CSP = buildCsp('app');
export const APP_META_CSP = buildCsp('app-meta');
export const PLUGIN_RESOURCE_CSP = buildCsp('plugin-resource');
export const PLUGIN_IFRAME_CSP = buildCsp('plugin-iframe');
