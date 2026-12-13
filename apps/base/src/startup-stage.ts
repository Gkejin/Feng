import { writeFileSync, renameSync, rmSync } from 'node:fs';
import type { StartupStage } from '@feng/contracts';

/** 先从堆栈里跳过 Node 内部与依赖，取第一处项目自己代码的文件和行。 */
export function parseErrorLocation(stack: string | undefined): { file: string; line: number } {
  if (stack === undefined) {
    return { file: '', line: 0 };
  }
  for (const line of stack.split(/\r?\n/)) {
    const body = line
      .trim()
      .replace(/^at\s+/, '')
      .replace(/\)$/, '');
    const match = /^(.*):(\d+):\d+$/.exec(body);
    if (match === null) {
      continue;
    }
    let raw = match[1]!;
    const open = raw.lastIndexOf('(');
    if (open >= 0) {
      raw = raw.slice(open + 1);
    }
    raw = raw
      .replace(/^async\s+/, '')
      .replace(/^file:\/\//, '')
      .replace(/\\/g, '/');
    if (
      raw.startsWith('node:') ||
      /(^|\/)node_modules\//.test(raw) ||
      /(^|\/)internal\//.test(raw)
    ) {
      continue;
    }
    if (!/(^|\/)(apps|packages|plugins|scripts|tests)\//.test(raw)) {
      continue;
    }
    return { file: raw, line: Number(match[2]) };
  }
  return { file: '', line: 0 };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 阶段文件小、写入要原子：先写临时文件再改名，壳不会读到半份 JSON。 */
export function writeStartupStage(filePath: string, stage: StartupStage, error?: unknown): void {
  const location =
    error === undefined
      ? { file: '', line: 0 }
      : parseErrorLocation(error instanceof Error ? error.stack : undefined);
  const record = {
    stage,
    message: error === undefined ? '' : errorMessage(error),
    ...location,
  };
  const tempPath = `${filePath}.tmp-${process.pid}`;
  try {
    writeFileSync(tempPath, `${JSON.stringify(record)}\n`, 'utf8');
    renameSync(tempPath, filePath);
  } catch {
    rmSync(tempPath, { force: true });
  }
}

export function clearStartupStage(filePath: string): void {
  try {
    rmSync(filePath, { force: true });
  } catch {
    // 阶段文件清不掉不能挡住握手和正常关停。
  }
}
