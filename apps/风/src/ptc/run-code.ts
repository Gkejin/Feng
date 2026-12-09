// run_code 工具：模型写 TypeScript，宿主转成 JS 后交给运行时；运行时只能调桥接进来的工具绑定。
// 所有子调用都进风的原生工具实现，守卫（意图/复读/结束进程/文件写队列）照原样走。
import { stripTypeScriptTypes } from 'node:module';
import * as ts from 'typescript';
import { Type } from 'typebox';
import type { AgentToolResult, AnyAgentTool } from '@feng/agent-core';
import type { ToolDefinition } from '../tools/types.ts';
import {
  DEFAULT_MAX_RETURN_BYTES,
  DEFAULT_PER_CALL_TIMEOUT_MS,
  DEFAULT_TOTAL_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  RUN_CODE_TOOL_NAME,
  type ProgramToolOutput,
  type PtcAlert,
  type PtcRuntime,
  type PtcSubcallEvent,
  type PtcWatchMode,
} from './types.ts';
import { buildRunCodeDescription } from './type-declarations.ts';
import { DEFAULT_TIMEOUT_SECONDS as SHELL_DEFAULT_TIMEOUT_SECONDS } from '../tools/bash.ts';

/** 带 timeout 参数的工具到点后还要收尾（结束进程、交回已有输出），子调用多等这么久。 */
export const SHELL_TIMEOUT_GRACE_MS = 5_000;

/** alert_only 下到点只报预警，之后每隔这么久重报一次，直到命令自然结束或上级叫停。 */
const ALERT_REPEAT_MS = 3 * 60_000;

/**
 * 一次子调用最多等多久。参数里声明了 timeout（秒）的工具（bash、powershell）按它自己的时限再加
 * SHELL_TIMEOUT_GRACE_MS，没传就按它的默认 120 秒，让工具自己先到点、带着已有输出交回；
 * 其余工具用 fallbackMs。上限是 maxTimeoutMs：命令工具能要到 30 分钟，整段程序的时限也跟着延到那里。
 * 原来一律 30 秒：测试、类型检查、提交脚本常被掐断（11-21 到 11-23 的会话里 152 次），
 * 模型只好改成后台跑再轮询，一件活白白多发好几个请求。
 */
/** 工具参数里有没有 timeout 一项（bash、powershell 有）。 */
function hasTimeoutParameter(definition: ToolDefinition | undefined): boolean {
  const schema: unknown = definition?.parameters;
  if (typeof schema !== 'object' || schema === null) return false;
  const properties: unknown = Reflect.get(schema, 'properties');
  return typeof properties === 'object' && properties !== null && 'timeout' in properties;
}

/** 只有命令显式报出的正数 timeout 才能延长整段程序的时限；默认值和普通工具仍受总时限约束。 */
function hasExplicitTimeout(
  definition: ToolDefinition | undefined,
  args: Record<string, unknown>,
): boolean {
  return (
    hasTimeoutParameter(definition) &&
    typeof args['timeout'] === 'number' &&
    Number.isFinite(args['timeout']) &&
    args['timeout'] > 0
  );
}

export function subcallTimeoutMs(
  definition: ToolDefinition | undefined,
  args: Record<string, unknown>,
  fallbackMs: number,
  maxTimeoutMs: number,
): number {
  if (!hasTimeoutParameter(definition)) return fallbackMs;
  const raw = args['timeout'];
  const seconds =
    typeof raw === 'number' && Number.isFinite(raw) && raw > 0
      ? raw
      : SHELL_DEFAULT_TIMEOUT_SECONDS;
  return Math.min(maxTimeoutMs, Math.max(fallbackMs, seconds * 1000 + SHELL_TIMEOUT_GRACE_MS));
}

function renderValue(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * inspect 交回的值怎么写进对话：字符串原样写（换行、引号、反斜杠都不转义，省字数，
 * 模型照着改文件也不会抄成转义后的样子），其余值写 JSON；多个值逐个标号。
 */
export function renderInspected(values: unknown[]): string {
  if (values.length === 1) return renderValue(values[0]);
  return values.map((value, index) => `[${index + 1}]\n${renderValue(value)}`).join('\n\n');
}

const runCodeSchema = Type.Object({
  code: Type.String({
    description: '要执行的 TypeScript 程序正文；只能调用描述里列出的工具绑定。',
  }),
  description: Type.String({ description: '一句话说明这段程序要做什么。' }),
});

/** 程序里写 process、require 这类名字的，多半以为自己跑在 Node 里。 */
const NODE_GLOBALS: ReadonlySet<string> = new Set([
  'process',
  'require',
  'Buffer',
  'path',
  'fs',
  'module',
  'exports',
  '__dirname',
  '__filename',
  'global',
]);

/**
 * 程序因为「某个名字没定义」停下时，按最常见的两种来路补一句改法。
 * 2026-11-24 到 26 日风的会话里：PIPESTATUS 这类 shell 变量写进 JS 模板字符串 34 次，
 * 当成 Node 去用 process、require、Buffer、path 42 次，每次都多一个请求重来。
 */
export function undefinedNameHint(error: string, tools: string[]): string | undefined {
  const name = /'([A-Za-z_$][\w$]*)' is not defined/.exec(error)?.[1];
  if (name === undefined) return undefined;
  const dollar = '$';
  if (/^[A-Z][A-Z0-9_]*$/.test(name)) {
    return `「${name}」像 shell 变量：命令写在 JS 模板字符串里时，${dollar}{…} 会先被 JS 当成插值，String.raw 也挡不住。带 ${dollar}{…} 的命令改用普通引号写，或在普通模板字符串里写成 \\${dollar}{${name}}。`;
  }
  if (NODE_GLOBALS.has(name)) {
    return `程序跑在隔离的 QuickJS 里，没有 Node 的 ${name}：读文件、看环境变量、跑脚本都交给工具（${tools.join('、')}）。`;
  }
  return undefined;
}

/** 一段文字像不像程序：用了 await、inspect，或者直接调了绑定的工具。 */
function looksLikeProgram(text: string, tools: ReadonlySet<string>): boolean {
  if (/\bawait\s|\binspect\(/u.test(text)) return true;
  return [...tools].some((name) => text.includes(`${name}(`));
}

/**
 * 模型常把 run_code 当 bash 调，只给 command 或 cmd（2026-11-24 到 26 日 25 次，次次报参数不对再重发）。
 * 没有 code 时照它的意思处理：写的像程序（cmd 里写了 await、inspect 或调工具）就当程序跑；
 * 像命令就包成一段调命令工具的程序，优先 bash，没开 bash 用 powershell；两个都没开就原样交给校验报错。
 * 回放 11-24 到 28 日报错的调用查出：用 cmd 的 11 次，其中 3 次写的是程序（2026-11-29）。
 */
export function commandAsProgram(
  args: unknown,
  tools: ReadonlySet<string>,
): { code: string; description: string } | undefined {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined;
  const record = args as Record<string, unknown>;
  if (typeof record['code'] === 'string') return undefined;
  const text =
    typeof record['command'] === 'string'
      ? record['command']
      : typeof record['cmd'] === 'string'
        ? record['cmd']
        : undefined;
  if (text === undefined) return undefined;
  if (looksLikeProgram(text, tools)) {
    return {
      code: text,
      description:
        typeof record['description'] === 'string' && record['description'] !== ''
          ? record['description']
          : '跑一段程序（写进了 cmd，按程序处理）',
    };
  }
  const shell = tools.has('bash') ? 'bash' : tools.has('powershell') ? 'powershell' : undefined;
  if (shell === undefined) return undefined;
  const call = {
    command: text,
    ...(typeof record['timeout'] === 'number' ? { timeout: record['timeout'] } : {}),
  };
  return {
    code: `const r = await ${shell}(${JSON.stringify(call)});\ninspect(r.text);`,
    description:
      typeof record['description'] === 'string' && record['description'] !== ''
        ? record['description']
        : `用 ${shell} 跑一条命令（run_code 只给了 command，按一条命令处理）`,
  };
}

export interface RunCodeResultDetails {
  mode: 'ptc';
  subcallEvents: PtcSubcallEvent[];
  outputBytes: number;
  truncated: boolean;
}

export interface RunCodeToolOptions {
  /** 运行时接口；真运行时在第二步接进来，测试时注入假运行时。 */
  runtime: PtcRuntime;
  /** 可被代码调用的原生工具（风已经建好的 Tool 实例）。 */
  tools: Record<string, AnyAgentTool>;
  /** 与 tools 对应的工具定义，只用来生成描述里的类型声明。 */
  toolDefinitions: ToolDefinition[];
  cwd: string;
  /** 子调用事件写进会话日志；由 cli 传日志函数。 */
  onSubcall?: (event: PtcSubcallEvent) => void;
  totalTimeoutMs?: number;
  perCallTimeoutMs?: number;
  maxReturnBytes?: number;
  /** 看门狗模式：abort 到点就停（默认）；alert_only 到点只上报预警，不擅自中止。 */
  watchMode?: PtcWatchMode;
  /** 看门狗到点的预警回调；alert_only 下靠它把预警上报给上级。 */
  onAlert?: (alert: PtcAlert) => void;
}

/** TypeScript → JavaScript。只去类型，不做类型检查；模型写不可擦除的语法会在运行时报错。 */
export function transpileTypeScript(code: string): string {
  return stripTypeScriptTypes(code, { mode: 'strip' });
}

/** 按 UTF-8 字节截断，不把多字节字符切成两半；尾部注明截断。 */
export function truncateToBytes(
  text: string,
  maxBytes: number,
): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return { text, truncated: false };
  const head = Buffer.from(text, 'utf8').subarray(0, Math.max(0, maxBytes - 64));
  let cut = head.length;
  while (cut > 0 && ((head[cut - 1] ?? 0) & 0xc0) === 0x80) cut -= 1;
  const note = '\n…（已截断：交回结果超过字节上限）';
  return { text: `${head.subarray(0, cut).toString('utf8')}${note}`, truncated: true };
}

/** 参数摘要只记键、类型与字节数，不记参数值：日志和会话里不写密钥/令牌/密码。 */
export function summarizeArgs(args: unknown): Record<string, string> {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return {};
  const summary: Record<string, string> = {};
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      summary[key] = `array(${value.length})`;
    } else if (typeof value === 'object' && value !== null) {
      summary[key] = `object(${Object.keys(value).length})`;
    } else {
      summary[key] = `${typeof value}:${Buffer.byteLength(String(value), 'utf8')}B`;
    }
  }
  return summary;
}

/** 文件类工具的路径供压缩器续接文件清单；非文件工具没有这个字段。 */
function pathsOfArgs(args: unknown): string[] | undefined {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined;
  const value = (args as Record<string, unknown>)['path'];
  if (typeof value !== 'string' || value.length === 0) return undefined;
  return [value];
}

/** 把工具结果变成程序可读的普通值；图片/details 不直接进对话。 */
function toProgramOutput(result: AgentToolResult<unknown>): ProgramToolOutput {
  const content = Array.isArray(result.content) ? result.content : [];
  const text = content
    .filter(
      (part) =>
        typeof part === 'object' && part !== null && (part as { type?: unknown }).type === 'text',
    )
    .map((part) => {
      const text = (part as { text?: unknown }).text;
      return typeof text === 'string' ? text : '';
    })
    .join('\n');
  return { text, isError: result.isError === true, details: result.details };
}

/** 安全地量一段值的字节大小；循环引用或不可序列化的值也不让整个 run_code 挂掉。 */
function bytesOf(value: unknown): number {
  try {
    const text = JSON.stringify(value);
    return Buffer.byteLength(text ?? 'undefined', 'utf8');
  } catch {
    return 0;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const PARSE_ERROR_COMMON_CAUSE =
  '常见原因：要写的内容里有反引号或 ${ 套进了模板字符串，改成按行放进数组再 join，或用普通引号拼接。';

function isParseError(error: unknown): boolean {
  return (
    error instanceof SyntaxError ||
    (typeof error === 'object' &&
      error !== null &&
      (error as { name?: string }).name === 'SyntaxError')
  );
}

/** TypeScript 解析器保留源码位置；node 的 strip 错误只给消息，位置在这里补出来。 */
function parseErrorLocation(
  code: string,
  error: unknown,
): { line: number; column: number; text: string; position: number } {
  const source = ts.createSourceFile(
    'program.ts',
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const diagnostics = (source as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] })
    .parseDiagnostics;
  const diagnostic = diagnostics?.find((item) => typeof item.start === 'number');
  let position = diagnostic?.start;
  if (typeof position !== 'number' || position < 0 || position > code.length) {
    const token = /got\s+'([^']+)'/.exec(errorMessage(error))?.[1];
    position = token ? code.indexOf(token) : 0;
    if (position < 0) position = 0;
  }
  const { line, character } = source.getLineAndCharacterOfPosition(position);
  const lines = code.split(/\r?\n/);
  return { line: line + 1, column: character + 1, text: lines[line] ?? '', position };
}

/** 出错那行超过这么长就只截出错处前后一段：整行几百列时，模型看不出错在哪一处。 */
const EXCERPT_BEFORE = 80;
const EXCERPT_AFTER = 40;

/** 截出错处前后一段，用 ▶ 标出错位置；行不长就原样给整行。 */
function errorExcerpt(text: string, column: number): string {
  if (text.length <= EXCERPT_BEFORE + EXCERPT_AFTER) return text;
  const at = Math.min(Math.max(column - 1, 0), text.length);
  const start = Math.max(0, at - EXCERPT_BEFORE);
  const end = Math.min(text.length, at + EXCERPT_AFTER);
  const head = start > 0 ? '…' : '';
  const tail = end < text.length ? '…' : '';
  return `${head}${text.slice(start, at)}▶${text.slice(at, end)}${tail}`;
}

/** 少写右花括号时的报法：要逗号、出错处是右括号、前面紧挨着模板字符串收尾的反引号。 */
const MISSING_BRACE_HINT =
  '模板字符串后面紧跟着右括号，多半是 bash({ command: `…` }) 少写了右花括号：在反引号和右括号之间补一个 }。';

/** 认得出的具体写错给一句改法；认不出就给通用原因。2026-11-29 盘会话：20 条语法错里 16 条是这一种。 */
function parseErrorHint(code: string, error: unknown, position: number): string {
  const before = code.slice(0, position).trimEnd();
  const after = code.slice(position).trimStart();
  const wantsComma = /expected ','|',' expected/iu.test(errorMessage(error));
  if (wantsComma && after.startsWith(')') && before.endsWith('`')) return MISSING_BRACE_HINT;
  return PARSE_ERROR_COMMON_CAUSE;
}

function parseErrorKey(error: unknown): string {
  return errorMessage(error).replace(/\s+/g, ' ').trim();
}

function describeParseError(code: string, error: unknown, repeated: boolean): string {
  const location = parseErrorLocation(code, error);
  return [
    '这是你写的程序本身语法错，不是工具执行失败。',
    `原始错误：${errorMessage(error)}`,
    `出错位置：第 ${location.line} 行第 ${location.column} 列`,
    `出错原文：${errorExcerpt(location.text, location.column)}`,
    parseErrorHint(code, error, location.position),
    ...(repeated ? ['同一个解析错误连续出现两次：这次换写法，不要再照原样重试。'] : []),
  ].join('\n');
}

/** 建 run_code 的工具定义。模型可见性由 cli 在 LLM 边界过滤，执行边界由 beforeToolCall 把门。 */
export function createRunCodeToolDefinition(
  options: RunCodeToolOptions,
): ToolDefinition<typeof runCodeSchema, RunCodeResultDetails> {
  const totalTimeoutMs = Math.min(
    options.totalTimeoutMs ?? DEFAULT_TOTAL_TIMEOUT_MS,
    MAX_TIMEOUT_MS,
  );
  const perCallTimeoutMs = options.perCallTimeoutMs ?? DEFAULT_PER_CALL_TIMEOUT_MS;
  const maxReturnBytes = options.maxReturnBytes ?? DEFAULT_MAX_RETURN_BYTES;
  const definitionByName = new Map(
    options.toolDefinitions.map((definition) => [definition.name, definition]),
  );
  // 解析错误按原始报错识别；只有连续两次都是同一个错才追加换写法的提醒。
  // 中间任何一次正常执行完（含运行时报错）都清掉，避免隔很久的相同错误被误判为连续。
  let lastParseErrorKey: string | undefined;

  const boundNames = new Set(Object.keys(options.tools));

  return {
    name: RUN_CODE_TOOL_NAME,
    label: RUN_CODE_TOOL_NAME,
    description: buildRunCodeDescription(options.toolDefinitions),
    parameters: runCodeSchema,
    prepareArguments: (args) =>
      (commandAsProgram(args, boundNames) ?? args) as { code: string; description: string },
    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const start = Date.now();
      const controller = new AbortController();
      const abortFromParent = () => controller.abort();
      signal?.addEventListener('abort', abortFromParent, { once: true });
      const watchMode = options.watchMode ?? 'abort';
      // 预警上报不能因为外部回调抛错就中断程序；只负责把到点这件事转达出去。
      const reportAlert = (alert: PtcAlert) => {
        try {
          options.onAlert?.(alert);
        } catch {
          // 上报失败不影响程序继续跑。
        }
      };
      let timedOut = false;
      // 总时限要跟着那条要跑十几分钟的命令往后延，所以定时器得能重新摆：默认 10 分钟，最多 30 分钟。
      let limitMs = totalTimeoutMs;
      let deadlineAt = start + limitMs;
      let totalTimer: NodeJS.Timeout | undefined;
      // alert_only 下一次重报预警的时刻：报过一次就排到 ALERT_REPEAT_MS 之后。
      // 不能只看 deadlineAt：到点后它不再往后推，定时器会以 0 毫秒无限重排，空转占满一个核还狂发预警。
      let nextTotalAlertAt = 0;
      const armTotalTimer = () => {
        if (totalTimer !== undefined) clearTimeout(totalTimer);
        totalTimer = setTimeout(
          () => {
            if (watchMode === 'alert_only') {
              // 上级接入模式：到点只上报预警，不中止程序；之后定期重报直到自然结束或外部 signal。
              const elapsed = Date.now() - start;
              reportAlert({
                kind: 'total',
                elapsedMs: elapsed,
                limitMs,
                message: `程序执行已到 ${limitMs}ms 总时限（只预警，不中止）`,
              });
              nextTotalAlertAt = Date.now() + ALERT_REPEAT_MS;
              armTotalTimer();
            } else {
              timedOut = true;
              controller.abort();
            }
          },
          Math.max(0, Math.max(deadlineAt, nextTotalAlertAt) - Date.now()),
        );
      };
      armTotalTimer();

      const inspected: unknown[] = [];
      const events: PtcSubcallEvent[] = [];
      const completed: { event: PtcSubcallEvent; output: ProgramToolOutput }[] = [];
      let programError: string | undefined;

      const emit = (event: PtcSubcallEvent) => {
        events.push(event);
        options.onSubcall?.(event);
      };

      const bindings: Record<
        string,
        (args: Record<string, unknown>, callSignal: AbortSignal) => Promise<unknown>
      > = {};
      for (const [name, tool] of Object.entries(options.tools)) {
        bindings[name] = async (args, callSignal) => {
          const index = events.length + 1;
          const subcallId = `${toolCallId}:sub:${index}`;
          const callStarted = Date.now();
          const child = new AbortController();
          const abortChild = () => child.abort();
          callSignal.addEventListener('abort', abortChild, { once: true });
          let callTimer: ReturnType<typeof setTimeout> | undefined;
          const definition = definitionByName.get(name);
          const requestedTimeoutMs = subcallTimeoutMs(
            definition,
            args,
            perCallTimeoutMs,
            MAX_TIMEOUT_MS,
          );
          const explicitTimeout = hasExplicitTimeout(definition, args);
          const remainingMs = Math.max(0, deadlineAt - callStarted);
          const maxRemainingMs = Math.max(0, start + MAX_TIMEOUT_MS - callStarted);
          // 显式长命令可以延长总时限；没显式要时长的命令仍被当前总时限封住。
          const callTimeoutMs = explicitTimeout
            ? Math.min(requestedTimeoutMs, maxRemainingMs)
            : Math.min(requestedTimeoutMs, remainingMs);
          if (explicitTimeout && callStarted + callTimeoutMs > deadlineAt) {
            deadlineAt = Math.min(callStarted + callTimeoutMs, start + MAX_TIMEOUT_MS);
            limitMs = deadlineAt - start;
            armTotalTimer();
          }
          let failed: string | undefined;
          let fatal: string | undefined;
          let output: ProgramToolOutput = { text: '', isError: false, details: undefined };

          try {
            const prepared =
              typeof tool.prepareArguments === 'function' ? tool.prepareArguments(args) : args;
            const pending = tool.execute(subcallId, prepared as never, child.signal, undefined);
            // 子调用超时：abort 模式先掐断工具自己的 signal 再结束等待；
            // alert_only 模式只上报预警、不掐断，等工具自然完成或外部 signal 取消。
            const raced = await Promise.race([
              pending,
              new Promise<never>((_, reject) => {
                const onCallDeadline = (repeatDelayMs?: number) => {
                  callTimer = setTimeout(() => {
                    if (watchMode === 'alert_only') {
                      reportAlert({
                        kind: 'subcall',
                        tool: name,
                        elapsedMs: Date.now() - callStarted,
                        limitMs: callTimeoutMs,
                        message: `子调用 ${name} 已到 ${callTimeoutMs}ms 时限（只预警，不中止）`,
                      });
                      onCallDeadline(ALERT_REPEAT_MS);
                    } else {
                      child.abort();
                      reject(new Error(`子调用 ${name} 超过 ${callTimeoutMs}ms`));
                    }
                  }, repeatDelayMs ?? callTimeoutMs);
                };
                onCallDeadline();
                callSignal.addEventListener('abort', () => reject(new Error('子调用被取消')), {
                  once: true,
                });
              }),
            ]);
            output = toProgramOutput(raced);
            if (output.isError) failed = `工具 ${name} 返回失败`;
          } catch (error) {
            failed = errorMessage(error);
            fatal = failed;
          } finally {
            if (callTimer !== undefined) clearTimeout(callTimer);
            callSignal.removeEventListener('abort', abortChild);
          }

          const durationMs = Date.now() - callStarted;
          const paths = pathsOfArgs(args);
          const event: PtcSubcallEvent = {
            type: 'ptc_subcall',
            parentToolCallId: toolCallId,
            index,
            tool: name,
            argsSummary: summarizeArgs(args),
            durationMs,
            resultBytes: bytesOf(output),
            ok: failed === undefined,
            ...(failed ? { error: failed } : {}),
            ...(paths ? { paths } : {}),
            timestamp: Date.now(),
          };
          emit(event);
          if (failed === undefined) completed.push({ event, output });
          if (fatal !== undefined) throw new Error(fatal);
          return output;
        };
      }

      try {
        let js: string | undefined;
        let parseFailed = false;
        try {
          js = transpileTypeScript(params.code);
        } catch (error) {
          if (isParseError(error)) {
            parseFailed = true;
            const key = parseErrorKey(error);
            programError = describeParseError(params.code, error, lastParseErrorKey === key);
            lastParseErrorKey = key;
          } else {
            programError = errorMessage(error);
          }
        }
        if (!parseFailed && js !== undefined) {
          lastParseErrorKey = undefined;
          try {
            const result = await options.runtime.run({
              code: js,
              tools: bindings,
              inspect: (value) => inspected.push(value),
              signal: controller.signal,
              // 初始时限仍传给运行时，真正生效的截止时间由可重摆的 getDeadlineMs 提供。
              // QuickJS 的同步死循环只能靠运行时自己的中断 handler 打破，宿主 setTimeout 来不及执行。
              timeoutMs: totalTimeoutMs,
              getDeadlineMs: () => deadlineAt,
              watchMode,
              onAlert: reportAlert,
            });
            if (!result.ok) {
              programError = result.error ?? '程序执行失败';
              const hint = undefinedNameHint(programError, [...boundNames]);
              if (hint !== undefined) programError = `${programError}\n${hint}`;
            }
          } catch (error) {
            programError = errorMessage(error);
          }
        }
      } finally {
        if (totalTimer !== undefined) clearTimeout(totalTimer);
        signal?.removeEventListener('abort', abortFromParent);
      }
      // 自己的定时器到了就报实际生效的时限：可能已经被那条长命令延到 30 分钟以内。
      if (timedOut) {
        programError = `程序执行超过 ${limitMs}ms 总时限`;
      }

      const sections: string[] = [];
      if (inspected.length > 0) {
        sections.push(`交回结果：\n${renderInspected(inspected)}`);
      } else if (programError === undefined) {
        sections.push('（程序没有用 inspect 交回任何结果）');
      }
      if (programError !== undefined) sections.push(`程序未正常结束：${programError}`);
      if (programError !== undefined && completed.length > 0) {
        sections.push(
          `已完成的子调用：\n${completed
            .map(({ event, output }) => `${event.index}. ${event.tool}：${output.text}`)
            .join('\n')}`,
        );
      }
      const cut = truncateToBytes(sections.join('\n\n'), maxReturnBytes);
      const details: RunCodeResultDetails = {
        mode: 'ptc',
        subcallEvents: events,
        outputBytes: Buffer.byteLength(cut.text, 'utf8'),
        truncated: cut.truncated,
      };
      const result: AgentToolResult<RunCodeResultDetails> = {
        content: [{ type: 'text', text: cut.text }],
        details,
        isError: programError !== undefined,
      };
      void ctx;
      void start;
      return result;
    },
  };
}
