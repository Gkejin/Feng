import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { APP_CSP, APP_META_CSP, PLUGIN_IFRAME_CSP, PLUGIN_RESOURCE_CSP, buildCsp } from './csp';

describe('CSP 单一来源', () => {
  it('三处策略都从同一个生成器取，公共指令一致', () => {
    const app = buildCsp('app');
    const resource = buildCsp('plugin-resource');
    const iframe = buildCsp('plugin-iframe');
    expect(app).toBe(APP_CSP);
    expect(resource).toBe(PLUGIN_RESOURCE_CSP);
    expect(iframe).toBe(PLUGIN_IFRAME_CSP);
    for (const directive of [
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "img-src 'self' data:",
    ]) {
      expect(app).toContain(directive);
      expect(resource).toContain(directive);
      expect(iframe).toContain(directive);
    }
  });

  it('首页与资源路由禁内联脚本并只允许插件 iframe，iframe 脚本只放行本来源', () => {
    expect(APP_CSP).toContain("script-src 'self'");
    expect(APP_CSP).toContain('frame-src plugin:');
    expect(PLUGIN_RESOURCE_CSP).toContain("script-src 'self'");
    expect(PLUGIN_IFRAME_CSP).toContain("script-src 'self'");
    expect(PLUGIN_IFRAME_CSP).not.toContain("script-src 'unsafe-inline'");
    expect(PLUGIN_IFRAME_CSP).toContain("default-src 'none'");
  });

  it('页面 meta 与基座首页响应头同一份字符串', () => {
    const html = readFileSync(
      fileURLToPath(new URL('../../../apps/ui/index.html', import.meta.url)),
      'utf8',
    );
    expect(html).toContain(APP_META_CSP);
    expect(APP_META_CSP).toContain("default-src 'self'");
    expect(APP_META_CSP).not.toContain('frame-ancestors');
  });
});
