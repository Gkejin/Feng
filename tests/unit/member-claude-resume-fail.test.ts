import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSessionMeta } from '../../plugins/member-claude/launch.mjs';

const AGENT = join(process.cwd(), 'plugins/member-claude/agent/acp-agent.mjs');
const FAKE_CLAUDE = join(process.cwd(), 'tests/probes/fake-claude.mjs');

type Message = Record<string, unknown>;

const roots: string[] = [];
const agents: ChildProcessWithoutNullStreams[] = [];
afterEach(async () => {
  for (const agent of agents.splice(0)) {
    if (agent.exitCode === null) {
      agent.stdin.end();
      const exited = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 3000);
        agent.once('exit', () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      // 3 秒还没退出就按进程树强杀，免得卡住的假成员永远留在后台。
      if (!exited && agent.pid !== undefined) {
        spawnSync('taskkill', ['/PID', String(agent.pid), '/T', '/F'], { stdio: 'ignore' });
      }
    }
  }
  // 测试自己建的临时目录当场永久删。
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * 扮演风的驱动：按 ACP 跟 Claude 成员的 ACP 端说话，收下它发来的会话更新和 member/attention。
 */
function startAgent(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'feng-claude-resume-fail-'));
  roots.push(dir);
  const argsFile = join(dir, 'args.jsonl');
  const agent = spawn(process.execPath, [AGENT], {
    env: {
      ...process.env,
      FENG_CLAUDE_EXECUTABLE: FAKE_CLAUDE,
      FAKE_CLAUDE_ARGS_FILE: argsFile,
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  agents.push(agent);
  const updates: Message[] = [];
  const attentions: Message[] = [];
  const pending = new Map<number, (message: Message) => void>();
  let nextId = 1;
  let buffer = '';
  agent.stdout.setEncoding('utf8');
  agent.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim() === '') continue;
      const message = JSON.parse(line) as Message;
      if (message['method'] === 'session/update') {
        updates.push((message['params'] as Message)['update'] as Message);
      } else if (message['method'] === 'member/attention') {
        attentions.push(message['params'] as Message);
      } else if (typeof message['id'] === 'number' && message['method'] === undefined) {
        pending.get(message['id'])?.(message);
        pending.delete(message['id']);
      }
    }
  });
  function request(method: string, params: Message = {}): Promise<Message> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(method + ' 等太久')), 10_000);
      pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      agent.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  async function newSession(extra: Message = {}): Promise<string> {
    await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const created = await request('session/new', {
      cwd: dir,
      mcpServers: [],
      _meta: buildSessionMeta(),
      ...extra,
    });
    return String((created['result'] as Message)['sessionId']);
  }
  const prompt = (sessionId: string, text: string) =>
    request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] });
  const launches = () =>
    readFileSync(argsFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
  return { agent, dir, updates, attentions, request, newSession, prompt, launches };
}

function valueAfter(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

function texts(updates: readonly Message[]): string[] {
  return updates
    .filter((item) => item['sessionUpdate'] === 'agent_message_chunk')
    .map((item) => String((item['content'] as Message)['text']));
}

describe('Claude 成员续接旧会话失败', () => {
  it('接不上旧会话时：先说一声，再发 member/attention 写清会话号与原因，然后开新会话接着做', async () => {
    const missing = randomUUID();
    const run = startAgent({ FAKE_CLAUDE_MISSING_SESSION: missing });
    await run.request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const loaded = await run.request('session/load', {
      sessionId: missing,
      cwd: run.dir,
      mcpServers: [],
    });
    expect((loaded['result'] as Message)['sessionId']).toBe(missing);
    const reply = await run.prompt(missing, '接着做');
    expect(reply['result']).toEqual({ stopReason: 'end_turn' });

    // 文本更新保留。
    expect(texts(run.updates)[0]).toContain('接不上原来的 Claude 对话');

    // 另发一条 member/attention：带会话 id、原因，标题点明上下文已重置。
    expect(run.attentions).toHaveLength(1);
    expect(run.attentions[0]).toMatchObject({
      sessionId: missing,
      reason: 'context_reset',
      title: '旧会话找不到，上下文已重置',
      taskComplete: false,
    });
    expect(String(run.attentions[0]!['body'])).toContain(missing);
    expect(String(run.attentions[0]!['body'])).toContain('请决定是否重派');

    // 确实另起了一段新会话，不是接着那段找不着的旧会话。
    const launches = run.launches();
    expect(valueAfter(launches[0]!, '--resume')).toBe(missing);
    const fresh = valueAfter(launches[1]!, '--session-id');
    expect(fresh).toMatch(/^[0-9a-f-]{36}$/);
    expect(fresh).not.toBe(missing);
  });
});
