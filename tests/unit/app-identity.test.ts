import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getAppInfo } from '../../apps/shell/src/app-info';
import { APP_USER_MODEL_ID, START_MENU_SHORTCUT_FILE } from '../../apps/shell/src/start-menu';

// 应用的名字和身份串散在打包配置、窗口壳、预加载脚本和页面里，改名时漏一处就会出事：
// appId 和 AUMID 不同值，每次启动都把开始菜单入口判过期重写、通知点不回窗口；
// 标题三个来源不同值，窗口标题会闪回旧名。这里把它们钉在打包配置的 productName 和 appId 上。
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const read = (...parts: string[]) => readFileSync(join(repoRoot, ...parts), 'utf8');

interface RootPackage {
  readonly build: { readonly appId: string; readonly productName: string };
}
const { appId, productName } = (JSON.parse(read('package.json')) as RootPackage).build;

describe('应用身份处处一致', () => {
  it('AUMID 和打包配置的 appId 同值', () => {
    expect(APP_USER_MODEL_ID).toBe(appId);
  });

  it('开始菜单入口、窗口标题、页面标题、Electron 应用名都用 productName', () => {
    expect(START_MENU_SHORTCUT_FILE).toBe(`${productName}.lnk`);
    expect(getAppInfo().title).toBe(productName);
    expect(read('apps', 'shell', 'preload.ts')).toContain(
      `getAppInfo: () => ({ title: '${productName}' })`,
    );
    expect(read('apps', 'ui', 'index.html')).toContain(`<title>${productName}</title>`);
    expect(read('apps', 'shell', 'main.ts')).toContain(`app.setName('${productName}');`);
  });
});
