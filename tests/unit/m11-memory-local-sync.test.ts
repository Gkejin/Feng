import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { MEMORY_STATE_EVENT, parseMemoryStateEvent } from '../../packages/contracts/src/index';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { createMemoryStore, MEMORY_STORE_SERVICE, openStore } from '../../packages/store/src/index';
import { findSecrets, redact } from '../../packages/redact/index.mjs';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const { default: applyMemoryPlugin } = await import('../../plugins/memory/server/index.mjs');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

async function harness() {
  const dir = mkdtempSync(join(tmpdir(), 'm11-memory-local-'));
  tempDirs.push(dir);
  const clientHome = join(dir, 'clients');
  const source = join(dir, 'skills-source');
  mkdirSync(join(clientHome, '.claude'), { recursive: true });
  mkdirSync(source, { recursive: true });
  const store = openStore(join(dir, 'memory.db'), migrationsDir);
  const memory = createMemoryStore(store, { redact, findSecrets });
  const values: Record<string, unknown> = {
    'memory.syncEnabled': true,
    'memory.syncDirectory': join(dir, 'sync'),
    'memory.syncClients': ['claude'],
    'memory.clientHome': clientHome,
    'memory.syncSkills': true,
    'memory.skillsDirectory': source,
  };
  const states: Record<string, unknown>[] = [];
  let listener: ((payload: Record<string, unknown>) => void) | undefined;
  await applyMemoryPlugin({
    [MEMORY_STORE_SERVICE]: memory,
    fs: createPluginCapabilities('memory', {
      pluginDir: fileURLToPath(new URL('../../plugins/memory/', import.meta.url)),
      dataDir: dir,
    }).fs,
    'settings:service': { all: () => ({ values }) },
    on: (_type: string, handler: (payload: Record<string, unknown>) => void) => {
      listener = handler;
      return () => undefined;
    },
    effect: (register: () => () => void) => register(),
    emit: (_type: string, payload: { state: Record<string, unknown> }) =>
      states.push(payload.state),
  });
  return { dir, clientHome, source, values, states, memory, store, listener: listener! };
}

async function save(
  h: Awaited<ReturnType<typeof harness>>,
  content: string,
  expectedVersion: number,
) {
  const requestId = 'save-' + h.states.length;
  h.listener({
    op: 'write',
    scope: 'group',
    groupId: 'g',
    label: '偏好',
    content,
    expectedVersion,
    requestId,
  });
  await expect.poll(() => h.states.at(-1)?.['requestId']).toBe(requestId);
  const state = h.states.at(-1)!;
  expect(
    parseMemoryStateEvent({ type: MEMORY_STATE_EVENT, pluginId: 'memory', state }),
  ).not.toBeNull();
  return state['sync'] as {
    status: string;
    steps: readonly { id: string; status: string; message: string; hint?: string }[];
  };
}

describe('M11 本机同步启动检测、技能镜像与分步结果', () => {
  it('启动 ready 就下发三个客户端的检测结果，不等面板发命令', async () => {
    const h = await harness();
    expect(h.states[0]).toMatchObject({
      op: 'ready',
      clients: [
        { id: 'claude', label: 'Claude Code', installed: true, selected: true },
        { id: 'codex', label: 'Codex CLI', installed: false, selected: false },
        {
          id: 'antigravity',
          label: 'Antigravity（桌面端和命令行）',
          installed: false,
          selected: false,
        },
        { id: 'feng', label: '风', installed: true, selected: false },
      ],
    });
    expect(h.states[0]?.['clients']).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: join(h.clientHome, '.claude') })]),
    );
    h.store.close();
  });

  it('技能内容变化整个改名镜像，只删清单标退役的技能', async () => {
    const h = await harness();
    const targetRoot = join(h.clientHome, '.claude', 'skills');
    mkdirSync(join(targetRoot, 'demo'), { recursive: true });
    mkdirSync(join(targetRoot, 'retired'), { recursive: true });
    mkdirSync(join(targetRoot, 'keep'), { recursive: true });
    writeFileSync(join(targetRoot, 'demo', 'SKILL.md'), '# 旧版', 'utf8');
    writeFileSync(join(targetRoot, 'retired', 'SKILL.md'), '# 退役', 'utf8');
    writeFileSync(join(targetRoot, 'keep', 'SKILL.md'), '# 用户技能', 'utf8');
    mkdirSync(join(h.source, 'demo'), { recursive: true });
    writeFileSync(join(h.source, 'demo', 'SKILL.md'), '# 新版', 'utf8');
    writeFileSync(
      join(h.source, '风-技能同步.json'),
      JSON.stringify({ retired: ['retired'] }),
      'utf8',
    );

    expect(await save(h, '第一版', 0)).toMatchObject({ status: 'synced' });
    expect(readFileSync(join(targetRoot, 'demo', 'SKILL.md'), 'utf8')).toBe('# 新版');
    expect(existsSync(join(targetRoot, 'retired'))).toBe(false);
    expect(readFileSync(join(targetRoot, 'keep', 'SKILL.md'), 'utf8')).toBe('# 用户技能');

    writeFileSync(join(h.source, 'demo', 'SKILL.md'), '# 第三版', 'utf8');
    expect(await save(h, '第二版', 1)).toMatchObject({ status: 'synced' });
    expect(readFileSync(join(targetRoot, 'demo', 'SKILL.md'), 'utf8')).toBe('# 第三版');
    expect(existsSync(join(targetRoot, 'keep'))).toBe(true);
    h.store.close();
  });

  it('技能步骤失败仍保留同步文件和客户端记忆两步成功', async () => {
    const h = await harness();
    h.values['memory.skillsDirectory'] = join(h.dir, '不存在技能源');
    const sync = await save(h, '记忆仍保存', 0);
    expect(sync.status).toBe('error');
    expect(sync.steps.map((step) => [step.id, step.status])).toEqual([
      ['file', 'ok'],
      ['client-memory', 'ok'],
      ['client-skills', 'failed'],
    ]);
    expect(sync.steps[2]?.message).toContain('没能同步技能');
    expect(sync.steps[2]?.message).toContain('技能源目录不存在');
    expect(sync.steps[2]?.hint).toContain('重新选择');
    expect(readFileSync(join(h.dir, 'sync', '风-记忆同步.md'), 'utf8')).toContain('记忆仍保存');
    // 便签不再写进客户端文件，只留在风-记忆同步.md 里。
    const clientFile = readFileSync(join(h.clientHome, '.claude', 'CLAUDE.md'), 'utf8');
    expect(clientFile).toContain('<!-- feng:memory:start -->');
    expect(clientFile).not.toContain('记忆仍保存');
    expect(h.memory.read('group', 'g', '', '偏好')?.content).toBe('记忆仍保存');
    h.store.close();
  });
});
