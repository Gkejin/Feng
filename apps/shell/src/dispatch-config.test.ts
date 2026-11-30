import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acquireDispatchLock,
  cleanupDispatchTempFiles,
  DEFAULT_DISPATCH_CONFIG_PATH,
  DISPATCH_CONFIG_DESCRIPTION,
  dispatchConfigPath,
  defaultDispatchConfigText,
  ensureDispatchConfig,
  nextRestText,
  patchDispatchMember,
  readDispatchConfig,
  readDispatchQuota,
  writeDispatchSnapshot,
} from './dispatch-config';
import { dispatchQuotaStamp } from '@feng/contracts';

type Config = Record<string, unknown> & {
  ['派活名额']: { ['成员']: Record<string, unknown>[] };
};
function parseConfig(text: string): Config {
  return JSON.parse(text) as Config;
}

function withoutRegistrySection(text: string): string {
  const lines = text.split('\n');
  let start = -1;
  let depth = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (start < 0 && /"\s*成员注册表\s*"\s*:/.test(line)) start = index;
    if (start >= 0) {
      depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
      if (depth === 0) {
        return lines.filter((_, item) => item < start || item > index).join('\n');
      }
    }
  }
  return text;
}

const SAMPLE = `{
  "说明": "别动我",
  "派活名额": {
    "成员": [
      {
        "名称": "风",
        "上限": 1,
        "锁前缀": "派命令行子代理-风-"
      },
      {
        "名称": "Marvis",
        "上限": 2,
        "锁前缀": "pai-marvis-"
      }
    ]
  },
  "测试用": { "claude": { "程序": "x" } }
}
`.replace(/\n/g, '\r\n');

let root: string;
let file: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 's09r3-'));
  file = join(root, '派活配置.json');
  writeFileSync(file, SAMPLE, 'utf8');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('路径', () => {
  it('默认指向通用记忆分支的派活配置', () => {
    expect(DEFAULT_DISPATCH_CONFIG_PATH).toContain('派活配置.json');
    expect(dispatchConfigPath({})).toBe(DEFAULT_DISPATCH_CONFIG_PATH);
  });
  it('可用环境变量换成临时副本', () => {
    expect(dispatchConfigPath({ FENG_DISPATCH_CONFIG: file })).toBe(file);
    expect(dispatchConfigPath({ FENG_DISPATCH_CONFIG: '  ' })).toBe(DEFAULT_DISPATCH_CONFIG_PATH);
  });
});

describe('读配置', () => {
  it('旧配置五名成员默认在岗，坏值不覆盖默认', () => {
    const view = readDispatchConfig(file);
    expect(view.duty).toEqual({
      claude: true,
      codex: true,
      antigravity: true,
      feng: true,
      marvis: true,
    });
    const raw = SAMPLE.replace(
      '"说明": "别动我",',
      '"说明": "别动我", "成员注册表": { "在岗": { "codex": false, "风": "坏值" } },',
    );
    writeFileSync(file, raw, 'utf8');
    const saved = readDispatchConfig(file);
    expect(saved.duty?.['codex']).toBe(false);
    expect(saved.duty?.['feng']).toBe(true);
  });

  it('读到两家上限，没配休息就不给默认值', () => {
    const view = readDispatchConfig(file, new Date(2026, 10, 23, 10, 0).getTime());
    expect(view.error).toBe('');
    expect(view.members.map((m) => [m.name, m.limit])).toEqual([
      ['风', 1],
      ['Marvis', 2],
    ]);
    expect(view.members.every((m) => !m.restEnabled && m.nextRest === '')).toBe(true);
  });

  it('配了休息就出下次起止', () => {
    const raw = SAMPLE.replace(
      '"上限": 1,',
      '"上限": 1, "休息": { "首次": "2026-11-23 01:30", "每隔分钟": 120, "休息分钟": 30 },',
    );
    writeFileSync(file, raw, 'utf8');
    const view = readDispatchConfig(file, new Date(2026, 10, 23, 2, 0).getTime());
    expect(view.members[0]?.restEnabled).toBe(true);
    expect(view.members[0]?.restFirst).toBe('01:30');
    expect(view.members[0]?.restEvery).toBe(120);
    expect(view.members[0]?.restDuration).toBe(30);
    expect(view.members[0]?.nextRest).toBe('03:30 到 04:00');
  });

  it('文件不在或读坏了不返回全部在岗', () => {
    expect(readDispatchConfig(join(root, '没有.json')).duty).toBeNull();
    writeFileSync(file, '{坏掉的 json', 'utf8');
    expect(readDispatchConfig(file).duty).toBeNull();
  });

  it('文件不在或读坏了给原因，不给默认值', () => {
    expect(readDispatchConfig(join(root, '没有.json')).error).toContain('文件不在');
    writeFileSync(file, '{坏掉的 json', 'utf8');
    expect(readDispatchConfig(file).error).toContain('读坏了');
    writeFileSync(file, '{}', 'utf8');
    expect(readDispatchConfig(file).error).toContain('派活名额.成员');
  });

  it('上限不是正整数就显示原因，不猜数字', () => {
    writeFileSync(file, SAMPLE.replace('"上限": 1,', '"上限": 0,'), 'utf8');
    const view = readDispatchConfig(file);
    expect(view.members[0]?.limit).toBeNull();
    expect(view.members[0]?.note).toContain('正整数');
  });
});

describe('并发写保护', () => {
  it('写前拿锁，别人占用时重试一次；一直占用就不写', () => {
    const calls: string[] = [];
    let opens = 0;
    const occupied = (): never => {
      const error = new Error('正被别人写') as Error & { code?: string };
      error.code = 'EEXIST';
      throw error;
    };
    const fd = acquireDispatchLock(file, {
      openSync: () => {
        calls.push('open');
        opens += 1;
        return opens === 1 ? occupied() : 9;
      },
      sleep: () => calls.push('sleep'),
      closeSync: () => calls.push('close'),
      unlinkSync: () => calls.push('unlink'),
      attempts: 2,
    });
    expect(fd).toBe(9);
    expect(calls).toEqual(['open', 'sleep', 'open']);
    expect(
      acquireDispatchLock(file, {
        openSync: occupied,
        sleep: () => undefined,
        closeSync: () => undefined,
        unlinkSync: () => undefined,
        attempts: 2,
      }),
    ).toBeNull();
    const spy = vi.fn(occupied);
    void spy;
  });
});

describe('写盘安全', () => {
  it('写盘先 fsync 再改名，启动时清掉残留临时文件', () => {
    const calls: string[] = [];
    writeDispatchSnapshot(file, '{}', {
      openSync: () => 7,
      writeFileSync: () => calls.push('write'),
      fsyncSync: () => calls.push('fsync'),
      closeSync: () => calls.push('close'),
      renameSync: () => calls.push('rename'),
      existsSync: () => false,
      unlinkSync: () => calls.push('unlink'),
      now: () => 1,
      pid: 1,
    });
    expect(calls).toEqual(['write', 'fsync', 'close', 'rename']);
    const stale1 = join(root, '.派活配置.1.1.tmp');
    const stale2 = join(root, '.派活配置.2.2.tmp');
    const keep = join(root, '别的文件.tmp');
    writeFileSync(stale1, 'x');
    writeFileSync(stale2, 'x');
    writeFileSync(keep, 'x');
    expect(cleanupDispatchTempFiles(root)).toBe(2);
    expect(existsSync(stale1)).toBe(false);
    expect(existsSync(stale2)).toBe(false);
    expect(existsSync(keep)).toBe(true);
  });
});

describe('配置说明', () => {
  it('缺说明时补上谁写、怎么读和并发上限口径', () => {
    const compact = JSON.stringify({
      派活名额: { 成员: [{ 名称: '风', 上限: 1 }] },
    });
    writeFileSync(file, compact, 'utf8');
    const view = patchDispatchMember(file, { name: '风', limit: 2 });
    expect(view.error).toBe('');
    const rawDescription = parseConfig(readFileSync(file, 'utf8'))['说明'];
    const description = typeof rawDescription === 'string' ? rawDescription : '';
    expect(description).toContain(DISPATCH_CONFIG_DESCRIPTION);
    expect(description).toContain('成员设置页会写这个文件');
    expect(description).toContain('派活照这里的并发上限、休息时段和在岗挡活');
    expect(description).toContain('并发上限');
  });
});

describe('写配置', () => {
  it('写在岗状态只改注册表，重启读取保持', () => {
    const view = patchDispatchMember(file, { name: 'Codex', duty: false });
    expect(view.error).toBe('');
    expect(view.duty?.['codex']).toBe(false);
    expect(readDispatchConfig(file).duty?.['codex']).toBe(false);
    const parsed = parseConfig(readFileSync(file, 'utf8'));
    expect(parsed['派活名额']['成员'][0]?.['上限']).toBe(1);
    expect(parsed['测试用']).toEqual({ claude: { 程序: 'x' } });
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('\r\n');
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
    expect(text.endsWith('\r\n')).toBe(true);
    expect(text).toContain('"说明": "别动我"');
  });

  it('读不到配置只回原因，不再预加读不到前缀', () => {
    const missing = join(root, '没有.json');
    expect(readDispatchConfig(missing).error).not.toContain('读不到派活配置：');
    rmSync(file);
    const view = patchDispatchMember(file, { name: 'Codex', duty: false });
    expect(view.error).not.toBe('');
    expect(view.error).not.toContain('读不到派活配置：');
  });

  it('紧凑 JSON 插入在岗段后仍能解析并保留原字段', () => {
    const compact = JSON.stringify({
      说明: '紧凑',
      派活名额: { 成员: [{ 名称: '风', 上限: 1 }] },
    });
    writeFileSync(file, compact, 'utf8');
    const view = patchDispatchMember(file, { name: 'Codex', duty: false });
    expect(view.error).toBe('');
    const parsed = parseConfig(readFileSync(file, 'utf8'));
    expect(parsed['说明']).toBe('紧凑');
    expect(parsed['派活名额']['成员'][0]?.['上限']).toBe(1);
    expect((parsed as Record<string, unknown>)['成员注册表']).toMatchObject({
      在岗: { codex: false },
    });
  });

  it('在岗状态按原文行尾重排，保留字段和末尾换行状态', () => {
    const before = readFileSync(file, 'utf8');
    const view = patchDispatchMember(file, { name: 'Codex', duty: false });
    expect(view.error).toBe('');
    const after = readFileSync(file, 'utf8');
    const parsedAfter = parseConfig(after);
    expect(parsedAfter['说明']).toBe('别动我');
    expect(parsedAfter['派活名额']).toEqual(parseConfig(before)['派活名额']);
    expect(parsedAfter['测试用']).toEqual({ claude: { 程序: 'x' } });
    expect(after.replace(/\r\n/g, '')).not.toContain('\n');
    expect(after.endsWith('\r\n')).toBe(true);
  });

  it('混合行尾只按多数派，目标块外正文逐字节不变', () => {
    const lf = SAMPLE.replace(/\r\n/g, '\n');
    const marker = '  "测试用": { "claude": { "程序": "x" } }';
    const registry = [
      '  "成员注册表": {',
      '    "在岗": {',
      '      "codex": true',
      '    }',
      '  },',
    ].join('\r\n');
    const at = lf.indexOf(marker);
    const before = lf.slice(0, at).replace(/\n/g, '\r\n') + registry + '\n' + lf.slice(at);
    writeFileSync(file, before, 'utf8');
    const view = patchDispatchMember(file, { name: 'Codex', duty: false });
    expect(view.error).toBe('');
    const after = readFileSync(file, 'utf8');
    expect(after).toContain(marker + '\n}');
    expect(withoutRegistrySection(after)).toBe(withoutRegistrySection(before));
  });

  it('加入执行成员写稳定编号并默认上限 1', () => {
    const view = patchDispatchMember(file, {
      name: 'Qoder',
      addExecutionMember: { id: 'qoder', label: 'Qoder' },
    });
    expect(view.error).toBe('');
    expect(view.members.map((member) => [member.id, member.name, member.limit])).toContainEqual([
      'qoder',
      'Qoder',
      1,
    ]);
    const parsed = parseConfig(readFileSync(file, 'utf8'));
    expect(parsed['派活名额']['成员'][2]).toMatchObject({ 编号: 'qoder', 上限: 1 });
  });

  it('紧凑 JSON 也能加入执行成员', () => {
    const compact = JSON.stringify({
      说明: '紧凑',
      派活名额: { 成员: [{ 名称: '风', 上限: 4 }] },
    });
    writeFileSync(file, compact, 'utf8');
    const view = patchDispatchMember(file, {
      name: '假成员',
      addExecutionMember: { id: 'fake-member', label: '假成员' },
    });
    expect(view.error).toBe('');
    expect(parseConfig(readFileSync(file, 'utf8'))['派活名额']['成员'][1]).toMatchObject({
      编号: 'fake-member',
      上限: 1,
    });
  });

  it('移出辅助蜂群只写标记，撤销后原上限和休息都回来', () => {
    patchDispatchMember(file, {
      name: '风',
      rest: { enabled: true, first: '09:15', every: 90, duration: 20 },
    });
    const removed = patchDispatchMember(file, { name: '风', removeExecutionMember: true });
    expect(removed.error).toBe('');
    expect(removed.members.some((member) => member.id === 'feng')).toBe(false);
    const restored = patchDispatchMember(file, { name: '风', restoreExecutionMember: true });
    expect(restored.error).toBe('');
    expect(restored.members.find((member) => member.id === 'feng')).toMatchObject({
      limit: 1,
      restEnabled: true,
      restEvery: 90,
      restDuration: 20,
    });
  });

  it('动态成员移出后可从候选重新加回', () => {
    patchDispatchMember(file, {
      name: '假成员',
      addExecutionMember: { id: 'fake-member', label: '假成员' },
    });
    expect(
      patchDispatchMember(file, {
        name: '假成员',
        id: 'fake-member',
        removeExecutionMember: true,
      }).members.some((member) => member.id === 'fake-member'),
    ).toBe(false);
    const added = patchDispatchMember(file, {
      name: '假成员',
      addExecutionMember: { id: 'fake-member', label: '假成员' },
    });
    expect(added.error).toBe('');
    expect(added.members.find((member) => member.id === 'fake-member')?.limit).toBe(1);
  });

  it('外部写入在第二次读取前发生时会基于最新文本重写', () => {
    const external = SAMPLE.replace('"说明": "别动我"', '"说明": "别处刚改过"');
    let reads = 0;
    const view = patchDispatchMember(
      file,
      { name: 'Codex', duty: false },
      Date.now(),
      null,
      {},
      () => {
        reads++;
        if (reads === 1) {
          writeFileSync(file, external, 'utf8');
          return external;
        }
        return readFileSync(file, 'utf8');
      },
    );
    expect(view.error).toBe('');
    expect(parseConfig(readFileSync(file, 'utf8'))['说明']).toBe('别处刚改过');
    expect(view.duty?.['codex']).toBe(false);
  });

  it('在岗状态坏值和不支持的成员不写', () => {
    const before = readFileSync(file, 'utf8');
    expect(patchDispatchMember(file, { name: 'Haiku', duty: false }).error).toContain('不支持');
    expect(patchDispatchMember(file, { name: 'Codex', duty: 'false' } as never).error).toContain(
      '必须是开或关',
    );
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('紧凑 JSON 改上限后仍可解析且只改目标值', () => {
    const compact = JSON.stringify({
      说明: '紧凑',
      派活名额: {
        成员: [
          { 名称: '风', 上限: 4 },
          { 名称: 'Marvis', 上限: 2 },
        ],
      },
    });
    writeFileSync(file, compact, 'utf8');
    const view = patchDispatchMember(file, { name: '风', limit: 2 });
    expect(view.error).toBe('');
    expect(parseConfig(readFileSync(file, 'utf8'))['派活名额']['成员'][0]?.['上限']).toBe(2);
    expect(parseConfig(readFileSync(file, 'utf8'))['派活名额']['成员'][1]?.['上限']).toBe(2);
  });

  it('改上限只动那一项，其余原样', () => {
    const view = patchDispatchMember(file, { name: '风', limit: 3 });
    expect(view.error).toBe('');
    expect(view.members[0]?.limit).toBe(3);
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('"说明": "别动我"');
    expect(text).toContain('"锁前缀": "派命令行子代理-风-"');
    expect(text).toContain('"上限": 2');
    expect(text).toMatch(/"名称": "风",\s*"上限": 3/);
    expect(text.endsWith('\n')).toBe(true);
  });

  it.each([
    { label: '02:00', hour: 2, minute: 0, nextRest: '09:15 到 09:35' },
    { label: '08:00', hour: 8, minute: 0, nextRest: '09:15 到 09:35' },
    { label: '23:30', hour: 23, minute: 30, nextRest: '11-24 00:15 到 11-24 00:35' },
  ])('打开定时休息写入三个框，并算出下次（本地 $label）', ({ hour, minute, nextRest }) => {
    const view = patchDispatchMember(
      file,
      { name: 'Marvis', rest: { enabled: true, first: '09:15', every: 90, duration: 20 } },
      new Date(2026, 10, 23, hour, minute).getTime(),
    );
    expect(view.error).toBe('');
    expect(view.members[1]?.restEnabled).toBe(true);
    expect(view.members[1]?.restFirst).toBe('09:15');
    expect(view.members[1]?.restEvery).toBe(90);
    expect(view.members[1]?.restDuration).toBe(20);
    expect(view.members[1]?.nextRest).toBe(nextRest);
    const parsed = parseConfig(readFileSync(file, 'utf8'));
    const rest = parsed['派活名额']['成员'][1]!['休息'] as Record<string, unknown>;
    expect(typeof rest['首次']).toBe('string');
    expect(String(rest['首次'])).toBe('2026-11-23 09:15');
    expect(rest['每隔分钟']).toBe(90);
    expect(rest['休息分钟']).toBe(20);
  });

  it('关掉定时休息只删休息，其它字段不动', () => {
    patchDispatchMember(file, {
      name: '风',
      rest: { enabled: true, first: '01:30', every: 120, duration: 30 },
    });
    const view = patchDispatchMember(file, { name: '风', rest: { enabled: false } });
    expect(view.error).toBe('');
    expect(view.members[0]?.restEnabled).toBe(false);
    const parsed = parseConfig(readFileSync(file, 'utf8'));
    expect(parsed['派活名额']['成员'][0]!['休息']).toBeUndefined();
    expect(parsed['派活名额']['成员'][0]!['锁前缀']).toBe('派命令行子代理-风-');
    expect(parsed['说明']).toBe('别动我');
  });

  it('坏数字、不支持成员、坏文件都不写', () => {
    const before = readFileSync(file, 'utf8');
    expect(patchDispatchMember(file, { name: '风', limit: 0 }).error).toContain('正整数');
    expect(
      patchDispatchMember(file, {
        name: '风',
        rest: { enabled: true, first: '09:00', every: 10, duration: 20 },
      }).error,
    ).toContain('短于');
    expect(patchDispatchMember(file, { name: 'Qoder', limit: 2 }).error).toContain('不支持');
    expect(readFileSync(file, 'utf8')).toBe(before);
    writeFileSync(file, '{坏', 'utf8');
    expect(patchDispatchMember(file, { name: '风', limit: 2 }).error).toContain('没写');
  });

  it('写完不留临时文件', () => {
    patchDispatchMember(file, { name: '风', limit: 4 });
    expect(readFileSync(file, 'utf8')).toContain('"上限": 4');
    expect(readFileSync(file, 'utf8')).not.toContain('.tmp');
  });
});

describe('下次休息算法', () => {
  const now = new Date(2026, 10, 23, 1, 45).getTime();
  it('休息中说结束与下次', () => {
    expect(nextRestText('2026-11-23 01:30', 120, 30, new Date(2026, 10, 23, 1, 45).getTime())).toBe(
      '03:30 到 04:00',
    );
  });
  it('跨午夜带日期', () => {
    expect(
      nextRestText('2026-11-23 01:30', 120, 30, new Date(2026, 10, 23, 23, 50).getTime()),
    ).toBe('11-24 01:30 到 11-24 02:00');
  });
  it('非法数字报错', () => {
    expect(() => nextRestText('2026-11-23 01:30', 0, 30, now)).toThrow();
  });
});

describe('派活要的名额：上限、休息、在岗', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), `pa-${process.env['FENG_TEST_RUN_MARKER'] ?? ''}quota-`));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('每个成员交上限和休息；移出辅助蜂群的不交；休息写坏了当没设；指纹和契约算的一样', () => {
    const file = join(dir, '派活配置.json');
    writeFileSync(
      file,
      JSON.stringify({
        派活名额: {
          成员: [
            {
              名称: '风',
              上限: 6,
              休息: { 首次: '2026-11-30 12:00', 每隔分钟: 120, 休息分钟: 30 },
            },
            { 名称: 'Marvis', 上限: 0, 休息: { 首次: '12:00', 每隔分钟: 60, 休息分钟: 10 } },
            { 名称: 'Qwen', 编号: 'qwen', 上限: 1 },
            { 名称: '旧成员', 编号: 'old', 上限: 1 },
          ],
        },
        成员注册表: { 在岗: { marvis: false }, 移出辅助蜂群: ['old'] },
      }),
    );
    const quota = readDispatchQuota(file);
    expect(quota?.members).toEqual({
      feng: { limit: 6, rest: { first: '2026-11-30 12:00', everyMinutes: 120, restMinutes: 30 } },
      marvis: { limit: null, rest: null },
      qwen: { limit: 1, rest: null },
    });
    expect(quota?.duty['marvis']).toBe(false);
    expect(quota?.duty['feng']).toBe(true);
    expect(quota?.stamp).toBe(dispatchQuotaStamp(quota!.members, quota!.duty));
  });

  it('文件不在、读坏了、没有成员表都给 null，派活照默认上限', () => {
    expect(readDispatchQuota(join(dir, '没有.json'))).toBeNull();
    const broken = join(dir, '坏的.json');
    writeFileSync(broken, '{ 不是 JSON');
    expect(readDispatchQuota(broken)).toBeNull();
    const empty = join(dir, '空的.json');
    writeFileSync(empty, '{}');
    expect(readDispatchQuota(empty)).toBeNull();
  });

  it('第一次打开建默认配置：风和 Marvis 各 2、都在岗；已经有的一个字不动', () => {
    const file = join(dir, '派活配置.json');
    expect(ensureDispatchConfig(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(defaultDispatchConfigText());
    const view = readDispatchConfig(file);
    expect(view.error).toBe('');
    expect(view.members.map((member) => [member.name, member.limit])).toEqual([
      ['风', 2],
      ['Marvis', 2],
    ]);
    expect(readDispatchQuota(file)?.members).toEqual({
      feng: { limit: 2, rest: null },
      marvis: { limit: 2, rest: null },
    });
    writeFileSync(file, '{"派活名额":{"成员":[]}}');
    expect(ensureDispatchConfig(file)).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('{"派活名额":{"成员":[]}}');
    expect(existsSync(join(dir, '派活配置.json'))).toBe(true);
  });
});
