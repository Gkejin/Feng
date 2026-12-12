import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');

/**
 * Playwright 起 Electron 要靠 --inspect 连上主进程。出包关了 EnableNodeCliInspectArguments 熔丝，
 * 直接拿产物测会一直等不到调试口、用例全部超时（2026-11-27 产物用例 7 条全挂，11-26 加进来起就没过过）。
 */
describe('产物用例跟出包熔丝对得上', () => {
  it('出包关了调试熔丝时，产物用例在副本上打开它，不碰给人用的产物', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      build: { electronFuses: { enableNodeCliInspectArguments: boolean } };
    };
    const script = readFileSync(join(ROOT, 'scripts', 'verify-e2e-product.mjs'), 'utf8');
    if (pkg.build.electronFuses.enableNodeCliInspectArguments) return;
    expect(script).toMatch(/copyTree\(unpacked, copyDir/u);
    expect(script).toMatch(/\[FuseV1Options\.EnableNodeCliInspectArguments\]:\s*true/u);
    expect(script).toMatch(/flipFuses\(exePath,/u);
    expect(script).toMatch(/const exePath = join\(copyDir, exeName\)/u);
  });

  // 用例都从管道起、带着标准输入输出；只有双击没有。2026-11-27 体验版一双击就崩，产物用例全绿。
  it('产物验收先照双击的样子打开一次，结果算进总的过没过', () => {
    const script = readFileSync(join(ROOT, 'scripts', 'verify-e2e-product.mjs'), 'utf8');
    expect(script).toMatch(/check-double-click-launch\.mjs'\), exePath\]/u);
    expect(script).toMatch(/doubleClickStatus === 0/u);
  });

  // 双击走资源管理器，环境是上一个终端带进来的；不清干净会写真实开始菜单、数据和私人派活配置。
  it('双击检查在副本下隔离开始菜单、数据、风的家和派活配置，并关掉真成员与真通知', () => {
    const script = readFileSync(join(ROOT, 'scripts', 'verify-e2e-product.mjs'), 'utf8');
    expect(script).toMatch(/const doubleClickEnv = \{ \.\.\.process\.env \}/u);
    for (const name of ['FENG_DATA_DIR', 'FENG_HOME', 'FENG_DISPATCH_CONFIG']) {
      expect(script).toContain(`delete doubleClickEnv['${name}'];`);
    }
    expect(script).toMatch(/const startMenuDir = join\(copyRoot, '开始菜单'\)/u);
    expect(script).toContain("doubleClickEnv['FENG_START_MENU_DIR'] = startMenuDir;");
    expect(script).toContain("doubleClickEnv['FENG_E2E_FAKE_MEMBERS'] = '1';");
    expect(script).toContain("doubleClickEnv['FENG_MARVIS_FAKE'] = '1';");
    expect(script).toContain("doubleClickEnv['FENG_TEST_NOTIFY'] = '1';");
    expect(script).toMatch(/env: doubleClickEnv, stdio: 'inherit'/u);
  });
});
