// 覆盖：全部
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const require = createRequire(import.meta.url);
// 在 Node 侧 require('electron') 拿到的是 Electron 可执行文件路径，不是运行时 API。
const electronPath = require('electron') as string;
const toolEntry = fileURLToPath(new URL('../../tools/design-shot/dist/main.js', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

const GOOD_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>最小稿</title>
<style>body{margin:0;padding:24px;background:#fafafa;color:#111;font-family:sans-serif}
h1{color:#0b5}section{background:#fff;padding:12px;border:1px solid #ddd}</style></head>
<body><h1>最小设计稿</h1><section><p>这是一段用来验证截图器的中文正文，字数足够多，不会判成空页。</p></section></body>
</html>`;
const BLANK_HTML =
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>空白</title></head><body></body></html>';
const BOOM_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>抛错</title></head>
<body><p>这里有可见文字，足够多，不会被当成空页。</p><script>throw new Error('故意抛错的探针')</script></body></html>`;

interface RunResult {
  readonly code: number;
  readonly stdout: string;
}

async function runShot(
  htmlPath: string,
  pngPath: string,
  width: number,
  height: number,
): Promise<RunResult> {
  expect(existsSync(toolEntry), '先跑 npx pnpm build（verify 已含）').toBe(true);
  return new Promise<RunResult>((resolve, reject) => {
    const child = spawn(
      electronPath,
      [toolEntry, htmlPath, pngPath, String(width), String(height)],
      {
        cwd: repoRoot,
      },
    );
    let stdout = '';
    // 30 秒没跑完就杀整棵进程树并报错，不留截图器在后台
    const timer = setTimeout(() => {
      if (child.pid !== undefined) {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      }
      child.kill();
      reject(new Error('截图器超过 30 秒没跑完，已结束进程树'));
    }, 30_000);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout });
    });
  });
}

function pngSize(buffer: Buffer): { width: number; height: number } {
  // 8 字节签名 + 4 字节长度 + 4 字节 'IHDR' + 宽(4) + 高(4)
  expect(buffer.subarray(1, 4).toString()).toBe('PNG');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

test('最小 HTML 跑通：退出码 0、PNG 尺寸等于给定宽高', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'design-shot-test-'));
  try {
    const htmlPath = join(scratch, 'good.html');
    const pngPath = join(scratch, 'nested', 'good.png');
    await writeFile(htmlPath, GOOD_HTML, 'utf8');

    const result = await runShot(htmlPath, pngPath, 640, 400);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('结果：通过');
    expect(result.stdout).toContain('页面可见文字');

    const png = await readFile(pngPath);
    expect(pngSize(png)).toEqual({ width: 640, height: 400 });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('空白稿判不通过并非零退出，输出点名可见文字太少和整页纯色', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'design-shot-blank-'));
  try {
    const htmlPath = join(scratch, 'blank.html');
    await writeFile(htmlPath, BLANK_HTML, 'utf8');

    const result = await runShot(htmlPath, join(scratch, 'blank.png'), 640, 400);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('[异常] 页面可见文字太少');
    expect(result.stdout).toContain('[异常] 整页只有一种颜色');
    expect(result.stdout).toContain('结果：不通过');
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('页面抛错被抓出来并非零退出', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'design-shot-boom-'));
  try {
    const htmlPath = join(scratch, 'boom.html');
    await writeFile(htmlPath, BOOM_HTML, 'utf8');

    const result = await runShot(htmlPath, join(scratch, 'boom.png'), 640, 400);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain('[异常] 页面报错');
    expect(result.stdout).toContain('故意抛错的探针');
    // 字数够多，不能因为抛错顺带被误判成空页
    expect(result.stdout).not.toContain('[异常] 页面可见文字太少');
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
