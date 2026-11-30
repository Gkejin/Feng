/**
 * M13 管家能力 allowlist 单测：只验固定清单和确认卡计算，不执行任何写操作。
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  ACP_TRAFFIC_DIR,
  ALLOWED_PLUGIN_IDS,
  ALLOWED_SETTING_KEYS,
  ALLOWLIST_RE,
  BUTLER_ALLOWLIST,
  BUTLER_ALLOWLIST_SERVICE,
  BUTLER_TOOL_COUNT,
  DISABLED_PLUGINS_SETTING_KEY,
  PROTECTED_PLUGIN_IDS,
  LOG_DIR,
  SETTINGS_DB_PATH,
  planConfirmation,
} from '../../plugins/butler/allowlist.mjs';
import type { ButlerConfirmationResult, ButlerTool } from '../../plugins/butler/allowlist.mjs';

const source = readFileSync(new URL('../../plugins/butler/allowlist.mjs', import.meta.url), 'utf8');

function isRejection(
  result: ButlerConfirmationResult,
): result is Extract<ButlerConfirmationResult, { ok: false }> {
  return result.ok === false;
}

function isConfirmation(
  result: ButlerConfirmationResult,
): result is Extract<ButlerConfirmationResult, { ok: true }> {
  return result.ok === true;
}

describe('管家能力 allowlist', () => {
  it('工具表条目数固定，且能被一条 grep 全量列出', () => {
    const ids = [...source.matchAll(ALLOWLIST_RE)].map((match) => match[1]);

    expect(ids).toEqual(BUTLER_ALLOWLIST.map((tool) => tool.id));
    expect(ids).toHaveLength(BUTLER_TOOL_COUNT);
    expect(ids).toHaveLength(6);
  });

  it('表是常量：冻结后运行时不能增删', () => {
    expect(Object.isFrozen(BUTLER_ALLOWLIST)).toBe(true);
    expect(BUTLER_ALLOWLIST.every((tool) => Object.isFrozen(tool))).toBe(true);
    expect(BUTLER_ALLOWLIST.every((tool) => Object.isFrozen(tool.touch))).toBe(true);
  });

  it('四项只读工具不用确认，两项写工具每次都要确认', () => {
    const readTools = BUTLER_ALLOWLIST.filter((tool) => tool.access === 'read');
    const writeTools = BUTLER_ALLOWLIST.filter((tool) => tool.access === 'write');

    expect(readTools.map((tool) => tool.id)).toEqual([
      'BUTLER-001',
      'BUTLER-002',
      'BUTLER-003',
      'BUTLER-004',
    ]);
    expect(readTools.every((tool) => tool.requiresConfirmation === false)).toBe(true);
    expect(writeTools.map((tool) => tool.id)).toEqual(['BUTLER-005', 'BUTLER-006']);
    expect(writeTools.every((tool) => tool.requiresConfirmation === true)).toBe(true);
  });

  it('只读工具列的是允许读的日志、体检、ACP 记录和设置库', () => {
    const touches = BUTLER_ALLOWLIST.filter((tool) => tool.access === 'read').flatMap((tool) =>
      tool.touch.map((item) => item.value),
    );

    expect(touches).toContain(LOG_DIR);
    expect(touches).toContain('plugins/health');
    expect(touches).toContain(ACP_TRAFFIC_DIR);
    expect(touches).toContain(SETTINGS_DB_PATH);
  });

  it('写工具列出可改的设置项组、插件组和具体路径', () => {
    const changeSetting = BUTLER_ALLOWLIST.find((tool) => tool.id === 'BUTLER-005');
    const togglePlugin = BUTLER_ALLOWLIST.find((tool) => tool.id === 'BUTLER-006');

    expect(changeSetting?.touch.map((item) => item.value)).toContain('ALLOWED_SETTING_KEYS');
    expect(changeSetting?.touch.map((item) => item.value)).toContain(SETTINGS_DB_PATH);
    expect(togglePlugin?.touch.map((item) => item.value)).toContain(DISABLED_PLUGINS_SETTING_KEY);
    expect(togglePlugin?.touch.map((item) => item.value)).toContain(SETTINGS_DB_PATH);
  });
});

describe('管家确认卡 planConfirmation', () => {
  it('改设置列出旧值、新值和具体设置库路径', () => {
    const result = planConfirmation('BUTLER-005', {
      key: 'theme',
      oldValue: 'light',
      newValue: 'dark',
    });

    expect(isConfirmation(result)).toBe(true);
    if (!isConfirmation(result)) return;
    expect(result.confirmationRequired).toBe(true);
    expect(result.settings).toHaveLength(1);
    expect(result.settings[0]?.key).toBe('theme');
    expect(result.settings[0]?.oldValueText).toBe('"light"');
    expect(result.settings[0]?.newValueText).toBe('"dark"');
    expect(result.paths).toEqual([SETTINGS_DB_PATH]);
  });

  it('开关插件把停用清单写进设置，并写明立即生效', () => {
    const result = planConfirmation('BUTLER-006', {
      pluginId: 'dispatch-rules',
      enabled: false,
      oldDisabled: [],
      newDisabled: ['dispatch-rules'],
    });

    expect(isConfirmation(result)).toBe(true);
    if (!isConfirmation(result)) return;
    expect(result.summary).toContain('立即生效');
    expect(result.settings).toEqual([
      expect.objectContaining({
        key: DISABLED_PLUGINS_SETTING_KEY,
        oldValue: [],
        newValue: ['dispatch-rules'],
      }),
    ]);
    expect(result.paths).toEqual([SETTINGS_DB_PATH]);
  });

  it('基础插件不能被停用', () => {
    for (const pluginId of PROTECTED_PLUGIN_IDS) {
      const result = planConfirmation('BUTLER-006', {
        pluginId,
        enabled: false,
        oldDisabled: [],
        newDisabled: [pluginId],
      });

      expect(isRejection(result)).toBe(true);
      if (isRejection(result)) {
        expect(result.reason).toMatch(/不能被停用|不在管家能力清单/);
      }
    }
  });

  it('清单外的工具直接拒绝', () => {
    const result = planConfirmation('BUTLER-999', { key: 'theme' });

    expect(isRejection(result)).toBe(true);
    if (!isRejection(result)) return;
    expect(result.reason).toContain('不在管家能力清单内');
  });

  it('让管家装插件会拒绝并写明原因', () => {
    const unknownTool = planConfirmation('install-plugin', { pluginId: 'feng' });
    const unknownPlugin = planConfirmation('BUTLER-006', {
      pluginId: 'feng',
      oldEnabled: false,
      enabled: true,
    });

    expect(isRejection(unknownTool)).toBe(true);
    expect(isRejection(unknownPlugin)).toBe(true);
    if (isRejection(unknownTool)) {
      expect(unknownTool.reason).toContain('不在管家能力清单内');
    }
    if (isRejection(unknownPlugin)) {
      expect(unknownPlugin.reason).toContain('不在管家能力清单内');
      expect(unknownPlugin.reason).toContain('不能开关或安装');
    }
  });

  it('改清单外的设置项会拒绝', () => {
    const result = planConfirmation('BUTLER-005', {
      key: 'secret.provider.apiKey',
      oldValue: '',
      newValue: 'x',
    });

    expect(isRejection(result)).toBe(true);
    if (!isRejection(result)) return;
    expect(result.reason).toContain('secret.provider.apiKey');
    expect(result.reason).toContain('不在管家能力清单内');
  });

  it('改设置工具不能直接改插件停用清单', () => {
    const result = planConfirmation('BUTLER-005', {
      key: DISABLED_PLUGINS_SETTING_KEY,
      oldValue: [],
      newValue: ['dispatch-rules'],
    });

    expect(isRejection(result)).toBe(true);
    if (!isRejection(result)) return;
    expect(result.reason).toContain('必须通过 BUTLER-006');
  });

  it('越出清单范围的路径、绝对路径和目录穿越会拒绝', () => {
    const outsideSetting = planConfirmation('BUTLER-005', {
      key: 'theme',
      oldValue: 'light',
      newValue: 'dark',
      paths: ['运行数据/其它/secret.json'],
    });
    const absolutePath = planConfirmation('BUTLER-006', {
      pluginId: 'dispatch-rules',
      enabled: false,
      oldDisabled: [],
      newDisabled: ['dispatch-rules'],
      paths: ['C:/Windows/win.ini'],
    });
    const traversal = planConfirmation('BUTLER-005', {
      key: 'theme',
      oldValue: 'light',
      newValue: 'dark',
      paths: ['运行数据/设置/../其它/secret.json'],
    });

    for (const result of [outsideSetting, absolutePath, traversal]) {
      expect(isRejection(result)).toBe(true);
      if (isRejection(result)) {
        expect(result.reason).toMatch(/清单内|不合法|不能写入/);
      }
    }
  });

  it('只读工具不生成确认卡', () => {
    const result = planConfirmation('BUTLER-001', {});

    expect(isRejection(result)).toBe(true);
    if (!isRejection(result)) return;
    expect(result.reason).toContain('只读工具，不需要确认卡');
  });

  it('允许的设置项与插件清单保持固定，不含密钥、命令行与服务模式', () => {
    for (const key of ALLOWED_SETTING_KEYS) {
      expect(key).not.toMatch(/key|token|secret|password/i);
      expect(key).not.toContain('command');
      expect(key).not.toBe('security.mode');
    }
    expect(ALLOWED_PLUGIN_IDS).not.toContain('acp-driver');
    expect(ALLOWED_PLUGIN_IDS).not.toContain('plugin-host');
  });
});

describe('butler:allowlist 服务', () => {
  it('list() 返回同一份固定清单，planConfirmation() 可用', () => {
    const listed: readonly ButlerTool[] = BUTLER_ALLOWLIST_SERVICE.list();

    expect(listed).toBe(BUTLER_ALLOWLIST);
    expect(
      BUTLER_ALLOWLIST_SERVICE.planConfirmation('BUTLER-005', {
        key: 'reading.lineFocus',
        oldValue: false,
        newValue: true,
      }),
    ).toMatchObject({ ok: true, toolId: 'BUTLER-005' });
  });
});
