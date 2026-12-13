// 只给测试用的假运行时：理解 run_code 描述里那一小段 JS 语法（await 工具调用、变量、inspect、
// Promise.all、throw、死循环），不注册进正式入口。真运行时另行实现 PtcRuntime 接口。
import type { PtcRuntime, PtcRunRequest } from './types.ts';

class ParseError extends Error {}

/** 在字符串/括号之外按分隔符切开，支持对象、数组、字符串里的逗号。 */
export function splitTopLevel(text: string, delimiter: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | undefined;
  let escaped = false;
  let current = '';
  for (const char of text) {
    if (quote !== undefined) {
      current += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char;
      current += char;
      continue;
    }
    if (char === '{' || char === '[' || char === '(') depth += 1;
    if (char === '}' || char === ']' || char === ')') depth -= 1;
    if (char === delimiter && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current.trim());
  return parts;
}

/** 把 TypeScript 转出来的 JS 按顶层分号切成语句（字符串/括号里的分号不算）。 */
export function splitStatements(code: string): string[] {
  return splitTopLevel(code, ';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

interface Cursor {
  text: string;
  at: number;
}

function skipSpace(cursor: Cursor): void {
  while (cursor.at < cursor.text.length && /\s/.test(cursor.text[cursor.at] ?? '')) cursor.at += 1;
}

function parseString(cursor: Cursor): string {
  const quote = cursor.text[cursor.at];
  cursor.at += 1;
  let value = '';
  while (cursor.at < cursor.text.length) {
    const char = cursor.text[cursor.at++];
    if (char === quote) return value;
    if (char !== '\\') {
      value += char;
      continue;
    }
    const next = cursor.text[cursor.at++];
    switch (next) {
      case 'n':
        value += '\n';
        break;
      case 'r':
        value += '\r';
        break;
      case 't':
        value += '\t';
        break;
      case '\\':
        value += '\\';
        break;
      case '"':
        value += '"';
        break;
      case "'":
        value += "'";
        break;
      default:
        value += next ?? '';
    }
  }
  throw new ParseError('假运行时：字符串没有结束');
}

function parseLiteralValue(cursor: Cursor, env: Record<string, unknown>): unknown {
  skipSpace(cursor);
  const char = cursor.text[cursor.at];
  if (char === '"' || char === "'" || char === '`') return parseString(cursor);
  if (char === '{') {
    cursor.at += 1;
    const result: Record<string, unknown> = {};
    skipSpace(cursor);
    if (cursor.text[cursor.at] === '}') {
      cursor.at += 1;
      return result;
    }
    for (;;) {
      skipSpace(cursor);
      const keyChar = cursor.text[cursor.at];
      const key = keyChar === '"' || keyChar === "'" ? parseString(cursor) : readIdentifier(cursor);
      skipSpace(cursor);
      if (cursor.text[cursor.at] !== ':') throw new ParseError('假运行时：对象字面量缺少冒号');
      cursor.at += 1;
      result[key] = parseLiteralValue(cursor, env);
      skipSpace(cursor);
      if (cursor.text[cursor.at] === ',') {
        cursor.at += 1;
        continue;
      }
      if (cursor.text[cursor.at] === '}') {
        cursor.at += 1;
        return result;
      }
      throw new ParseError('假运行时：对象字面量没有正确结束');
    }
  }
  if (char === '[') {
    cursor.at += 1;
    const result: unknown[] = [];
    skipSpace(cursor);
    if (cursor.text[cursor.at] === ']') {
      cursor.at += 1;
      return result;
    }
    for (;;) {
      result.push(parseLiteralValue(cursor, env));
      skipSpace(cursor);
      if (cursor.text[cursor.at] === ',') {
        cursor.at += 1;
        continue;
      }
      if (cursor.text[cursor.at] === ']') {
        cursor.at += 1;
        return result;
      }
      throw new ParseError('假运行时：数组没有正确结束');
    }
  }
  const rest = cursor.text.slice(cursor.at);
  const number = /^-?\d+(?:\.\d+)?/.exec(rest);
  if (number) {
    cursor.at += number[0].length;
    return Number(number[0]);
  }
  if (rest.startsWith('true')) {
    cursor.at += 4;
    return true;
  }
  if (rest.startsWith('false')) {
    cursor.at += 5;
    return false;
  }
  if (rest.startsWith('null')) {
    cursor.at += 4;
    return null;
  }
  const identifier = readIdentifier(cursor);
  if (identifier.length === 0) throw new ParseError(`假运行时：看不懂的值 ${rest.slice(0, 40)}`);
  if (identifier === 'undefined') return undefined;
  if (!(identifier in env)) throw new ParseError(`假运行时：未定义的变量 ${identifier}`);
  let value: unknown = env[identifier];
  while (cursor.text[cursor.at] === '.') {
    cursor.at += 1;
    const property = readIdentifier(cursor);
    if (property.length === 0) throw new ParseError('假运行时：属性名缺失');
    if (typeof value !== 'object' || value === null) {
      throw new ParseError(`假运行时：${identifier} 没有属性 ${property}`);
    }
    value = (value as Record<string, unknown>)[property];
  }
  return value;
}

function readIdentifier(cursor: Cursor): string {
  skipSpace(cursor);
  const match = /^[A-Za-z_$][\w$]*/.exec(cursor.text.slice(cursor.at));
  if (!match) return '';
  cursor.at += match[0].length;
  return match[0];
}

/** 解析一个表达式：变量、字面量、工具调用、await、Promise.all。 */
async function evaluate(
  expression: string,
  request: PtcRunRequest,
  env: Record<string, unknown>,
): Promise<unknown> {
  let text = expression.trim();
  while (text.startsWith('await ')) text = text.slice(6).trim();

  const parallel = /^Promise\.all\(\s*\[([\s\S]*)\]\s*\)$/.exec(text);
  if (parallel) {
    const items = splitTopLevel(parallel[1] ?? '', ',').filter((item) => item.length > 0);
    return Promise.all(items.map((item) => evaluate(item, request, env)));
  }

  const call = /^([A-Za-z_$][\w$]*)\(([\s\S]*)\)$/.exec(text);
  if (call) {
    const name = call[1];
    if (name === undefined) throw new ParseError('假运行时：解析不出工具调用名');
    const binding = request.tools[name];
    if (!binding) throw new ParseError(`假运行时：没有绑定工具 ${name}`);
    const argsText = (call[2] ?? '').trim();
    const args = argsText.length === 0 ? {} : parseLiteralValue({ text: argsText, at: 0 }, env);
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      throw new ParseError('假运行时：工具参数必须是对象');
    }
    return binding(args as Record<string, unknown>, request.signal);
  }

  return parseLiteralValue({ text, at: 0 }, env);
}

/** 假运行时不真的跑 JS 解释器：模型在测试里只写这段小语法。死循环也在这里被中断信号打断。 */
export function createFakeRuntime(): PtcRuntime {
  return {
    async run(request) {
      const env: Record<string, unknown> = {};
      const initialDeadline = Date.now() + request.timeoutMs;
      const currentDeadline = () => request.getDeadlineMs?.() ?? initialDeadline;
      const check = () => {
        if (request.signal.aborted) throw new Error('程序已被中断');
        if (Date.now() >= currentDeadline()) throw new Error('程序超过总时限');
      };

      for (const statement of splitStatements(request.code)) {
        check();
        const text = statement.trim();

        if (/^(?:while\s*\(\s*true\s*\)|for\s*\(\s*;\s*;\s*\))/.test(text)) {
          for (;;) {
            check();
            await new Promise((resolve) => setTimeout(resolve, 2));
          }
        }

        const thrown =
          /^throw\s+(?:new\s+Error\s*)?\(([\s\S]*)\)$/.exec(text) ??
          /^throw\s+([\s\S]+)$/.exec(text);
        if (thrown) {
          const value = await evaluate(thrown[1] ?? '', request, env);
          throw new Error(String(value));
        }

        const inspectCall = /^inspect\(([\s\S]*)\)$/.exec(text);
        if (inspectCall) {
          const args = splitTopLevel(inspectCall[1] ?? '', ',').filter((arg) => arg.length > 0);
          for (const arg of args) request.inspect(await evaluate(arg, request, env));
          continue;
        }

        const arrayAssignment = /^(?:const|let|var)\s*\[([\w$,\s]+)\]\s*=\s*([\s\S]+)$/.exec(text);
        if (arrayAssignment) {
          const names = splitTopLevel(arrayAssignment[1] ?? '', ',');
          const values = await evaluate(arrayAssignment[2] ?? '', request, env);
          if (!Array.isArray(values)) throw new ParseError('假运行时：数组解构的右边不是数组');
          names.forEach((name, index) => {
            env[name] = values[index];
          });
          continue;
        }

        const assignment = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([\s\S]+)$/.exec(text);
        if (assignment) {
          const name = assignment[1];
          if (name === undefined) continue;
          env[name] = await evaluate(assignment[2] ?? '', request, env);
          continue;
        }

        await evaluate(text, request, env);
      }
      return { ok: true };
    },
  };
}
