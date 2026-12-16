/**
 * 右栏「文件」「审阅」的后端（走查第 31 条）：只读地看一段对话绑的工作区。
 * - 哪段对话绑了哪些工作区，只认群插件广播的 groups/state（会话上的 workspaces），不信界面给的路径；
 *   界面只给会话号、第几个工作区和工作区里的相对路径。
 * - 读盘只用 ctx.fs({ readonlyAllow: [工作区] })；每个目标再看真实路径，链接指到工作区外的一律拒。
 * - git 只跑只读命令（workspace-git.mjs）。
 * 命令名、上限和错误说法在契约 workspace-files.ts；回执走 projects/files，按 requestId 认领。
 */
import { Buffer } from 'node:buffer';
import { join } from 'node:path';
import { clearTimeout, setTimeout } from 'node:timers';
import {
  PROJECTS_FILES_EVENT,
  WORKSPACE_CHANGES_LIMIT,
  WORKSPACE_DIFF_LIMIT_BYTES,
  WORKSPACE_FILES_ERROR_TEXT,
  WORKSPACE_FILES_OP,
  WORKSPACE_HEAVY_DIRS,
  WORKSPACE_HIDDEN_NAMES,
  WORKSPACE_IMAGE_PREVIEW_BYTES,
  WORKSPACE_LIST_LIMIT,
  WORKSPACE_LIST_SCAN_LIMIT,
  WORKSPACE_READ_CEILING_BYTES,
  WORKSPACE_TEXT_PREVIEW_BYTES,
  isWorkspaceFilesOp,
  normalizeWorkspaces,
  workspaceImageMime,
  workspaceRelativePath,
} from '@feng/contracts';
import { binaryByName, ignoredByGitignore, looksBinary, parseGitignore } from './gate.mjs';
import { isInsideRoot, pathKey } from './paths.mjs';
import {
  EMPTY_TREE,
  addedFileDiff,
  clipDiff,
  currentBranch,
  defaultBase,
  gitRepoOf,
  hasHead,
  hunksOf,
  ignoredPaths,
  listBranches,
  parseNameStatus,
  parseNumstat,
  parseStatus,
  runGit,
} from './workspace-git.mjs';

const PLUGIN_ID = 'projects';
const GROUPS_STATE_EVENT = 'groups/state';
const GROUPS_COMMAND_EVENT = 'groups/command';
/** 没收到过这段对话时，请群插件重发一次状态，最多等这么久。 */
const SESSION_WAIT_MS = 3000;
/** 「未提交」里没进版本库的新文件，最多替多少个数行数（要整份读出来）。 */
const UNTRACKED_COUNT_LIMIT = 200;
/** 基座作用域越界时 AppError 的编号（apps/base/src/kernel/capabilities.ts）。 */
const OUT_OF_SCOPE_CODE = 'CAPABILITY_FS_OUT_OF_SCOPE';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value) {
  return typeof value === 'string' ? value : '';
}

/** 带编号的错：回执里只写编号和契约里那句话。 */
export class WorkspaceFilesError extends Error {
  constructor(code) {
    super(WORKSPACE_FILES_ERROR_TEXT[code] ?? WORKSPACE_FILES_ERROR_TEXT.unreadable);
    this.code = code;
  }
}

function fail(code) {
  throw new WorkspaceFilesError(code);
}

/** 读盘出的错换成编号：找不到、不是目录、越界、其余都算读不了。 */
export function fsErrorCode(error) {
  const code = isRecord(error) || error instanceof Error ? error.code : undefined;
  if (code === 'ENOENT') return 'missing';
  if (code === 'ENOTDIR') return 'not-dir';
  if (code === OUT_OF_SCOPE_CODE) return 'outside';
  return 'unreadable';
}

/** 名字排序：不分大小写，数字按大小。 */
function compareNames(a, b) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

/** 一项是普通文件（带大小）、真目录，还是链接；链接一律不跟进去，也不给看内容。 */
async function classify(fs, path, expectedReal) {
  try {
    return { kind: 'file', size: await fs.size(path) };
  } catch {
    // 不是普通文件：目录、链接或读不到，往下分。
  }
  try {
    const real = await fs.realpath(path);
    if (pathKey(real) === pathKey(expectedReal)) return { kind: 'dir' };
  } catch {
    // 链到作用域外或断了的链接：realpath 抛错，按链接算。
  }
  return { kind: 'link' };
}

/** 文本只给前 limit 字节，截在最后一个整行上；去掉开头的 BOM。 */
export function clipText(bytes, limit) {
  const truncated = bytes.length > limit;
  let text = Buffer.from(bytes.subarray(0, limit)).toString('utf8');
  if (truncated) {
    text = text.replace(/�$/u, '');
    const cut = text.lastIndexOf('\n');
    if (cut > 0) text = text.slice(0, cut + 1);
  }
  if (text.startsWith('﻿')) text = text.slice(1);
  return { text, truncated };
}

function lineCount(text) {
  if (text === '') return 0;
  const lines = text.split(/\r?\n/u);
  return lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
}

/**
 * 装上右栏文件后端：监听群状态记下每段对话的工作区，回一个 { execute, dispose }。
 * execute(op, record) 回给界面的结果（{ ok: true, ... } 或 { ok: false, code, error }）。
 */
export function createWorkspaceFiles(ctx, resources) {
  let disposed = false;
  const exec = isRecord(resources) && isRecord(resources['exec']) ? resources['exec'] : null;
  /** 会话号 → 工作区清单；每次收到群状态整份换掉（删了的会话跟着没了）。 */
  let sessions = new Map();
  const waiters = new Set();

  const stopGroups = ctx.on(GROUPS_STATE_EVENT, (payload) => {
    const view = isRecord(payload) && isRecord(payload['state']) ? payload['state'] : null;
    if (view === null || !Array.isArray(view['sessions'])) return;
    const next = new Map();
    for (const session of view['sessions']) {
      if (!isRecord(session) || str(session['id']) === '') continue;
      next.set(session['id'], normalizeWorkspaces(session['workspaces']));
    }
    sessions = next;
    for (const waiter of [...waiters]) waiter.check();
  });

  /** 插件晚于群插件装上时还没收到过状态：请群插件按这段对话重发一次，等一会儿。 */
  function refresh(sessionId) {
    return new Promise((resolve) => {
      const waiter = {
        check: () => {
          if (sessions.has(sessionId)) waiter.finish();
        },
        finish: () => {
          waiters.delete(waiter);
          clearTimeout(timer);
          resolve();
        },
      };
      const timer = setTimeout(() => waiter.finish(), SESSION_WAIT_MS);
      waiters.add(waiter);
      ctx.emit(GROUPS_COMMAND_EVENT, { type: GROUPS_COMMAND_EVENT, op: 'state', sessionId });
    });
  }

  async function workspacesOf(sessionId) {
    if (sessionId === '') fail('no-session');
    if (!sessions.has(sessionId)) await refresh(sessionId);
    const list = sessions.get(sessionId);
    if (list === undefined) fail('no-session');
    if (list.length === 0) fail('no-workspace');
    return list;
  }

  /** 第几个工作区：只认会话上登记的那几个，界面给的是下标不是路径。 */
  async function rootOf(record) {
    const workspaces = await workspacesOf(str(record['sessionId']));
    const raw = record['root'] ?? 0;
    const index = Number.isInteger(raw) ? raw : -1;
    if (index < 0 || index >= workspaces.length) fail('bad-path');
    const root = workspaces[index];
    const fs = ctx.fs({ readonlyAllow: [root] });
    let real;
    try {
      real = await fs.realpath(root);
    } catch (error) {
      fail(fsErrorCode(error));
    }
    return { index, root, real, fs };
  }

  /**
   * 工作区里的一个位置：相对路径先过契约（拒 ..、绝对路径、盘符），不许进 .git；
   * 再看真实路径还在工作区真实路径里面，链接跳出去的拒。
   */
  async function targetOf(rootInfo, value) {
    const rel = workspaceRelativePath(value ?? '');
    if (rel === null) fail('bad-path');
    if (rel.split('/').some((part) => WORKSPACE_HIDDEN_NAMES.includes(part))) fail('bad-path');
    const abs = rel === '' ? rootInfo.root : join(rootInfo.root, ...rel.split('/'));
    let real;
    try {
      real = await rootInfo.fs.realpath(abs);
    } catch (error) {
      fail(fsErrorCode(error));
    }
    if (!isInsideRoot(rootInfo.real, real)) fail('outside');
    return { rel, abs, real };
  }

  async function readRootGitignore(rootInfo) {
    try {
      const path = join(rootInfo.root, '.gitignore');
      if (!(await rootInfo.fs.exists(path))) return [];
      const size = await rootInfo.fs.size(path);
      if (size > WORKSPACE_TEXT_PREVIEW_BYTES) return [];
      return parseGitignore(await rootInfo.fs.readText(path));
    } catch {
      return [];
    }
  }

  async function list(record) {
    const rootInfo = await rootOf(record);
    const target = await targetOf(rootInfo, record['path']);
    let names;
    try {
      names = await rootInfo.fs.list(target.abs);
    } catch (error) {
      fail(fsErrorCode(error));
    }
    const visible = names
      .filter((name) => !WORKSPACE_HIDDEN_NAMES.includes(name))
      .sort(compareNames);
    const scanned = [];
    for (const name of visible.slice(0, WORKSPACE_LIST_SCAN_LIMIT)) {
      if (disposed) break;
      const path = target.rel === '' ? name : `${target.rel}/${name}`;
      const kind = await classify(rootInfo.fs, join(target.abs, name), join(target.real, name));
      scanned.push({ name, path, ...kind });
    }
    // 文件夹在前、文件在后，各自按名字；大目录只排扫过的那些，剩下的只计数。
    const rank = (entry) => (entry.kind === 'dir' ? 0 : 1);
    scanned.sort((a, b) => rank(a) - rank(b) || compareNames(a.name, b.name));
    const shown = scanned.slice(0, WORKSPACE_LIST_LIMIT);
    let ignored = new Set();
    const repo = await gitRepoOf(exec, rootInfo.root);
    if (repo !== null) {
      // 文件夹带上结尾的 /，git 才认「node_modules/」这种只管文件夹的规则。
      const asked = (entry) => (entry.kind === 'dir' ? `${entry.path}/` : entry.path);
      const hits = await ignoredPaths(exec, rootInfo.root, shown.map(asked));
      ignored = new Set(shown.filter((entry) => hits.has(asked(entry))).map((entry) => entry.path));
    } else {
      const rules = await readRootGitignore(rootInfo);
      ignored = new Set(
        shown.filter((entry) => ignoredByGitignore(rules, entry.path)).map((entry) => entry.path),
      );
    }
    const entries = shown.map((entry) => ({
      name: entry.name,
      path: entry.path,
      kind: entry.kind,
      ...(entry.kind === 'file' ? { size: entry.size } : {}),
      ignored: ignored.has(entry.path),
      heavy: entry.kind === 'dir' && WORKSPACE_HEAVY_DIRS.includes(entry.name),
    }));
    return {
      root: rootInfo.index,
      path: target.rel,
      entries,
      total: visible.length,
      more: visible.length - entries.length,
    };
  }

  async function readBytes(fs, path, maxBytes) {
    try {
      return await fs.readBytes(path, { maxBytes });
    } catch (error) {
      fail(fsErrorCode(error));
    }
    return new Uint8Array();
  }

  /** 一个文件给界面看的样子：图片给数据地址，文本给前 256 KB，二进制和太大的只说类型和大小。 */
  async function previewOf(rootInfo, target) {
    if (target.rel === '') fail('not-file');
    let size;
    try {
      size = await rootInfo.fs.size(target.abs);
    } catch (error) {
      const code = fsErrorCode(error);
      fail(code === 'missing' ? 'missing' : 'not-file');
    }
    const mime = workspaceImageMime(target.rel);
    if (mime !== '') {
      if (size > WORKSPACE_IMAGE_PREVIEW_BYTES) return { size, preview: { kind: 'binary', mime } };
      const bytes = await readBytes(rootInfo.fs, target.abs, WORKSPACE_IMAGE_PREVIEW_BYTES);
      const dataUrl = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
      return { size, preview: { kind: 'image', mime, dataUrl } };
    }
    if (binaryByName(target.rel)) return { size, preview: { kind: 'binary', mime: '' } };
    if (size > WORKSPACE_READ_CEILING_BYTES) {
      return { size, preview: { kind: 'too-large', limit: WORKSPACE_READ_CEILING_BYTES } };
    }
    const bytes = await readBytes(rootInfo.fs, target.abs, WORKSPACE_READ_CEILING_BYTES);
    if (looksBinary(bytes)) return { size, preview: { kind: 'binary', mime: '' } };
    const clipped = clipText(bytes, WORKSPACE_TEXT_PREVIEW_BYTES);
    return {
      size,
      preview: {
        kind: 'text',
        text: clipped.text,
        truncated: clipped.truncated,
        limit: WORKSPACE_TEXT_PREVIEW_BYTES,
      },
    };
  }

  async function read(record) {
    const rootInfo = await rootOf(record);
    const target = await targetOf(rootInfo, record['path']);
    return { root: rootInfo.index, path: target.rel, ...(await previewOf(rootInfo, target)) };
  }

  /** 没进版本库的文本文件有几行：大、二进制、链接、读不到都回 null。 */
  async function untrackedLines(rootInfo, rel) {
    try {
      const target = await targetOf(rootInfo, rel);
      const size = await rootInfo.fs.size(target.abs);
      if (size > WORKSPACE_TEXT_PREVIEW_BYTES || binaryByName(rel)) return null;
      const bytes = await rootInfo.fs.readBytes(target.abs, {
        maxBytes: WORKSPACE_TEXT_PREVIEW_BYTES,
      });
      if (looksBinary(bytes)) return null;
      return lineCount(Buffer.from(bytes).toString('utf8'));
    } catch {
      return null;
    }
  }

  /** 相对哪个分支：界面点名的要在本地分支里（拦住拿参数当选项塞给 git），没点就挑默认的。 */
  function baseOf(record, branches, current) {
    const asked = str(record['base']);
    if (asked === '') return defaultBase(branches, current);
    if (asked.startsWith('-') || !branches.includes(asked)) fail('bad-branch');
    return asked;
  }

  async function git(root, args) {
    const result = await runGit(exec, root, args);
    if (result.code !== 0) fail('git-failed');
    return result;
  }

  async function changes(record) {
    const rootInfo = await rootOf(record);
    const scope = record['scope'] === 'branch' ? 'branch' : 'uncommitted';
    const empty = {
      root: rootInfo.index,
      scope,
      git: false,
      branch: '',
      branches: [],
      base: '',
      changes: [],
      more: 0,
    };
    const repo = await gitRepoOf(exec, rootInfo.root);
    if (repo === null) return empty;
    const [branches, branch] = await Promise.all([
      listBranches(exec, rootInfo.root),
      currentBranch(exec, rootInfo.root),
    ]);
    let items;
    let counts;
    let base = '';
    if (scope === 'uncommitted') {
      const status = await git(rootInfo.root, [
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
        '--no-renames',
        '--',
        '.',
      ]);
      items = parseStatus(status.stdout, repo.prefix);
      const against = (await hasHead(exec, rootInfo.root)) ? 'HEAD' : EMPTY_TREE;
      const numstat = await runGit(exec, rootInfo.root, [
        'diff',
        '--numstat',
        '-z',
        '--no-renames',
        '--relative',
        against,
        '--',
        '.',
      ]);
      counts = numstat.code === 0 ? parseNumstat(numstat.stdout) : new Map();
    } else {
      base = baseOf(record, branches, branch);
      if (base === '') {
        return { ...empty, git: true, branch, branches };
      }
      const range = `${base}...HEAD`;
      const names = await git(rootInfo.root, [
        'diff',
        '--name-status',
        '-z',
        '--no-renames',
        '--relative',
        range,
        '--',
        '.',
      ]);
      items = parseNameStatus(names.stdout);
      const numstat = await runGit(exec, rootInfo.root, [
        'diff',
        '--numstat',
        '-z',
        '--no-renames',
        '--relative',
        range,
        '--',
        '.',
      ]);
      counts = numstat.code === 0 ? parseNumstat(numstat.stdout) : new Map();
    }
    items.sort((a, b) => compareNames(a.path, b.path));
    const shown = items.slice(0, WORKSPACE_CHANGES_LIMIT);
    let untrackedCounted = 0;
    const list = [];
    for (const item of shown) {
      if (disposed) break;
      const count = counts.get(item.path);
      let added = count?.added ?? null;
      const removed = count?.removed ?? (item.status === 'untracked' ? 0 : null);
      if (item.status === 'untracked' && untrackedCounted < UNTRACKED_COUNT_LIMIT) {
        untrackedCounted += 1;
        added = await untrackedLines(rootInfo, item.path);
      }
      list.push({
        path: item.path,
        status: item.status,
        added,
        removed: added === null && item.status === 'untracked' ? null : removed,
        binary: count?.binary === true,
      });
    }
    return {
      ...empty,
      git: true,
      branch,
      branches,
      base,
      changes: list,
      more: items.length - list.length,
    };
  }

  async function diff(record) {
    const rootInfo = await rootOf(record);
    const scope = record['scope'] === 'branch' ? 'branch' : 'uncommitted';
    const rel = workspaceRelativePath(record['path']);
    if (rel === null || rel === '') fail('bad-path');
    if (rel.split('/').some((part) => WORKSPACE_HIDDEN_NAMES.includes(part))) fail('bad-path');
    const repo = await gitRepoOf(exec, rootInfo.root);
    if (repo === null) fail('not-git');
    const result = { root: rootInfo.index, scope, path: rel, base: '' };
    const flags = ['--no-color', '--no-ext-diff', '--no-textconv', '--relative', '-U3'];
    let output;
    if (scope === 'uncommitted') {
      const status = await git(rootInfo.root, [
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
        '--no-renames',
        '--',
        rel,
      ]);
      const untracked = parseStatus(status.stdout, repo.prefix).some(
        (item) => item.path === rel && item.status === 'untracked',
      );
      if (untracked) {
        const read = await readNew(rootInfo, rel);
        const clipped = clipDiff(read.diff, WORKSPACE_DIFF_LIMIT_BYTES);
        return {
          ...result,
          diff: clipped.text,
          truncated: clipped.truncated || read.truncated,
          binary: read.binary,
        };
      }
      const against = (await hasHead(exec, rootInfo.root)) ? 'HEAD' : EMPTY_TREE;
      output = await git(rootInfo.root, ['diff', ...flags, against, '--', rel]);
    } else {
      const [branches, branch] = await Promise.all([
        listBranches(exec, rootInfo.root),
        currentBranch(exec, rootInfo.root),
      ]);
      const base = baseOf(record, branches, branch);
      if (base === '') fail('bad-branch');
      result.base = base;
      output = await git(rootInfo.root, ['diff', ...flags, `${base}...HEAD`, '--', rel]);
    }
    const hunks = hunksOf(output.stdout);
    const clipped = clipDiff(hunks.diff, WORKSPACE_DIFF_LIMIT_BYTES);
    return {
      ...result,
      diff: clipped.text,
      truncated: clipped.truncated || output.truncated,
      binary: hunks.binary,
    };
  }

  /** 没进版本库的新文件：整份当加上的行；二进制只说是二进制。 */
  async function readNew(rootInfo, rel) {
    const shown = await previewOf(rootInfo, await targetOf(rootInfo, rel));
    if (shown.preview.kind !== 'text') return { diff: '', truncated: false, binary: true };
    return {
      diff: addedFileDiff(shown.preview.text),
      truncated: shown.preview.truncated,
      binary: false,
    };
  }

  const handlers = {
    [WORKSPACE_FILES_OP.list]: list,
    [WORKSPACE_FILES_OP.read]: read,
    [WORKSPACE_FILES_OP.changes]: changes,
    [WORKSPACE_FILES_OP.diff]: diff,
  };

  /** 跑一条命令，回给界面的结果；出的错只回编号和契约里的话。 */
  async function execute(op, record) {
    if (!isWorkspaceFilesOp(op)) return { ok: false, code: '', error: '认不出这个命令' };
    try {
      const value = await handlers[op](record);
      return { ok: true, ...value };
    } catch (error) {
      const code = error instanceof WorkspaceFilesError ? error.code : 'unreadable';
      return { ok: false, code, error: WORKSPACE_FILES_ERROR_TEXT[code] };
    }
  }

  /** 收到命令就回执：发 projects/files，按 requestId 认领。 */
  function handle(op, record) {
    const requestId = str(record['requestId']);
    void execute(op, record).then((result) => {
      if (disposed) return;
      ctx.emit(PROJECTS_FILES_EVENT, {
        type: PROJECTS_FILES_EVENT,
        pluginId: PLUGIN_ID,
        state: { requestId, op, ...result },
      });
    });
  }

  function dispose() {
    disposed = true;
    for (const waiter of [...waiters]) waiter.finish();
    if (typeof stopGroups === 'function') stopGroups();
  }

  return { execute, handle, dispose };
}
