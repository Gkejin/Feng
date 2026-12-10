import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as setup } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

/**
 * 端到端开跑前先起一次应用、等它连上基座再关掉。构建以后第一次起应用是冷启动（机械硬盘上要一分多钟），
 * 两个 worker 一开场同时冷启动还互相抢盘，排在最前的几条用例的步骤被拖慢到超时
 * （2026-11-30 全量里 acp-m5 就这样红过一次：基座握手花了 27 秒，用例自己的步骤又超了 60 秒，单跑 12 秒就过）。
 * 这一步把冷启动挪到并行之前，VS Code 的集成测试在并行前也预启动一次。构建产物没变过就跳过，单跑一两条不多花时间。
 */
const root = fileURLToPath(new URL('../..', import.meta.url));
const MARK = join(root, '.cache', 'e2e-预热.json');
/** 每次构建最后写的那份：它的修改时间变了，就是重新构建过。 */
const SHELL_PRODUCT = join(root, 'apps', 'shell', 'dist', 'main.js');

function productStamp(): string {
  const exe = process.env['FENG_E2E_EXE'];
  const file = exe ?? SHELL_PRODUCT;
  try {
    return `${exe === undefined ? '源码态' : '产物'}:${file}:${statSync(file).mtimeMs}`;
  } catch {
    return '';
  }
}

function lastStamp(): string {
  if (!existsSync(MARK)) return '';
  try {
    const parsed = JSON.parse(readFileSync(MARK, 'utf8')) as { stamp?: unknown };
    return typeof parsed.stamp === 'string' ? parsed.stamp : '';
  } catch {
    return '';
  }
}

setup('构建以后先冷启动一次应用', async () => {
  const stamp = productStamp();
  setup.skip(stamp !== '' && stamp === lastStamp(), '构建产物没变过，这台已经热过');
  const { electronApp } = await launchApp();
  try {
    // 冷启动只为把缓存热起来，起来就关；以后在这中间加步骤也一定关窗。
  } finally {
    await electronApp.close();
  }
  mkdirSync(dirname(MARK), { recursive: true });
  writeFileSync(MARK, JSON.stringify({ stamp, at: new Date().toISOString() }), 'utf8');
});
