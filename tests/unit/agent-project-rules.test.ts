// 项目规则：开会话时把工作目录沿路的 AGENTS.md 读进系统提示，仓库根在前、近的在后，近的说了算。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
} from '@earendil-works/pi-ai';
import { EMPTY_PROJECT_RULES, collectProjectRules } from '@feng/agent-core';
import type { StreamFn } from '@feng/agent-core';
import { runCli, type Settings } from '../../apps/风/src/cli.ts';
import { withProjectRules } from '../../apps/风/src/system-prompt.ts';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-project-rules-'));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** 造一个 git 仓库：根上放 .git，子目录按需建。 */
function makeRepo(): string {
  const root = tempDir();
  mkdirSync(join(root, '.git'));
  return root;
}

function writeRules(dir: string, text: string): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'AGENTS.md');
  writeFileSync(file, text, 'utf8');
  return file;
}

describe('读工作目录沿路的项目规则', () => {
  it('仓库根和子目录各一份：两份都读，根在前、近的在后，各带一行出处', () => {
    const root = makeRepo();
    const rootFile = writeRules(root, '根上的规矩：先读 docs。');
    const sub = join(root, 'apps', 'demo');
    const subFile = writeRules(sub, '子目录的规矩：别动别人的文件。');

    const rules = collectProjectRules(sub);

    expect(rules.files.map((file) => file.path)).toEqual([rootFile, subFile]);
    expect(rules.files.map((file) => file.text)).toEqual([
      '根上的规矩：先读 docs。',
      '子目录的规矩：别动别人的文件。',
    ]);
    const rootAt = rules.text.indexOf(`出处：${rootFile}`);
    const subAt = rules.text.indexOf(`出处：${subFile}`);
    expect(rootAt).toBeGreaterThanOrEqual(0);
    expect(subAt).toBeGreaterThan(rootAt);
    expect(rules.text).toContain('根上的规矩');
    expect(rules.text).toContain('子目录的规矩');
  });

  it('沿路一份都没有：不报错，读出来是空的', () => {
    const root = makeRepo();
    const sub = join(root, 'src', 'deep');
    mkdirSync(sub, { recursive: true });

    expect(collectProjectRules(sub)).toEqual(EMPTY_PROJECT_RULES);
    expect(collectProjectRules(join(root, '不存在的目录'))).toEqual(EMPTY_PROJECT_RULES);
  });

  it('不在 git 仓库里就只看当前目录这一层，上一层的不读', () => {
    const parent = tempDir();
    writeRules(parent, '上一层外面的规矩');
    const cwd = join(parent, 'work');
    const own = writeRules(cwd, '当前目录的规矩');

    const rules = collectProjectRules(cwd);

    expect(rules.files.map((file) => file.path)).toEqual([own]);
    expect(rules.text).not.toContain('上一层外面的规矩');
  });

  it('单个文件超过 32KB：只读前一段，注明截断和原文多长', () => {
    const root = makeRepo();
    const file = writeRules(root, 'x'.repeat(40_000));

    const rules = collectProjectRules(root);

    expect(rules.files[0]).toMatchObject({ path: file, truncated: true, bytes: 40_000 });
    expect(rules.files[0]?.text.length).toBe(32 * 1024);
    expect(rules.text).toContain(`出处：${file}（已截断：原文 40000 字节，只读前 32KB）`);
  });

  it('截断切在汉字中间时往前退到字符边界，不读出乱码', () => {
    const root = makeRepo();
    writeRules(root, '中'.repeat(20_000));

    const text = collectProjectRules(root).files[0]?.text ?? '';

    expect(text).not.toContain('\uFFFD');
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(32 * 1024);
    expect(text.length).toBeGreaterThan(10_000);
  });

  it('没截断的规则不加截断注记', () => {
    const root = makeRepo();
    const file = writeRules(root, '短规矩');

    expect(collectProjectRules(root).text).toContain(`出处：${file}\n短规矩`);
    expect(collectProjectRules(root).text).not.toContain('已截断');
  });
});

describe('接进系统提示', () => {
  const prompt = {
    text: '风的规矩',
    sections: [{ 名称: '规矩', 文件: 'D:/x/规矩.txt', 字数: 4 }],
    digest: 'd-4',
  };

  it('风的规矩在前、项目规则在后，段落和版本号跟着更新', () => {
    const root = makeRepo();
    const file = writeRules(root, '项目的规矩');
    const rules = collectProjectRules(root);

    const merged = withProjectRules(prompt, rules);

    expect(merged.text.startsWith('风的规矩')).toBe(true);
    expect(merged.text.indexOf('项目的规矩')).toBeGreaterThan(merged.text.indexOf('风的规矩'));
    expect(merged.sections.map((section) => section.名称)).toEqual(['规矩', '项目规则']);
    expect(merged.sections[1]).toMatchObject({ 文件: file, 字数: 5 });
    expect(merged.digest).toMatch(/^[0-9a-f]{12}$/);
    expect(merged.digest).not.toBe(prompt.digest);
  });

  it('没有清单也有规则：空提示词接上项目规则照发', () => {
    const root = makeRepo();
    writeRules(root, '项目的规矩');

    const merged = withProjectRules(
      { text: '', sections: [], digest: '' },
      collectProjectRules(root),
    );

    expect(merged.text).toContain('项目的规矩');
    expect(merged.sections.map((section) => section.名称)).toEqual(['项目规则']);
  });

  it('一份规则都没有就原样返回', () => {
    expect(withProjectRules(prompt, EMPTY_PROJECT_RULES)).toBe(prompt);
  });
});

describe('开会话时读进系统提示', () => {
  const settings: Settings = {
    模型: {
      服务: 'magpie',
      接口: 'anthropic-messages',
      地址: 'http://127.0.0.1:3425',
      模型名: 'group/group',
      密钥: 'test-key-not-real',
      上下文窗口: 200000,
      单次最多输出: 32000,
    },
    工具: {},
  };

  function message(): AssistantMessage {
    return {
      role: 'assistant',
      content: [{ type: 'text', text: 'done' }],
      api: 'anthropic-messages',
      provider: 'magpie',
      model: 'group/group',
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: 'stop',
      timestamp: Date.now(),
    };
  }

  function streamOf(final: AssistantMessage): AssistantMessageEventStream {
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push({ type: 'start', partial: message() });
      stream.push({ type: 'done', reason: 'stop', message: final });
    });
    return stream;
  }

  interface SessionEvent {
    type?: string;
    id?: string;
    systemPrompt?: { resumed?: boolean; sections?: string[] };
  }
  const sessionEventOf = (lines: string[]): SessionEvent | undefined =>
    lines.map((line) => JSON.parse(line) as SessionEvent).find((event) => event.type === 'session');

  it('新开会话把工作目录的规则带进开头那条系统消息，续接会话不再读', async () => {
    const cwd = makeRepo();
    const file = writeRules(cwd, '这个项目的规矩');
    const sessionsDir = tempDir();
    const systems: unknown[] = [];
    const streamFn: StreamFn = (_model, context) => {
      systems.push(context.messages[0]);
      return streamOf(message());
    };

    const firstLines: string[] = [];
    const firstCode = await runCli(
      { task: '干活', cwd },
      { settings, streamFn, sessionsDir, log: (line) => firstLines.push(line) },
    );

    expect(firstCode).toBe(0);
    const system = systems[0] as { role: string; content: string };
    expect(system.role).toBe('system');
    expect(system.content).toContain(`出处：${file}`);
    expect(system.content).toContain('这个项目的规矩');
    expect(sessionEventOf(firstLines)?.systemPrompt).toMatchObject({
      sections: ['项目规则'],
    });

    const id = String(sessionEventOf(firstLines)?.id);
    const secondLines: string[] = [];
    const secondCode = await runCli(
      { task: '接着干', session: id, cwd },
      { settings, streamFn, sessionsDir, log: (line) => secondLines.push(line) },
    );

    expect(secondCode).toBe(0);
    expect(sessionEventOf(secondLines)?.systemPrompt).toMatchObject({ resumed: true });
    // 续接沿用会话开头那份：中途改了规则也不重读，下次新开会话才生效。
    expect(systems[1]).toMatchObject({ role: 'system', content: system.content });
  });
});
