// 从风现有的 TypeBox 工具定义生成 TypeScript 声明，不手写。
// 工具定义一改（参数名、可选性、描述）这里生成的 d.ts 文本就跟着改。
import type { ToolDefinition } from '../tools/types.ts';

type Schema = Record<string, unknown>;

function isSchema(value: unknown): value is Schema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function literal(value: unknown): string {
  return JSON.stringify(value) ?? 'unknown';
}

function identifier(name: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(name) ? name : literal(name);
}

function jsdoc(description: unknown, indent: string): string {
  if (typeof description !== 'string' || description.trim().length === 0) return '';
  const lines = description
    .trim()
    .split('\n')
    .map((line) => `${indent} * ${line.replace(/\*\//g, '* /')}`);
  return `${indent}/**\n${lines.join('\n')}\n${indent} */\n`;
}

/** 把一段 JSON Schema（TypeBox 的序列化结果）渲染成 TypeScript 类型。 */
export function schemaToTs(schema: unknown, indent = ''): string {
  if (!isSchema(schema)) return 'unknown';

  if ('const' in schema) return literal(schema['const']);
  if (Array.isArray(schema['enum']) && schema['enum'].length > 0) {
    return schema['enum'].map(literal).join(' | ');
  }
  for (const key of ['anyOf', 'oneOf']) {
    const variants = schema[key];
    if (Array.isArray(variants) && variants.length > 0) {
      return variants.map((variant) => schemaToTs(variant, indent)).join(' | ');
    }
  }
  if (Array.isArray(schema['allOf']) && schema['allOf'].length > 0) {
    return schema['allOf'].map((variant) => schemaToTs(variant, indent)).join(' & ');
  }

  const type = schema['type'];
  if (type === 'string') return 'string';
  if (type === 'number' || type === 'integer') return 'number';
  if (type === 'boolean') return 'boolean';
  if (type === 'null') return 'null';
  if (type === 'array') {
    return `Array<${schemaToTs(schema['items'], indent)}>`;
  }
  if (type === 'object') {
    const properties = isSchema(schema['properties']) ? schema['properties'] : {};
    const names = Object.keys(properties);
    if (names.length === 0) return 'Record<string, unknown>';
    const required = Array.isArray(schema['required'])
      ? new Set(schema['required'].filter((item): item is string => typeof item === 'string'))
      : new Set<string>();
    const inner = `${indent}  `;
    const lines = names.map((name) => {
      const property = properties[name];
      const optional = required.has(name) ? '' : '?';
      return `${jsdoc(isSchema(property) ? property['description'] : undefined, inner)}${inner}${identifier(name)}${optional}: ${schemaToTs(property, inner)};`;
    });
    return `{\n${lines.join('\n')}\n${indent}}`;
  }
  return 'unknown';
}

/** 一个工具的函数声明；描述也来自工具定义。 */
export function toolToDeclaration(definition: ToolDefinition): string {
  const args = schemaToTs(definition.parameters);
  const doc = jsdoc(definition.description, '');
  return `${doc}declare function ${identifier(definition.name)}(args: ${args}): Promise<ProgramToolOutput>;`;
}

/** 生成 run_code 描述里的「可用工具绑定」段，顺序与传进来的工具定义一致。 */
export function generateTypeDeclarations(definitions: ToolDefinition[]): string {
  return definitions.map(toolToDeclaration).join('\n\n');
}

/**
 * run_code 的完整描述：用法 + 自动生成的工具声明 + 交回/输出约定。
 * 每次请求都带着它，而且排在最前面：文字只随工具定义变，不放时间、路径这类会变的东西。
 */
export function buildRunCodeDescription(definitions: ToolDefinition[]): string {
  return [
    '在一个 TypeScript 程序里调用风的工具。程序本身不能访问文件和网络，只能通过下面列出的工具绑定做事。',
    'code 和 description 都是必填参数：code 是程序正文，description 用一句话说明这段程序要做什么。',
    '一次调用做完一段连续的活：要读的文件、要跑的命令、改完要做的检查都写进同一个程序，互不依赖的用 Promise.all 一起跑；只有下一步必须先看到结果才能定时，才结束这次调用。',
    '只有交给 inspect(...values) 的值会回到对话，之后每次请求都要重发；中间结果留在程序里，只交回下一步要用的那几行。字符串原样交回，其余值按 JSON 交回。',
    '能事先写成判断的写进程序，比如失败才交回最后几十行、成功只交回一句；程序是 async 函数体，可以用 return 提前结束。',
    '往 bash 传多行脚本（python、node）用 String.raw 模板串：普通模板串会先把 \\n、\\t 变成真的换行和制表符，脚本里的字符串就断了。',
    '整段程序默认最多 10 分钟；bash 和 powershell 按各自的 timeout 参数（秒，默认 120，最长 1800）计时，显式要更久时时限跟着往后延，最多 30 分钟；其余工具每次最多 30 秒。出错时已完成的子调用会连同错误一起交回。',
    '程序跑在隔离的 QuickJS 里，没有 Node 的 process、require、Buffer：要等一会儿用 await sleep(毫秒)，等的时间算在时限里；console.log 和 inspect 一样，交给它的值会回到对话。',
    '',
    '示例：',
    'const [card, status] = await Promise.all([',
    '  read({ path: "D:/x/任务.md" }),',
    '  bash({ command: "git -C D:/x status --short" }),',
    ']);',
    'const todo = card.text.split("\\n").filter((line) => line.startsWith("- "));',
    'const test = await bash({ command: "cd D:/x && npm test 2>&1 | tail -30", timeout: 300 });',
    'inspect(todo, status.text, test.isError ? test.text : "测试通过");',
    '',
    '可用的工具绑定（类型声明由风现有工具定义自动生成）：',
    '',
    generateTypeDeclarations(definitions),
    '',
    'interface ProgramToolOutput {',
    '  /** 工具返回的文本块。 */',
    '  text: string;',
    '  /** 工具报的失败标记（命令非零退出码也算失败，但值仍会交回程序）。 */',
    '  isError: boolean;',
    '  /** 工具的结构化细节，不会直接进对话。 */',
    '  details: unknown;',
    '}',
    '',
    '/** 把要交回对话的值明确列在这里；没有 inspect 的值不会进入对话。 */',
    'declare function inspect(...values: unknown[]): void;',
    '',
    '/** 等一会儿再往下跑，单位毫秒。 */',
    'declare function sleep(ms: number): Promise<void>;',
  ].join('\n');
}
