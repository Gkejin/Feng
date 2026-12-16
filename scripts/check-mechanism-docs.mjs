#!/usr/bin/env node
/**
 * 机制手册防过期检查。条目格式见 docs/机制/模板.md：开头 frontmatter 写「代码位置」和「最后核对 <日期> <提交号>」。
 * 默认：对每个条目跑 git log <提交号>..HEAD -- <代码位置>，有改动就报「可能过期」；
 * 提交号在本仓库历史里找不到（比如历史被重写过）也报，免得这种条目永远不报、悄悄过期；浅克隆里找不到不算数，照旧跳过。
 * --staged：只看暂存区，改到某条目的代码位置文件却没一起改该条目，就提醒。
 * 两种模式都只提醒不拦（条目刚开始写，拦了会挡住别人的提交）；提醒写 stderr，退出码恒 0。
 * 用法：node scripts/check-mechanism-docs.mjs [--staged]
 * 可用 FENG_MECHANISM_ROOT 覆盖仓库根（隔离测试用）。
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env['FENG_MECHANISM_ROOT'] ?? fileURLToPath(new URL('..', import.meta.url));
const DOCS_DIR = 'docs/机制';
/** 不是机制条目：模板、目录索引、数值总表。 */
const SKIP_FILES = new Set(['模板.md', '索引.md', '数值总表.md']);

/**
 * 解析一份条目开头的 frontmatter。
 * @param {string} text
 * @param {string} file 仓库相对路径（/ 分隔），用于提醒
 * @returns {{ file: string, title: string, codePaths: string[], commit: string | null }}
 */
export function parseEntry(text, file = '') {
  const lines = text.split(/\r?\n/u);
  const result = { file, title: '', codePaths: [], commit: null };
  if (lines[0]?.trim() !== '---') return result;
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end < 0) return result;

  let section = '';
  for (const line of lines.slice(1, end)) {
    if (/^标题\s*:/u.test(line)) {
      result.title = line.replace(/^标题\s*:\s*/u, '').trim();
      section = '';
    } else if (/^代码位置\s*:/u.test(line)) {
      section = 'code';
    } else if (/^最后核对\s*:/u.test(line)) {
      const m = line.match(/^最后核对\s*:\s*\S+\s+([0-9a-fA-F]+)\s*$/u);
      result.commit = m ? m[1] : null;
      section = '';
    } else if (/^[\w\u4e00-\u9fff]+\s*:/u.test(line)) {
      section = '';
    } else if (section === 'code') {
      const m = line.match(/^\s*-\s+(.+?)\s*$/u);
      if (m) result.codePaths.push(m[1].replaceAll('\\', '/'));
    }
  }
  return result;
}

/** 递归收集 docs/机制 下所有条目的 frontmatter。 */
export function collectEntries(root = ROOT) {
  const base = join(root, DOCS_DIR);
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.md') && !SKIP_FILES.has(entry.name))
        files.push(full);
    }
  };
  walk(base);
  return files
    .map((full) =>
      parseEntry(readFileSync(full, 'utf8'), relative(root, full).replaceAll('\\', '/')),
    )
    .filter((entry) => entry.codePaths.length > 0 || entry.commit !== null);
}

/**
 * 默认模式：提交号之后代码位置被改过的条目报「可能过期」。
 * gitLogFn 返回 git log 输出（空串表示无改动），返回 null 表示提交号在历史里找不到；单测里可注入假的。
 * @param {readonly ReturnType<typeof parseEntry>[]} entries
 * @param {(entry: ReturnType<typeof parseEntry>) => string | null} gitLogFn
 * @returns {string[]}
 */
export function staleWarnings(entries, gitLogFn) {
  const warnings = [];
  for (const entry of entries) {
    if (!entry.commit || entry.codePaths.length === 0) continue;
    let output;
    try {
      output = gitLogFn(entry);
    } catch {
      continue;
    }
    if (output === null) {
      warnings.push(
        `${entry.file}：没法判断是否过期——「最后核对」的提交号 ${entry.commit} 在本仓库历史里找不到。照模板逐条对到现在的代码，再把「最后核对」换成新提交号。`,
      );
      continue;
    }
    if (!output.trim()) continue;
    const changed = [
      ...new Set(
        output
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
      ),
    ];
    const shown = changed.slice(0, 5).join('、') + (changed.length > 5 ? ' 等' : '');
    warnings.push(
      `${entry.file}：可能过期——「最后核对」之后代码位置有 ${changed.length} 处改动（${entry.commit}）：${shown}。核对后把「最后核对」换成新提交号。`,
    );
  }
  return warnings;
}

/**
 * --staged 模式：改到代码位置却没一起改条目的，报出来。
 * @param {readonly ReturnType<typeof parseEntry>[]} entries
 * @param {readonly string[]} stagedFiles 仓库相对路径（/ 分隔）
 * @returns {string[]}
 */
export function stagedWarnings(entries, stagedFiles) {
  const changed = new Set(stagedFiles.map((file) => file.replaceAll('\\', '/')));
  const warnings = [];
  for (const entry of entries) {
    if (entry.codePaths.length === 0 || changed.has(entry.file)) continue;
    const hit = entry.codePaths.filter((path) => changed.has(path));
    if (hit.length > 0)
      warnings.push(
        `${entry.file}：代码位置的 ${hit.join('、')} 这次提交了，但条目没一起改；顺手核对并更新「最后核对」。`,
      );
  }
  return warnings;
}

function git(args) {
  return spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

/** 浅克隆只拉了最近一段历史，找不到旧提交号说明不了什么。 */
function isShallow() {
  const result = git(['rev-parse', '--is-shallow-repository']);
  return result.status === 0 && result.stdout.trim() === 'true';
}

let shallow;

function gitLogSince(entry) {
  const result = git(['log', '--format=%h %s', `${entry.commit}..HEAD`, '--', ...entry.codePaths]);
  if (result.status === 0) return result.stdout;
  // 提交号找不到：完整历史里报出来，浅克隆里跳过；别的 git 错照旧跳过（只提醒，不拦）。
  const exists = git(['cat-file', '-e', `${entry.commit}^{commit}`]).status === 0;
  if (exists) return '';
  shallow ??= isShallow();
  return shallow ? '' : null;
}

function stagedFileList() {
  const result = git(['diff', '--cached', '--name-only']);
  if (result.status !== 0) return [];
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function main() {
  const entries = collectEntries();
  const stagedMode = process.argv.includes('--staged');
  const warnings = stagedMode
    ? stagedWarnings(entries, stagedFileList())
    : staleWarnings(entries, gitLogSince);
  for (const warning of warnings) console.warn('[机制手册] ' + warning);
  if (warnings.length === 0)
    console.log(
      stagedMode
        ? `机制手册暂存区检查通过：${entries.length} 条无漏改`
        : `机制手册防过期检查通过：${entries.length} 条`,
    );
  // 只提醒不拦：退出码恒 0。
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
