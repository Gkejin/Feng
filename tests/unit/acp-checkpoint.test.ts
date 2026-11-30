import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const sourcePath = fileURLToPath(
  new URL('../../plugins/acp-driver/checkpoint.ts', import.meta.url),
);

it('ACP 检查点模块保留三种还原模式的导出', () => {
  const source = readFileSync(sourcePath, 'utf8');
  expect(source).toContain("export type CheckpointMode = 'code' | 'conversation' | 'both'");
  expect(source).toContain('export function createCheckpoint');
  expect(source).toContain('export function applyCheckpoint');
});
