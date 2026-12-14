/**
 * 「查资源」MCP 服务的进程入口：派活插件给会话挂上，用 stdio 一行一条 JSON-RPC。
 * 要读哪份文件由插件经环境变量 FENG_MY_RESOURCES_FILE 交过来；只读，不写任何东西。
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { todayKey } from '../server/model.mjs';
import { createResourcesMcp } from './core.mjs';

/** 文件不在回 null（当没记过）；别的读错原样抛，交给核心回一句中文。 */
export async function readResourcesFile(path) {
  if (typeof path !== 'string' || path.trim() === '') return null;
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'ENOENT') return null;
    throw error;
  }
}

export function main() {
  const file = process.env['FENG_MY_RESOURCES_FILE'] ?? '';
  const server = createResourcesMcp({
    readText: () => readResourcesFile(file),
    today: () => todayKey(Date.now()),
  });
  let buffer = '';
  let work = Promise.resolve();
  async function answer(lines) {
    for (const line of lines) {
      if (line.trim() === '') continue;
      let response;
      try {
        response = await server.handleMessage(JSON.parse(line));
      } catch (error) {
        process.stderr.write(`${String(error)}\n`);
        continue;
      }
      if (response !== null) process.stdout.write(`${JSON.stringify(response)}\n`);
    }
  }
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += String(chunk);
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    work = work.then(() => answer(lines));
  });
  process.stdin.once('end', () => {
    void work.finally(() => process.exit(0));
  });
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
