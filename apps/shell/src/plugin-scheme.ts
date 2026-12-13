const PLUGIN_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export const PLUGIN_SCHEME = 'plugin';
const RESOURCE_PREFIX = '/client/';

export function pluginOrigin(pluginId: string): string | null {
  return PLUGIN_ID_PATTERN.test(pluginId) ? `${PLUGIN_SCHEME}://${pluginId}` : null;
}

export function isPluginOrigin(origin: string, pluginId: string): boolean {
  return pluginOrigin(pluginId) === origin;
}

interface SchemeRegistration {
  readonly scheme: string;
  readonly privileges: { standard: boolean; secure: boolean; supportFetchAPI: boolean };
}

export function pluginSchemePrivileges(): SchemeRegistration[] {
  return [
    {
      scheme: PLUGIN_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true },
    },
  ];
}

/** 把 plugin://<id>/client/... 映射成基座的白名单路径；越界一律拒绝。 */
export function parsePluginResourcePath(url: string, expectedPluginId?: string): string | null {
  if (
    url.includes('..') ||
    /%2e/i.test(url) ||
    url.includes('\\') ||
    /%5c/i.test(url) ||
    url.includes('\0') ||
    /%00/i.test(url)
  ) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== `${PLUGIN_SCHEME}:` ||
    !PLUGIN_ID_PATTERN.test(parsed.host) ||
    (expectedPluginId !== undefined && parsed.host !== expectedPluginId) ||
    !parsed.pathname.startsWith(RESOURCE_PREFIX) ||
    parsed.pathname === RESOURCE_PREFIX
  ) {
    return null;
  }
  const rest = parsed.pathname.slice(RESOURCE_PREFIX.length);
  if (
    rest
      .split('/')
      .some(
        (segment) => segment === '' || segment === '.' || segment === '..' || segment.includes(':'),
      )
  ) {
    return null;
  }
  return `/plugins/${parsed.host}${RESOURCE_PREFIX}${rest}${parsed.search}`;
}
