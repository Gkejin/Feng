import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const GROUPS_SESSION_DELETED_EVENT = 'groups/session-deleted';

interface ServerModule {
  readonly default: (
    ctx: unknown,
    resources: Record<string, unknown>,
  ) => Promise<(() => void) | void>;
  sessionDirOf(dataDir: string, sessionId: string): string;
}

const claudeServer = (await import(
  new URL('../../plugins/member-claude/server/index.mjs', import.meta.url).href
)) as unknown as ServerModule;
const codexServer = (await import(
  new URL('../../plugins/member-codex/server/index.mjs', import.meta.url).href
)) as unknown as ServerModule;
const geminiServer = (await import(
  new URL('../../plugins/member-gemini/server/index.mjs', import.meta.url).href
)) as unknown as ServerModule;
const antigravityServer = (await import(
  new URL('../../plugins/member-antigravity/server/index.mjs', import.meta.url).href
)) as unknown as ServerModule;

const claudeHistory = (await import(
  new URL('../../plugins/member-claude/history.mjs', import.meta.url).href
)) as unknown as {
  claudeProjectDirName(cwd: string): string;
};
const geminiHistory = (await import(
  new URL('../../plugins/member-gemini/history.mjs', import.meta.url).href
)) as unknown as {
  geminiProjectHash(cwd: string): string;
};

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** 一份临时环境：家目录（假家）和风的 数据 文件夹都在临时目录里，绝不碰真家目录。 */
function makeHome(): { root: string; home: string; dataDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'feng-member-history-'));
  roots.push(root);
  const home = join(root, '家');
  const dataDir = join(root, '数据');
  mkdirSync(home, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  return { root, home, dataDir };
}

/** 假插件上下文：只收 on/emit，日志收进数组，事件处理是异步的，等一会儿再看结果。 */
function harness() {
  const listeners = new Map<string, Set<(payload: Record<string, unknown>) => void>>();
  const logs: string[] = [];
  const ctx = {
    emit(event: string, payload: Record<string, unknown>): void {
      if (event !== 'plugin/log') return;
      const message = payload['message'];
      logs.push(typeof message === 'string' ? message : '');
    },
    on(event: string, listener: (payload: Record<string, unknown>) => void) {
      const set = listeners.get(event) ?? new Set<(payload: Record<string, unknown>) => void>();
      set.add(listener);
      listeners.set(event, set);
      return () => {
        set.delete(listener);
        return true;
      };
    },
  };
  async function emit(payload: Record<string, unknown>): Promise<void> {
    for (const listener of [...(listeners.get(GROUPS_SESSION_DELETED_EVENT) ?? [])]) {
      listener(payload);
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  return { ctx, logs, emit };
}

function deletedEvent(sessionId: string, memberIds: readonly string[]) {
  return {
    type: GROUPS_SESSION_DELETED_EVENT,
    pluginId: 'groups',
    sessionId,
    memberIds: [...memberIds],
  };
}

function writeFile(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

describe('Claude 成员的对话记录清理', () => {
  it('工作目录转写名和本机实测一致：D:\\工作库\\Ai项目 → D------Ai--', () => {
    expect(claudeHistory.claudeProjectDirName('D:\\工作库\\Ai项目')).toBe('D------Ai--');
  });

  it('只删工作目录正好是会话文件夹的那份，别的目录的记录留着', async () => {
    const { root, home, dataDir } = makeHome();
    const sessionId = 'sess-claude-1';
    const sessionDir = claudeServer.sessionDirOf(dataDir, sessionId);
    mkdirSync(sessionDir, { recursive: true });
    const projects = join(home, '.claude', 'projects');
    const sessionProjectDir = join(projects, claudeHistory.claudeProjectDirName(sessionDir));
    const mine = join(root, '我的项目');
    const mineProjectDir = join(projects, claudeHistory.claudeProjectDirName(mine));
    // 会话文件夹那份记录，和同目录里用户自己项目的记录（转写撞名时会同在一个目录）。
    writeFile(
      join(sessionProjectDir, 'a.jsonl'),
      JSON.stringify({ type: 'user', cwd: sessionDir }) + '\n',
    );
    writeFile(
      join(sessionProjectDir, 'b.jsonl'),
      JSON.stringify({ type: 'user', cwd: mine }) + '\n',
    );
    writeFile(join(mineProjectDir, 'c.jsonl'), JSON.stringify({ type: 'user', cwd: mine }) + '\n');

    const { ctx, emit } = harness();
    const dispose = await claudeServer.default(ctx, { dataDir, homeDir: home });
    await emit(deletedEvent(sessionId, ['claude']));

    expect(existsSync(join(sessionProjectDir, 'a.jsonl'))).toBe(false);
    expect(existsSync(join(sessionProjectDir, 'b.jsonl'))).toBe(true);
    expect(existsSync(join(mineProjectDir, 'c.jsonl'))).toBe(true);
    dispose?.();
  });

  it('插件关掉后不再删：退订过的事件不影响记录', async () => {
    const { home, dataDir } = makeHome();
    const sessionId = 'sess-claude-2';
    const sessionDir = claudeServer.sessionDirOf(dataDir, sessionId);
    const dir = join(home, '.claude', 'projects', claudeHistory.claudeProjectDirName(sessionDir));
    const file = join(dir, 'a.jsonl');
    writeFile(file, JSON.stringify({ type: 'user', cwd: sessionDir }) + '\n');

    const { ctx, emit } = harness();
    const dispose = await claudeServer.default(ctx, { dataDir, homeDir: home });
    dispose?.();
    await emit(deletedEvent(sessionId, ['claude']));
    expect(existsSync(file)).toBe(true);
  });

  it('会话里没有 Claude 说过话时不动它的记录', async () => {
    const { home, dataDir } = makeHome();
    const sessionId = 'sess-claude-3';
    const sessionDir = claudeServer.sessionDirOf(dataDir, sessionId);
    const file = join(
      home,
      '.claude',
      'projects',
      claudeHistory.claudeProjectDirName(sessionDir),
      'a.jsonl',
    );
    writeFile(file, JSON.stringify({ type: 'user', cwd: sessionDir }) + '\n');

    const { ctx, emit } = harness();
    await claudeServer.default(ctx, { dataDir, homeDir: home });
    await emit(deletedEvent(sessionId, ['codex']));
    expect(existsSync(file)).toBe(true);
  });
});

describe('Codex 成员的对话记录清理', () => {
  it('只删 session_meta 里 cwd 正好是会话文件夹的那份 rollout', async () => {
    const { root, home, dataDir } = makeHome();
    const sessionId = 'sess-codex-1';
    const sessionDir = codexServer.sessionDirOf(dataDir, sessionId);
    const sessions = join(home, '.codex', 'sessions', '2026', '12', '05');
    const mine = join(root, '我的项目');
    const matching = join(sessions, 'rollout-1.jsonl');
    const other = join(sessions, 'rollout-2.jsonl');
    writeFile(
      matching,
      JSON.stringify({ type: 'session_meta', payload: { cwd: sessionDir } }) + '\n',
    );
    writeFile(other, JSON.stringify({ type: 'session_meta', payload: { cwd: mine } }) + '\n');

    const { ctx, emit } = harness();
    await codexServer.default(ctx, { dataDir, homeDir: home });
    await emit(deletedEvent(sessionId, ['codex']));

    expect(existsSync(matching)).toBe(false);
    expect(existsSync(other)).toBe(true);
  });
});

describe('Gemini 成员的对话记录清理', () => {
  it('删按会话文件夹哈希算出来的项目目录，用户自己项目的目录留着', async () => {
    const { root, home, dataDir } = makeHome();
    const sessionId = 'sess-gemini-1';
    const sessionDir = geminiServer.sessionDirOf(dataDir, sessionId);
    const mine = join(root, '我的项目');
    const sessionHash = geminiHistory.geminiProjectHash(sessionDir);
    const mineHash = geminiHistory.geminiProjectHash(mine);
    const sessionChats = join(home, '.gemini', 'tmp', sessionHash, 'chats');
    const sessionHistory = join(home, '.gemini', 'history', sessionHash);
    const mineChats = join(home, '.gemini', 'tmp', mineHash, 'chats');
    writeFile(join(sessionChats, 'session-1.json'), '{"sessionId":"1"}\n');
    writeFile(join(sessionHistory, '.project_root'), sessionDir);
    writeFile(join(mineChats, 'session-2.json'), '{"sessionId":"2"}\n');

    const { ctx, emit } = harness();
    await geminiServer.default(ctx, { dataDir, homeDir: home });
    await emit(deletedEvent(sessionId, ['gemini']));

    expect(existsSync(join(home, '.gemini', 'tmp', sessionHash))).toBe(false);
    expect(existsSync(sessionHistory)).toBe(false);
    expect(existsSync(join(mineChats, 'session-2.json'))).toBe(true);
  });

  it('history 里的 .project_root 写着别的工作目录时不删，并记一条日志', async () => {
    const { root, home, dataDir } = makeHome();
    const sessionId = 'sess-gemini-2';
    const sessionDir = geminiServer.sessionDirOf(dataDir, sessionId);
    const hash = geminiHistory.geminiProjectHash(sessionDir);
    const historyDir = join(home, '.gemini', 'history', hash);
    writeFile(join(historyDir, '.project_root'), join(root, '别处'));

    const { ctx, logs, emit } = harness();
    await geminiServer.default(ctx, { dataDir, homeDir: home });
    await emit(deletedEvent(sessionId, ['gemini']));

    expect(existsSync(historyDir)).toBe(true);
    expect(logs.some((line) => line.includes('对不上工作目录'))).toBe(true);
  });
});

describe('Antigravity 成员的对话记录清理', () => {
  it('只删 history.jsonl 里 workspace 正好是会话文件夹的对话，用户自己的对话留着', async () => {
    const { root, home, dataDir } = makeHome();
    const sessionId = 'sess-antigravity-1';
    const sessionDir = antigravityServer.sessionDirOf(dataDir, sessionId);
    const mine = join(root, '我的项目');
    const cliDir = join(home, '.gemini', 'antigravity-cli');
    const sessionConversation = '11111111-1111-1111-1111-111111111111';
    const mineConversation = '22222222-2222-2222-2222-222222222222';
    writeFile(
      join(cliDir, 'history.jsonl'),
      [
        JSON.stringify({
          display: '你好',
          workspace: sessionDir,
          conversationId: sessionConversation,
        }),
        JSON.stringify({ display: '晚上好', workspace: mine, conversationId: mineConversation }),
      ].join('\n') + '\n',
    );
    for (const id of [sessionConversation, mineConversation]) {
      writeFile(join(cliDir, 'conversations', `${id}.db`), 'db');
      writeFile(join(cliDir, 'brain', id, 'transcript.jsonl'), '{}' + '\n');
    }

    const { ctx, emit } = harness();
    await antigravityServer.default(ctx, { dataDir, homeDir: home });
    await emit(deletedEvent(sessionId, ['antigravity']));

    expect(existsSync(join(cliDir, 'conversations', `${sessionConversation}.db`))).toBe(false);
    expect(existsSync(join(cliDir, 'brain', sessionConversation))).toBe(false);
    expect(existsSync(join(cliDir, 'conversations', `${mineConversation}.db`))).toBe(true);
    expect(existsSync(join(cliDir, 'brain', mineConversation))).toBe(true);
    // 用户自己的输入历史不动。
    expect(readFileSync(join(cliDir, 'history.jsonl'), 'utf8')).toContain(mineConversation);
  });

  it('Claude 那池（antigravity-claude）也认同一份记录', async () => {
    const { home, dataDir } = makeHome();
    const sessionId = 'sess-antigravity-2';
    const sessionDir = antigravityServer.sessionDirOf(dataDir, sessionId);
    const cliDir = join(home, '.gemini', 'antigravity-cli');
    const conversation = '33333333-3333-3333-3333-333333333333';
    writeFile(
      join(cliDir, 'history.jsonl'),
      JSON.stringify({ display: '你好', workspace: sessionDir, conversationId: conversation }) +
        '\n',
    );
    writeFile(join(cliDir, 'conversations', `${conversation}.db`), 'db');

    const { ctx, emit } = harness();
    await antigravityServer.default(ctx, { dataDir, homeDir: home });
    await emit(deletedEvent(sessionId, ['antigravity-claude']));

    expect(existsSync(join(cliDir, 'conversations', `${conversation}.db`))).toBe(false);
  });
});
