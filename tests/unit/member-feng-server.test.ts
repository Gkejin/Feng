// 风成员插件后端：读写风的系统提示词、开关 MCP 服务器。用临时目录当风的根目录和插件数据目录；
// 假宿主的文件口照真宿主的规矩把门：数据目录默认能读写，其余目录要插件用 fs({ allow }) 声明，越界就抛错。
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GROUPS_SESSION_DELETED_EVENT } from '@feng/contracts';
import { digestOf, loadSystemPrompt } from '../../apps/风/src/system-prompt';
import { fengSessionIdOf } from '../../plugins/member-feng/agent/acp-agent.mjs';

const serverUrl = new URL('../../plugins/member-feng/server/index.mjs', import.meta.url).href;
const { default: applyMemberFeng } = (await import(serverUrl)) as {
  default: (ctx: unknown, resources: unknown) => Promise<() => void>;
};

const COMMAND_EVENT = 'member-feng/command';
const STATE_EVENT = 'member-feng/state';
const PREVIOUS_FILE = '系统提示词上一版.json';

interface Previous {
  text: string;
  chars: number;
  replacedAt: string;
  replacedBy: string;
}

interface Section {
  name: string;
  path: string;
  note?: string;
  text: string;
  chars: number;
  digest: string;
  missing?: boolean;
  defaultText?: string;
  isDefault?: boolean;
  previous?: Previous;
}

interface State {
  op: string;
  sections?: Section[];
  preview?: { text: string; chars: number; digest: string; skillIndex: string };
  mcp?: { servers: { name: string; url: string; enabled: boolean }[] };
  error?: string;
}

interface DeleteResult {
  id: string;
  ok: boolean;
  error: string;
  missing?: boolean;
}

interface FengService {
  deleteSessions(items: unknown[]): Promise<DeleteResult[]>;
}

const dirs: string[] = [];
let savedHome: string | undefined;

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function inside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target));
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..');
}

async function makeHarness(dataDir: string, extra: Record<string, unknown> = {}) {
  // 监听者可以交回 promise：发事件时等它做完，删文件这类异步活才验得准。
  const listeners = new Map<string, ((payload: unknown) => unknown)[]>();
  const states: State[] = [];
  const allowed: string[][] = [];
  const trashed: string[] = [];
  const removed: string[] = [];
  let provided: unknown = null;
  const ctx = {
    fs(scope?: { allow?: string[] }) {
      const declared = scope?.allow ?? [];
      allowed.push(declared);
      const roots = [dataDir, ...declared];
      const check = (path: string) => {
        if (!roots.some((root) => inside(root, path))) throw new Error(`越界：${path}`);
        return path;
      };
      return {
        exists: (path: string) => Promise.resolve(existsSync(check(path))),
        readText: (path: string) => Promise.resolve(readFileSync(check(path), 'utf8')),
        writeText: (path: string, text: string) => {
          writeFileSync(check(path), text, 'utf8');
          return Promise.resolve();
        },
        writeTextAtomic: (path: string, text: string) => {
          writeFileSync(check(path), text, 'utf8');
          return Promise.resolve();
        },
        list: (path: string) => Promise.resolve(readdirSync(check(path))),
        mkdir: (path: string) => {
          mkdirSync(check(path), { recursive: true });
          return Promise.resolve();
        },
        rename: (from: string, to: string) => {
          renameSync(check(from), check(to));
          return Promise.resolve();
        },
        remove: (path: string, options?: { recursive?: boolean; force?: boolean }) => {
          removed.push(check(path));
          rmSync(check(path), {
            recursive: options?.recursive ?? true,
            force: options?.force ?? false,
          });
          return Promise.resolve();
        },
        trash: (path: string) => {
          const target = check(path);
          trashed.push(target);
          // 假回收站把文件从原位挪走：真回收站也不留原文件。
          rmSync(target, { recursive: false, force: false });
          return Promise.resolve();
        },
      };
    },
    on(event: string, listener: (payload: unknown) => unknown) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return () =>
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((l) => l !== listener),
        );
    },
    emit(event: string, payload: { state: State }) {
      if (event === STATE_EVENT) states.push(payload.state);
    },
    ...extra,
  };
  const dispose = await applyMemberFeng(ctx, {
    dataDir,
    provide(name: string, service: unknown) {
      provided = name === 'service' ? service : provided;
      return { dispose: () => undefined };
    },
  });
  /** 发一条命令，等插件把状态发回来。 */
  const command = async (payload: Record<string, unknown>): Promise<State> => {
    const before = states.length;
    for (const listener of listeners.get(COMMAND_EVENT) ?? []) listener(payload);
    for (let i = 0; i < 100 && states.length === before; i += 1) {
      await new Promise((done) => setTimeout(done, 5));
    }
    const last = states.at(-1);
    if (last === undefined) throw new Error('插件没发回状态');
    return last;
  };
  /** 发一条事件给插件的监听者：监听者要做事时等它做完。 */
  const emitEvent = async (event: string, payload: unknown): Promise<void> => {
    for (const listener of listeners.get(event) ?? []) {
      await listener(payload);
    }
  };
  return {
    command,
    emitEvent,
    states,
    allowed,
    trashed,
    removed,
    provided: () => provided,
    dispose,
    listeners,
  };
}

let home = '';
let shared = '';
let dataDir = '';
const ruleFile = () => join(shared, '派活固定规矩.txt');

function writeManifest(sections: Record<string, string>[]): void {
  writeFileSync(join(home, '系统提示词.json'), JSON.stringify({ 段落: sections }), 'utf8');
}

beforeEach(() => {
  savedHome = process.env['FENG_HOME'];
  home = tempDir('feng-home-');
  shared = tempDir('feng-shared-');
  dataDir = join(tempDir('feng-data-'), '插件数据', 'member-feng');
  mkdirSync(join(home, '系统提示词', '默认'), { recursive: true });
  writeFileSync(join(home, '系统提示词', '工作方式.md'), '动手就调工具。\r\n', 'utf8');
  writeFileSync(join(home, '系统提示词', '默认', '工作方式.md'), '动手就调工具。\n', 'utf8');
  writeFileSync(join(home, '系统提示词', '默认', '派活固定规矩.txt'), '删东西进回收站。\n', 'utf8');
  writeFileSync(ruleFile(), '删东西进回收站。\n', 'utf8');
  writeManifest([
    {
      名称: '风的工作方式',
      文件: '系统提示词/工作方式.md',
      默认: '系统提示词/默认/工作方式.md',
      说明: '只有风用',
    },
    {
      名称: '派活固定规矩',
      文件: ruleFile(),
      默认: '系统提示词/默认/派活固定规矩.txt',
      说明: '两边共用',
    },
  ]);
  process.env['FENG_HOME'] = home;
});

afterEach(() => {
  if (savedHome === undefined) delete process.env['FENG_HOME'];
  else process.env['FENG_HOME'] = savedHome;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('风成员插件：系统提示词读写', () => {
  it('get 按清单顺序交回每段，带指纹、默认和风实际会发的整份', async () => {
    const harness = await makeHarness(dataDir);
    const state = await harness.command({ op: 'get' });
    expect(state.error).toBeUndefined();
    expect(state.sections?.map((s) => [s.name, s.note, s.text, s.chars, s.isDefault])).toEqual([
      ['风的工作方式', '只有风用', '动手就调工具。', 7, true],
      ['派活固定规矩', '两边共用', '删东西进回收站。', 8, true],
    ]);
    expect(state.sections?.[0]?.path).toBe(join(home, '系统提示词/工作方式.md'));
    expect(state.sections?.[0]?.digest).toBe(digestOf('动手就调工具。'));
    expect(state.sections?.some((s) => s.previous !== undefined || s.missing === true)).toBe(false);
    // 整份预览和风自己拼的逐字一致，指纹和风会话日志里的同一算法。
    const feng = loadSystemPrompt(home);
    expect(state.preview).toEqual({
      text: feng.text,
      chars: feng.text.length,
      digest: feng.digest,
      skillIndex: '',
    });
  });

  it('风的根目录有技能：整份预览接上技能索引，和风新开会话实际发的一字不差', async () => {
    mkdirSync(join(home, '技能', 'dev-manual'), { recursive: true });
    mkdirSync(join(home, '技能', '没有正文的'), { recursive: true });
    writeFileSync(
      join(home, '技能', 'dev-manual', 'SKILL.md'),
      '---\nname: dev-manual\ndescription: |\n  写代码、改代码时\n  按阶段取用。\n---\n\n# 正文\n',
      'utf8',
    );
    const harness = await makeHarness(dataDir);
    const state = await harness.command({ op: 'get' });
    const feng = loadSystemPrompt(home);
    expect(feng.text).toContain('- dev-manual：写代码、改代码时 按阶段取用。');
    expect(state.preview?.text).toBe(feng.text);
    expect(state.preview?.digest).toBe(feng.digest);
    expect(state.preview?.skillIndex).toContain('可用技能：');
    expect(state.preview?.text.endsWith(state.preview.skillIndex)).toBe(true);
  });

  it('接上了记忆文件夹：预览也列「我的」里的技能，和派活交给风后风实际拼的一字不差', async () => {
    const mine = tempDir('feng-mine-');
    mkdirSync(join(mine, '技能', 'design-manual'), { recursive: true });
    writeFileSync(
      join(mine, '技能', 'design-manual', 'SKILL.md'),
      '---\nname: design-manual\ndescription: 做设计时取用\n---\n',
      'utf8',
    );
    const harness = await makeHarness(dataDir, { 'memory:compose': { homeDir: () => mine } });
    const state = await harness.command({ op: 'get' });
    const saved = process.env['FENG_EXTRA_SKILL_DIRS'];
    process.env['FENG_EXTRA_SKILL_DIRS'] = join(mine, '技能');
    try {
      const feng = loadSystemPrompt(home);
      expect(feng.text).toContain('- design-manual：做设计时取用');
      expect(state.preview?.text).toBe(feng.text);
    } finally {
      if (saved === undefined) delete process.env['FENG_EXTRA_SKILL_DIRS'];
      else process.env['FENG_EXTRA_SKILL_DIRS'] = saved;
    }
  });

  it('get 能读到固定规矩里新增的技能包规矩，风下次拼的就是它', async () => {
    const withSkill =
      '删东西进回收站。\n写代码、改代码照编程技能包 dev-manual 做，做界面、改界面照设计技能包 design-manual 做，交回写参照了哪几节。';
    writeFileSync(ruleFile(), withSkill + '\n', 'utf8');
    const harness = await makeHarness(dataDir);
    const state = await harness.command({ op: 'get' });
    expect(state.sections?.[1]?.text).toBe(withSkill);
    expect(loadSystemPrompt(home).text).toContain('写代码、改代码照编程技能包 dev-manual 做');
  });

  it('set 改一段：写回那份文件、存下上一版，风下次新开会话读到的就是它', async () => {
    const harness = await makeHarness(dataDir);
    const state = await harness.command({
      op: 'set',
      section: '派活固定规矩',
      text: '删东西进回收站。\r\n不碰网络配置。\r\n',
    });
    expect(state.error).toBeUndefined();
    expect(readFileSync(ruleFile(), 'utf8')).toBe('删东西进回收站。\n不碰网络配置。\n');
    const rule = state.sections?.[1];
    expect(rule?.text).toBe('删东西进回收站。\n不碰网络配置。');
    expect(rule?.isDefault).toBe(false);
    expect(rule?.previous).toMatchObject({ text: '删东西进回收站。', chars: 8, replacedBy: 'set' });
    expect(Number.isNaN(Date.parse(rule?.previous?.replacedAt ?? ''))).toBe(false);
    expect(existsSync(join(dataDir, PREVIOUS_FILE))).toBe(true);
    // 风那头照同一份清单拼，读到的正是界面刚存的。
    expect(loadSystemPrompt(home).text).toBe('动手就调工具。\n\n删东西进回收站。\n不碰网络配置。');
    expect(state.preview?.text).toBe(loadSystemPrompt(home).text);
  });

  it('清单里没有的段、空正文都不写，交回人话错误', async () => {
    const harness = await makeHarness(dataDir);
    const unknown = await harness.command({ op: 'set', section: '没有这段', text: '甲' });
    expect(unknown.error).toContain('没有「没有这段」这一段');
    const empty = await harness.command({ op: 'set', section: '派活固定规矩', text: ' \r\n ' });
    expect(empty.error).toContain('正文不能为空');
    expect(readFileSync(ruleFile(), 'utf8')).toBe('删东西进回收站。\n');
  });

  it('带上的 baseDigest 和文件现在的对不上就不写，免得盖掉别处刚改的', async () => {
    const harness = await makeHarness(dataDir);
    const before = await harness.command({ op: 'get' });
    writeFileSync(ruleFile(), '主会话刚改的规矩。\n', 'utf8');
    const stale = await harness.command({
      op: 'set',
      section: '派活固定规矩',
      text: '界面里改的。',
      baseDigest: before.sections?.[1]?.digest,
    });
    expect(stale.error).toContain('被别处改过');
    expect(readFileSync(ruleFile(), 'utf8')).toBe('主会话刚改的规矩。\n');

    const fresh = await harness.command({ op: 'get' });
    const saved = await harness.command({
      op: 'set',
      section: '派活固定规矩',
      text: '界面里改的。',
      baseDigest: fresh.sections?.[1]?.digest,
    });
    expect(saved.error).toBeUndefined();
    expect(saved.sections?.[1]?.previous?.text).toBe('主会话刚改的规矩。');
  });

  it('正文没变就不动文件，也不把上一版冲掉', async () => {
    const harness = await makeHarness(dataDir);
    await harness.command({ op: 'set', section: '风的工作方式', text: '先想清楚再动手。' });
    const again = await harness.command({
      op: 'set',
      section: '风的工作方式',
      text: '先想清楚再动手。\n',
    });
    expect(again.error).toBeUndefined();
    expect(again.sections?.[0]?.previous?.text).toBe('动手就调工具。');
  });

  it('恢复默认：写回默认那份，原来的存成上一版；清单没配默认的段报错', async () => {
    const harness = await makeHarness(dataDir);
    await harness.command({ op: 'set', section: '派活固定规矩', text: '乱改的。' });
    const reset = await harness.command({ op: 'reset', section: '派活固定规矩' });
    expect(reset.error).toBeUndefined();
    expect(readFileSync(ruleFile(), 'utf8')).toBe('删东西进回收站。\n');
    expect(reset.sections?.[1]?.isDefault).toBe(true);
    expect(reset.sections?.[1]?.previous).toMatchObject({ text: '乱改的。', replacedBy: 'reset' });

    writeManifest([{ 名称: '派活固定规矩', 文件: ruleFile() }]);
    const noDefault = await harness.command({ op: 'reset', section: '派活固定规矩' });
    expect(noDefault.error).toContain('没有配默认版本');
  });

  it('回到上一版：和现在的正文对调，再点一次就回来；还没有上一版时报错', async () => {
    const harness = await makeHarness(dataDir);
    const none = await harness.command({ op: 'restore', section: '风的工作方式' });
    expect(none.error).toContain('还没有上一版');

    await harness.command({ op: 'set', section: '风的工作方式', text: '新写法。' });
    const back = await harness.command({ op: 'restore', section: '风的工作方式' });
    expect(back.sections?.[0]?.text).toBe('动手就调工具。');
    expect(back.sections?.[0]?.previous).toMatchObject({ text: '新写法。', replacedBy: 'restore' });
    const forth = await harness.command({ op: 'restore', section: '风的工作方式' });
    expect(forth.sections?.[0]?.text).toBe('新写法。');
  });

  it('清单列的文件不存在：标出 missing，整份预览跳过它', async () => {
    rmSync(ruleFile());
    const harness = await makeHarness(dataDir);
    const state = await harness.command({ op: 'get' });
    expect(state.sections?.[1]).toMatchObject({ text: '', chars: 0, digest: '', missing: true });
    expect(state.preview?.text).toBe('动手就调工具。');
  });

  it('上一版记录坏了当没有，照常读和改', async () => {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, PREVIOUS_FILE), '{坏的', 'utf8');
    const harness = await makeHarness(dataDir);
    expect((await harness.command({ op: 'get' })).error).toBeUndefined();
    const saved = await harness.command({ op: 'set', section: '风的工作方式', text: '新写法。' });
    expect(saved.sections?.[0]?.previous?.text).toBe('动手就调工具。');
  });

  it('没有清单时交回错误，不自己造清单', async () => {
    rmSync(join(home, '系统提示词.json'));
    const harness = await makeHarness(dataDir);
    const state = await harness.command({ op: 'get' });
    expect(state.error).toContain('没有 系统提示词.json');
    expect(readdirSync(home)).not.toContain('系统提示词.json');
  });

  it('只申请风的根目录、各段文件和默认文件所在目录、插件数据目录的读写口', async () => {
    const harness = await makeHarness(dataDir);
    await harness.command({ op: 'get' });
    const roots = new Set(harness.allowed.flat().map((root) => resolve(root)));
    expect([...roots].sort()).toEqual(
      [
        resolve(home),
        resolve(join(home, '系统提示词')),
        resolve(join(home, '系统提示词', '默认')),
        resolve(join(home, '技能')),
        resolve(shared),
        resolve(dataDir),
      ].sort(),
    );
  });

  it('提供服务，卸载后不再响应命令', async () => {
    const harness = await makeHarness(dataDir);
    const service = harness.provided() as Record<string, unknown> | null;
    for (const name of [
      'getSystemPrompt',
      'setSystemPromptSection',
      'resetSystemPromptSection',
      'restorePreviousSystemPromptSection',
      'getMcpServers',
      'setMcpServerEnabled',
    ]) {
      expect(typeof service?.[name]).toBe('function');
    }
    harness.dispose();
    expect(harness.listeners.get(COMMAND_EVENT) ?? []).toHaveLength(0);
  });
});

describe('风成员插件：开关 MCP 服务器', () => {
  const mcpFile = () => join(home, 'MCP服务器.json');
  const writeMcp = (servers: unknown[]) =>
    writeFileSync(mcpFile(), JSON.stringify({ 说明: '留着', servers }), 'utf8');

  it('列出每台：名字、网址、开没开，照文件里的先后', async () => {
    writeMcp([
      { name: 'deepwiki', url: 'https://mcp.deepwiki.com/mcp', enabled: false },
      { name: 'web', url: 'http://127.0.0.1:3425/mcp/web', enabled: true },
    ]);
    const harness = await makeHarness(dataDir);
    expect((await harness.command({ op: 'mcpGet' })).mcp).toEqual({
      servers: [
        { name: 'deepwiki', url: 'https://mcp.deepwiki.com/mcp', enabled: false },
        { name: 'web', url: 'http://127.0.0.1:3425/mcp/web', enabled: true },
      ],
    });
  });

  it('打开一台：只改它的开关，别的字段和别的服务器原样写回；风下次读到的就是它', async () => {
    writeMcp([
      { name: 'deepwiki', url: 'https://mcp.deepwiki.com/mcp', enabled: false, 备注: '查源码' },
      { name: 'web', url: 'http://127.0.0.1:3425/mcp/web', enabled: true },
    ]);
    const harness = await makeHarness(dataDir);
    const state = await harness.command({ op: 'mcpSet', server: 'deepwiki', enabled: true });
    expect(state.error).toBeUndefined();
    expect(state.mcp?.servers.map((server) => server.enabled)).toEqual([true, true]);
    const saved = JSON.parse(readFileSync(mcpFile(), 'utf8')) as Record<string, unknown>;
    expect(saved).toEqual({
      说明: '留着',
      servers: [
        { name: 'deepwiki', url: 'https://mcp.deepwiki.com/mcp', enabled: true, 备注: '查源码' },
        { name: 'web', url: 'http://127.0.0.1:3425/mcp/web', enabled: true },
      ],
    });
  });

  it('「联网搜索（经 Magpie）」不再随包：关着的不列、文件里那项不删；打开过的照列，关掉后不再列（走查 26）', async () => {
    const retired = {
      name: 'magpie-web-search',
      说明: '联网搜索（经 Magpie）',
      url: 'http://127.0.0.1:3425/mcp/magpie/web-search',
      enabled: true,
    };
    const deepwiki = { name: 'deepwiki', url: 'https://mcp.deepwiki.com/mcp', enabled: false };
    writeMcp([retired, deepwiki]);
    const harness = await makeHarness(dataDir);
    const names = (state: { mcp?: { servers: { name: string }[] } }) =>
      state.mcp?.servers.map((server) => server.name);
    expect(names(await harness.command({ op: 'mcpGet' }))).toEqual([
      'magpie-web-search',
      'deepwiki',
    ]);
    const off = await harness.command({
      op: 'mcpSet',
      server: 'magpie-web-search',
      enabled: false,
    });
    expect(off.error).toBeUndefined();
    expect(names(off)).toEqual(['deepwiki']);
    expect(names(await harness.command({ op: 'mcpGet' }))).toEqual(['deepwiki']);
    const saved = JSON.parse(readFileSync(mcpFile(), 'utf8')) as { servers: unknown[] };
    expect(saved.servers).toEqual([{ ...retired, enabled: false }, deepwiki]);
  });

  it('没有这一台、文件不在、写了密钥字段：都不写，交回人话错误', async () => {
    const harness = await makeHarness(dataDir);
    expect((await harness.command({ op: 'mcpGet' })).error).toContain('没有 MCP服务器.json');
    writeMcp([{ name: 'web', url: 'http://127.0.0.1:3425/mcp/web', enabled: false }]);
    expect(
      (await harness.command({ op: 'mcpSet', server: '别的', enabled: true })).error,
    ).toContain('没有「别的」这一台');
    writeMcp([
      {
        name: 'web',
        url: 'http://127.0.0.1:3425/mcp/web',
        enabled: false,
        headers: { token: 'x' },
      },
    ]);
    const before = readFileSync(mcpFile(), 'utf8');
    expect((await harness.command({ op: 'mcpSet', server: 'web', enabled: true })).error).toContain(
      '不能写密钥字段',
    );
    expect(readFileSync(mcpFile(), 'utf8')).toBe(before);
  });
});

describe('风成员插件：会话彻底删掉后风自己的记录跟着删', () => {
  const SESSION_ID = 'm9-t900';
  const sessionsDir = () => join(home, 'sessions');
  const record = (id: string) => join(sessionsDir(), `${id}.jsonl`);

  function deletedEvent(sessionId: string): Record<string, unknown> {
    return {
      type: GROUPS_SESSION_DELETED_EVENT,
      pluginId: 'groups',
      sessionId,
      memberIds: ['feng', 'claude'],
    };
  }

  it('会话彻底删掉后，风自己那份记录进回收站，别的会话的记录不动，不永久删', async () => {
    mkdirSync(sessionsDir(), { recursive: true });
    writeFileSync(record(SESSION_ID), '{"type":"session"}\n', 'utf8');
    writeFileSync(record('m9-t901'), '{"type":"session"}\n', 'utf8');
    const harness = await makeHarness(dataDir);

    await harness.emitEvent(GROUPS_SESSION_DELETED_EVENT, deletedEvent(SESSION_ID));

    expect(existsSync(record(SESSION_ID))).toBe(false);
    expect(existsSync(record('m9-t901'))).toBe(true);
    expect(harness.trashed).toEqual([record(SESSION_ID)]);
    expect(harness.removed).toEqual([]);
  });

  it('编号里带文件名不能用的字：按接会话时同一套规则算出的文件名删', async () => {
    const odd = 'm9/../删掉我';
    const name = fengSessionIdOf(odd);
    expect(name).toMatch(/^h-[0-9a-f]{40}$/u);
    mkdirSync(sessionsDir(), { recursive: true });
    writeFileSync(record(name), '{"type":"session"}\n', 'utf8');
    const harness = await makeHarness(dataDir);

    await harness.emitEvent(GROUPS_SESSION_DELETED_EVENT, deletedEvent(odd));

    expect(existsSync(record(name))).toBe(false);
  });

  it('记录文件本来就不在：不报错，插件照常收发', async () => {
    const harness = await makeHarness(dataDir);
    await expect(
      harness.emitEvent(GROUPS_SESSION_DELETED_EVENT, deletedEvent('m9-没这个文件')),
    ).resolves.toBeUndefined();
    // 删完照样能用：命令还回状态。
    expect((await harness.command({ op: 'get' })).error).toBeUndefined();
  });

  it('载荷过不了契约守卫：一个文件都不删', async () => {
    mkdirSync(sessionsDir(), { recursive: true });
    writeFileSync(record(SESSION_ID), '{"type":"session"}\n', 'utf8');
    const harness = await makeHarness(dataDir);

    await harness.emitEvent(GROUPS_SESSION_DELETED_EVENT, { sessionId: SESSION_ID });
    await harness.emitEvent(GROUPS_SESSION_DELETED_EVENT, {
      ...deletedEvent(SESSION_ID),
      type: '别的',
    });

    expect(existsSync(record(SESSION_ID))).toBe(true);
  });

  it('插件关掉后不再订阅：会话删了记录留着', async () => {
    mkdirSync(sessionsDir(), { recursive: true });
    writeFileSync(record(SESSION_ID), '{"type":"session"}\n', 'utf8');
    const harness = await makeHarness(dataDir);
    harness.dispose();

    await harness.emitEvent(GROUPS_SESSION_DELETED_EVENT, deletedEvent(SESSION_ID));

    expect(existsSync(record(SESSION_ID))).toBe(true);
  });

  it('服务按会话号删：逐条回结果，文件进回收站', async () => {
    mkdirSync(sessionsDir(), { recursive: true });
    writeFileSync(record(SESSION_ID), '{"type":"session"}\n', 'utf8');
    writeFileSync(record('m9-t901'), '{"type":"session"}\n', 'utf8');
    const harness = await makeHarness(dataDir);
    const service = harness.provided() as FengService;

    const results = await service.deleteSessions([{ sessionId: SESSION_ID }]);

    expect(results).toEqual([{ id: SESSION_ID, ok: true, error: '' }]);
    expect(existsSync(record(SESSION_ID))).toBe(false);
    expect(existsSync(record('m9-t901'))).toBe(true);
    expect(harness.trashed).toEqual([record(SESSION_ID)]);
    expect(harness.removed).toEqual([]);
  });

  it('服务按 sessions/ 下的绝对路径删：逐条回结果，文件进回收站', async () => {
    mkdirSync(sessionsDir(), { recursive: true });
    const target = record('m9-t902');
    writeFileSync(target, '{"type":"session"}\n', 'utf8');
    const harness = await makeHarness(dataDir);
    const service = harness.provided() as FengService;

    const results = await service.deleteSessions([{ path: target }]);

    expect(results).toEqual([{ id: target, ok: true, error: '' }]);
    expect(existsSync(target)).toBe(false);
    expect(harness.trashed).toEqual([target]);
    expect(harness.removed).toEqual([]);
  });

  it('服务拒绝 sessions/ 外的路径：文件不动，逐条回原因', async () => {
    const outsideDir = join(home, 'sessions-备份');
    mkdirSync(outsideDir, { recursive: true });
    const outside = join(outsideDir, 'm9-t903.jsonl');
    writeFileSync(outside, '{"type":"session"}\n', 'utf8');
    const harness = await makeHarness(dataDir);
    const service = harness.provided() as FengService;

    const results = await service.deleteSessions([{ path: outside }]);

    expect(results).toEqual([
      { id: outside, ok: false, error: `不在风的会话目录 sessions/ 下：${outside}` },
    ]);
    expect(existsSync(outside)).toBe(true);
    expect(harness.trashed).toEqual([]);
    expect(harness.removed).toEqual([]);
  });

  it('服务要删的文件本来就不在：算成功并标 missing，不碰回收站', async () => {
    const harness = await makeHarness(dataDir);
    const service = harness.provided() as FengService;

    const results = await service.deleteSessions([{ sessionId: 'm9-没这个文件' }]);

    expect(results).toEqual([{ id: 'm9-没这个文件', ok: true, error: '', missing: true }]);
    expect(harness.trashed).toEqual([]);
    expect(harness.removed).toEqual([]);
  });
});
