// 会话压缩归档：压缩前原文另存不删、关键词能查、删会话一起清。
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type AssistantMessageEventStream,
} from '@earendil-works/pi-ai';
import type { AgentMessage, StreamFn } from '@feng/agent-core';
import { createCompactor } from './compaction.ts';
import {
  archiveFile,
  createSessionWriter,
  deleteSession,
  readSession,
  searchArchive,
  sessionFile,
} from './session-store.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function tempSessionsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feng-session-archive-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function assistantMessage(text: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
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
    stream.push({ type: 'start', partial: assistantMessage('') });
    stream.push({ type: 'done', reason: 'stop', message: final });
  });
  return stream;
}

const model = { contextWindow: 200000 } as unknown as Parameters<
  typeof createCompactor
>[0]['model'];
const settings = { contextWindow: 200000, reserveTokens: 4096, keepRecentTokens: 2000 };

function makeCompactor(): ReturnType<typeof createCompactor> {
  let n = 0;
  const streamFn: StreamFn = () => {
    n += 1;
    return streamOf(assistantMessage(`第 ${n} 次摘要`));
  };
  return createCompactor({ model, streamFn, settings });
}

function history(): AgentMessage[] {
  const messages: AgentMessage[] = [];
  for (let i = 0; i < 6; i += 1) {
    messages.push({
      role: 'user',
      content: [{ type: 'text', text: `关键词甲${i} ${'长'.repeat(600)}` }],
      timestamp: i * 10,
    });
    messages.push({
      ...assistantMessage(`回应乙${i} ${'短'.repeat(600)}`),
      timestamp: i * 10 + 1,
    });
  }
  return messages;
}

describe('会话压缩归档', () => {
  it('压缩后原文进归档，主记录只剩摘要和后面的对话', async () => {
    const sessionsDir = tempSessionsDir();
    const sessionId = 'archive-once';
    const file = sessionFile(sessionsDir, sessionId);
    const original = history();
    const writer = createSessionWriter(file, []);
    writer.sync(original);

    const outcome = await makeCompactor().compact(original, { force: true });
    expect(outcome).not.toBeNull();
    writer.sync(outcome!.messages);

    expect(readSession(file)).toEqual(outcome!.messages);
    const archived = readFileSync(archiveFile(file), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as AgentMessage);
    expect(archived.length).toBeGreaterThan(0);
    expect(archived.some((m) => JSON.stringify(m.content).includes('关键词甲0'))).toBe(true);
    expect(JSON.stringify(readSession(file)).includes('关键词甲0')).toBe(false);
    expect(outcome!.summary).toContain('摘要');
  });

  it('两次压缩的原文都追加到同一份归档', async () => {
    const sessionsDir = tempSessionsDir();
    const sessionId = 'archive-twice';
    const file = sessionFile(sessionsDir, sessionId);
    const writer = createSessionWriter(file, []);
    const original = history();
    writer.sync(original);

    const compactor = makeCompactor();
    const first = await compactor.compact(original, { force: true });
    expect(first).not.toBeNull();
    writer.sync(first!.messages);
    const afterFirst = readFileSync(archiveFile(file), 'utf8').trim().split('\n').length;

    const more = history().map((m, i) => ({ ...m, timestamp: 1000 + i }));
    const beforeSecond = [...first!.messages, ...more];
    writer.sync(beforeSecond);
    const second = await compactor.compact(beforeSecond, { force: true });
    expect(second).not.toBeNull();
    writer.sync(second!.messages);

    const afterSecond = readFileSync(archiveFile(file), 'utf8').trim().split('\n').length;
    expect(afterSecond).toBeGreaterThan(afterFirst);
    expect(readFileSync(archiveFile(file), 'utf8')).toContain('关键词甲0');
  });

  it('按关键词查归档返回命中行前后 200 字的片段', async () => {
    const sessionsDir = tempSessionsDir();
    const sessionId = 'archive-search';
    const file = sessionFile(sessionsDir, sessionId);
    const writer = createSessionWriter(file, []);
    const original = history();
    writer.sync(original);
    const outcome = await makeCompactor().compact(original, { force: true });
    writer.sync(outcome!.messages);

    const hits = await searchArchive(sessionId, '关键词甲2', 5, sessionsDir);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]?.snippet).toContain('关键词甲2');
    expect(hits[0]?.snippet.length).toBeLessThanOrEqual(200 + '关键词甲2'.length + 200);
    expect(hits[0]?.line).toBeGreaterThan(0);
    expect(await searchArchive(sessionId, '不存在的词xyz', 5, sessionsDir)).toEqual([]);
  });

  it('删会话时归档一起删', async () => {
    const sessionsDir = tempSessionsDir();
    const sessionId = 'archive-delete';
    const file = sessionFile(sessionsDir, sessionId);
    const writer = createSessionWriter(file, []);
    writer.sync(history());
    const outcome = await makeCompactor().compact(history(), { force: true });
    writer.sync(outcome!.messages);
    expect(existsSync(archiveFile(file))).toBe(true);

    deleteSession(sessionsDir, sessionId);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(archiveFile(file))).toBe(false);
  });
});
