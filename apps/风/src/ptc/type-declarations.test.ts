// 类型声明必须从风现有的 TypeBox 工具定义生成，不能手写一份迟早会对不上的副本。
import { describe, expect, it } from 'vitest';
import { Type } from 'typebox';
import { createAllToolDefinitions } from '../tools/index.ts';
import type { ToolDefinition } from '../tools/types.ts';
import {
  buildRunCodeDescription,
  generateTypeDeclarations,
  schemaToTs,
} from './type-declarations.ts';

describe('run_code 的 TypeScript 声明生成', () => {
  it('从风的 6 个工具定义生成声明，字段、可选性和描述都跟着定义走', () => {
    const definitions = Object.values(createAllToolDefinitions(process.cwd()));
    const declarations = generateTypeDeclarations(definitions);

    expect(declarations).toContain('declare function read(args: {');
    expect(declarations).toContain('path: string;');
    expect(declarations).toContain('offset?: number;');
    expect(declarations).toContain('declare function edit(args: {');
    expect(declarations).toContain('edits: Array<{');
    expect(declarations).toContain('oldText: string;');
    expect(declarations).toContain('declare function powershell(args: {');
    expect(declarations.match(/declare function \w+\(args: /g)).toHaveLength(6);
    // 描述也来自工具定义，风没有系统提示词。
    expect(declarations).toContain('Path to the file to read');
  });

  it('工具定义一改声明就改，不需要同步改另一份手写文本', () => {
    const base: ToolDefinition = {
      name: 'probe',
      label: 'probe',
      description: '探针',
      parameters: Type.Object({ old: Type.String() }),
      execute: () => Promise.resolve({ content: [], details: {} }),
    };
    expect(generateTypeDeclarations([base])).toContain('old: string;');

    const changed: ToolDefinition = {
      ...base,
      description: '改过的探针',
      parameters: Type.Object({ fresh: Type.Number(), maybe: Type.Optional(Type.Boolean()) }),
    };
    const text = generateTypeDeclarations([changed]);
    expect(text).toContain('改过的探针');
    expect(text).toContain('fresh: number;');
    expect(text).toContain('maybe?: boolean;');
    expect(text).not.toContain('old: string;');
  });

  it('run_code 描述点名 code/description 并带 inspect 约定', () => {
    const text = buildRunCodeDescription(Object.values(createAllToolDefinitions(process.cwd())));
    expect(text).toContain('code 和 description 都是必填参数');
    expect(text).toContain('只有交给 inspect(...values) 的值会回到对话');
    expect(text).toContain('declare function inspect(...values: unknown[]): void;');
    expect(text).toContain('interface ProgramToolOutput');
  });

  it('联合、数组、整数、描述分别渲染成合适的 TypeScript', () => {
    const schema = Type.Object({
      mode: Type.Union([Type.Literal('a'), Type.Literal('b')]),
      count: Type.Integer(),
      tags: Type.Array(Type.String(), { description: '标签' }),
    });
    const text = schemaToTs(schema);
    expect(text).toContain('mode: "a" | "b";');
    expect(text).toContain('count: number;');
    expect(text).toContain('tags: Array<string>;');
    expect(text).toContain('标签');
  });
});
