import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MEMORY_STATE_EVENT,
  parseMemoryCommandPayload,
  parseMemoryStateEvent,
  SETTING_DEFINITIONS,
} from '../../packages/contracts/src/index';
import { createPluginCapabilities } from '../../apps/base/src/kernel/capabilities';
import { latestMigrationVersion } from '../../packages/store/src/db';
import { createMemoryStore, MEMORY_STORE_SERVICE, openStore } from '../../packages/store/src/index';
import { findSecrets, redact } from '../../packages/redact/index.mjs';
const migrationsDir = fileURLToPath(new URL('../../packages/store/migrations', import.meta.url));
const { default: applyMemoryPlugin } = await import('../../plugins/memory/server/index.mjs');
const { composeFirstMessage, shareAcrossGroups, loadRules, memoryStorageGroupId, checkCapacity } =
  await import('../../plugins/memory/state.mjs');

const FAKE_KEY = `sk-${'TESTABC'}${'DEF123456'}`;
const tempDirs: string[] = [];
let clock = 1_700_000_000_000;

function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'm11-memory-unit-'));
  // 测试出来就不删：Windows 下 DatabaseSync 的句柄释放是异步的，立刻 rmSync 会间歇 EPERM。
  const store = openStore(join(dir, 'memory.db'), migrationsDir);
  const memory = createMemoryStore(store, {
    redact,
    findSecrets,
    now: () => {
      clock += 1;
      return clock;
    },
  });
  return { store, memory };
}

afterEach(() => {
  // 临时库由系统临时目录托管，本用例不强制删，避免 Windows 句柄竞态。
  tempDirs.splice(0);
});

describe('M11 迁移与包导出', () => {
  it('006 迁移建出两张 STRICT 表，默认值正确', () => {
    const { store } = makeStore();
    const tables = store.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'memory_%' ORDER BY name",
      )
      .all()
      .map((row) => (row as { name: string }).name);
    expect(tables).toEqual(['memory_blocks', 'memory_changes']);
    expect(store.db.prepare('PRAGMA user_version').get()).toEqual({
      user_version: latestMigrationVersion(migrationsDir),
    });
    const columns = store.db.prepare("PRAGMA table_info('memory_blocks')").all() as {
      name: string;
      dflt_value: string | null;
    }[];
    expect(columns.find((column) => column.name === 'limit_bytes')?.dflt_value).toBe('8192');
    expect(columns.find((column) => column.name === 'limit_lines')?.dflt_value).toBe('200');
    expect(MEMORY_STORE_SERVICE).toBe('memory:store');
  });
});

describe('M11 共享与隔离', () => {
  it('共享设置下同一成员在两个群里读到同一块', () => {
    const { memory } = makeStore();
    const settings = { 'memory.shareAcrossGroups': true };
    expect(shareAcrossGroups(settings)).toBe(true);
    const key = memoryStorageGroupId('member', 'group-a', settings);
    const write = memory.write({
      scope: 'member',
      groupId: key,
      memberId: 'u-1',
      label: 'profile',
      content: '跨群共享的私有记忆',
      expectedVersion: 0,
    });
    expect(write.ok).toBe(true);
    expect(memory.read('member', key, 'u-1', 'profile')?.content).toBe('跨群共享的私有记忆');
    expect(memoryStorageGroupId('member', 'group-b', settings)).toBe(key);
    expect(memory.read('member', key, 'u-1', 'profile')?.content).toBe(
      memory.read('member', memoryStorageGroupId('member', 'group-b', settings), 'u-1', 'profile')
        ?.content,
    );
  });

  it('隔离设置下同一成员在两个群里各存一块', () => {
    const { memory } = makeStore();
    const settings = { 'memory.shareAcrossGroups': false };
    expect(shareAcrossGroups(settings)).toBe(false);
    const keyA = memoryStorageGroupId('member', 'group-a', settings);
    const keyB = memoryStorageGroupId('member', 'group-b', settings);
    expect(keyA).not.toBe(keyB);
    memory.write({
      scope: 'member',
      groupId: keyA,
      memberId: 'u-1',
      label: 'profile',
      content: 'A 群记忆',
      expectedVersion: 0,
    });
    memory.write({
      scope: 'member',
      groupId: keyB,
      memberId: 'u-1',
      label: 'profile',
      content: 'B 群记忆',
      expectedVersion: 0,
    });
    expect(memory.read('member', keyA, 'u-1', 'profile')?.content).toBe('A 群记忆');
    expect(memory.read('member', keyB, 'u-1', 'profile')?.content).toBe('B 群记忆');
  });

  it('存储键和插件的 memoryStorageGroupId 对齐：成员共享给空串、隔离给群号、群记忆给群号', () => {
    const { memory } = makeStore();
    const cases = [
      { scope: 'member', shareAcrossGroups: true, expected: '' },
      { scope: 'member', shareAcrossGroups: false, expected: 'group-a' },
      { scope: 'group', shareAcrossGroups: true, expected: 'group-a' },
      { scope: 'group', shareAcrossGroups: false, expected: 'group-a' },
    ] as const;
    for (const { scope, shareAcrossGroups: share, expected } of cases) {
      const fromStore = memory.storageGroupId(scope, 'group-a', share);
      const fromPlugin = memoryStorageGroupId(scope, 'group-a', {
        'memory.shareAcrossGroups': share,
      });
      expect(fromStore).toBe(expected);
      expect(fromStore).toBe(fromPlugin);
    }
  });
});

describe('M11 勾选加载与首句拼装', () => {
  const groupBlocks = [{ content: '群记忆一段' }];
  const memberBlocks = [{ content: '私有记忆一段' }];
  const rulesText = '记忆仓库规则第一段';

  it('勾选时首句按规则、群记忆、私有记忆、任务正文排序并带分隔行', () => {
    const settings = { 'memory.loadRules': true };
    expect(loadRules(settings)).toBe(true);
    const text = composeFirstMessage({
      settings,
      rulesText,
      groupBlocks,
      memberBlocks,
      taskText: '做任务',
    });
    const positions = [
      text.indexOf('—— 以下是记忆仓库规则文本 ——'),
      text.indexOf('—— 以下是群记忆 ——'),
      text.indexOf('—— 以下是成员私有记忆 ——'),
      text.indexOf('—— 以下是任务正文 ——'),
    ];
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
    expect(text).toContain(rulesText);
  });

  it('不勾选时首句没有规则文本，也没有规则标题', () => {
    const settings = { 'memory.loadRules': false };
    expect(loadRules(settings)).toBe(false);
    const text = composeFirstMessage({
      settings,
      rulesText,
      groupBlocks,
      memberBlocks,
      taskText: '做任务',
    });
    expect(text).not.toContain(rulesText);
    expect(text).not.toContain('—— 以下是记忆仓库规则文本 ——');
    expect(text).toContain('—— 以下是群记忆 ——');
    expect(text).toContain('—— 以下是任务正文 ——');
  });
});

describe('M11 打码与落盘复查', () => {
  it('含假密钥的内容写入后落盘文本无该串任一连续 4 字符且出现 redact 标记', () => {
    const { store, memory } = makeStore();
    const result = memory.write({
      scope: 'group',
      groupId: 'g-1',
      memberId: '',
      label: 'note',
      content: `密钥是 ${FAKE_KEY}，别贴出来`,
      expectedVersion: 0,
      actor: 'u-1',
    });
    expect(result.ok).toBe(true);
    expect(result.block?.content).toContain('«redacted');
    const row = store.db
      .prepare('SELECT content FROM memory_blocks WHERE id = ?')
      .get(result.block!.id) as { content: string };
    for (let index = 0; index + 4 <= FAKE_KEY.length; index += 1) {
      expect(row.content.includes(FAKE_KEY.slice(index, index + 4))).toBe(false);
    }
    expect(row.content).toContain('«redacted');
    expect(findSecrets(row.content)).toEqual([]);
  });
});

describe('M11 容量与并发版本', () => {
  it('超过 80% 时 warn 为真，超上限写入被拒并说清超了多少', () => {
    const { memory } = makeStore();
    const near = 'x'.repeat(6600);
    const write = memory.write({
      scope: 'group',
      groupId: 'g-2',
      memberId: '',
      label: 'big',
      content: near,
      expectedVersion: 0,
      limitBytes: 8192,
      limitLines: 200,
    });
    expect(write.ok).toBe(true);
    expect(memory.capacity(write.block!.id)).toMatchObject({
      usedBytes: 6600,
      limitBytes: 8192,
      warn: true,
    });
    const tooBig = 'y'.repeat(8200);
    const rejected = memory.write({
      scope: 'group',
      groupId: 'g-2',
      memberId: '',
      label: 'too-big',
      content: tooBig,
      expectedVersion: 0,
      limitBytes: 8192,
      limitLines: 200,
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.code).toBe('memory-capacity-exceeded');
    expect(rejected.exceededBytes).toBe(8);
    expect(rejected.error).toContain('字节超出 8');
    expect(checkCapacity('a\nb', 10, 1)).toMatchObject({ ok: false, exceededLines: 1 });
  });

  it('版本对不上的写入被拒，库里内容和版本不变', () => {
    const { memory } = makeStore();
    const first = memory.write({
      scope: 'group',
      groupId: 'g-3',
      memberId: '',
      label: 'versioned',
      content: '第一版',
      expectedVersion: 0,
    });
    expect(first.ok).toBe(true);
    const conflict = memory.write({
      scope: 'group',
      groupId: 'g-3',
      memberId: '',
      label: 'versioned',
      content: '被覆盖的坏版本',
      expectedVersion: 99,
    });
    expect(conflict.ok).toBe(false);
    expect(conflict.code).toBe('memory-version-conflict');
    expect(conflict.current?.version).toBe(1);
    expect(conflict.current?.content).toBe('第一版');
    expect(memory.get(first.block!.id)).toMatchObject({ version: 1, content: '第一版' });
  });
});

describe('M11 改动日志与撤销', () => {
  it('每次写入记一条，撤销一次回到前一版并也记一条', () => {
    const { memory } = makeStore();
    const first = memory.write({
      scope: 'group',
      groupId: 'g-4',
      memberId: '',
      label: 'undo',
      content: '原文',
      expectedVersion: 0,
      actor: 'a',
    });
    const second = memory.write({
      scope: 'group',
      groupId: 'g-4',
      memberId: '',
      label: 'undo',
      content: '改后',
      expectedVersion: 1,
      actor: 'b',
    });
    expect(first.ok && second.ok).toBe(true);
    expect(memory.changes(second.block!.id)).toHaveLength(2);
    const undone = memory.undo(second.block!.id, 'c', second.block!.version);
    expect(undone.ok).toBe(true);
    expect(undone.block?.content).toBe('原文');
    expect(memory.changes(second.block!.id)).toHaveLength(3);
    expect(memory.changes(second.block!.id).at(-1)?.version).toBe(undone.block?.version);
  });
});

describe('M11 契约与设置', () => {
  it('规则文本路径是设置项，默认空值，不在代码里写死路径', () => {
    const definition = SETTING_DEFINITIONS.find((item) => item.key === 'memory.rulesPath');
    expect(definition).toMatchObject({ group: '记忆', kind: 'string', defaultValue: '' });
    expect(definition?.aliases.length).toBeGreaterThanOrEqual(3);
  });

  it('状态事件保留写、撤销、容量与失败字段，命令只收已声明操作', () => {
    const { memory } = makeStore();
    const write = memory.write({
      scope: 'group',
      groupId: 'g-event',
      memberId: '',
      label: 'note',
      content: '正文',
      expectedVersion: 0,
    });
    const block = write.block!;
    const changes = memory.changes(block.id);
    const event = {
      type: MEMORY_STATE_EVENT,
      pluginId: 'memory',
      state: {
        op: 'write',
        block,
        blocks: [block],
        changes,
        capacity: memory.capacity(block.id)!,
      },
    };
    expect(parseMemoryStateEvent(event)?.state.block?.id).toBe(block.id);
    expect(
      parseMemoryStateEvent({
        ...event,
        state: { ...event.state, block: { ...block, version: '1' } },
      }),
    ).toBeNull();
    expect(parseMemoryCommandPayload({ op: 'write', content: '正文' })).toMatchObject({
      op: 'write',
      content: '正文',
    });
    expect(parseMemoryCommandPayload({ op: 'delete' })).toBeNull();
  });

  it('项目资料事件只保留普通文件、只读标记和路径，不接收正文或可写标志', () => {
    const event = {
      type: MEMORY_STATE_EVENT,
      pluginId: 'memory',
      state: {
        op: 'listFiles',
        blocks: [],
        changes: [],
        files: [{ name: '规则.md', path: 'D:/资料/规则.md', readOnly: true }],
        filesTruncated: false,
        rulesPath: 'D:/资料/规则.md',
      },
    };
    expect(parseMemoryStateEvent(event)?.state.files?.[0]?.readOnly).toBe(true);
    expect(parseMemoryCommandPayload({ op: 'listFiles', path: 'D:/别的目录' })).toEqual({
      op: 'listFiles',
    });
    expect(
      parseMemoryStateEvent({
        ...event,
        state: { ...event.state, files: [{ ...event.state.files[0], readOnly: false }] },
      }),
    ).toBeNull();
  });
});

describe('M11 插件命令接线', () => {
  it('listFiles 只列配置目录第一层普通文件，list 也带同一份只读资料', async () => {
    const { memory } = makeStore();
    const dir = mkdtempSync(join(tmpdir(), 'm11-project-files-'));
    const rulesPath = join(dir, '规则.md');
    writeFileSync(rulesPath, '规则正文不随列表返回', 'utf8');
    writeFileSync(join(dir, '偏好.md'), '偏好正文', 'utf8');
    mkdirSync(join(dir, '私有子目录'));
    writeFileSync(join(dir, '私有子目录', '秘密.md'), '不展开', 'utf8');
    const values: Record<string, unknown> = {
      'memory.rulesPath': rulesPath,
      'memory.shareAcrossGroups': false,
    };
    let listener: ((payload: Record<string, unknown>) => void) | undefined;
    const states: Record<string, unknown>[] = [];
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
    listener!({ op: 'listFiles' });
    await expect.poll(() => states.at(-1)?.['op']).toBe('listFiles');
    const listed = states.at(-1)!;
    expect(listed['files']).toHaveLength(2);
    expect(listed['files']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: '偏好.md', readOnly: true }),
        expect.objectContaining({ name: '规则.md', readOnly: true }),
      ]),
    );
    expect(JSON.stringify(listed)).not.toContain('规则正文不随列表返回');
    expect(JSON.stringify(listed)).not.toContain('秘密.md');

    listener!({ op: 'list' });
    await expect.poll(() => states.at(-1)?.['op']).toBe('list');
    expect(states.at(-1)).toMatchObject({ op: 'list', files: listed['files'] });
    values['memory.rulesPath'] = join(dir, '不存在.md');
    listener!({ op: 'listFiles' });
    await expect.poll(() => states.at(-1)?.['op']).toBe('listFiles');
    expect(states.at(-1)).toMatchObject({ op: 'listFiles', code: 'memory-rules-path-missing' });
    listener!({ op: 'list' });
    await expect.poll(() => states.at(-1)?.['op']).toBe('list');
    expect(states.at(-1)).toMatchObject({ op: 'list', files: [] });
    expect(states.at(-1)?.['filesError']).toEqual(expect.any(String));
    expect(states.at(-1)?.['blocks']).toEqual([]);

    values['memory.rulesPath'] = dir;
    listener!({ op: 'listFiles' });
    await expect.poll(() => states.at(-1)?.['op']).toBe('listFiles');
    expect(states.at(-1)?.['files']).toHaveLength(2);
    expect(JSON.stringify(states.at(-1))).not.toContain('私有子目录');

    values['memory.rulesPath'] = '../越界';
    listener!({ op: 'listFiles' });
    await expect.poll(() => states.at(-1)?.['op']).toBe('listFiles');
    expect(states.at(-1)).toMatchObject({ op: 'listFiles', code: 'memory-rules-path-invalid' });
  });

  it('撤销也校验版本，陈旧操作不回到旧内容', async () => {
    const { memory } = makeStore();
    let listener: ((payload: Record<string, unknown>) => void) | undefined;
    const states: Record<string, unknown>[] = [];
    await applyMemoryPlugin({
      [MEMORY_STORE_SERVICE]: memory,
      'settings:service': { all: () => ({ values: {} }) },
      on: (_type: string, handler: (payload: Record<string, unknown>) => void) => {
        listener = handler;
        return () => undefined;
      },
      effect: (register: () => () => void) => register(),
      emit: (_type: string, payload: { state: Record<string, unknown> }) =>
        states.push(payload.state),
    });
    listener!({
      op: 'write',
      scope: 'group',
      groupId: 'g',
      label: 'n',
      content: '第一版',
      expectedVersion: 0,
    });
    const block = states.at(-1)!['block'] as { id: string };
    listener!({
      op: 'write',
      scope: 'group',
      groupId: 'g',
      label: 'n',
      content: '第二版',
      expectedVersion: 1,
    });
    listener!({ op: 'undo', blockId: block.id, expectedVersion: 1 });
    expect(states.at(-1)).toMatchObject({ op: 'undo', code: 'memory-version-conflict' });
    expect((states.at(-1)!['current'] as { content: string }).content).toBe('第二版');
    expect(memory.get(block.id)?.content).toBe('第二版');
  });

  it('保存后自动同步已打码记忆，同步失败不回滚记忆；体检报重复和路径问题', async () => {
    const { memory } = makeStore();
    const dir = mkdtempSync(join(tmpdir(), 'm11-memory-sync-'));
    const syncDirectory = join(dir, '客户端');
    const clientHome = join(dir, '客户端根');
    const skillsDirectory = join(dir, '技能源');
    mkdirSync(join(clientHome, '.claude'), { recursive: true });
    mkdirSync(join(skillsDirectory, 'demo'), { recursive: true });
    writeFileSync(join(skillsDirectory, 'demo', 'SKILL.md'), '# 技能', 'utf8');
    writeFileSync(join(clientHome, '.claude', 'CLAUDE.md'), '用户原有规则\n', 'utf8');
    const values: Record<string, unknown> = {
      'memory.syncEnabled': true,
      'memory.syncDirectory': syncDirectory,
      'memory.syncClients': ['claude'],
      'memory.clientHome': clientHome,
      'memory.syncSkills': true,
      'memory.skillsDirectory': skillsDirectory,
      'memory.loadRules': true,
      'memory.rulesPath': '',
    };
    let listener: ((payload: Record<string, unknown>) => void) | undefined;
    const states: Record<string, unknown>[] = [];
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
    listener!({
      op: 'write',
      scope: 'group',
      groupId: 'g-sync',
      label: '偏好',
      content: '回复用中文',
      expectedVersion: 0,
      requestId: 'memory-test-1',
    });
    await expect.poll(() => states.at(-1)?.['sync']).toMatchObject({ status: 'synced' });
    expect(states.at(-1)?.['requestId']).toBe('memory-test-1');
    const synced = readFileSync(join(syncDirectory, '风-记忆同步.md'), 'utf8');
    expect(synced).toContain('回复用中文');
    expect(synced).toContain('由风自动生成');
    const clientFile = readFileSync(join(clientHome, '.claude', 'CLAUDE.md'), 'utf8');
    expect(clientFile).toContain('用户原有规则');
    expect(clientFile).toContain('<!-- feng:memory:start -->');
    // 便签只留在风-记忆同步.md，客户端文件不再写便签正文。
    expect(clientFile).not.toContain('回复用中文');
    expect(readFileSync(join(clientHome, '.claude', 'skills', 'demo', 'SKILL.md'), 'utf8')).toBe(
      '# 技能',
    );
    listener!({ op: 'clients' });
    await expect.poll(() => states.at(-1)?.['op']).toBe('clients');
    expect(states.at(-1)?.['clients']).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'claude', installed: true, selected: true }),
        expect.objectContaining({ id: 'codex', installed: false, selected: false }),
      ]),
    );

    listener!({
      op: 'write',
      scope: 'group',
      groupId: 'g-sync',
      label: '重复偏好',
      content: '回复用中文',
      expectedVersion: 0,
      requestId: 'memory-test-2',
    });
    await expect.poll(() => states.at(-1)?.['requestId']).toBe('memory-test-2');
    // 每种回包都带回请求编号：记忆页按编号认领回包，list、capacity 和出错的回包以前漏带过。
    for (const payload of [
      { op: 'list', requestId: 'memory-test-list' },
      { op: 'capacity', blockId: 'no-such-block', requestId: 'memory-test-capacity' },
      { op: 'no-such-op', requestId: 'memory-test-bad' },
    ]) {
      listener!(payload);
      await expect.poll(() => states.at(-1)?.['requestId']).toBe(payload.requestId);
    }
    listener!({ op: 'health' });
    await expect.poll(() => states.at(-1)?.['op']).toBe('health');
    expect(states.at(-1)?.['health']).toMatchObject({
      summary: { errors: 1, warnings: 1 },
    });
    const issues = (states.at(-1)?.['health'] as { issues: readonly unknown[] }).issues;
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'memory-duplicate', severity: 'warning' }),
        expect.objectContaining({ code: 'memory-rules-path-missing', severity: 'error' }),
      ]),
    );

    values['memory.syncDirectory'] = '../越界';
    listener!({
      op: 'write',
      scope: 'group',
      groupId: 'g-sync',
      label: '仍然保存',
      content: '同步失败也不能丢',
      expectedVersion: 0,
    });
    await expect.poll(() => states.at(-1)?.['sync']).toMatchObject({ status: 'error' });
    expect(memory.read('group', 'g-sync', '', '仍然保存')?.content).toBe('同步失败也不能丢');
  });

  it('Magpie 没开不读；开了只读待确认建议，不返回来源原话也不写回 Magpie', async () => {
    const { memory } = makeStore();
    const dir = mkdtempSync(join(tmpdir(), 'm11-magpie-'));
    tempDirs.push(dir);
    const indexPath = join(dir, 'index.json');
    writeFileSync(
      indexPath,
      JSON.stringify({
        files: {
          'a.md': {
            memory: {
              id: 'm1',
              text: '先查缓存再查数据库',
              kind: 'rule',
              scope: 'global',
              why: '重复结论',
              updated: '2026-11-29',
              status: 'candidate',
              sources: [{ quote: '不该回传的原话' }],
            },
          },
          'b.md': { memory: { id: 'm2', text: '已生效规则', status: 'active' } },
        },
      }),
      'utf8',
    );
    let listener: ((payload: Record<string, unknown>) => void) | undefined;
    const states: Record<string, unknown>[] = [];
    const values: Record<string, unknown> = { 'memory.magpieIndexPath': indexPath };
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
    // 设置里没开：点「检查」也不读 Magpie 的文件。
    listener!({ op: 'magpieCandidates' });
    await expect.poll(() => states.at(-1)?.['op']).toBe('magpieCandidates');
    expect(states.at(-1)?.['code']).toBe('memory-magpie-off');
    expect(states.at(-1)?.['magpie']).toBeUndefined();

    values['memory.magpieEnabled'] = true;
    listener!({ op: 'magpieCandidates' });
    await expect.poll(() => states.at(-1)?.['magpie']).toBeDefined();
    expect(states.at(-1)?.['magpie']).toEqual([
      {
        id: 'm1',
        text: '先查缓存再查数据库',
        kind: 'rule',
        scope: 'global',
        why: '重复结论',
        updated: '2026-11-29',
      },
    ]);
    expect(JSON.stringify(states.at(-1))).not.toContain('不该回传的原话');
  });

  it('给派活的新对话第一条：什么都没带上给 null；设置现读，勾上规则、写了群记忆就带上', async () => {
    const { memory } = makeStore();
    const values: Record<string, unknown> = {
      'memory.loadRules': false,
      'memory.rulesPath': 'D:/记忆/通用记忆.md',
      'memory.shareAcrossGroups': false,
    };
    const provided = new Map<string, unknown>();
    let listener: ((payload: Record<string, unknown>) => void) | undefined;
    await applyMemoryPlugin(
      {
        [MEMORY_STORE_SERVICE]: memory,
        'settings:service': { all: () => ({ values }) },
        'memory:rules': (path: string) =>
          path === 'D:/记忆/通用记忆.md' ? '先说结论再讲原因' : '',
        on: (_type: string, handler: (payload: Record<string, unknown>) => void) => {
          listener = handler;
          return () => undefined;
        },
        effect: (register: () => () => void) => {
          register();
          return () => undefined;
        },
        emit: () => undefined,
      },
      {
        provide: (name: string, value: unknown) => {
          provided.set(name, value);
          return { dispose: () => undefined };
        },
      },
    );
    const service = provided.get('compose') as {
      firstMessage(input: Record<string, unknown>): string | null;
    };
    const ask = () =>
      service.firstMessage({ groupId: 'g1', memberId: 'feng', taskText: '做这件活' });
    // 没勾规则、也没有便签：派活照发原话，不平白多出分隔行。
    expect(ask()).toBeNull();

    // 设置是插件起来之后才改的（第一次打开接上「我的」就是这样），也要按改后的拼。
    values['memory.loadRules'] = true;
    const withRules = ask();
    expect(withRules).toContain('先说结论再讲原因');
    expect(withRules).toContain('做这件活');

    values['memory.loadRules'] = false;
    listener!({
      op: 'write',
      scope: 'group',
      groupId: 'g1',
      label: '口径',
      content: '这个群的结论写进周报',
      expectedVersion: 0,
      actor: 'u-1',
    });
    const withBlock = ask();
    expect(withBlock).toContain('这个群的结论写进周报');
    expect(withBlock).not.toContain('先说结论再讲原因');
    expect(
      service.firstMessage({ groupId: '别的群', memberId: 'feng', taskText: '做这件活' }),
    ).toBeNull();
  });

  it('从设置拿规则路径、读假文件拼首句，写后能撤销', async () => {
    const { memory } = makeStore();
    const dir = mkdtempSync(join(tmpdir(), 'm11-rules-'));
    tempDirs.push(dir);
    const rulesPath = join(dir, 'rules.md');
    writeFileSync(rulesPath, '规则来自注入文件', 'utf8');

    let listener: ((payload: Record<string, unknown>) => void) | undefined;
    const states: Record<string, unknown>[] = [];
    const ctx = {
      [MEMORY_STORE_SERVICE]: memory,
      'settings:service': {
        all: () => ({
          values: {
            'memory.loadRules': true,
            'memory.rulesPath': rulesPath,
            'memory.shareAcrossGroups': false,
          },
        }),
      },
      'memory:rules': (path: string) => (path === rulesPath ? '规则来自注入文件' : ''),
      on: (_type: string, handler: (payload: Record<string, unknown>) => void) => {
        listener = handler;
        return () => undefined;
      },
      effect: (register: () => () => void) => {
        register();
        return () => undefined;
      },
      emit: (_type: string, payload: { state: Record<string, unknown> }) => {
        states.push(payload.state);
      },
    };
    await applyMemoryPlugin(ctx);
    expect(typeof listener).toBe('function');

    listener!({
      op: 'write',
      scope: 'group',
      groupId: 'g-cli',
      label: 'note',
      content: '第一版',
      expectedVersion: 0,
      actor: 'u-1',
    });
    const written = states.at(-1)!;
    expect(written['op']).toBe('write');
    const block = written['block'] as { id: string; version: number };

    listener!({ op: 'compose', scope: 'group', groupId: 'g-cli', taskText: '做任务' });
    expect(states.at(-1)!['composition']).toContain('规则来自注入文件');
    // 回包要对得上记忆状态的契约（带 changes），不然在基座那一层就被当成格式不对丢掉。
    expect(
      parseMemoryStateEvent({ type: MEMORY_STATE_EVENT, pluginId: 'memory', state: states.at(-1) }),
    ).not.toBeNull();

    listener!({ op: 'undo', blockId: block.id, expectedVersion: block.version, actor: 'u-2' });
    expect(states.at(-1)!['block']).toMatchObject({ content: '' });
    expect(states.at(-1)!['change']).toMatchObject({ actor: 'u-2' });
  });
});
