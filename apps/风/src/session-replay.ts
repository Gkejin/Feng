// 用录好的模型回答回放测工具层：会话里模型发过、当时报了错的工具调用，拿现在的工具层再跑一遍，
// 看原来报错的那几类现在还报不报。不发模型请求、不花额度。
// 不碰真仓库：会改东西的（bash、powershell、edit、write、外部工具）一律换成桩、不真跑；
// 只读的（read、ls）照真的跑，只读不写。run_code 的程序用真的 QuickJS 运行时跑，子调用照上面分真跑和桩。
// 程序碰到过桩的整条不算进比对，单列「碰过桩」：桩不报错，原来在那一步报的错现在看着正常也不作数；桩给不出真结果，后面报的错也可能是桩引起的。
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { validateToolArguments } from '@earendil-works/pi-ai';
import type { AnyAgentTool } from '@feng/agent-core';
import { createQuickJsRuntime } from './ptc/quickjs-runtime.ts';
import { createRunCodeToolDefinition } from './ptc/run-code.ts';
import type { PtcRuntime } from './ptc/types.ts';
import { classifyError, ERROR_KINDS } from './session-errors.ts';
import { parseLines, sessionFiles } from './session-stats.ts';
import { wrapToolDefinition } from './tools/tool-definition-wrapper.ts';
import { createTool, createToolDefinition, type ToolName } from './tools/index.ts';

/** 回放时真跑的：只读、不改任何东西。 */
const READ_ONLY_TOOLS: readonly ToolName[] = ['read', 'ls'];
/** 回放时换成桩的：会改文件或跑命令。 */
const STUBBED_TOOLS: readonly ToolName[] = ['bash', 'powershell', 'edit', 'write'];
export const STUB_TEXT = '（回放：这一步会改东西，没真跑）';
export const OK = '正常';
const REPLAY_TOTAL_TIMEOUT_MS = 20_000;
const REPLAY_CALL_TIMEOUT_MS = 10_000;

export interface RecordedCall {
  session: string;
  tool: string;
  args: Record<string, unknown>;
  /** 当时那条结果的原文（压成一行）。 */
  before: string;
}

export interface ReplayOutcome {
  /** 现在跑出来的：报错的归哪一类，没报错是「正常」。 */
  after: string;
  /** 程序跑的时候碰过桩：报的错可能是桩引起的。 */
  touchedStub: boolean;
  /** 过了参数校验：原来卡在校验的，这一步过了就算修好，后面碰没碰桩都不影响。 */
  passedValidation?: boolean;
  /** 没回放：直呼会改东西的工具、或认不出的工具。 */
  skipped?: string;
}

export interface ReplayReport {
  sessions: number;
  /** 原来报错、这次拿来回放的调用数。 */
  calls: number;
  skipped: { reason: string; count: number }[];
  touchedStub: number;
  /** 每类：原来几条、现在还报几条、变正常几条、变成别的错几条；工具层修过的写着修法。 */
  kinds: {
    kind: string;
    before: number;
    still: number;
    fixed: number;
    changed: number;
    repaired?: string;
    samples: string[];
  }[];
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return typeof content === 'string' ? content : '';
  return content
    .map((part) =>
      typeof part === 'object' &&
      part !== null &&
      typeof (part as { text?: unknown }).text === 'string'
        ? (part as { text: string }).text
        : '',
    )
    .join(' ');
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** 从会话里挑出当时报了错的工具调用：模型发的参数，加上当时的结果原文。 */
export function recordedFailures(text: string, session: string): RecordedCall[] {
  const messages = parseLines(text);
  const failed = new Map<string, string>();
  for (const message of messages) {
    const record = message as { role?: unknown; isError?: unknown; toolCallId?: unknown };
    if (record.role !== 'toolResult' || record.isError !== true) continue;
    if (typeof record.toolCallId === 'string') {
      failed.set(record.toolCallId, oneLine(textOf(message.content)));
    }
  }
  const calls: RecordedCall[] = [];
  for (const message of messages) {
    if ((message as { role?: unknown }).role !== 'assistant' || !Array.isArray(message.content)) {
      continue;
    }
    for (const part of message.content as unknown[]) {
      const item = part as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown };
      if (item.type !== 'toolCall' || typeof item.id !== 'string') continue;
      const before = failed.get(item.id);
      if (before === undefined) continue;
      calls.push({
        session,
        tool: typeof item.name === 'string' ? item.name : '?',
        args:
          typeof item.arguments === 'object' && item.arguments !== null
            ? (item.arguments as Record<string, unknown>)
            : {},
        before,
      });
    }
  }
  return calls;
}

function stubTool(name: ToolName, cwd: string, onCall: () => void): AnyAgentTool {
  const real = createTool(name, cwd);
  return {
    ...real,
    execute: () => {
      onCall();
      return Promise.resolve({ content: [{ type: 'text', text: STUB_TEXT }], details: undefined });
    },
  };
}

export interface ReplayOptions {
  cwd: string;
  runtime?: PtcRuntime;
}

/** 拿现在的工具层把一条调用再跑一遍：先过和真会话一样的参数整理和校验，再执行。 */
export async function replayCall(
  call: RecordedCall,
  options: ReplayOptions,
): Promise<ReplayOutcome> {
  let touchedStub = false;
  const markStub = () => {
    touchedStub = true;
  };
  const toolsByName: Record<string, AnyAgentTool> = {};
  for (const name of READ_ONLY_TOOLS) toolsByName[name] = createTool(name, options.cwd);
  for (const name of STUBBED_TOOLS) toolsByName[name] = stubTool(name, options.cwd, markStub);
  let tool: AnyAgentTool | undefined;
  if (call.tool === 'run_code') {
    tool = wrapToolDefinition(
      createRunCodeToolDefinition({
        runtime: options.runtime ?? createQuickJsRuntime(),
        tools: toolsByName,
        toolDefinitions: [...READ_ONLY_TOOLS, ...STUBBED_TOOLS].map((name) =>
          createToolDefinition(name, options.cwd),
        ),
        cwd: options.cwd,
        // 回放只看报不报错，程序跑太久就算超时，不等真会话那么长。
        totalTimeoutMs: REPLAY_TOTAL_TIMEOUT_MS,
        perCallTimeoutMs: REPLAY_CALL_TIMEOUT_MS,
      }),
    );
  } else if ((READ_ONLY_TOOLS as readonly string[]).includes(call.tool)) {
    tool = toolsByName[call.tool];
  } else {
    return {
      after: '',
      touchedStub: false,
      skipped: (STUBBED_TOOLS as readonly string[]).includes(call.tool)
        ? `直呼 ${call.tool}（会改东西）`
        : `认不出的工具 ${call.tool}`,
    };
  }
  if (tool === undefined) return { after: '', touchedStub: false, skipped: '工具没建起来' };
  let args: unknown;
  try {
    const prepared =
      typeof tool.prepareArguments === 'function' ? tool.prepareArguments(call.args) : call.args;
    args = validateToolArguments(tool, {
      type: 'toolCall',
      id: 'replay',
      name: call.tool,
      arguments: prepared as never,
    });
  } catch (error) {
    return { after: classifyError(messageOf(error)), touchedStub: false, passedValidation: false };
  }
  try {
    const result = await tool.execute('replay', args as never, undefined, undefined);
    const text = oneLine(textOf((result as { content?: unknown }).content));
    const isError = (result as { isError?: unknown }).isError === true;
    return { after: isError ? classifyError(text) : OK, touchedStub, passedValidation: true };
  } catch (error) {
    return { after: classifyError(messageOf(error)), touchedStub, passedValidation: true };
  }
}

function messageOf(error: unknown): string {
  return oneLine(error instanceof Error ? error.message : String(error));
}

/** 原来卡在参数校验的几类：现在过了校验就算修好。 */
const VALIDATION_KINDS = new Set(['run_code 只给了 command', '别的工具参数不对']);

/** 回放若干会话文件或目录里当时报错的调用，按原来的类比现在。 */
export async function replayPaths(
  inputs: string[],
  options: ReplayOptions & { sampleLimit?: number },
): Promise<ReplayReport> {
  const files = sessionFiles(inputs);
  const sampleLimit = options.sampleLimit ?? 2;
  const skipped = new Map<string, number>();
  const byKind = new Map<
    string,
    { before: number; still: number; fixed: number; changed: number; samples: string[] }
  >();
  let calls = 0;
  let touched = 0;
  for (const file of files) {
    for (const call of recordedFailures(readFileSync(file, 'utf8'), basename(file).slice(0, 8))) {
      calls += 1;
      const outcome = await replayCall(call, options);
      if (outcome.skipped !== undefined) {
        skipped.set(outcome.skipped, (skipped.get(outcome.skipped) ?? 0) + 1);
        continue;
      }
      const kind = classifyError(call.before);
      const validationFixed = VALIDATION_KINDS.has(kind) && outcome.passedValidation === true;
      // 碰过桩的不论报没报错都不算：桩不报错，原来在那一步报的错现在看着「正常」也不作数。
      if (outcome.touchedStub && !validationFixed) {
        touched += 1;
        continue;
      }
      const entry = byKind.get(kind) ?? { before: 0, still: 0, fixed: 0, changed: 0, samples: [] };
      entry.before += 1;
      if (outcome.after === OK || validationFixed) entry.fixed += 1;
      else if (outcome.after === kind) entry.still += 1;
      else entry.changed += 1;
      if (outcome.after !== OK && entry.samples.length < sampleLimit) {
        entry.samples.push(
          `${call.session} ${call.tool}：现在${outcome.after}；原来 ${call.before.slice(0, 100)}`,
        );
      }
      byKind.set(kind, entry);
    }
  }
  return {
    sessions: files.length,
    calls,
    skipped: [...skipped].map(([reason, count]) => ({ reason, count })),
    touchedStub: touched,
    kinds: [...byKind]
      .map(([kind, entry]) => {
        const repaired = ERROR_KINDS.find((item) => item.kind === kind)?.fixed;
        return { kind, ...entry, ...(repaired === undefined ? {} : { repaired }) };
      })
      .sort((a, b) => b.before - a.before || a.kind.localeCompare(b.kind)),
  };
}

export function formatReplayReport(report: ReplayReport): string {
  const lines = [
    `${report.sessions} 个会话，当时报错的工具调用 ${report.calls} 条，拿现在的工具层回放：`,
  ];
  for (const item of report.kinds) {
    const mark = item.repaired === undefined ? '' : `（工具层 ${item.repaired}）`;
    lines.push(
      `- ${item.kind}${mark}：原来 ${item.before} 条，现在正常 ${item.fixed}、还是这类 ${item.still}、变成别的错 ${item.changed}`,
    );
    for (const sample of item.samples) lines.push(`    ${sample}`);
  }
  if (report.touchedStub > 0) {
    lines.push(`程序碰过桩（会改东西的那几步没真跑）、不算进比对的 ${report.touchedStub} 条`);
  }
  for (const item of report.skipped) lines.push(`没回放：${item.reason} ${item.count} 条`);
  return lines.join('\n');
}
