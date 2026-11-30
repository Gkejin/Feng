import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const E2E_DIR = join(__dirname, '..', 'e2e');

/**
 * 示例插件只在 launchApp({ samplePanel: true }) 时装。用例发 sample/ 开头的假信号却没装它，
 * 跑起来只会报「插件 sample-panel 不在清单里」（2026-11-27 wake-lock.spec 从 11-24 起一直这样红着）。
 */
describe('发示例插件假信号的 e2e 都装了示例面板', () => {
  it('用 sample/ 事件的用例文件里有 samplePanel: true', () => {
    const missing = readdirSync(E2E_DIR)
      .filter((name) => name.endsWith('.spec.ts'))
      .filter((name) => {
        const text = readFileSync(join(E2E_DIR, name), 'utf8');
        return (
          /firePluginTestEvent\(\s*['"`]sample\//u.test(text) && !/samplePanel:\s*true/u.test(text)
        );
      });
    expect(missing).toEqual([]);
  });
});
