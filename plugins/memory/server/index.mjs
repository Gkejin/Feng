/**
 * M11 记忆插件服务端：write / undo / deleteNote / capacity / list / read / compose。
 * 数据和打码由 packages/store 与 packages/redact 提供；本文件只做事件接线与错误回包。
 */
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import {
  CORE_MEMORY_PATHS,
  MEMORY_COMMAND_EVENT,
  MEMORY_MAGPIE_OFF_CODE,
  MEMORY_MCP_DIR_NAME,
  MEMORY_PROJECTS_DIR_NAME,
  MEMORY_RULES_DIR_NAME,
  MEMORY_EXPERIENCE_DIR_NAME,
  MEMORY_RULES_READER_SERVICE,
  MEMORY_SKILL_FILE_NAME,
  MEMORY_SKILLS_DIR_NAME,
  MEMORY_STATE_EVENT,
  USER_MCP_MAX_BYTES,
  checkUserMcpEntries,
  isUserMcpFileName,
  parseMemoryCommandPayload,
  parseUserMcpFile,
} from '@feng/contracts';
import { MEMORY_STORE_SERVICE } from '@feng/store';
import { findSecrets, redact } from '@feng/redact';
import {
  loadRules,
  composeFirstMessage,
  memoryStorageGroupId,
  createCitationService,
} from '../state.mjs';
import {
  msUntilHour,
  pickRecentSessionFiles,
  reviewOptionsFrom,
  reviewSessions,
} from '../session-review.mjs';
import { checkRuleDocuments } from '../rules-health.mjs';
import {
  filterIgnoredSuggestions,
  ignoreConclusions,
  readIgnoredConclusions,
} from '../ignored-conclusions.mjs';
import { parseRemoteUrl, remoteProblem, syncMemoryToRemote } from '../remote-sync.mjs';
import { detectClients, disabledSync, syncMemory } from '../local-sync.mjs';
import { createAutoRecord } from './auto-record.mjs';

const PLUGIN_ID = 'memory';
const PLUGIN_LOG_EVENT = 'plugin/log';
const DEFAULT_LABEL = '默认便签';
// 项目资料在界面上按项目分组、默认收起，几百份也找得到；再多的只列前这么多，其余用全文搜索。
const MAX_PROJECT_FILES = 1000;
/** 往下列文件最多走几层：记忆文件夹里不该有更深的，走到这里就停，免得误指到大文件夹时一直列。 */
const MAX_TREE_DEPTH = 8;
const MAX_SEARCH_RESULTS = 200;
const MAX_SEARCH_FILE_BYTES = 2 * 1024 * 1024;
const STALE_AFTER_MS = 180 * 24 * 60 * 60 * 1000;
// 记忆页保存的文件，写之前把盘上旧版存进插件私有目录：一个文件一条历史，最多留最近 20 版。
const FILE_HISTORY_DIR_NAME = 'file-history';
const FILE_HISTORY_LIMIT = 20;

async function readMagpieCandidates(ctx, settingsValues) {
  const configured = str(settingsValues['memory.magpieIndexPath']);
  const path =
    configured === ''
      ? resolve(homedir(), '.config', 'magpie', 'memory', 'index.json')
      : configured;
  if (!isAbsolute(path)) {
    throw Object.assign(new Error('Magpie 记忆清单的位置必须是这台电脑上的完整位置'), {
      code: 'memory-magpie-path-invalid',
    });
  }
  const root = dirname(resolve(path));
  const fs = ctx.fs({ readonlyAllow: [root] });
  if (!(await fs.exists(path))) {
    throw Object.assign(new Error('没有找到 Magpie 记忆索引'), {
      code: 'memory-magpie-path-missing',
    });
  }
  const realRoot = await fs.realpath(root);
  if (realRoot.toLocaleLowerCase() !== root.toLocaleLowerCase()) {
    throw Object.assign(new Error('Magpie 记忆文件夹不能选快捷方式，请选实际文件夹'), {
      code: 'memory-magpie-path-invalid',
    });
  }
  const realPath = await fs.realpath(path);
  const relativePath = relative(realRoot, realPath);
  if (relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    throw Object.assign(new Error('Magpie 记忆索引不能是符号链接'), {
      code: 'memory-magpie-path-invalid',
    });
  }
  let parsed;
  try {
    parsed = JSON.parse(await fs.readText(realPath));
  } catch {
    throw Object.assign(new Error('Magpie 记忆索引不是合法 JSON'), {
      code: 'memory-magpie-invalid',
    });
  }
  const files = isRecord(parsed?.['files']) ? parsed['files'] : {};
  const clean = (value) =>
    str(value)
      .replace(/[A-Za-z]:\\[^\s`"'<>]+/g, '[本机路径]')
      .replace(/https?:\/\/\S+/g, '[链接]');
  return Object.values(files)
    .map((entry) => entry?.['memory'])
    .filter((memory) => isRecord(memory) && memory['status'] === 'candidate')
    .slice(0, 100)
    .map((memory) => ({
      id: str(memory['id']),
      text: clean(memory['text']),
      kind: str(memory['kind']),
      scope: clean(memory['scope']),
      why: clean(memory['why']),
      updated: str(memory['updated']),
    }))
    .filter((memory) => {
      const fields = [
        memory.id,
        memory.text,
        memory.kind,
        memory.scope,
        memory.why,
        memory.updated,
      ];
      return memory.id !== '' && memory.text !== '' && findSecrets(fields.join('\n')).length === 0;
    });
}

async function loadIgnoredConclusions(ctx, resources) {
  const dataDir = str(resources?.dataDir);
  if (dataDir === '') return [];
  const directory = resolve(dataDir);
  return readIgnoredConclusions(ctx.fs({ allow: [directory] }), directory);
}

async function reviewSessionFiles(ctx, settingsValues, resources) {
  const directory = str(settingsValues['memory.sessionDirectory']);
  if (!isAbsolute(directory)) {
    throw Object.assign(new Error('对话记录文件夹必须是这台电脑上的完整位置'), {
      code: 'memory-session-path-invalid',
    });
  }
  const root = resolve(directory);
  const fs = ctx.fs({ readonlyAllow: [root] });
  if (!(await fs.exists(root))) {
    throw Object.assign(new Error('找不到这个对话记录文件夹'), {
      code: 'memory-session-path-missing',
    });
  }
  const realRoot = await fs.realpath(root);
  if (realRoot.toLocaleLowerCase() !== root.toLocaleLowerCase()) {
    throw Object.assign(new Error('对话记录文件夹不能选快捷方式，请选实际文件夹'), {
      code: 'memory-session-path-invalid',
    });
  }
  // 只读回看范围里改动过的会话，最新的排前面；看不到改动时刻的那份跳过。
  const entries = [];
  for (const name of (await fs.list(root)).filter((item) =>
    item.toLowerCase().endsWith('.jsonl'),
  )) {
    try {
      entries.push({ name, modifiedAt: await fs.modifiedAt(resolve(realRoot, name)) });
    } catch {
      // 目录、链接或读不到的不算会话记录。
    }
  }
  const names = pickRecentSessionFiles(
    entries,
    Date.now(),
    reviewOptionsFrom(settingsValues).lookbackDays,
  );
  const sessions = [];
  for (const name of names) {
    const path = resolve(realRoot, name);
    try {
      const realFile = await fs.realpath(path);
      if (realFile.toLocaleLowerCase() !== path.toLocaleLowerCase()) continue;
      sessions.push({ id: name.replace(/\.jsonl$/i, ''), text: await fs.readText(path) });
    } catch {
      // 单份会话读不了就跳过，不让一份坏记录挡住其余复盘。
    }
  }
  const report = reviewSessions(sessions, Date.now(), reviewOptionsFrom(settingsValues));
  const ignored = await loadIgnoredConclusions(ctx, resources);
  return { ...report, suggestions: filterIgnoredSuggestions(report.suggestions, ignored) };
}

/** 规则清单：最外层 .md，加上「记忆」「经验」两格里各层的 .md；体检和记忆页共用这一份。 */
async function listRuleNames(context) {
  const names = [];
  for (const name of (await context.fs.list(context.root)).filter(isMarkdown)) names.push(name);
  for (const dir of [MEMORY_RULES_DIR_NAME, MEMORY_EXPERIENCE_DIR_NAME]) {
    if (!(await hasFolder(context, dir))) continue;
    names.push(...(await listFilesUnder(context, dir, isMarkdown, MAX_PROJECT_FILES)));
  }
  return names;
}

/** 只读规则清单里的文件；单份坏文件不妨碍其余正文参与体检，坏编码单独出一条问题。 */
async function readRuleHealthDocuments(ctx, configuredPath) {
  const context = await projectContext(ctx, configuredPath);
  const rootEntries = await context.fs.list(context.root);
  const paths = (await listRuleNames(context)).map((name) => resolve(context.root, name));
  if (
    rootEntries.some((name) => resolve(context.root, name) === context.configured) &&
    !paths.some((path) => path.toLocaleLowerCase() === context.configured.toLocaleLowerCase())
  ) {
    paths.push(context.configured);
  }
  paths.sort((left, right) => {
    if (left === context.configured) return -1;
    if (right === context.configured) return 1;
    return left.localeCompare(right, 'zh-CN');
  });
  const documents = [];
  const unreadable = [];
  const nonText = [];
  for (const path of paths) {
    try {
      const safe = await controlledFile(context, path);
      const content = await context.fs.readText(safe);
      if (content.includes('\0')) nonText.push(safe);
      else documents.push({ path: safe, content });
    } catch (error) {
      unreadable.push({ path, error });
    }
  }
  return { documents, unreadable, nonText, rootEntries };
}

async function healthMemory(ctx, memoryStore, settingsValues, now) {
  const issues = [];
  const blocks = memoryStore.list();
  const seen = new Map();
  for (const block of blocks) {
    const capacity = memoryStore.capacity(block.id);
    if (capacity?.warn) {
      issues.push({
        code: 'memory-capacity-warning',
        severity: 'warning',
        message: `「${block.label}」篇幅快到上限，建议精简`,
        blockId: block.id,
      });
    }
    if (findSecrets(block.content).length > 0) {
      issues.push({
        code: 'memory-secret',
        severity: 'error',
        message: `「${block.label}」里好像有直接写出来的密钥，为了安全请立即删掉或修改`,
        blockId: block.id,
      });
    }
    const normalized = block.content.replace(/\s+/g, ' ').trim();
    if (normalized !== '') {
      const previous = seen.get(normalized);
      if (previous !== undefined) {
        issues.push({
          code: 'memory-duplicate',
          severity: 'warning',
          message: `「${block.label}」与「${previous.label}」正文重复，建议合并或删减`,
          blockId: block.id,
        });
      } else {
        seen.set(normalized, block);
      }
    }
    if (block.content !== '' && now - block.updatedAt > STALE_AFTER_MS) {
      issues.push({
        code: 'memory-stale',
        severity: 'info',
        message: `「${block.label}」超过 180 天没更新，确认是否仍然需要`,
        blockId: block.id,
      });
    }
  }
  const rulesPath = str(settingsValues['memory.rulesPath']);
  if (settingsValues['memory.loadRules'] === true && rulesPath === '') {
    issues.push({
      code: 'memory-rules-path-missing',
      severity: 'error',
      message: '你开启了使用规则文件，但还没选规则文件的位置',
    });
  } else if (rulesPath !== '') {
    if (!isAbsolute(rulesPath)) {
      issues.push({
        code: 'memory-rules-path-invalid',
        severity: 'error',
        message: '规则文件的位置必须是这台电脑上的完整位置',
      });
    } else {
      try {
        await listProjectFiles(ctx, rulesPath);
        const { documents, unreadable, nonText, rootEntries } = await readRuleHealthDocuments(
          ctx,
          rulesPath,
        );
        for (const path of nonText) {
          issues.push({
            code: 'memory-rule-not-utf8',
            severity: 'error',
            message: '文件不是 UTF-8 文本（可能是 UTF-16）',
            location: { file: path, line: 1 },
          });
        }
        for (const failure of unreadable) {
          issues.push({
            code: 'memory-rules-path-unreadable',
            severity: 'error',
            message: `没能读到这份资料（位置：${failure.path}，原因：${failure.error instanceof Error ? failure.error.message : String(failure.error)}）`,
            location: { file: failure.path, line: 1 },
          });
        }
        const blockDocuments = blocks.map((block) => ({
          path: '便签：' + block.label,
          content: block.content,
        }));
        issues.push(
          ...(await checkRuleDocuments(
            documents,
            (path) => ctx.fs({ readonlyAllow: [path] }).exists(path),
            { rootEntries, blockDocuments },
          )),
        );
      } catch (error) {
        const denied = error?.code === 'memory-rules-path-denied';
        issues.push({
          code: denied ? 'memory-rules-path-denied' : 'memory-rules-path-unreadable',
          severity: 'error',
          message: denied
            ? error instanceof Error
              ? error.message
              : String(error)
            : `项目资料读不到：${error instanceof Error ? error.message : String(error)}`,
          ...(isAbsolute(rulesPath) ? { location: { file: resolve(rulesPath), line: 1 } } : {}),
        });
      }
    }
  }
  if (settingsValues['memory.syncEnabled'] === true) {
    const directory = str(settingsValues['memory.syncDirectory']);
    if (!isAbsolute(directory)) {
      issues.push({
        code: 'memory-sync-path-invalid',
        severity: 'error',
        message: '已开启自动同步，但同步文件夹必须是这台电脑上的完整位置',
      });
    } else {
      const root = resolve(directory);
      const fs = ctx.fs({ allow: [root] });
      try {
        if (!(await fs.exists(root))) throw new Error('找不到这个同步文件夹');
        const realRoot = await fs.realpath(root);
        if (realRoot.toLocaleLowerCase() !== root.toLocaleLowerCase()) {
          throw new Error('同步文件夹不能选快捷方式，请选实际文件夹');
        }
        await fs.list(root);
      } catch (error) {
        issues.push({
          code: 'memory-sync-path-unreadable',
          severity: 'error',
          message: `记忆同步文件夹暂时不可用（原因：${error instanceof Error ? error.message : String(error)}）`,
        });
      }
    }
  }
  const remoteUrl = str(settingsValues['memory.gitRemoteUrl']);
  if (remoteUrl !== '') {
    const parsed = parseRemoteUrl(remoteUrl);
    if (!parsed.ok) {
      issues.push({
        code:
          parsed.code === 'credentials'
            ? 'memory-git-remote-credentials'
            : 'memory-git-remote-invalid',
        severity: 'error',
        message: `远程记忆仓库地址不可用：${parsed.error}`,
      });
    }
  } else if (settingsValues['memory.gitAutoPush'] === true) {
    issues.push({
      code: 'memory-git-remote-missing',
      severity: 'warning',
      message: '开了保存后自动推送，但没填远程仓库地址；现在只做本机同步',
    });
  }
  if (blocks.length === 0) {
    issues.push({ code: 'memory-empty', severity: 'info', message: '还没有便签' });
  }
  return {
    issues,
    checkedAt: now,
    summary: {
      errors: issues.filter((issue) => issue.severity === 'error').length,
      warnings: issues.filter((issue) => issue.severity === 'warning').length,
      info: issues.filter((issue) => issue.severity === 'info').length,
    },
  };
}

/**
 * 配置的项目资料位置到底在不在：基座的 exists 把读不到也报成 false，不能当成不存在。
 * 再试一次 list：EACCES / EPERM 说明位置在、但风没权限读；其余仍按不存在报。
 */
async function requireProjectPathReadable(fs, configured) {
  if (await fs.exists(configured)) return;
  try {
    await fs.list(configured);
  } catch (error) {
    if (error?.code === 'EACCES' || error?.code === 'EPERM') {
      throw Object.assign(
        new Error(
          `没有权限读这个位置：${configured}。请在文件夹属性里给风读取权限，或换一个风能读的位置`,
        ),
        { code: 'memory-rules-path-denied' },
      );
    }
  }
  throw Object.assign(new Error('找不到这个项目资料位置'), { code: 'memory-rules-path-missing' });
}

/** 只列设置指向的目录（或文件所在目录）第一层普通文件，不读正文、不跟随符号链接。 */
async function listProjectFiles(ctx, configuredPath) {
  if (configuredPath === '') {
    throw Object.assign(new Error('还没设置项目资料位置'), { code: 'memory-rules-path-missing' });
  }
  if (!isAbsolute(configuredPath)) {
    throw Object.assign(new Error('项目资料位置必须是这台电脑上的完整位置'), {
      code: 'memory-rules-path-invalid',
    });
  }
  const configured = resolve(configuredPath);
  const exact = ctx.fs({ readonlyAllow: [configured] });
  await requireProjectPathReadable(exact, configured);
  const realConfigured = await exact.realpath(configured);
  if (realConfigured.toLocaleLowerCase() !== configured.toLocaleLowerCase()) {
    throw Object.assign(new Error('项目资料不能选快捷方式，请选实际的文件或文件夹'), {
      code: 'memory-rules-path-invalid',
    });
  }
  let fs = exact;
  let root = configured;
  let names;
  try {
    names = await exact.list(configured);
  } catch (error) {
    // 只有确认配置指向文件时才扩大到它所在目录；目录读失败不悄悄换成父目录。
    if (error?.code !== 'ENOTDIR') throw error;
    root = dirname(configured);
    fs = ctx.fs({ readonlyAllow: [root] });
    names = await fs.list(root);
  }
  const realRoot = await fs.realpath(root);
  // 照模板放的记忆文件夹，项目资料都在「项目」里：列它下面各层。没有这一格才照旧只列最外层一层。
  const context = { root: realRoot, fs };
  if (await hasFolder(context, MEMORY_PROJECTS_DIR_NAME)) {
    const names = await listFilesUnder(
      context,
      MEMORY_PROJECTS_DIR_NAME,
      () => true,
      MAX_PROJECT_FILES + 1,
    );
    return {
      files: names
        .slice(0, MAX_PROJECT_FILES)
        .map((name) => ({ name, path: resolve(realRoot, name), readOnly: true })),
      filesTruncated: names.length > MAX_PROJECT_FILES,
      rulesPath: configured,
    };
  }
  const files = [];
  for (const name of names) {
    const path = resolve(realRoot, name);
    if (dirname(path) !== realRoot) continue;
    try {
      const realFile = await fs.realpath(path);
      const within = relative(realRoot, realFile);
      if (
        within === '' ||
        within === '..' ||
        within.startsWith(`..${sep}`) ||
        isAbsolute(within) ||
        realFile.toLocaleLowerCase() !== path.toLocaleLowerCase()
      ) {
        continue;
      }
      // list 对目录成功、对普通文件报 ENOTDIR；只判断类型，不读取任何正文。
      await fs.list(path);
    } catch (error) {
      if (error?.code !== 'ENOTDIR') continue;
      files.push({ name, path, readOnly: true });
    }
  }
  files.sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
  return {
    files: files.slice(0, MAX_PROJECT_FILES),
    filesTruncated: files.length > MAX_PROJECT_FILES,
    rulesPath: configured,
  };
}

function documentVersion(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

function outside(root, target) {
  const rel = relative(root, target);
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

/** 规则文件所在目录就是本项目资料的可信根；配置路径本身也拒绝符号链接。 */
async function projectContext(ctx, configuredPath) {
  if (configuredPath === '') {
    throw Object.assign(new Error('还没设置项目资料位置'), { code: 'memory-rules-path-missing' });
  }
  if (!isAbsolute(configuredPath)) {
    throw Object.assign(new Error('项目资料位置必须是这台电脑上的完整位置'), {
      code: 'memory-rules-path-invalid',
    });
  }
  const configured = resolve(configuredPath);
  const exact = ctx.fs({ readonlyAllow: [configured] });
  await requireProjectPathReadable(exact, configured);
  const realConfigured = await exact.realpath(configured);
  if (realConfigured.toLocaleLowerCase() !== configured.toLocaleLowerCase()) {
    throw Object.assign(new Error('项目资料不能选快捷方式，请选实际的文件或文件夹'), {
      code: 'memory-rules-path-invalid',
    });
  }
  let root = configured;
  let rootFs = exact;
  try {
    await exact.list(configured);
  } catch (error) {
    if (error?.code !== 'ENOTDIR') throw error;
    // 配置指向文件时，可信根是它所在的目录；只读范围跟着换成这个目录，否则查根目录本身就越界。
    root = dirname(configured);
    rootFs = ctx.fs({ readonlyAllow: [root] });
  }
  const realRoot = await rootFs.realpath(root);
  if (realRoot.toLocaleLowerCase() !== root.toLocaleLowerCase()) {
    throw Object.assign(new Error('项目资料文件夹不能选快捷方式，请选实际文件夹'), {
      code: 'memory-rules-path-invalid',
    });
  }
  return { configured, root, fs: ctx.fs({ allow: [root] }) };
}

/** 只允许根目录内的普通文件；任一段是符号链接都拒绝，不把真实路径回给界面。 */
async function controlledFile(context, requestedPath, allowDirectory = false) {
  const root = context.root;
  const target = isAbsolute(requestedPath) ? resolve(requestedPath) : resolve(root, requestedPath);
  if (outside(root, target)) {
    throw Object.assign(new Error('项目文件越界'), { code: 'memory-project-path-outside' });
  }
  let realTarget;
  try {
    realTarget = await context.fs.realpath(target);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw Object.assign(new Error('项目文件不存在'), { code: 'memory-project-file-missing' });
    }
    // 路径本身在根目录里，解析真实位置却越界，只能是链到了外面。
    if (error?.code === 'CAPABILITY_FS_OUT_OF_SCOPE') {
      throw Object.assign(new Error('项目文件不能是符号链接'), { code: 'memory-project-symlink' });
    }
    throw error;
  }
  if (outside(root, realTarget) || realTarget.toLocaleLowerCase() !== target.toLocaleLowerCase()) {
    throw Object.assign(new Error('项目文件不能是符号链接'), { code: 'memory-project-symlink' });
  }
  try {
    await context.fs.list(target);
    if (allowDirectory) return target;
    throw Object.assign(new Error('你选的项目资料不是普通文件，请重新选择'), {
      code: 'memory-project-not-file',
    });
  } catch (error) {
    if (error?.code !== 'ENOTDIR') throw error;
  }
  return target;
}

async function readControlledDocument(context, requestedPath) {
  const path = await controlledFile(context, requestedPath);
  const content = await context.fs.readText(path);
  return {
    name: path.slice(rootNameStart(path)),
    path,
    content,
    version: documentVersion(content),
  };
}

function rootNameStart(path) {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return index + 1;
}

function isMarkdown(name) {
  return name.toLowerCase().endsWith('.md');
}

/** 记忆文件夹里有没有这一格（普通文件夹，不是链接）。 */
async function hasFolder(context, name) {
  try {
    await context.fs.list(await controlledFile(context, name, true));
    return true;
  } catch {
    return false;
  }
}

/**
 * 逐层列 folder（相对记忆文件夹）下的普通文件，给相对位置（/ 分隔）：同一层先列文件、再进子文件夹，
 * 各按名字排，界面按文件夹分组时一组挨着一组。隐藏的（.git 这类）、链到外面的、读不了的都跳过；
 * 最多 limit 份、MAX_TREE_DEPTH 层。
 */
async function listFilesUnder(context, folder, accept, limit) {
  const found = [];
  const byName = (left, right) => left.localeCompare(right, 'zh-CN');
  async function walk(relativeDir, depth) {
    if (found.length >= limit || depth > MAX_TREE_DEPTH) return;
    let names;
    try {
      names = await context.fs.list(resolve(context.root, relativeDir));
    } catch {
      return;
    }
    const files = [];
    const folders = [];
    for (const name of names) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const relativeName = `${relativeDir}/${name}`;
      try {
        await context.fs.list(await controlledFile(context, relativeName, true));
        folders.push(name);
      } catch (error) {
        if (error?.code === 'ENOTDIR' && accept(name)) files.push(name);
      }
    }
    for (const name of files.sort(byName)) {
      if (found.length >= limit) return;
      found.push(`${relativeDir}/${name}`);
    }
    for (const name of folders.sort(byName)) await walk(`${relativeDir}/${name}`, depth + 1);
  }
  await walk(folder, 0);
  return found;
}

async function ruleEntry(context, name) {
  const path = await controlledFile(context, name);
  const content = await context.fs.readText(path);
  const description =
    content
      .split(/\r?\n/)
      .map((line) => line.replace(/^#+\s*/, '').trim())
      .find((line) => line !== '') ?? '';
  return { name, path, description: description.slice(0, 120) };
}

/**
 * 核心记忆：先找「记忆/通用记忆.md」，再找最外层的「通用记忆.md」；链到外面、读不到的当没有。
 * 核心记忆挪进「记忆」之后，记忆页排序和标记认的还是这一份。
 */
async function findCoreMemoryPath(context) {
  for (const relative of CORE_MEMORY_PATHS) {
    try {
      return await controlledFile(context, resolve(context.root, ...relative.split('/')));
    } catch {
      // 这个位置没有，看下一个。
    }
  }
  return null;
}

/**
 * 规则：记忆文件夹最外层的 .md（配置指向的那份、核心记忆排最前），再接「记忆」子文件夹里各层的 .md。
 * 最外层的读不了就整份报错（和以前一样）；「记忆」里哪份读不了只跳过那一份。
 */
async function listRuleFiles(ctx, configuredPath) {
  const context = await projectContext(ctx, configuredPath);
  const names = await listRuleNames(context);
  const rules = [];
  // 最外层读不了照旧整份报错；「记忆」「经验」里哪份读不了只跳过那一份。
  for (const name of names.filter((name) => !name.includes('/'))) {
    rules.push(await ruleEntry(context, name));
  }
  for (const name of names.filter((name) => name.includes('/'))) {
    try {
      rules.push(await ruleEntry(context, name));
    } catch {
      // 这一份读不了，不拖累别的。
    }
  }
  const core = await findCoreMemoryPath(context);
  const rank = (rule) =>
    rule.path === context.configured ? 0 : rule.path === core ? 1 : rule.name.includes('/') ? 3 : 2;
  // 「记忆」里的照列出来的先后（同一层先文件、再子文件夹），只给最外层的按名字排。
  rules.sort(
    (left, right) =>
      rank(left) - rank(right) ||
      (rank(left) === 2 ? left.name.localeCompare(right.name, 'zh-CN') : 0),
  );
  // 核心记忆带 isCore，界面靠它认；挪进「记忆」以后它在子文件夹里，光看位置分不出来。
  return {
    rules: rules.map((rule) => ({ ...rule, isCore: core !== null && rule.path === core })),
    rulesPath: context.configured,
    projectRoot: context.root,
  };
}

/** SKILL.md 开头那段里写的 description；没写就取正文第一句。 */
function skillDescription(content) {
  const lines = content.split(/\r?\n/u);
  if (lines[0]?.trim() === '---') {
    const end = lines.indexOf('---', 1);
    const head = end > 0 ? lines.slice(1, end) : [];
    const at = head.findIndex((line) => /^description\s*:/u.test(line));
    if (at >= 0) {
      const inline = head[at]
        .replace(/^description\s*:\s*/u, '')
        .replace(/^['"]|['"]$/gu, '')
        .trim();
      if (inline !== '' && inline !== '>' && inline !== '|') return inline;
      // 折行写法（description: >）取下面缩进的几行拼起来。
      const folded = [];
      for (const line of head.slice(at + 1)) {
        if (!/^\s+\S/u.test(line)) break;
        folded.push(line.trim());
      }
      if (folded.length > 0) return folded.join(' ');
    }
    return firstSentence(end > 0 ? lines.slice(end + 1) : lines);
  }
  return firstSentence(lines);
}

function firstSentence(lines) {
  return lines.map((line) => line.replace(/^#+\s*/u, '').trim()).find((line) => line !== '') ?? '';
}

/** 「我的」里的技能：根目录「技能」文件夹下一个技能一个文件夹；没有 SKILL.md 的、链到外面的跳过。 */
async function listSkillFiles(ctx, configuredPath) {
  const context = await projectContext(ctx, configuredPath);
  const directory = resolve(context.root, MEMORY_SKILLS_DIR_NAME);
  if (!(await context.fs.exists(directory))) {
    return { skills: [], projectRoot: context.root };
  }
  const skills = [];
  for (const name of await context.fs.list(directory)) {
    let path;
    try {
      path = await controlledFile(context, resolve(directory, name, MEMORY_SKILL_FILE_NAME));
    } catch {
      continue;
    }
    const content = await context.fs.readText(path);
    skills.push({ name, path, description: skillDescription(content).slice(0, 120) });
  }
  skills.sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'));
  return { skills, projectRoot: context.root };
}

/**
 * 列「MCP」文件夹里每份服务器配置：写对的、关着的、写错的都列，写错的带原因。
 * 校验和派活起风时用的是同一套（契约里的 parseUserMcpFile），记忆页看到的就是会接给风的。
 */
async function listMcpFiles(ctx, configuredPath) {
  const context = await projectContext(ctx, configuredPath);
  const directory = resolve(context.root, MEMORY_MCP_DIR_NAME);
  if (!(await context.fs.exists(directory))) {
    return { mcp: [], projectRoot: context.root };
  }
  const entries = [];
  const names = (await context.fs.list(directory)).filter(isUserMcpFileName).sort();
  for (const name of names) {
    let path;
    try {
      path = await controlledFile(context, resolve(directory, name));
    } catch {
      continue;
    }
    if ((await context.fs.size(path)) > USER_MCP_MAX_BYTES) {
      entries.push({ file: name, enabled: false, problem: '文件太大：一份服务器配置几百个字就够' });
      continue;
    }
    entries.push(parseUserMcpFile(name, await context.fs.readText(path)));
  }
  return { mcp: checkUserMcpEntries(entries), projectRoot: context.root };
}

/** 某一文件在插件私有目录里的历史文件夹，路径先哈希，不把用户目录名写进私有目录。 */
function historyDirectoryFor(base, targetPath) {
  return resolve(
    base,
    FILE_HISTORY_DIR_NAME,
    createHash('sha256').update(targetPath, 'utf8').digest('hex').slice(0, 16),
  );
}

/** 历史索引：记住原文绝对路径和每版的编号、时间、行数、字数、开头片段。 */
async function historyIndex(fs, directory) {
  const indexFile = resolve(directory, 'index.json');
  if (!(await fs.exists(indexFile))) return { path: '', versions: [] };
  const parsed = JSON.parse(await fs.readText(indexFile));
  return {
    path: isRecord(parsed) && typeof parsed['path'] === 'string' ? parsed['path'] : '',
    versions:
      isRecord(parsed) && Array.isArray(parsed['versions'])
        ? parsed['versions'].filter(
            (version) =>
              isRecord(version) &&
              typeof version['versionId'] === 'string' &&
              typeof version['file'] === 'string',
          )
        : [],
  };
}

async function saveHistoryVersion(fs, base, targetPath, oldContent, newContent) {
  // 空文件、以及和要写的内容一样时没有「旧版」可留。
  if (oldContent === '' || oldContent === newContent) return;
  const directory = historyDirectoryFor(base, targetPath);
  await fs.mkdir(directory, { recursive: true });
  const index = await historyIndex(fs, directory);
  const lastNumber = index.versions.reduce((max, version) => {
    const value = Number(version['number']);
    return Number.isFinite(value) && value > max ? value : max;
  }, 0);
  const number = lastNumber + 1;
  const versionId = `v${number}`;
  const file = `${versionId}.txt`;
  await fs.writeTextAtomic(resolve(directory, file), oldContent);
  const entry = {
    versionId,
    number,
    file,
    path: targetPath,
    createdAt: Date.now(),
    lines: oldContent.replace(/(\r\n|\n|\r)$/, '').split(/\r\n|\n|\r/).length,
    chars: oldContent.length,
    excerpt: oldContent.slice(0, 120),
  };
  const versions = [entry, ...index.versions];
  await fs.writeTextAtomic(
    resolve(directory, 'index.json'),
    JSON.stringify({ path: targetPath, versions: versions.slice(0, FILE_HISTORY_LIMIT) }),
  );
  for (const dropped of versions.slice(FILE_HISTORY_LIMIT)) {
    try {
      await fs.remove(resolve(directory, dropped['file']), { force: true });
    } catch {
      // 删不掉的多余旧版不影响这次保存，下次再删。
    }
  }
}

async function readHistoryVersion(fs, directory, versionId) {
  const index = await historyIndex(fs, directory);
  const entry = index.versions.find((version) => version['versionId'] === versionId);
  if (entry === undefined) {
    throw Object.assign(new Error('找不到这一版旧版'), { code: 'memory-file-version-missing' });
  }
  return { entry, text: await fs.readText(resolve(directory, entry['file'])) };
}

/** 撤回中心要用：每份有旧版的文件只取最近一版，和便签记录一起按时间排。 */
async function latestHistoryEntries(fs, base) {
  const root = resolve(base, FILE_HISTORY_DIR_NAME);
  if (!(await fs.exists(root))) return [];
  const items = [];
  for (const name of await fs.list(root)) {
    try {
      const directory = resolve(root, name);
      const index = await historyIndex(fs, directory);
      const latest = index.versions[0];
      if (latest === undefined) continue;
      items.push({
        kind: 'file',
        blockId: `file:${latest['versionId']}`,
        label: basename(index.path === '' ? latest['path'] : index.path),
        version: Number(latest['versionId'].slice(1)) || 0,
        actor: 'memory',
        createdAt: latest['createdAt'],
        beforeText: latest['excerpt'],
        afterText: '',
        deleted: false,
        path: index.path === '' ? latest['path'] : index.path,
        versionId: latest['versionId'],
        excerpt: latest['excerpt'],
      });
    } catch {
      // 某一份索引坏了不影响别的。
    }
  }
  return items;
}

async function writeControlledDocument(
  ctx,
  configuredPath,
  requestedPath,
  content,
  expectedVersion,
  history,
) {
  const context = await projectContext(ctx, configuredPath);
  const path = await controlledFile(context, requestedPath);
  const currentContent = await context.fs.readText(path);
  const current = {
    name: path.slice(rootNameStart(path)),
    path,
    content: currentContent,
    version: documentVersion(currentContent),
  };
  if (typeof expectedVersion !== 'string' || expectedVersion === '') {
    return {
      code: 'memory-file-version-required',
      error: '保存前必须带回打开时的版本',
      document: current,
    };
  }
  if (current.version !== expectedVersion) {
    return {
      code: 'memory-file-version-conflict',
      error: '文件已被其他客户端改过，没有覆盖',
      document: current,
    };
  }
  let historyError;
  if (history !== null) {
    try {
      await saveHistoryVersion(history.fs, history.directory, path, currentContent, content);
    } catch (error) {
      historyError = `旧版存档失败：${error instanceof Error ? error.message : String(error)}`;
    }
  }
  await context.fs.writeTextAtomic(path, content);
  return {
    document: {
      name: current.name,
      path,
      content,
      version: documentVersion(content),
    },
    ...(historyError === undefined ? {} : { historyError }),
  };
}

async function searchProjectFiles(ctx, configuredPath, query) {
  const needle = query.trim();
  if (needle === '') return { searchResults: [], projectRoot: '' };
  const context = await projectContext(ctx, configuredPath);
  const folded = needle.toLocaleLowerCase();
  const results = [];
  let visited = 0;
  async function walk(directory) {
    if (results.length >= MAX_SEARCH_RESULTS || visited >= 5000) return;
    const names = await context.fs.list(directory);
    for (const name of names) {
      if (results.length >= MAX_SEARCH_RESULTS || visited >= 5000) return;
      if (name === '.git' || name === 'node_modules') continue;
      const path = resolve(directory, name);
      visited += 1;
      const safe = await controlledFile(context, path, true);
      let isDirectory = true;
      try {
        await context.fs.list(safe);
      } catch (error) {
        if (error?.code !== 'ENOTDIR') throw error;
        isDirectory = false;
      }
      if (isDirectory) {
        await walk(safe);
        continue;
      }
      if ((await context.fs.size(safe)) > MAX_SEARCH_FILE_BYTES) continue;
      const content = await context.fs.readText(safe);
      if (content.includes('\0')) continue;
      const lines = content.split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        if (!lines[index].toLocaleLowerCase().includes(folded)) continue;
        results.push({
          name,
          path: safe,
          line: index + 1,
          lineText: lines[index].slice(0, 500),
        });
        if (results.length >= MAX_SEARCH_RESULTS) return;
      }
    }
  }
  await walk(context.root);
  return { searchResults: results, projectRoot: context.root };
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function num(value, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function citationOptions(record) {
  const from = typeof record['from'] === 'number' ? record['from'] : null;
  const to = typeof record['to'] === 'number' ? record['to'] : null;
  return {
    from,
    to,
    ...(typeof record['version'] === 'number' || typeof record['version'] === 'string'
      ? { version: record['version'] }
      : {}),
    label: str(record['label']),
    scope: str(record['scope']),
    groupId: str(record['groupId']),
    memberId: str(record['memberId']),
  };
}

function failure(op, code, error, extra = {}) {
  return { op, code, error, blocks: [], changes: [], ...extra };
}

/** 设置服务没有变更通知时，多久现读一次复查相关的设置。 */
const REVIEW_SETTINGS_POLL_MS = 10_000;

/** 宿主定时器回的是 { dispose() }，测试或老宿主可能回别的：能关就关，关不了不报错。 */
function disposeTimer(handle) {
  try {
    if (typeof handle?.dispose === 'function') handle.dispose();
    else if (handle !== null && handle !== undefined) globalThis.clearTimeout(handle);
  } catch {
    // 定时器已经没了。
  }
}

/**
 * 订阅设置变更：设置服务有 subscribe / onChange 就挂上去；
 * 基座没给插件开变更通知时，退回每 REVIEW_SETTINGS_POLL_MS 现读一次设置、只比复查相关的两项。
 * 返回退订函数，卸载时调用。
 */
function watchSettings(settings, resources, onChange) {
  const notify = () => {
    try {
      onChange();
    } catch {
      // 重排失败不影响设置服务。
    }
  };
  for (const name of ['subscribe', 'onChange']) {
    if (typeof settings?.[name] !== 'function') continue;
    const stop = settings[name](notify);
    if (typeof stop === 'function') return () => stop();
    if (typeof stop?.dispose === 'function') return () => stop.dispose();
  }
  const handle = resources?.timer?.setInterval?.(notify, REVIEW_SETTINGS_POLL_MS) ?? null;
  return () => {
    try {
      if (typeof handle?.dispose === 'function') handle.dispose();
      else if (handle !== null) globalThis.clearInterval(handle);
    } catch {
      // 定时器已经没了。
    }
  };
}

export default async function apply(ctx, resources) {
  const memoryStore = ctx[MEMORY_STORE_SERVICE];
  if (!isRecord(memoryStore) || typeof memoryStore.write !== 'function') {
    throw new Error('记忆功能还没准备好，请稍后重试或重启风');
  }
  const citationService = createCitationService(memoryStore);
  const stopCitationService =
    isRecord(resources) && typeof resources.provide === 'function'
      ? resources.provide('citations', citationService)
      : null;
  const settings = ctx['settings:service'];
  const settingsView =
    isRecord(settings) && typeof settings.all === 'function' ? settings.all() : {};
  const values = isRecord(settingsView?.values) ? settingsView.values : {};
  let syncQueue = Promise.resolve();
  let remoteQueue = Promise.resolve();
  let disposed = false;
  let knownClients = [];
  let knownSyncClients = [];

  function latestValues() {
    const latest = settings.all();
    return isRecord(latest?.values) ? latest.values : {};
  }

  /**
   * 新对话的第一条：勾了「新对话带上规则」就带规则文本，再带各小组共用便签、这个群的群记忆、这位成员的私有记忆，最后是任务正文。
   * 设置每次现读：第一次打开时「我的」是插件起来之后才接进设置的，读激活那一刻的就一直是空的。
   */
  /**
   * 派活起的成员会话带会话编号 sessionId（同一条会话只在头一件活带首条）；主助手对话和记忆页没有这一项。
   * 这些会话只守所有会话都守的两节：通用记忆里有「## 所有会话」这一节才按二级标题切，只留「所有会话」「边界」；
   * 没有这一节就整份照旧带，别的用户不受影响。
   */
  function isDispatchedSession(input) {
    return isRecord(input) && str(input['sessionId']) !== '';
  }

  function rulesForFirstMessage(text, isMemberTask) {
    const value = str(text);
    if (!isMemberTask) return value;
    // 只认恰好两个 # 的二级标题，正文里的 ### 三级不当分节边界。
    const heading = /^##(?!#)[ \t]*([^\r\n]+?)[ \t]*$/gm;
    const sections = [...value.matchAll(heading)];
    if (!sections.some((section) => section[1].trim() === '所有会话')) return value;
    const keep = new Set(['所有会话', '边界']);
    return sections
      .map((section, index) => ({
        text: value.slice(section.index, sections[index + 1]?.index ?? value.length).trim(),
        title: section[1].trim(),
      }))
      .filter((section) => keep.has(section.title))
      .map((section) => section.text)
      .join('\n\n');
  }

  function composeFor({ groupId, memberId, taskText, dispatched }) {
    const memberTask = dispatched === true;
    const current = latestValues();
    const groupKey = memoryStorageGroupId('group', groupId, current);
    const memberKey = memoryStorageGroupId('member', groupId, current);
    const blocks = memoryStore.list();
    // 各小组共用便签（groupId 为空）先带，再带本小组的；groupId 本身为空时两组是同一批，只收一次。
    const groupBlocks = [
      ...blocks.filter(
        (block) => block.scope === 'group' && block.groupId === '' && block.content !== '',
      ),
      ...blocks.filter(
        (block) =>
          block.scope === 'group' &&
          block.groupId !== '' &&
          block.groupId === groupKey &&
          block.content !== '',
      ),
    ];
    const memberBlocks = blocks.filter(
      (block) =>
        block.scope === 'member' &&
        block.memberId === memberId &&
        block.groupId === memberKey &&
        block.content !== '',
    );
    // 规则文本路径来自设置；测试注入假文件，仓库代码不写死任何记忆仓库路径。
    // 读法带 problem：读不到、要转码、超长截断都要在首条里说清楚；老读法只给正文。
    const reader = ctx[MEMORY_RULES_READER_SERVICE];
    const rulesLoaded = loadRules(current);
    let rulesText = '';
    let rulesProblem = '';
    let rulesPath = '';
    if (rulesLoaded && typeof reader === 'function') {
      const result = reader(str(current['memory.rulesPath']));
      if (isRecord(result)) {
        rulesText = str(result['text']);
        rulesProblem = str(result['problem']);
        // 老读法只给正文字符串，没有实际读到的文件，路径留空串。
        rulesPath = str(result['path']);
      } else {
        rulesText = str(result);
      }
    }
    // 派活成员会话只带所有会话都守的两节；没有「所有会话」节的整份照旧。parts 也报这份实际带的。
    const rulesForMessage = rulesForFirstMessage(rulesText, memberTask);
    return {
      composition: composeFirstMessage({
        settings: current,
        rulesText: rulesForMessage,
        rulesProblem,
        groupBlocks,
        memberBlocks,
        taskText,
      }),
      carried:
        rulesForMessage.trim() !== '' ||
        rulesProblem !== '' ||
        groupBlocks.length > 0 ||
        memberBlocks.length > 0,
      // 给「下次新对话会带上」总览和只读预览用；只报这次拼首条实际取了什么，不另拼一遍。
      parts: {
        rules: {
          loaded: rulesLoaded,
          path: rulesPath,
          lines:
            rulesForMessage === ''
              ? 0
              : rulesForMessage.replace(/(\r\n|\n|\r)$/, '').split(/\r\n|\n|\r/).length,
          problem: rulesProblem,
        },
        groupNotes: groupBlocks.map((block) => ({ id: str(block.id), label: str(block.label) })),
        memberNotes: memberBlocks.map((block) => ({ id: str(block.id), label: str(block.label) })),
      },
    };
  }

  // 派活起新对话时来取第一条：什么都没带上就给 null，派活照发原话，不平白多出分隔行和引用说明。
  const stopComposeService =
    isRecord(resources) && typeof resources.provide === 'function'
      ? resources.provide('compose', {
          /**
           * 记忆文件夹（「我的」）在哪：派活起风时把里面的「技能」「MCP」交给它。没设或不是本机绝对路径给空串；
           * 老设置指着一份 .md 的，取它所在的文件夹。
           */
          homeDir() {
            const configured = str(latestValues()['memory.rulesPath']);
            if (configured === '' || !isAbsolute(configured)) return '';
            return isMarkdown(configured) ? dirname(resolve(configured)) : resolve(configured);
          },
          firstMessage(input) {
            const record = isRecord(input) ? input : {};
            const result = composeFor({
              groupId: str(record['groupId']),
              memberId: str(record['memberId']),
              taskText: str(record['taskText']),
              dispatched: isDispatchedSession(record),
            });
            return result.carried ? result.composition : null;
          },
          /**
           * 给派活侧报「下次新对话会带上」用的清单，按这条会话实际带的规则取节。
           * 不传会话就是主助手对话的整份，跟记忆页看到的报告一致。
           */
          parts(input) {
            const record = isRecord(input) ? input : {};
            return composeFor({
              groupId: str(record['groupId']),
              memberId: str(record['memberId']),
              taskText: '',
              dispatched: isDispatchedSession(record),
            }).parts;
          },
        })
      : null;

  function queueSync(memoryStore, settingsValues) {
    const run = syncQueue.then(() => syncMemory(ctx, memoryStore, settingsValues));
    syncQueue = run.catch(() => undefined);
    return run;
  }

  function privateDirectory() {
    const dataDir = str(resources?.dataDir);
    return dataDir === '' ? '' : resolve(dataDir);
  }

  /**
   * 数据仓库在哪、根上收哪几样（走查 104）。正式布局：插件数据在「数据/设置/插件数据/<插件>」，
   * 根是「数据」这一层，收「我的」「设置」和私人词表。测试布局（FENG_DATA_DIR）把各层压进一个文件夹，
   * 插件数据和 settings.db 并排：根是那个文件夹，只收 settings.db 和「我的」，别的插件数据和日志不进。
   * 测试可经 resources.dataRoot 指定根。认不出时 dataRoot 是空的。
   */
  async function dataRepoLayout() {
    const injected = str(resources?.dataRoot);
    if (injected !== '') return { dataRoot: resolve(injected) };
    const dataDir = str(resources?.dataDir);
    if (dataDir === '') return { dataRoot: '' };
    const pluginData = dirname(resolve(dataDir));
    const settings = dirname(pluginData);
    if (basename(pluginData) === '插件数据' && basename(settings) === '设置') {
      return { dataRoot: dirname(settings) };
    }
    const flatDb = join(pluginData, 'settings.db');
    const flat = await ctx
      .fs({ readonlyAllow: [pluginData] })
      .exists(flatDb)
      .catch(() => false);
    return flat
      ? { dataRoot: pluginData, trackedPaths: ['settings.db', '我的'] }
      : { dataRoot: '' };
  }

  function remoteConfigured(settingsValues) {
    return str(settingsValues['memory.gitRemoteUrl']) !== '';
  }

  function autoPushEnabled(settingsValues) {
    return settingsValues['memory.gitAutoPush'] === true && remoteConfigured(settingsValues);
  }

  async function runRemoteSync(memoryStore, settingsValues) {
    // 认不出数据这一层时 dataRoot 是空的：没填地址照旧回「只在本机」，填了地址由同步说清找不到数据文件夹。
    const { dataRoot, trackedPaths } = await dataRepoLayout();
    const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
    return syncMemoryToRemote(
      {
        exec: resources?.exec,
        fs: dataRoot === '' ? ctx.fs() : ctx.fs({ allow: [dataRoot] }),
        redact,
        findSecrets,
        checkpoint:
          typeof memoryStore?.checkpoint === 'function'
            ? () => memoryStore.checkpoint()
            : undefined,
      },
      {
        url: str(settingsValues['memory.gitRemoteUrl']),
        dataRoot,
        ...(trackedPaths === undefined ? {} : { trackedPaths }),
        message: `风数据同步：${stamp}`,
        now: Date.now(),
      },
    );
  }

  /** 远程同步串行跑：同一工作副本并发跑 git 会抢 .git/index.lock。 */
  function queueRemote(memoryStore, settingsValues) {
    const stopped = () => remoteProblem('记忆插件已经关闭', '重新打开记忆插件后再上传', Date.now());
    if (disposed) {
      return Promise.resolve(stopped());
    }
    const run = remoteQueue.then(() =>
      disposed ? stopped() : runRemoteSync(memoryStore, settingsValues),
    );
    remoteQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * 写/撤销之后：本机同步照旧；开了自动推送且填了地址才顺带推远程。
   * 两样都没开时直接回同步关闭的旧形状，不让保存多等一次微任务。
   */
  function withSync(response, memoryStore, settingsValues) {
    const localEnabled = settingsValues['memory.syncEnabled'] === true;
    const autoRemote = autoPushEnabled(settingsValues);
    const selected = Array.isArray(settingsValues['memory.syncClients'])
      ? settingsValues['memory.syncClients']
      : [];
    const hasClients = selected.some((id) => id !== 'feng');
    const doLocal = localEnabled || hasClients;
    if (!doLocal && !autoRemote) {
      return { ...response, sync: disabledSync(str(settingsValues['memory.syncDirectory'])) };
    }
    return (async () => {
      const sync = doLocal
        ? await queueSync(memoryStore, settingsValues)
        : disabledSync(str(settingsValues['memory.syncDirectory']));
      if (sync.clients !== undefined) knownClients = sync.clients;
      if (!autoRemote) {
        return { ...response, sync };
      }
      const remoteSync = await queueRemote(memoryStore, settingsValues);
      return { ...response, sync, remoteSync };
    })();
  }

  let reviewRunning = false;
  async function autoReviewSessions() {
    if (reviewRunning) return;
    const latest = latestValues();
    const reviewEnabled = latest['memory.sessionReviewEnabled'] === true;
    const magpieEnabled = latest['memory.magpieEnabled'] === true;
    if (!reviewEnabled && !magpieEnabled) return;
    reviewRunning = true;
    try {
      if (reviewEnabled) {
        const review = await reviewSessionFiles(ctx, latest, resources);
        emit({ op: 'reviewSessions', review, blocks: memoryStore.list(), changes: [] });
      }
      if (magpieEnabled) {
        const magpie = await readMagpieCandidates(ctx, latest);
        emit({ op: 'magpieCandidates', magpie, blocks: memoryStore.list(), changes: [] });
      }
    } catch (error) {
      emit({
        op: reviewEnabled ? 'reviewSessions' : 'magpieCandidates',
        code: error?.code ?? 'memory-review-failed',
        error: error instanceof Error ? error.message : String(error),
        blocks: [],
        changes: [],
      });
    } finally {
      reviewRunning = false;
    }
  }
  // 开机一分钟后先复查一次（关着的时候错过的补上），之后每天到设置里的钟点复查。
  // 改了「每日复查时间」或开关当场按新值重排；到点时钟点和设置对不上（没来得及重排），
  // 照旧不复查、照新钟点重排，作兜底。
  let bootReviewTimer = resources?.timer?.setTimeout?.(() => {
    bootReviewTimer = null;
    void autoReviewSessions();
  }, 60_000);
  function reviewHourOf(values) {
    const hour = values['memory.reviewHour'];
    return typeof hour === 'number' && Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 3;
  }
  /** 决定定时器怎么排的两项设置拼成一个键：键变了才重排。 */
  function reviewScheduleKey(values) {
    return `${reviewHourOf(values)}|${values['memory.sessionReviewEnabled'] === true}`;
  }
  let dailyReviewTimer = null;
  let armedReviewKey = '';
  function clearDailyReview() {
    disposeTimer(dailyReviewTimer);
    dailyReviewTimer = null;
  }
  function armDailyReview() {
    clearDailyReview();
    if (disposed) return;
    const values = latestValues();
    const hour = reviewHourOf(values);
    armedReviewKey = reviewScheduleKey(values);
    dailyReviewTimer =
      resources?.timer?.setTimeout?.(() => {
        dailyReviewTimer = null;
        const due = new Date().getHours() === reviewHourOf(latestValues());
        void (due ? autoReviewSessions() : Promise.resolve()).finally(armDailyReview);
      }, msUntilHour(hour)) ?? null;
  }
  /** 设置可能改过：复查钟点或开关和排定时器时不一样，就清掉旧定时器照新值重排。 */
  function rearmIfReviewSettingsChanged() {
    if (disposed) return;
    if (reviewScheduleKey(latestValues()) === armedReviewKey) return;
    armDailyReview();
  }
  armDailyReview();
  // 自动记录要求：定时、起进程都在 auto-record.mjs；这里只接上发状态和写日志。
  const dataDirPath = str(resources?.dataDir) === '' ? '' : resolve(str(resources.dataDir));
  const autoRecord = createAutoRecord({
    fs: (scope) => ctx.fs(scope),
    timer: resources?.timer,
    exec: resources?.exec,
    dataDir: dataDirPath,
    readSettings: latestValues,
    publish: () =>
      emit({
        op: 'autoRecord',
        autoRecord: autoRecord.status(),
        blocks: memoryStore.list(),
        changes: [],
      }),
    emitLog: (level, message) =>
      ctx.emit(PLUGIN_LOG_EVENT, { type: PLUGIN_LOG_EVENT, pluginId: PLUGIN_ID, level, message }),
  });
  // 复查的设置和自动记录的设置都由这一条订阅照看：改了哪项，各自按新值重排。
  const stopSettingsWatch = watchSettings(settings, resources, () => {
    rearmIfReviewSettingsChanged();
    autoRecord.refresh();
  });

  function emit(state) {
    ctx.emit(MEMORY_STATE_EVENT, {
      type: MEMORY_STATE_EVENT,
      pluginId: PLUGIN_ID,
      state,
    });
  }

  function handle(payload) {
    // M19 回链命令独立于 M11 的契约白名单，先接住再走旧命令解析。
    if (isRecord(payload) && str(payload['op']) === 'openCitation') {
      const blockId = str(payload['blockId']);
      const citation = citationService.openCitation(blockId, citationOptions(payload));
      return {
        op: 'openCitation',
        citation,
        // MEMORY_STATE_EVENT 的契约只放行 composition 字符串；把结果放进去供 e2e 回读。
        composition: JSON.stringify(citation),
        blocks: memoryStore.list(),
        changes: memoryStore.changes(blockId),
      };
    }
    const command = parseMemoryCommandPayload(payload);
    if (command === null) {
      return failure('error', 'memory-command-invalid', '记忆命令格式不对');
    }
    const record = command;
    const op = str(record['op']);
    const scope = record['scope'] === 'member' ? 'member' : 'group';
    const groupId = str(record['groupId']);
    const memberId = str(record['memberId']);
    const label = str(record['label'], DEFAULT_LABEL);
    const storageGroupId = memoryStorageGroupId(scope, groupId, values);

    if (
      op === 'listRules' ||
      op === 'listSkills' ||
      op === 'listMcp' ||
      op === 'readRule' ||
      op === 'writeRule' ||
      op === 'readProjectFile' ||
      op === 'writeProjectFile' ||
      op === 'searchProjectFiles' ||
      op === 'fileHistory' ||
      op === 'fileVersion' ||
      op === 'restoreFileVersion'
    ) {
      const configuredPath = str(latestValues()['memory.rulesPath']);
      const privateDir = privateDirectory();
      const history =
        privateDir === '' ? null : { directory: privateDir, fs: ctx.fs({ allow: [privateDir] }) };
      const withBase = (extra) => ({
        op,
        blocks: memoryStore.list(),
        changes: [],
        ...extra,
      });
      const failFile = (error) =>
        withBase({
          code: error?.code ?? 'memory-project-failed',
          error: error instanceof Error ? error.message : String(error),
        });
      return (async () => {
        try {
          if (op === 'listRules') {
            return withBase(await listRuleFiles(ctx, configuredPath));
          }
          if (op === 'listSkills') {
            return withBase(await listSkillFiles(ctx, configuredPath));
          }
          if (op === 'listMcp') {
            return withBase(await listMcpFiles(ctx, configuredPath));
          }
          let path = str(record['path']);
          if (path === '' && configuredPath !== '') {
            path = configuredPath;
          }
          if (path === '') {
            return failFile(
              Object.assign(new Error('还没指定文件位置'), {
                code: 'memory-project-path-required',
              }),
            );
          }
          if (op === 'readRule' || op === 'readProjectFile') {
            return withBase({
              document: await readControlledDocument(
                await projectContext(ctx, configuredPath),
                path,
              ),
            });
          }
          if (op === 'searchProjectFiles') {
            return withBase(await searchProjectFiles(ctx, configuredPath, str(record['query'])));
          }
          if (op === 'fileHistory' || op === 'fileVersion' || op === 'restoreFileVersion') {
            // 和读文件走同一套可信根与符号链接检查，记忆文件夹外的位置一律拒掉。
            await controlledFile(await projectContext(ctx, configuredPath), path);
            const directory = privateDirectory();
            if (directory === '') {
              return failFile(
                Object.assign(new Error('扩展没找到自己的保存文件夹，请重启风试试'), {
                  code: 'memory-private-dir-missing',
                }),
              );
            }
            const versionFs = ctx.fs({ allow: [directory] });
            const versionDir = historyDirectoryFor(directory, path);
            if (op === 'fileHistory') {
              const index = await historyIndex(versionFs, versionDir);
              return withBase({
                fileVersions: index.versions.map((version) => ({
                  versionId: version['versionId'],
                  path: index.path,
                  createdAt: version['createdAt'],
                  lines: version['lines'],
                  chars: version['chars'],
                  excerpt: version['excerpt'],
                })),
              });
            }
            const version = await readHistoryVersion(
              versionFs,
              versionDir,
              str(record['versionId']),
            );
            if (op === 'fileVersion') {
              return withBase({ versionText: version.text });
            }
            const written = await writeControlledDocument(
              ctx,
              configuredPath,
              path,
              version.text,
              str(record['documentVersion']),
              history,
            );
            if (written.code !== undefined) {
              return withBase({
                code: written.code,
                error: written.error,
                ...(written.document === undefined ? {} : { document: written.document }),
                ...(written.historyError === undefined
                  ? {}
                  : { historyError: written.historyError }),
              });
            }
            return withBase({
              document: written.document,
              ...(written.historyError === undefined ? {} : { historyError: written.historyError }),
            });
          }
          const written = await writeControlledDocument(
            ctx,
            configuredPath,
            path,
            str(record['content']),
            str(record['documentVersion']),
            history,
          );
          if (written.code !== undefined) {
            return withBase({
              code: written.code,
              error: written.error,
              ...(written.document === undefined ? {} : { document: written.document }),
              ...(written.historyError === undefined ? {} : { historyError: written.historyError }),
            });
          }
          // 保存通用记忆或各家专属规则后立即同步一次；兼容正斜杠和反斜杠路径。
          const normalized = path.replaceAll('\\', '/');
          const isSyncSource =
            normalized.endsWith('/通用记忆.md') ||
            normalized === '通用记忆.md' ||
            normalized.includes('/AI应用专属规则/');
          const response = withBase({
            document: written.document,
            ...(written.historyError === undefined ? {} : { historyError: written.historyError }),
          });
          return isSyncSource ? withSync(response, memoryStore, latestValues()) : response;
        } catch (error) {
          return failFile(error);
        }
      })();
    }

    if (op === 'listFiles') {
      // 路径设置可能刚改过，列表命令每次重读，不拿插件激活时的旧快照。
      const latest = settings.all();
      const latestValues = isRecord(latest?.values) ? latest.values : {};
      return listProjectFiles(ctx, str(latestValues['memory.rulesPath']))
        .then((result) => ({ op, blocks: memoryStore.list(), changes: [], ...result }))
        .catch((error) =>
          failure(
            op,
            error?.code ?? 'memory-list-files-failed',
            error?.message ?? '项目资料读取失败',
          ),
        );
    }

    if (op === 'write') {
      const result = memoryStore.write({
        scope,
        groupId: storageGroupId,
        memberId,
        label,
        content: str(record['content']),
        expectedVersion: num(record['expectedVersion']),
        actor: str(record['actor'], 'unknown'),
        ...(typeof record['limitBytes'] === 'number' ? { limitBytes: record['limitBytes'] } : {}),
        ...(typeof record['limitLines'] === 'number' ? { limitLines: record['limitLines'] } : {}),
      });
      if (!result.ok) {
        return failure(op, result.code ?? 'memory-write-failed', result.error ?? '写入失败', {
          ...(result.current === undefined ? {} : { current: result.current }),
          ...(result.exceededBytes === undefined ? {} : { exceededBytes: result.exceededBytes }),
          ...(result.exceededLines === undefined ? {} : { exceededLines: result.exceededLines }),
        });
      }
      const block = result.block;
      const response = {
        op,
        block,
        capacity: memoryStore.capacity(block.id),
        changes: memoryStore.changes(block.id),
        blocks: memoryStore.list(),
      };
      return withSync(response, memoryStore, latestValues());
    }

    if (op === 'undo') {
      const blockId = str(record['blockId']);
      const current = memoryStore.get(blockId);
      if (typeof record['expectedVersion'] !== 'number') {
        return failure(op, 'memory-version-required', '撤销必须带当前版本号', {
          current,
        });
      }
      if (current !== null && current.version !== record['expectedVersion']) {
        return failure(op, 'memory-version-conflict', '记忆已被其他人改过，请先加载最新版', {
          current,
        });
      }
      const result = memoryStore.undo(
        blockId,
        str(record['actor'], 'unknown'),
        record['expectedVersion'],
      );
      if (!result.ok) {
        return failure(op, result.code ?? 'memory-undo-failed', result.error ?? '撤销失败', {
          ...(result.current === undefined ? {} : { current: result.current }),
        });
      }
      const response = {
        op,
        block: result.block,
        change: result.change,
        capacity: memoryStore.capacity(blockId),
        changes: memoryStore.changes(blockId),
        blocks: memoryStore.list(),
      };
      return withSync(response, memoryStore, latestValues());
    }

    if (op === 'deleteNote') {
      const blockId = str(record['blockId']);
      const current = memoryStore.get(blockId);
      if (typeof record['expectedVersion'] !== 'number') {
        return failure(op, 'memory-version-required', '删除便签必须带当前版本号', { current });
      }
      if (current !== null && current.version !== record['expectedVersion']) {
        return failure(op, 'memory-version-conflict', '便签已被其他人改过，请先加载最新版', {
          current,
        });
      }
      const result = memoryStore.remove(
        blockId,
        str(record['actor'], 'unknown'),
        record['expectedVersion'],
      );
      if (!result.ok) {
        return failure(
          op,
          result.code ?? 'memory-delete-failed',
          result.code === 'memory-block-missing'
            ? '找不到这条便签，可能已经删了'
            : (result.error ?? '删除便签失败'),
          { ...(result.current === undefined ? {} : { current: result.current }) },
        );
      }
      const response = {
        op,
        block: result.block,
        change: result.change,
        capacity: memoryStore.capacity(blockId),
        changes: memoryStore.changes(blockId),
        blocks: memoryStore.list(),
      };
      return withSync(response, memoryStore, latestValues());
    }

    if (op === 'remoteSync') {
      // 手动上传：不管自动推送开关，只要填了地址就跑一次；没填地址只回「只做本机同步」。
      const latest = latestValues();
      return queueRemote(memoryStore, latest).then((remoteSync) => ({
        op,
        remoteSync,
        blocks: memoryStore.list(),
        changes: [],
      }));
    }

    if (op === 'clients') {
      const latest = latestValues();
      const selected = Array.isArray(latest['memory.syncClients'])
        ? [...latest['memory.syncClients']]
        : [];
      const changed = JSON.stringify(selected) !== JSON.stringify(knownSyncClients);
      knownSyncClients = selected;
      return detectClients(ctx, latest).then(async (clients) => {
        knownClients = clients;
        const state = { op, clients, blocks: memoryStore.list(), changes: [] };
        if (!changed) return state;
        const sync = await queueSync(memoryStore, latest);
        if (sync.clients !== undefined) knownClients = sync.clients;
        return { ...state, clients: knownClients, sync };
      });
    }

    if (op === 'undoHistory') {
      return (async () => {
        const deleted = memoryStore.listDeleted();
        const deletedIds = new Set(deleted.map((block) => block.id));
        const noteItems = [...memoryStore.list(), ...deleted]
          .map((block) => {
            const change = memoryStore.changes(block.id).at(-1);
            return change === undefined
              ? null
              : {
                  blockId: block.id,
                  label: block.label,
                  version: block.version,
                  actor: change.actor,
                  createdAt: change.createdAt,
                  beforeText: change.beforeText,
                  afterText: change.afterText,
                  ...(deletedIds.has(block.id) ? { deleted: true } : {}),
                };
          })
          .filter((item) => item !== null);
        const privateDir = privateDirectory();
        const fileItems =
          privateDir === ''
            ? []
            : await latestHistoryEntries(ctx.fs({ allow: [privateDir] }), privateDir).catch(
                () => [],
              );
        const undoHistory = [...noteItems, ...fileItems]
          .sort((left, right) => right.createdAt - left.createdAt)
          .slice(0, 50);
        return { op, undoHistory, blocks: memoryStore.list(), changes: [] };
      })();
    }

    if (op === 'magpieCandidates') {
      const latest = latestValues();
      // 设置里没开就不读：Magpie 里是用户自己的记忆，读不读以设置为准，点「检查」也一样。
      if (latest['memory.magpieEnabled'] !== true) {
        return failure(op, MEMORY_MAGPIE_OFF_CODE, 'Magpie 建议没开');
      }
      return readMagpieCandidates(ctx, latest).then((magpie) => ({
        op,
        magpie,
        blocks: memoryStore.list(),
        changes: [],
      }));
    }

    if (op === 'ignoreRepeatedConclusion') {
      const directory = privateDirectory();
      if (directory === '') {
        return failure(
          op,
          'memory-private-dir-missing',
          '扩展没找到自己的保存文件夹，请重启风试试',
        );
      }
      const ids = [
        ...(typeof record['suggestionId'] === 'string' ? [record['suggestionId']] : []),
        ...(Array.isArray(record['suggestionIds']) ? record['suggestionIds'] : []),
      ];
      if (ids.length === 0) {
        return failure(op, 'memory-suggestion-id-required', '缺少要忽略的建议编号');
      }
      return ignoreConclusions(ctx.fs({ allow: [directory] }), directory, ids).then(
        (ignoredConclusions) => ({
          op,
          ignoredConclusions,
          blocks: memoryStore.list(),
          changes: [],
        }),
      );
    }

    if (op === 'reviewSessions') {
      return reviewSessionFiles(ctx, latestValues(), resources).then((review) => ({
        op,
        review,
        blocks: memoryStore.list(),
        changes: [],
      }));
    }

    if (op === 'autoRecord') {
      return {
        op,
        autoRecord: autoRecord.status(),
        blocks: memoryStore.list(),
        changes: [],
      };
    }

    if (op === 'health') {
      return healthMemory(ctx, memoryStore, latestValues(), Date.now()).then((health) => ({
        op,
        health,
        blocks: memoryStore.list(),
        changes: [],
      }));
    }

    if (op === 'capacity') {
      const capacity = memoryStore.capacity(str(record['blockId']));
      return capacity === null
        ? failure(op, 'memory-block-missing', '找不到便签')
        : {
            op,
            capacity,
            changes: memoryStore.changes(str(record['blockId'])),
            blocks: memoryStore.list(),
          };
    }

    if (op === 'list' || op === 'read') {
      const blocks = memoryStore.list();
      if (op === 'read') {
        const block = memoryStore.read(scope, storageGroupId, memberId, label);
        return { op, block, blocks };
      }
      // 现有界面桥只放行 list；把同一份受控只读列表随 list 带回，避免改动 apps/shell。
      const latest = settings.all();
      const latestValues = isRecord(latest?.values) ? latest.values : {};
      return listProjectFiles(ctx, str(latestValues['memory.rulesPath']))
        .then((result) => ({ op, blocks, changes: [], clients: knownClients, ...result }))
        .catch((error) => ({
          op,
          blocks,
          changes: [],
          clients: knownClients,
          files: [],
          filesTruncated: false,
          rulesPath: str(latestValues['memory.rulesPath']),
          filesError: error?.message ?? '项目资料读取失败',
        }));
    }

    if (op === 'compose') {
      const composed = composeFor({ groupId, memberId, taskText: str(record['taskText']) });
      return {
        op,
        composition: composed.composition,
        composeParts: composed.parts,
        carried: composed.carried,
        blocks: memoryStore.list(),
        // 记忆状态的契约要求带 changes：漏了这一项，回包在基座那一层就被当成格式不对丢掉。
        changes: [],
      };
    }

    return failure(op, 'memory-unknown-op', `不认识的记忆命令：${op}`);
  }

  ctx.effect(() => {
    const stop = ctx.on(MEMORY_COMMAND_EVENT, (payload) => {
      // 回包一律带回请求编号：界面按编号认领回包，哪条命令漏带，那一页就一直等下去。
      const requestId = isRecord(payload) ? str(payload['requestId']) : '';
      const reply = (state) => emit(requestId === '' ? state : { ...state, requestId });
      const failed = (error) => {
        const err = error instanceof Error ? error : null;
        reply(
          failure(
            'error',
            typeof err?.code === 'string' ? err.code : 'memory-command-failed',
            err?.message ?? String(error),
            err !== null && 'current' in err ? { current: err.current } : {},
          ),
        );
      };
      let state;
      try {
        state = handle(payload);
      } catch (error) {
        failed(error);
        return;
      }
      if (state instanceof Promise) {
        void state.then(reply).catch(failed);
      } else {
        reply(state);
      }
    });
    return () => stop?.();
  }, 'memory:events');

  knownSyncClients = Array.isArray(latestValues()['memory.syncClients'])
    ? [...latestValues()['memory.syncClients']]
    : [];
  knownClients = await detectClients(ctx, latestValues());
  // 开机时这条到不了壳（基座装完全部插件才接上事件桥），只在热重载后给界面换新；
  // 界面打开记忆页时自己会问 list 和 clients，不靠它。
  emit({ op: 'ready', blocks: memoryStore.list(), changes: [], clients: knownClients });
  await autoRecord.start();
  return async () => {
    disposed = true;
    // 卸载时退订设置、清掉复查和自动记录的定时器，不留到点还在跑的回调。
    stopSettingsWatch();
    autoRecord.dispose();
    clearDailyReview();
    disposeTimer(bootReviewTimer);
    bootReviewTimer = null;
    for (const stopService of [stopCitationService, stopComposeService]) {
      const dispose = stopService?.['dispose'];
      if (typeof dispose === 'function') {
        await dispose();
      }
    }
  };
}
