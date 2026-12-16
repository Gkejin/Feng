/**
 * 「项目」插件后端：登记电脑上任意位置的开源项目和私人项目，存在插件私有数据目录，
 * 对外提供 projects:registry 服务（派活、工作副本这些插件按路径查分类和门禁），
 * 界面经外壳发 projects/command，回执和清单变化走 projects/state。
 * 读用户的项目目录只用 ctx.fs({ readonlyAllow: [项目根] })，只读，不写不删不搬。
 * 自动发现（projects.discover）在几个常放代码的文件夹里只读地找版本库，交回候选，登记仍由用户点定分类。
 * 右栏「文件」「审阅」看会话工作区的四条命令（projects.files.*）交 workspace-files.mjs，回执走 projects/files。
 */
import { join } from 'node:path';
import { askHost, isWorkspaceFilesOp } from '@feng/contracts';
import {
  defaultPrivateWordsFile,
  fengDataRootOf,
  folderName,
  isInsideRoot,
  memoryProjectsRoot,
  memoryProjectsRootsFromRules,
  normalizeRoot,
  pathKey,
} from './paths.mjs';
import {
  DISCOVER_BUDGET_MS,
  VISIBILITY_REASON_TEXT,
  discoveryRoots,
  guessVisibility,
  hasLicenseFile,
  readGitInfo,
  scanForRepos,
  shapeDiscovered,
} from './discover.mjs';
import { gateSummaryOf, parsePrivateWords, runGateScan } from './gate.mjs';
import { findProjectByPath, rulesOf } from './rules.mjs';
import { createProjectStore } from './store.mjs';
import { createWorkspaceFiles } from './workspace-files.mjs';

const PLUGIN_ID = 'projects';
const COMMAND_EVENT = 'projects/command';
const STATE_EVENT = 'projects/state';
const PLUGIN_LOG_EVENT = 'plugin/log';
const GENERIC_ERROR = '没能办成，可能是文件夹位置变了或没有权限；稍后再试';
const ENGLISH_ERROR_MARK = /(Error:|ENOENT|EACCES|EPERM|EEXIST|EISDIR|ENOTDIR|ERR_[A-Z0-9_]+)/iu;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 插件不写 console：留痕经 plugin/log 交基座写日志。日志里只写编号，不写本机路径。 */
function log(ctx, level, message) {
  ctx.emit(PLUGIN_LOG_EVENT, { type: PLUGIN_LOG_EVENT, pluginId: PLUGIN_ID, level, message });
}

/** 中文人话原样回；英文异常、错误码换成日常提示。 */
function errorText(error) {
  const message = error instanceof Error ? error.message : String(error);
  if (message !== '' && /[一-鿿]/u.test(message) && !ENGLISH_ERROR_MARK.test(message))
    return message;
  return GENERIC_ERROR;
}

function errorCodeOf(error) {
  return isRecord(error) && typeof error['code'] === 'string' ? error['code'] : '';
}

/** 请外壳代办：单测经 resources.askHost 注入，真实运行走契约里的 askHost。 */
function hostAskerOf(ctx, resources) {
  return isRecord(resources) && typeof resources['askHost'] === 'function'
    ? resources['askHost']
    : (op, args) => askHost(ctx, op, args);
}

/** 盘符根或系统根：整块磁盘不让登记，体检会走不完。 */
function isDiskRoot(root) {
  return /^[A-Za-z]:[\\/]?$/u.test(root) || root === '/';
}

export default function apply(ctx, resources) {
  let disposed = false;
  const dataDir =
    isRecord(resources) && typeof resources['dataDir'] === 'string' && resources['dataDir'] !== ''
      ? resources['dataDir']
      : '';
  const canFs = typeof ctx?.fs === 'function' && dataDir !== '';
  const scopedFs = canFs ? ctx.fs() : null;
  // 风的数据文件夹：项目不能登记在它里面；体检时也不进去。测试可经 resources.fengDataRoot 指定。
  const dataRoot =
    isRecord(resources) && typeof resources['fengDataRoot'] === 'string'
      ? normalizeRoot(resources['fengDataRoot'])
      : fengDataRootOf(dataDir);
  // 测试可经 resources.memoryProjectsRoot 指定；不指定就每次现算（设置里的记忆文件夹可能随时改）。
  const fixedMemoryRoot =
    isRecord(resources) && typeof resources['memoryProjectsRoot'] === 'string'
      ? normalizeRoot(resources['memoryProjectsRoot'])
      : undefined;

  /** 可选的设置服务：先直接取，没 inject 抛了就走 reflect；都取不到给 null（同 health 插件的做法）。 */
  function optionalSettingsService() {
    try {
      const direct = ctx?.['settings:service'];
      if (isRecord(direct)) return direct;
    } catch {
      // 没 inject 时直接取会抛，继续走 reflect。
    }
    try {
      const reflect = ctx?.['reflect'];
      const value =
        isRecord(reflect) && typeof reflect['get'] === 'function'
          ? reflect['get']('settings:service', false)
          : null;
      return isRecord(value) ? value : null;
    } catch {
      return null;
    }
  }

  /** 从 ctx 取设置服务；单元测试可经 resources.settingsService 注入。 */
  function settingsValues() {
    const injected = isRecord(resources) ? resources['settingsService'] : undefined;
    // settings:service 在清单的 optional 里，基座不 inject：直接读 ctx 的属性会抛，借 reflect 现取。
    const service = isRecord(injected) ? injected : optionalSettingsService();
    if (!isRecord(service) || typeof service['all'] !== 'function') return {};
    try {
      const view = service['all']();
      return isRecord(view) && isRecord(view['values']) ? view['values'] : {};
    } catch {
      return {};
    }
  }

  /**
   * 记忆仓库里项目资料的上一层，按先后找：设置里选了记忆文件夹（memory.rulesPath）就先看那里的「项目」，
   * 再看风数据里默认的「我的/项目」（复审 2026-12-15：选了别处的记忆文件夹就找不到同名资料）。
   */
  function memoryRoots() {
    if (fixedMemoryRoot !== undefined) return fixedMemoryRoot === null ? [] : [fixedMemoryRoot];
    const roots = memoryProjectsRootsFromRules(settingsValues()['memory.rulesPath']);
    if (dataRoot !== null) {
      const fallback = memoryProjectsRoot(dataDir);
      if (fallback !== null) roots.push(fallback);
    }
    return roots;
  }
  const store =
    scopedFs === null
      ? null
      : createProjectStore({
          fs: scopedFs,
          dataDir,
          now:
            isRecord(resources) && typeof resources['now'] === 'function'
              ? resources['now']
              : Date.now,
          log: (level, message) => log(ctx, level, message),
        });

  /** 只读看一个目录：每次现开一份作用域，只放行这一个根。 */
  function readFsOf(root) {
    return ctx.fs({ readonlyAllow: [root] });
  }

  /** 文件夹现在能不能用：ok / missing（找不到）/ not-folder（是文件）/ unreadable（没权限）。 */
  async function folderStatus(root) {
    const fs = readFsOf(root);
    try {
      if (!(await fs.exists(root))) return 'missing';
    } catch {
      return 'unreadable';
    }
    try {
      await fs.list(root);
      return 'ok';
    } catch (error) {
      const code = errorCodeOf(error);
      if (code === 'ENOTDIR') return 'not-folder';
      if (code === 'ENOENT') return 'missing';
      return 'unreadable';
    }
  }

  async function existsIn(root, path) {
    try {
      return await readFsOf(root).exists(path);
    } catch {
      return false;
    }
  }

  /** 版本库信息：每次现开只读作用域，只放行要看的那一个路径。 */
  const gitFsFor = (path) => readFsOf(path);

  /** 记忆仓库里有没有和项目同名的资料目录。 */
  async function matchMemoryProject(name) {
    for (const memoryRoot of memoryRoots()) {
      if (await existsIn(memoryRoot, join(memoryRoot, name))) return name;
    }
    return null;
  }

  /**
   * 登记前看一眼：建议名、是不是 Git 仓库、远程地址、有没有说明文件和许可证、
   * 猜的分类和依据、记忆仓库里有没有同名资料目录。
   */
  async function inspectFolder(root) {
    const status = await folderStatus(root);
    const name = folderName(root);
    const info = {
      path: root,
      status,
      suggestedName: name,
      isGit: false,
      gitKind: 'none',
      remoteUrl: null,
      hasReadme: false,
      hasAgents: false,
      hasLicense: false,
      suggestedVisibility: 'private',
      visibilityReason: 'no-remote',
      visibilityReasonText: VISIBILITY_REASON_TEXT['no-remote'],
      memoryProject: null,
    };
    if (status === 'ok') {
      const [git, hasReadme, hasAgents, hasLicense] = await Promise.all([
        readGitInfo(gitFsFor, root),
        existsIn(root, join(root, 'README.md')),
        existsIn(root, join(root, 'AGENTS.md')),
        hasLicenseFile(readFsOf(root), root),
      ]);
      const guess = guessVisibility({ remoteUrl: git.remoteUrl, hasLicense });
      Object.assign(info, {
        isGit: git.kind !== 'none',
        gitKind: git.kind,
        remoteUrl: git.remoteUrl,
        hasReadme,
        hasAgents,
        hasLicense,
        suggestedVisibility: guess.visibility,
        visibilityReason: guess.reason,
        visibilityReasonText: VISIBILITY_REASON_TEXT[guess.reason] ?? '',
      });
    }
    info.memoryProject = await matchMemoryProject(name);
    return info;
  }

  /** 同一时刻只跑一趟自动发现；再点一次等同一份结果。 */
  let runningDiscovery = null;
  /** 自动发现的时钟和时限：单测经 resources.now、resources.discoverBudgetMs 换成假的。 */
  const clock =
    isRecord(resources) && typeof resources['now'] === 'function' ? resources['now'] : Date.now;
  const discoverBudgetMs =
    isRecord(resources) &&
    typeof resources['discoverBudgetMs'] === 'number' &&
    resources['discoverBudgetMs'] >= 0
      ? resources['discoverBudgetMs']
      : DISCOVER_BUDGET_MS;

  /**
   * 自动发现电脑上的项目仓库：在已登记项目旁边、风的文件夹旁边、家目录和几个常放代码的位置往下找两层，
   * extra 是用户另指的文件夹。风自己的数据文件夹里的不算（项目源码不放那里）；工作副本、子模块不算。
   * 已登记的标出编号，界面据此只把没登记的列成「发现的仓库」。
   */
  async function discover(extra = []) {
    if (store === null) return { ok: false, error: '项目清单不可用' };
    if (runningDiscovery !== null) return runningDiscovery;
    const task = (async () => {
      const projects = await store.list();
      const injectedHome =
        isRecord(resources) && typeof resources['homeDir'] === 'string'
          ? resources['homeDir']
          : undefined;
      const roots = discoveryRoots({
        registeredRoots: projects.map((item) => item.rootPath),
        dataRoot,
        extra,
        ...(injectedHome === undefined ? {} : { home: injectedHome }),
      });
      // 翻和看都算在同一份时限里：到点交回已经看过的那些，标「没找完」，界面照常出结果和那句提示。
      const deadline = clock() + discoverBudgetMs;
      const outOfTime = () => clock() >= deadline;
      const scan = await scanForRepos(gitFsFor, roots, {
        skipRoots: dataRoot === null ? [] : [dataRoot],
        shouldStop: () => disposed,
        outOfTime,
      });
      if (disposed) return { ok: false, error: '项目插件已关掉，这次查找停下了' };
      const found = [];
      let truncated = scan.truncated;
      for (const repo of scan.repos) {
        if (disposed) break;
        if (outOfTime()) {
          truncated = true;
          break;
        }
        const checked = checkRoot(repo.path);
        if (!checked.ok) continue;
        const info = await inspectFolder(checked.root);
        const registered = findExact(projects, checked.root);
        found.push({
          path: info.path,
          name: info.suggestedName,
          remoteUrl: info.remoteUrl,
          hasReadme: info.hasReadme,
          hasAgents: info.hasAgents,
          hasLicense: info.hasLicense,
          suggestedVisibility: info.suggestedVisibility,
          visibilityReason: info.visibilityReason,
          visibilityReasonText: info.visibilityReasonText,
          memoryProject: info.memoryProject,
          registeredId: registered?.id ?? null,
        });
      }
      log(
        ctx,
        'info',
        `自动发现：看了 ${scan.scanned} 个文件夹，找到 ${found.length} 个仓库${truncated ? '（没找完）' : ''}`,
      );
      return {
        ok: true,
        discovered: shapeDiscovered(found),
        scanned: scan.scanned,
        truncated,
      };
    })();
    runningDiscovery = task.finally(() => {
      runningDiscovery = null;
    });
    return runningDiscovery;
  }

  /** 登记或重新定位前的路径检查；不能用回 { ok: false, error }。 */
  function checkRoot(value) {
    const root = normalizeRoot(value);
    if (root === null) return { ok: false, error: '文件夹路径不对，要用完整的路径' };
    if (isDiskRoot(root)) return { ok: false, error: '不能登记整块磁盘，请选具体的项目文件夹' };
    if (dataRoot !== null && isInsideRoot(dataRoot, root)) {
      return { ok: false, error: '这个文件夹在风自己的数据文件夹里，项目源码请放在风的目录之外' };
    }
    return { ok: true, root };
  }

  /**
   * 交给界面的一条：带上文件夹现在能不能用、现在的远程地址。
   * 远程地址和清单里记的不一样（用户改过 origin，或旧清单还没记）就顺手记新的。
   */
  async function withStatus(project) {
    const status = await folderStatus(project.rootPath);
    if (status !== 'ok') return { ...project, status };
    const git = await readGitInfo(gitFsFor, project.rootPath);
    const remoteUrl = git.remoteUrl;
    if ((project.remoteUrl ?? null) !== remoteUrl && store !== null && !disposed) {
      await store.setRemote(project.id, remoteUrl).catch(() => undefined);
    }
    return { ...project, status, isGit: git.kind !== 'none', remoteUrl };
  }

  /** 读私人词表：测试注入 > 环境变量 FENG_PRIVATE_WORDS > 数据/设置/私人词.txt；读不到当没有。 */
  async function loadPrivateWords() {
    const injected =
      isRecord(resources) && typeof resources['privateWordsFile'] === 'string'
        ? resources['privateWordsFile']
        : '';
    const fromEnv =
      typeof process.env['FENG_PRIVATE_WORDS'] === 'string'
        ? process.env['FENG_PRIVATE_WORDS']
        : '';
    const file =
      injected !== '' ? injected : fromEnv !== '' ? fromEnv : defaultPrivateWordsFile(dataDir);
    if (file === null || file === '') return [];
    try {
      const fs = ctx.fs({ readonlyAllow: [file] });
      if (!(await fs.exists(file))) return [];
      return parsePrivateWords(await fs.readText(file));
    } catch {
      return [];
    }
  }

  /** 同一个项目的全仓体检同时只跑一份；再点一次等同一份结果。 */
  const runningAudits = new Map();

  /**
   * 跑门禁。files 是数组时为并回前的增量检查（只看这些文件，按门禁开关决定查全套还是只查密钥）；
   * 不给 files 是全仓体检（开源项目查全套，私人项目只查密钥），结果摘要记进清单。
   */
  async function runGate(projectId, files) {
    if (store === null) return { ok: false, error: '项目清单不可用' };
    const project = await store.get(projectId);
    if (project === null) return { ok: false, error: '清单里没有这个项目', code: 'not-found' };
    const status = await folderStatus(project.rootPath);
    if (status !== 'ok')
      return { ok: false, error: '路径找不到，先重新定位这个项目', code: status };
    const incremental = Array.isArray(files);
    const mode = incremental
      ? project.gateEnabled
        ? 'full'
        : 'secrets'
      : project.visibility === 'open-source'
        ? 'full'
        : 'secrets';
    const scan = async () => {
      const privateWords = mode === 'full' ? await loadPrivateWords() : [];
      const result = await runGateScan(readFsOf(project.rootPath), project.rootPath, {
        mode,
        files: incremental ? files : undefined,
        privateWords,
        skipRoots: dataRoot === null ? [] : [dataRoot],
        // 插件关掉了就别再往下查：每个文件前问一次（复审 2026-12-15）。
        shouldStop: () => disposed,
      });
      // 关掉以后不写清单、不推事件：新开的实例可能已经在写同一份清单，旧实例写进去会互相覆盖。
      if (disposed || result.aborted === true) {
        return { ok: false, error: '项目插件已关掉，这次体检停下了，没记结果' };
      }
      if (!incremental) {
        const summary = gateSummaryOf(result, Date.now());
        await store.setLastGate(project.id, summary);
        log(ctx, 'info', `公开体检 ${project.id}：${result.total} 条问题`);
        notifyChanged();
      }
      // 门禁「过没过」用 passed 表示；ok 只表示这次检查跑完了。
      return { ok: true, projectId: project.id, passed: result.ok, ...withoutOk(result) };
    };
    if (incremental) return scan();
    const key = project.id;
    const running = runningAudits.get(key);
    if (running !== undefined) return running;
    const task = scan().finally(() => runningAudits.delete(key));
    runningAudits.set(key, task);
    return task;
  }

  function withoutOk(result) {
    const rest = { ...result };
    delete rest.ok;
    return rest;
  }

  function notifyChanged() {
    if (disposed) return;
    ctx.emit(STATE_EVENT, {
      type: STATE_EVENT,
      pluginId: PLUGIN_ID,
      state: { requestId: '', op: 'projects.changed', ok: true, changed: true },
    });
  }

  async function pickFolder(title) {
    const reply = await hostAskerOf(ctx, resources)('pickFolder', { title });
    if (isRecord(reply) && reply['canceled'] === true) return { canceled: true };
    if (!isRecord(reply) || typeof reply['path'] !== 'string')
      throw new Error('选文件夹的结果不对');
    return { path: reply['path'] };
  }

  async function execute(op, record) {
    if (store === null) return { ok: false, error: '项目清单不可用，插件数据目录没准备好' };
    switch (op) {
      case 'projects.list': {
        const projects = await store.list();
        return { ok: true, projects: await Promise.all(projects.map(withStatus)) };
      }
      case 'projects.inspect': {
        let path = record['path'];
        if (record['pick'] === true) {
          const picked = await pickFolder('选一个项目文件夹');
          if (picked.canceled === true) return { ok: true, canceled: true };
          path = picked.path;
        }
        const checked = checkRoot(path);
        if (!checked.ok) return checked;
        const info = await inspectFolder(checked.root);
        const existing = findExact(await store.list(), checked.root);
        return { ok: true, folder: { ...info, registeredId: existing?.id ?? null } };
      }
      case 'projects.add': {
        const checked = checkRoot(record['path']);
        if (!checked.ok) return checked;
        const status = await folderStatus(checked.root);
        if (status !== 'ok') return { ok: false, error: statusError(status), code: status };
        const git = await readGitInfo(gitFsFor, checked.root);
        const added = await store.add({
          name: record['name'],
          rootPath: checked.root,
          remoteUrl: git.remoteUrl,
          visibility: record['visibility'],
          note: record['note'],
          memoryProject: record['memoryProject'],
          gateEnabled: record['gateEnabled'],
          readonlyGuard: record['readonlyGuard'],
        });
        if (!added.ok) return added;
        log(ctx, 'info', `登记项目 ${added.project.id}`);
        notifyChanged();
        return { ok: true, project: await withStatus(added.project) };
      }
      case 'projects.update': {
        if (typeof record['id'] !== 'string' || !isRecord(record['patch']))
          return { ok: false, error: '参数不对' };
        const patch = { ...record['patch'] };
        // 换文件夹走「重新定位」，这里不收路径；远程地址由后端读版本库配置，也不收界面给的。
        delete patch.rootPath;
        delete patch.remoteUrl;
        const updated = await store.update(record['id'], patch);
        if (!updated.ok) return updated;
        notifyChanged();
        return { ok: true, project: await withStatus(updated.project) };
      }
      case 'projects.relocate': {
        if (typeof record['id'] !== 'string') return { ok: false, error: '参数不对' };
        const current = await store.get(record['id']);
        if (current === null) return { ok: false, error: '清单里没有这个项目', code: 'not-found' };
        let path = record['path'];
        if (record['pick'] === true) {
          const picked = await pickFolder(`重新找「${current.name}」的文件夹`);
          if (picked.canceled === true) return { ok: true, canceled: true };
          path = picked.path;
        }
        const checked = checkRoot(path);
        if (!checked.ok) return checked;
        const status = await folderStatus(checked.root);
        if (status !== 'ok') return { ok: false, error: statusError(status), code: status };
        const git = await readGitInfo(gitFsFor, checked.root);
        const updated = await store.update(current.id, {
          rootPath: checked.root,
          remoteUrl: git.remoteUrl,
        });
        if (!updated.ok) return updated;
        log(ctx, 'info', `重新定位项目 ${current.id}`);
        notifyChanged();
        return { ok: true, project: await withStatus(updated.project) };
      }
      case 'projects.remove': {
        if (typeof record['id'] !== 'string') return { ok: false, error: '参数不对' };
        // 只从清单移出：不碰磁盘上的项目文件夹。
        const removed = await store.remove(record['id']);
        if (!removed.ok) return removed;
        log(ctx, 'info', `移出项目 ${record['id']}`);
        notifyChanged();
        return { ok: true, id: record['id'] };
      }
      case 'projects.discover': {
        // 用户另指一个文件夹（选或给路径）时也从那里往下找；不指就只找默认的几处。
        const extra = [];
        if (record['pick'] === true) {
          const picked = await pickFolder('选一个放项目的文件夹，风在里面找');
          if (picked.canceled === true) return { ok: true, canceled: true };
          extra.push(picked.path);
        } else if (typeof record['path'] === 'string' && record['path'].trim() !== '') {
          const root = normalizeRoot(record['path']);
          if (root === null) return { ok: false, error: '文件夹路径不对，要用完整的路径' };
          extra.push(root);
        }
        return discover(extra);
      }
      case 'projects.check': {
        if (typeof record['id'] !== 'string') return { ok: false, error: '参数不对' };
        const project = await store.get(record['id']);
        if (project === null) return { ok: false, error: '清单里没有这个项目', code: 'not-found' };
        return { ok: true, project: await withStatus(project) };
      }
      case 'projects.gate': {
        if (typeof record['id'] !== 'string') return { ok: false, error: '参数不对' };
        const project = await store.get(record['id']);
        if (project === null) return { ok: false, error: '清单里没有这个项目', code: 'not-found' };
        if (project.visibility !== 'open-source') {
          return { ok: false, error: '公开体检只给开源项目用' };
        }
        return runGate(project.id);
      }
      case 'projects.reveal': {
        if (typeof record['id'] !== 'string') return { ok: false, error: '参数不对' };
        const project = await store.get(record['id']);
        if (project === null) return { ok: false, error: '清单里没有这个项目', code: 'not-found' };
        const status = await folderStatus(project.rootPath);
        if (status !== 'ok') return { ok: false, error: statusError(status), code: status };
        await hostAskerOf(ctx, resources)('revealPath', { path: project.rootPath });
        return { ok: true };
      }
      default:
        return { ok: false, error: '这个操作风暂时认不出来；关掉项目页再打开试试' };
    }
  }

  function findExact(projects, root) {
    const key = pathKey(root);
    return projects.find((item) => pathKey(item.rootPath) === key) ?? null;
  }

  function statusError(status) {
    if (status === 'missing') return '找不到这个文件夹，可能被移走或改名了';
    if (status === 'not-folder') return '这是一个文件，不是文件夹';
    return '这个文件夹读不了，可能没有权限';
  }

  // 右栏看工作区：不依赖项目清单，回执单走 projects/files。
  const workspaceFiles = createWorkspaceFiles(ctx, resources);

  const onCommand = (payload) => {
    const record = isRecord(payload) ? payload : {};
    const op = typeof record['op'] === 'string' ? record['op'] : '';
    if (isWorkspaceFilesOp(op)) {
      if (!disposed) workspaceFiles.handle(op, record);
      return;
    }
    const requestId = typeof record['requestId'] === 'string' ? record['requestId'] : '';
    Promise.resolve()
      .then(() => execute(op, record))
      .then((result) => {
        if (disposed) return;
        ctx.emit(STATE_EVENT, {
          type: STATE_EVENT,
          pluginId: PLUGIN_ID,
          state: { requestId, op, ...result },
        });
      })
      .catch((error) => {
        if (disposed) return;
        ctx.emit(STATE_EVENT, {
          type: STATE_EVENT,
          pluginId: PLUGIN_ID,
          state: { requestId, op, ok: false, error: errorText(error) },
        });
      });
  };

  ctx.effect(() => {
    const stop = ctx.on(COMMAND_EVENT, onCommand);
    return () => {
      if (typeof stop === 'function') stop();
    };
  }, 'projects:events');

  /** 对外服务 projects:registry：别的插件按路径查分类、派活规矩和门禁。插件关了它就没了，调用方照原样走。 */
  const registry = {
    async list() {
      return store === null ? [] : store.list();
    },
    async get(id) {
      return store === null || typeof id !== 'string' ? null : store.get(id);
    },
    async findByPath(path) {
      if (store === null) return null;
      return findProjectByPath(await store.list(), path);
    },
    async rulesForPath(path) {
      if (store === null) return null;
      return rulesOf(findProjectByPath(await store.list(), path));
    },
    /** 自动发现电脑上的项目仓库（只读）；extra 是另指的文件夹。 */
    async discover(extra) {
      try {
        return await discover(
          Array.isArray(extra) ? extra.filter((item) => typeof item === 'string') : [],
        );
      } catch (error) {
        return { ok: false, error: errorText(error) };
      }
    },
    async runGate(projectId, files) {
      try {
        return await runGate(projectId, Array.isArray(files) ? files : undefined);
      } catch (error) {
        return { ok: false, error: errorText(error) };
      }
    },
  };

  const stopProvide =
    isRecord(resources) && typeof resources['provide'] === 'function'
      ? resources['provide']('registry', registry)
      : null;

  return () => {
    disposed = true;
    workspaceFiles.dispose();
    runningAudits.clear();
    runningDiscovery = null;
    if (isRecord(stopProvide) && typeof stopProvide.dispose === 'function') stopProvide.dispose();
  };
}
