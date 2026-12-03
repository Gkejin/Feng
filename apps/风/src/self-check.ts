// 风的自检：不调模型，只查这台机器上风干活要的几样在不在、能不能用。
// 打包后风从只读的包里跑、家在数据文件夹，漏带一个依赖或家写不进去，要到第一次派活才炸；自检提前查出来。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FENG_MODEL_ENV } from '@feng/contracts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getQuickJS } from 'quickjs-emscripten';
import * as ts from 'typescript';
import {
  applyModelEnvironment,
  redactSecretText,
  type FengModelConfig,
  type ModelEnvironment,
} from './model-env.ts';

export interface SelfCheckItem {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

async function check(name: string, probe: () => string | Promise<string>): Promise<SelfCheckItem> {
  try {
    return { name, ok: true, detail: await probe() };
  } catch (error) {
    return { name, ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** 会话记录写在家里的 sessions 下：真写一个文件再删掉，只读、没权限、盘满都在这里露出来。 */
function homeWritable(home: string): string {
  const dir = join(home, 'sessions');
  mkdirSync(dir, { recursive: true });
  const probe = join(dir, `.自检-${process.pid}`);
  writeFileSync(probe, '1');
  rmSync(probe);
  return home;
}

function settingsReadable(home: string, env: ModelEnvironment): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(home, '设置.json'), 'utf8')) as unknown;
  } catch {
    // 不把 JSON 解析器的原文抛出去：坏设置里可能夹着密钥。
    throw new Error('设置.json 不是有效的 JSON');
  }
  const rawModel =
    typeof parsed === 'object' && parsed !== null && '模型' in parsed
      ? (parsed as { 模型?: unknown }).模型
      : undefined;
  const model =
    typeof rawModel === 'object' && rawModel !== null ? (rawModel as Record<string, unknown>) : {};
  const base: { 模型: FengModelConfig } = {
    模型: {
      服务: typeof model['服务'] === 'string' ? model['服务'] : '',
      接口: typeof model['接口'] === 'string' ? model['接口'] : '',
      地址: typeof model['地址'] === 'string' ? model['地址'] : '',
      模型名: typeof model['模型名'] === 'string' ? model['模型名'] : '',
      密钥: typeof model['密钥'] === 'string' ? model['密钥'] : '',
      ...(typeof model['上下文窗口'] === 'number' ? { 上下文窗口: model['上下文窗口'] } : {}),
      单次最多输出: typeof model['单次最多输出'] === 'number' ? model['单次最多输出'] : 0,
    },
  };
  const resolved = applyModelEnvironment(base, env).settings.模型;
  if (resolved.模型名 === '') {
    throw new Error('设置.json 里没写「模型」的「模型名」');
  }
  const detail = resolved.服务 ? `${resolved.服务} 的 ${resolved.模型名}` : resolved.模型名;
  return redactSecretText(detail, [resolved.密钥, env[FENG_MODEL_ENV.apiKey]]);
}

/** run_code 的程序在 QuickJS 里跑：真起一个上下文算一道加法，wasm 读不到就在这里报。 */
async function programRuntime(): Promise<string> {
  const QuickJS = await getQuickJS();
  const context = QuickJS.newContext();
  try {
    const handle = context.unwrapResult(context.evalCode('1 + 1'));
    const value = context.getNumber(handle);
    handle.dispose();
    if (value !== 2) throw new Error(`算 1 + 1 得了 ${value}`);
    return 'QuickJS';
  } finally {
    context.dispose();
  }
}

/** run_code 先用 TypeScript 的解析器查语法错，再交给运行时。 */
function syntaxChecker(): string {
  const source = ts.createSourceFile(
    '自检.ts',
    'const a: number = 1;',
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const diagnostics =
    (source as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics ?? [];
  if (diagnostics.length > 0) throw new Error(`正确的程序也报了 ${diagnostics.length} 处语法错`);
  return `TypeScript ${ts.version}`;
}

function mcpSdk(): string {
  new Client({ name: 'feng-self-check', version: '0.0.0' });
  return '官方 SDK';
}

export async function runSelfCheck(
  home: string,
  env: ModelEnvironment = process.env,
): Promise<SelfCheckItem[]> {
  const items = [
    await check('家能写', () => homeWritable(home)),
    await check('设置读得到', () => settingsReadable(home, env)),
    await check('跑程序的运行时', programRuntime),
    await check('程序语法检查', syntaxChecker),
    await check('外部工具（MCP）', mcpSdk),
  ];
  return items.map((item) => ({
    ...item,
    detail: redactSecretText(item.detail, [env[FENG_MODEL_ENV.apiKey]]),
  }));
}
