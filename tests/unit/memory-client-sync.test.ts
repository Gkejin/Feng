import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { createMemoryStore, openStore } from '../../packages/store/src/index';
import { findSecrets, redact } from '../../packages/redact/index.mjs';

const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const { syncMemory } = await import('../../plugins/memory/local-sync.mjs');
const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const START = '<!-- feng:memory:start -->';
const END = '<!-- feng:memory:end -->';
const CORE = '# 通用记忆\n用中文回复';
const RULE = 'AGY 规则：先给结论';

/** 用临时目录当家目录和记忆文件夹，逐字复刻记忆仓库检查门 clientSync 的核对算法。 */
function harness() {
  const dir = mkdtempSync(join(tmpdir(), 'memory-client-sync-'));
  tempDirs.push(dir);
  const home = join(dir, 'home');
  const rulesPath = join(dir, '记忆库');
  const memoryDir = join(rulesPath, '记忆');
  const ruleDir = join(memoryDir, 'AI应用专属规则');
  mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
  mkdirSync(join(home, '.claude'), { recursive: true });
  mkdirSync(ruleDir, { recursive: true });
  writeFileSync(join(memoryDir, '通用记忆.md'), CORE, 'utf8');
  writeFileSync(join(ruleDir, 'Antigravity.md'), RULE, 'utf8');
  const store = openStore(join(dir, 'memory.db'), migrationsDir);
  const memory = createMemoryStore(store, { redact, findSecrets });
  const fs = createPluginCapabilities('memory', {
    pluginDir: fileURLToPath(new URL('../../plugins/memory/', import.meta.url)),
    dataDir: dir,
  }).fs;
  const values: Record<string, unknown> = {
    'memory.clientHome': home,
    'memory.rulesPath': rulesPath,
    'memory.syncClients': ['antigravity'],
    'memory.syncEnabled': false,
    'memory.syncDirectory': '',
  };
  const sync = () => syncMemory({ fs }, memory, values);
  return { dir, home, rulesPath, memoryDir, ruleDir, values, sync, store };
}

/** 检查门算法：去 CRLF、去末尾空白，core 带一个换行，rule 不带；没规则 core 去末尾换行。 */
function expectBody(file: string, rule: string | null) {
  const start = file.indexOf(START);
  const end = file.indexOf(END);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  const block = file.slice(start + START.length, end).replace(/^\n|\n$/g, '');
  const core = CORE.replace(/\r\n/g, '\n').replace(/\s+$/u, '') + '\n';
  const r = rule === null ? '' : rule.replace(/\r\n/g, '\n').replace(/\s+$/u, '');
  expect(block).toBe(r === '' ? core.replace(/\s+$/u, '') : core + '\n' + r);
}

describe('记忆页同步到其他 AI 应用', () => {
  it('① 勾 antigravity 写 GEMINI.md，正文=通用记忆+空一行+专属规则', async () => {
    const h = harness();
    await h.sync();
    const file = readFileSync(join(h.home, '.gemini', 'config', 'GEMINI.md'), 'utf8');
    expect(file).toContain(START);
    expect(file).toContain(CORE + '\n\n' + RULE);
    expectBody(file, RULE);
    h.store.close();
  });

  it('② 取消勾选删掉托管段，段外原有内容一个字不动', async () => {
    const h = harness();
    await h.sync();
    const target = join(h.home, '.gemini', 'config', 'GEMINI.md');
    writeFileSync(target, '用户原有规则\n' + readFileSync(target, 'utf8'), 'utf8');
    h.values['memory.syncClients'] = [];
    const result = await h.sync();
    const file = readFileSync(target, 'utf8');
    expect(file).not.toContain(START);
    expect(file).not.toContain(END);
    expect(file.startsWith('用户原有规则\n')).toBe(true);
    const steps = result['steps'] as readonly { id: string; status: string; message: string }[];
    expect(steps.some((s: { message: string }) => s.message.includes('Antigravity'))).toBe(true);
    h.store.close();
  });

  it('③ 整份等于正文的旧副本只换成一份托管段，不重复', async () => {
    const h = harness();
    const target = join(h.home, '.gemini', 'config', 'GEMINI.md');
    writeFileSync(target, CORE + '\n\n' + RULE, 'utf8');
    await h.sync();
    const file = readFileSync(target, 'utf8');
    expect(file.split(START).length - 1).toBe(1);
    expectBody(file, RULE);
    expect(file.trim()).toBe(START + '\n' + (CORE + '\n\n' + RULE) + '\n' + END);
    h.store.close();
  });

  it('④ 没设同步目录、没开同步文件也照样写客户端', async () => {
    const h = harness();
    h.values['memory.syncEnabled'] = false;
    h.values['memory.syncDirectory'] = '';
    const result = await h.sync();
    expect(existsSync(join(h.home, '.gemini', 'config', 'GEMINI.md'))).toBe(true);
    const steps = result['steps'] as readonly { id: string; status: string; message: string }[];
    expect(steps.find((s: { id: string }) => s.id === 'file')?.status).toBe('skipped');
    expect(steps.find((s: { id: string }) => s.id === 'client-memory')?.status).toBe('ok');
    h.store.close();
  });

  it('⑤ 改专属规则后再同步，托管段跟着变', async () => {
    const h = harness();
    await h.sync();
    writeFileSync(join(h.ruleDir, 'Antigravity.md'), '新版规则', 'utf8');
    await h.sync();
    const file = readFileSync(join(h.home, '.gemini', 'config', 'GEMINI.md'), 'utf8');
    expect(file).toContain('新版规则');
    expect(file).not.toContain(RULE);
    expectBody(file, '新版规则');
    h.store.close();
  });

  it('⑥ 没有专属规则的客户端只写通用记忆', async () => {
    const h = harness();
    h.values['memory.syncClients'] = ['claude'];
    await h.sync();
    const file = readFileSync(join(h.home, '.claude', 'CLAUDE.md'), 'utf8');
    expect(file).toContain(START);
    expectBody(file, null);
    expect(file).not.toContain(RULE);
    h.store.close();
  });

  it('⑦ 检查门 clientSync 同一算法核对①的文件一致', async () => {
    const h = harness();
    await h.sync();
    const file = readFileSync(join(h.home, '.gemini', 'config', 'GEMINI.md'), 'utf8');
    const clientSyncBody = (text: string) => {
      const a = text.indexOf(START);
      const b = text.indexOf(END);
      const body = text.slice(a + START.length, b).replace(/^\n|\n$/g, '');
      const core = CORE.replace(/\r\n/g, '\n').replace(/\s+$/u, '') + '\n';
      const rule = RULE.replace(/\r\n/g, '\n').replace(/\s+$/u, '');
      return core + '\n' + rule === body ? body : '';
    };
    expect(clientSyncBody(file)).toBe(CORE + '\n\n' + RULE);
    expectBody(file, RULE);
    h.store.close();
  });
});
