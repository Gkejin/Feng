import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const BUNDLE_SCRIPT = join(ROOT, 'scripts', 'build-servers.mjs');
const BUNDLE_DIR = join(ROOT, 'build', 'bundle', 'plugins');

/**
 * 防复发：发布版里 ESM 插件单文件曾因 "Dynamic require of events / node:fs is not supported" 加载失败。
 * 根因是 esbuild 把 CJS 依赖（@feng/store、ws 等）打进 format:'esm' 单文件时，把 require('events')、
 * require('node:fs') 转成 __require 垫片，而 ESM 作用域里没有真实 require，运行时就抛这个错，
 * 导致 Gemini 网页版、记忆管理、worktrees 等插件在发布版里起不来。
 * 根治是给 ESM 产物注入 createRequire(import.meta.url) 垫片，让 __require 回落到真实 require。
 */
describe('ESM 插件单文件打包的 require 兼容', () => {
  const scriptText = readFileSync(BUNDLE_SCRIPT, 'utf8');

  it('打包脚本给 ESM 产物注入 createRequire banner', () => {
    expect(scriptText).toContain('createRequire');
    expect(scriptText).toContain('import.meta.url');
    expect(scriptText).toContain('banner');
    // banner 只挂在 ESM 目标上，基座打成 CJS 本身有真实 require，不挂。
    expect(scriptText).toMatch(/format\s*===\s*'esm'[\s\S]*banner/u);
  });

  it('Node 内置模块走外部引用', () => {
    // external 列表里要兜住 node: 前缀的内置模块，别让它们被打进单文件。
    const externalBlock = scriptText.slice(
      scriptText.indexOf('const external'),
      scriptText.indexOf('const targets'),
    );
    expect(externalBlock).toContain('node:*');
  });

  it('打包产物（若存在）加载不抛 Dynamic require 错', async () => {
    if (!existsSync(BUNDLE_DIR)) {
      // 还没跑过打包（比如全新克隆），只校验配置；产物校验在跑过打包后生效。
      return;
    }
    const ids = readdirSync(BUNDLE_DIR).filter((id) =>
      existsSync(join(BUNDLE_DIR, id, 'server', 'index.mjs')),
    );
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const entry = join(BUNDLE_DIR, id, 'server', 'index.mjs');
      try {
        await import(pathToFileURL(entry).href);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        expect(message).not.toMatch(/Dynamic require of/u);
        throw error;
      }
    }
  });
});
