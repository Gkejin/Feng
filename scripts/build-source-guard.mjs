/**
 * 出包途中源码守卫：出包开始和结束各拍一次源码快照，比对之间有没有被改过。
 * 2026-12-09 出测试版时，前端会话在出包途中新建 plugins/task-board/client/ui/approval-history.ts
 * 并改了 CenterFinished.tsx，出包后核对按磁盘现状追导入，报「缺 approval-history.ts」，
 * 表面像打包漏文件，真原因是出包途中源码变了，包里可能混着改了一半的代码。
 * 纯函数：只通过注入的 git、readFile 取值，自己不读磁盘、不起进程。
 */
import { createHash } from 'node:crypto';

const IGNORED_PREFIXES = ['tests/', 'docs/'];

/**
 * 单测文件不算源码改动：它们不进运行时（apps/风、apps/知识库 的 .test.ts 打包时排除，
 * 插件里的单测也不会被加载），2026-12-10 04:18 出包途中前端提交了
 * apps/ui/src/components/status/no-plugin-panel.test.ts，整包作废，白等一轮。
 */
const IGNORED_SUFFIXES = ['.test.ts', '.test.tsx', '.test.mjs', '.test.js'];

/** 状态行（porcelain v1）里取路径；重命名行取箭头后的新路径。 */
function parseStatus(statusText) {
  const lines = new Map();
  for (const line of statusText.split(/\r?\n/u)) {
    if (line.length < 4) continue;
    let path = line.slice(3);
    const arrow = path.indexOf(' -> ');
    if (arrow !== -1) path = path.slice(arrow + 4);
    lines.set(path, line);
  }
  return lines;
}

function isIgnored(path) {
  const normalized = path.replaceAll('\\', '/');
  if (IGNORED_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return true;
  return IGNORED_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

function digest(content) {
  return createHash('sha1').update(content).digest('hex');
}

/**
 * 拍一次源码状态：HEAD、git status --porcelain --untracked-files=all 的状态行、
 * 每个未提交文件内容的 sha1。git(args) 和 readFile(path) 由调用方注入。
 */
export function sourceSnapshot({ git, readFile }) {
  const head = git(['rev-parse', 'HEAD']);
  const status = git(['status', '--porcelain', '--untracked-files=all']);
  const files = {};
  for (const path of parseStatus(status).keys()) {
    try {
      files[path] = digest(readFile(path));
    } catch {
      // 出包时被删掉的文件读不到，记空摘要：前后都删就一样，中途被删才算改动。
      files[path] = '';
    }
  }
  return { head, status, files };
}

/**
 * 出包前后不同的路径：HEAD 前进时把 before..after 之间提交改到的文件（changedBetween）也算上，
 * tests/、docs/ 和单测文件（*.test.ts、*.test.tsx、*.test.mjs、*.test.js）不算；排好序去重。
 */
export function sourceChangesDuring(before, after, changedBetween = []) {
  const beforeStatus = parseStatus(before.status);
  const afterStatus = parseStatus(after.status);
  const candidates = new Set(changedBetween);
  for (const path of Object.keys(before.files)) candidates.add(path);
  for (const path of Object.keys(after.files)) candidates.add(path);
  for (const path of beforeStatus.keys()) candidates.add(path);
  for (const path of afterStatus.keys()) candidates.add(path);
  const changed = [];
  for (const path of candidates) {
    if (isIgnored(path)) continue;
    if (changedBetween.includes(path)) {
      changed.push(path);
      continue;
    }
    const beforeHash = before.files[path] ?? '';
    const afterHash = after.files[path] ?? '';
    const beforeLine = beforeStatus.get(path) ?? '';
    const afterLine = afterStatus.get(path) ?? '';
    if (beforeHash !== afterHash || beforeLine !== afterLine) changed.push(path);
  }
  return [...new Set(changed)].sort();
}
