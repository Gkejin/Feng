/**
 * M13 体检插件的检查逻辑：查每个成员命令行装没装、什么版本、登没登录、额度能不能查。
 *
 * 这一层是纯逻辑：这里不 import fs / child_process，也不直接读进程环境。
 * 执行器、找进程的函数、读环境变量的函数、判文件存不存在，全部从外面注入，
 * 所以模块被 import 时不会碰任何命令行。真机体检会跑成员命令行，必须先经用户同意；
 * 单元测试里执行器全换成假的，一条真实命令都不跑。
 */
import { join } from 'node:path';

export const HEALTH_SERVICE_NAME = 'report';
export const HEALTH_COMMAND_EVENT = 'health/command';
export const HEALTH_REPORT_EVENT = 'health/report';
/** 每查完一行广播一次，字段为 done/total/row；报告仍在全部查完后广播一次。 */
export const HEALTH_PROGRESS_EVENT = 'health/progress';
export const RUN_HEALTH_CHECK_OP = 'runHealthCheck';
/** 版本命令的等待上限：10 秒，超时按跑不通处理。 */
export const VERSION_TIMEOUT_MS = 10000;

export const STATUS_OK = '正常';
export const STATUS_PROBLEM = '有问题';
export const STATUS_UNKNOWN = '查不了';

/** 级别按规格 L56-103 与施工底稿 §4.1 定，放在后端，前端不再按 id 猜。 */
export const LEVEL_REQUIRED = 'required';
export const LEVEL_SUGGESTED = 'suggested';
export const LEVEL_OPTIONAL = 'optional';

const GIT_INSTALL_PAGE = 'https://git-for-windows.github.io/';
/** 主会话用的模型连不上时的修法：模型从哪来就在哪看，Magpie 和自建服务都在这里改。 */
const BUTLER_MODEL_FIX = '去设置 > 模型服务看看';
const GIT_REGISTRY_KEYS = ['HKLM\\Software\\GitForWindows', 'HKCU\\Software\\GitForWindows'];

/**
 * 各成员的查询办法集中在本文件的 HEALTH_TARGETS；版本和路径以官方安装说明为准。
 * 没有可靠命令时不编：要么标「版本命令未核实」，要么直接写进「查不了」的说明。
 */
const HEALTH_TARGETS = {
  claude: {
    command: 'claude',
    versionArgv: ['claude', '--version'],
    // 未核实：素材里没找到 claude --version 的官方出处，跑不通只记「查不了」。
    versionUnverified: true,
    installFix: '按 Claude Code 官方安装说明装好后重开风（本次素材没收录安装页）',
    installPage: '',
    loginDetail: '素材里没收录 Claude Code 的官方登录态查询办法，查不了',
    quotaDetail: '素材里没收录 Claude Code 的额度查询办法，查不了',
  },
  antigravity: {
    command: 'agy',
    displayLabel: 'Antigravity 命令行（agy）',
    // 只按 PATH 找文件；桌面版不在体检范围，版本、登录、额度在 Antigravity 自己的窗口里看。
    versionUncheckable: true,
    versionDetail: '没法查：版本要在 Antigravity 自己的窗口里看',
    installFix: '按官方命令行安装页装好后重开风：https://antigravity.google/docs/cli/acp',
    installPage: 'https://antigravity.google/docs/cli/acp',
    loginDetail: '没法查：登录在 Antigravity 自己的窗口里看',
    quotaDetail: '没法查：额度在 Antigravity 自己的窗口里看',
    installedLine: 'Antigravity 命令行（agy）装了；登录和额度在 Antigravity 桌面版窗口里看',
  },
  codex: {
    command: 'codex',
    displayLabel: 'Codex 命令行（codex）',
    versionArgv: ['codex', '--version'],
    // 未核实：素材里没找到 codex --version 的官方出处，跑不通只记「查不了」。
    versionUnverified: true,
    installFix:
      'npm install -g @openai/codex，或按官方安装脚本装好后重开风：https://chatgpt.com/codex/install.sh',
    installPage: 'https://chatgpt.com/codex/install.sh',
    loginArgv: ['codex', 'login', 'status'],
    loginFix: '在终端运行 codex login 登录后重开风',
    quotaDetail: '额度查不了；在 Codex 里输入 /status 看 rate limits，/usage 打开用量与账单',
  },
  qoder: {
    command: 'qoder',
    versionArgv: ['qoder', '--version'],
    installFix: '按官方安装页装好后重开风：https://qoder.com/install',
    installPage: 'https://qoder.com/install',
    loginDetail: '在 Qoder 里输入 /status 查看登录状态，/login 登录（官方没有命令行查法）',
    quotaDetail: '额度查不了；在 Qoder 里输入 /status，Usage 面板列 API 配额与额度使用',
  },
  codebuddy: {
    command: 'codebuddy',
    versionArgv: ['codebuddy', '--version'],
    installFix:
      'npm install -g @tencent-ai/codebuddy-code，或按官方安装脚本装好后重开风：https://copilot.tencent.com/cli/install.sh',
    installPage: 'https://copilot.tencent.com/cli/install.sh',
    loginDetail: '在 CodeBuddy 里输入 /status 看状态，/login 登录，/doctor 查环境',
    quotaDetail:
      '额度查不了；在 CodeBuddy 里输入 /cost 看会话成本、/stats 看用量统计（官方没说剩余额度）',
  },
  dsh: {
    command: 'dsh',
    versionArgv: ['dsh', '--version'],
    installFix:
      '按官方说明装好 dsh 后重开风：npx @deepseek-ai/dsh web（源码 https://github.com/deepseek-ai/deepseek-harness）',
    installPage: 'https://github.com/deepseek-ai/deepseek-harness',
    loginDetail: 'dsh 官方只在 Web UI 里填 API key（Settings → Models），命令行没有查询办法',
    quotaDetail: '额度查不了；官方没给 dsh 的额度查询办法',
  },
  feng: {
    command: 'feng',
    // 风是管家内置成员：随应用一起跑，没有单独的安装命令/版本/登录/额度。
    builtin: true,
    installedDetail: '风能接活（内置成员，随应用一起运行）',
    installedLine: '风能接活',
    versionDetail: '风没有单独的版本号，查不了',
    installFix: '风随应用一起运行，不用单独安装',
    installPage: '',
    loginDetail: '风没有单独的登录态查询办法，查不了',
    quotaDetail: '风没有单独的额度查询办法，查不了',
  },
  marvis: {
    command: 'marvis',
    // Marvis 是辅助蜂群成员，只查装没装：不看 9222 端口，也不动它。
    installOnly: true,
    installFix: '按 Marvis 官方说明装好后重开风',
    installPage: '',
    loginDetail: '按规格只查装没装，登录不查',
    quotaDetail: '按规格只查装没装，额度不查',
  },
};

/**
 * 取一批成员在体检表里的查询命令，去重后按传入先后排列；体检表没收录的成员跳过。
 * 预热等只探「这次要查的成员」命令的场合用它，不取整张表，名册里没有的成员不探。
 */
export function memberCommandsOf(members) {
  const commands = [];
  const add = (command) => {
    if (typeof command === 'string' && command !== '' && !commands.includes(command)) {
      commands.push(command);
    }
  };
  for (const member of members) {
    const id = typeof member === 'string' ? member : member?.id;
    const target = typeof id === 'string' ? HEALTH_TARGETS[id] : undefined;
    if (target !== undefined) {
      add(target.command);
    }
  }
  return commands;
}

/**
 * 成员体检表里全部成员的命令清单，去重后按表里的先后排列；不另写一份。
 * 要「这次要查的成员」的命令用 memberCommandsOf，不从这里取。
 */
export const MEMBER_COMMANDS = memberCommandsOf(Object.keys(HEALTH_TARGETS));

/** 规格：必需只有应用本体和数据目录；成员（Marvis 也是）和 Git 建议；主会话的模型可选。 */
const LEVEL_BY_ID = new Map([
  ['app', LEVEL_REQUIRED],
  ['data-dir', LEVEL_REQUIRED],
  ['model', LEVEL_OPTIONAL],
]);

function levelOf(id) {
  return LEVEL_BY_ID.get(id) ?? LEVEL_SUGGESTED;
}

/** 汇总状态取最差：有问题 > 查不了 > 正常。 */
const STATUS_RANK = new Map([
  [STATUS_OK, 0],
  [STATUS_UNKNOWN, 1],
  [STATUS_PROBLEM, 2],
]);

function rankOf(status) {
  const rank = STATUS_RANK.get(status);
  return typeof rank === 'number' ? rank : 0;
}

function worstOf(statuses) {
  let worst = STATUS_OK;
  for (const status of statuses) {
    if (rankOf(status) > rankOf(worst)) {
      worst = status;
    }
  }
  return worst;
}

function makeItem(name, status, detail, extra = {}) {
  return {
    name,
    status,
    detail,
    fix: typeof extra.fix === 'string' ? extra.fix : null,
    executablePath: typeof extra.executablePath === 'string' ? extra.executablePath : null,
    version: typeof extra.version === 'string' ? extra.version : null,
    // 命令到点没返回：那一行写「这次没查完，重新检查试试」，不当成没装或没登录
    timedOut: extra.timedOut === true,
  };
}

function firstLine(text) {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed !== '') {
      return trimmed;
    }
  }
  return null;
}

/**
 * 取完整版本串：至少两段数字，后面允许继续接「.段」或「-段」（字母、数字都算）。
 * 真机例子：`git version 2.56.0.windows.4` 要取全，`2.1.328 (Claude Code)` 只取 `2.1.328`。
 */
function versionOf(text) {
  const match = /(\d+(?:\.\d+)+(?:[.-][A-Za-z0-9]+)*)/u.exec(text);
  return match === null ? null : match[1];
}

/**
 * 从安装路径里取版本：Marvis 本体只有 Electron 壳，没有命令行版本参数
 * （真机核实：`Marvis.exe --version` 这种调用查不了版本），版本号写在安装目录的
 * 版本文件夹名里，真机位置形如
 * `C:\Program Files\Tencent\Marvis\Application\1.60.3500.48\Marvis.exe`，
 * 所以取 `Application` 后面那段版本号文件夹名。取不到返回 null，由调用方记「查不了」。
 */
function versionFromInstallPath(path) {
  if (typeof path !== 'string' || path === '') {
    return null;
  }
  const parts = path.split(/[\\/]+/).filter((part) => part !== '');
  for (let index = 0; index < parts.length - 1; index += 1) {
    const next = parts[index + 1];
    if (parts[index].toLowerCase() === 'application' && isVersionName(next)) {
      return next;
    }
  }
  for (const part of parts) {
    if (isVersionName(part)) {
      return part;
    }
  }
  return null;
}

function isVersionName(text) {
  return /^\d+(?:\.\d+)+$/.test(text);
}

/**
 * PATH 按分号切（Windows），只给冒号时按冒号切（POSIX 习惯）。
 * 盘符里的冒号不能当分隔符，所以先看有没有分号或盘符。
 */
function pathDirs(env) {
  const raw = typeof env.PATH === 'string' ? env.PATH : '';
  const separator = raw.includes(';') || /^[A-Za-z]:[\\/]/.test(raw) ? ';' : ':';
  const dirs = [];
  for (const piece of raw.split(separator)) {
    const dir = piece.trim().replace(/^"(.*)"$/, '$1');
    if (dir !== '') {
      dirs.push(dir);
    }
  }
  return dirs;
}

/** 找可执行文件时试的后缀：先试原名，再按 PATHEXT 的大小写各试一遍。 */
function commandExtensions(env) {
  const raw = typeof env.PATHEXT === 'string' ? env.PATHEXT : '';
  const declared = raw
    .split(';')
    .map((piece) => piece.trim())
    .filter((piece) => piece !== '');
  const extensions = declared.length === 0 ? ['.EXE', '.CMD', '.BAT', '.COM'] : declared;
  const candidates = [''];
  for (const extension of extensions) {
    candidates.push(extension);
    candidates.push(extension.toLowerCase());
  }
  return [...new Set(candidates)];
}

/** 按 PATH 和 PATHEXT 自己拼路径找可执行文件，不运行 where。 */
export async function findExecutable({ command, env, isFile }) {
  for (const dir of pathDirs(env)) {
    for (const extension of commandExtensions(env)) {
      const candidate = join(dir, command + extension);
      if (await isFile(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

/** 从 `reg query ... /v InstallPath` 的输出里取安装路径，读不到返回 null。 */
export function parseRegQueryInstallPath(stdout) {
  if (typeof stdout !== 'string') {
    return null;
  }
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^\s*InstallPath\s+REG_\w+\s+(.+?)\s*$/i.exec(line);
    if (match !== null && typeof match[1] === 'string' && match[1] !== '') {
      return match[1];
    }
  }
  return null;
}

async function runCommand(executor, argv, timeoutMs) {
  try {
    const result = await executor(argv, { timeoutMs });
    return {
      stdout: typeof result.stdout === 'string' ? result.stdout : '',
      stderr: typeof result.stderr === 'string' ? result.stderr : '',
      exitCode: typeof result.exitCode === 'number' ? result.exitCode : -1,
      timedOut: result.timedOut === true,
    };
  } catch (error) {
    return {
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      exitCode: -1,
      timedOut: false,
    };
  }
}

function failureOf(result) {
  if (result.timedOut) {
    return `超时（${Math.round(VERSION_TIMEOUT_MS / 1000)} 秒没返回）`;
  }
  if (result.exitCode !== 0) {
    return `退出码 ${result.exitCode}`;
  }
  return null;
}

async function checkInstalled(target, dependencies) {
  if (target.builtin === true) {
    return makeItem('installed', STATUS_OK, target.installedDetail);
  }
  if (target.installOnly === true) {
    const marvis = await dependencies.findMarvis();
    if (marvis.found) {
      return makeItem('installed', STATUS_OK, `找到 Marvis：${String(marvis.where)}`, {
        executablePath: typeof marvis.where === 'string' ? marvis.where : null,
      });
    }
    return makeItem('installed', STATUS_PROBLEM, '没找到 Marvis.exe，也没找到常见安装位置', {
      fix: target.installFix,
    });
  }
  const env = await dependencies.readEnvironment();
  const found = await findExecutable({
    command: target.command,
    env,
    isFile: dependencies.isFile,
  });
  if (found !== null) {
    return makeItem('installed', STATUS_OK, `在 PATH 里找到 ${found}`, { executablePath: found });
  }
  return makeItem('installed', STATUS_PROBLEM, `没找到 ${target.command}`, {
    fix: target.installFix,
  });
}

async function checkVersion(target, dependencies, installed) {
  if (target.versionUncheckable === true) {
    return makeItem('version', STATUS_UNKNOWN, target.versionDetail);
  }
  if (target.builtin === true) {
    return makeItem('version', STATUS_UNKNOWN, target.versionDetail);
  }
  if (installed.status !== STATUS_OK) {
    return makeItem('version', STATUS_UNKNOWN, `没装 ${target.command}，版本查不了`);
  }
  // 没有 versionArgv 的成员（Marvis 本体）没有命令行版本参数，版本从安装路径取；
  // 任何一项缺字段都只把这一行标成「查不了」，不能让整个体检崩。
  const argv = Array.isArray(target.versionArgv) ? target.versionArgv : [];
  if (argv.length === 0) {
    const version = versionFromInstallPath(installed.executablePath);
    if (version === null) {
      return makeItem(
        'version',
        STATUS_UNKNOWN,
        '没有命令行版本参数，安装路径里也没看到版本号文件夹，版本查不了',
      );
    }
    return makeItem('version', STATUS_OK, `版本 ${version}（取自安装目录名）`, { version });
  }
  const argvText = argv.join(' ');
  const result = await runCommand(dependencies.executor, argv, VERSION_TIMEOUT_MS);
  const failure = failureOf(result);
  if (failure !== null) {
    // claude / codex 的版本命令没有官方出处，跑不通只记「查不了」，不算「有问题」。
    if (target.versionUnverified === true) {
      return makeItem(
        'version',
        STATUS_UNKNOWN,
        `${argvText} 没跑通（${failure}），这条命令未核实`,
        { timedOut: result.timedOut === true },
      );
    }
    return makeItem('version', STATUS_PROBLEM, `${argvText} 没跑通（${failure}）`, {
      fix: `重装或升级 ${target.command} 后重开风`,
      timedOut: result.timedOut === true,
    });
  }
  const version = versionOf(result.stdout) ?? versionOf(result.stderr);
  if (version === null) {
    return makeItem('version', STATUS_UNKNOWN, `${argvText} 跑通了，但没看到版本号`);
  }
  return makeItem('version', STATUS_OK, `版本 ${version}`, { version });
}

async function checkLogin(target, dependencies, installed) {
  if (typeof target.loginArgv === 'undefined') {
    return makeItem('login', STATUS_UNKNOWN, target.loginDetail);
  }
  if (installed.status !== STATUS_OK) {
    return makeItem('login', STATUS_UNKNOWN, `没装 ${target.command}，登录状态查不了`);
  }
  const argvText = target.loginArgv.join(' ');
  const result = await runCommand(dependencies.executor, target.loginArgv, VERSION_TIMEOUT_MS);
  // 未登录时登录查询命令常常直接以非 0 退出（真机例子：codex login status 未登录打
  // 「Not logged in」并以非 0 退出），先看退出码就会把「没登录」说成「查不了」。
  // 所以先认已知的未登录文案，再按退出码分类。
  const text = `${result.stdout}\n${result.stderr}`;
  if (/not logged in|not signed in|not authenticated|no account/i.test(text)) {
    return makeItem('login', STATUS_PROBLEM, '还没登录', { fix: target.loginFix });
  }
  const failure = failureOf(result);
  if (failure !== null) {
    return makeItem('login', STATUS_UNKNOWN, `${argvText} 没跑通（${failure}）`, {
      timedOut: result.timedOut === true,
    });
  }
  if (/logged in|signed in/i.test(text)) {
    const line = firstLine(result.stdout);
    return makeItem('login', STATUS_OK, `已登录${line === null ? '' : `：${line}`}`);
  }
  const line = firstLine(text);
  return makeItem('login', STATUS_UNKNOWN, `${argvText} 的输出看不懂：${line ?? '空'}`);
}

async function readGitRegistry(dependencies) {
  const found = [];
  for (const key of GIT_REGISTRY_KEYS) {
    const result = await runCommand(
      dependencies.executor,
      ['reg', 'query', key, '/v', 'InstallPath'],
      VERSION_TIMEOUT_MS,
    );
    if (failureOf(result) !== null) {
      continue;
    }
    const installPath = parseRegQueryInstallPath(result.stdout);
    if (installPath !== null) {
      found.push({ key, installPath });
    }
  }
  return found;
}

async function checkGit(dependencies) {
  const env = await dependencies.readEnvironment();
  const onPath = await findExecutable({ command: 'git', env, isFile: dependencies.isFile });
  const registry = await readGitRegistry(dependencies);
  const registryPath = registry.length === 0 ? null : registry[0].installPath;
  const registryKey = registry.length === 0 ? null : registry[0].key;

  let installed;
  if (registryPath !== null && onPath === null) {
    installed = makeItem('installed', STATUS_PROBLEM, `装了但不在 PATH：${registryPath}`, {
      fix: `把 ${join(registryPath, 'cmd')} 加进 PATH 后重开风`,
      executablePath: registryPath,
    });
  } else if (onPath !== null) {
    const where =
      registryPath === null ? '' : `，注册表 ${String(registryKey)} 记的安装位置 ${registryPath}`;
    installed = makeItem('installed', STATUS_OK, `在 PATH 里找到 ${onPath}${where}`, {
      executablePath: onPath,
    });
  } else {
    installed = makeItem('installed', STATUS_PROBLEM, '没装 Git，工作副本功能用不了', {
      fix: `按官方安装页装好 Git 后重开风：${GIT_INSTALL_PAGE}`,
    });
  }

  let version;
  if (onPath === null) {
    version = makeItem(
      'version',
      STATUS_UNKNOWN,
      registryPath === null ? '没装 Git，版本查不了' : 'Git 装了但不在 PATH，版本查不了',
    );
  } else {
    const result = await runCommand(dependencies.executor, ['git', 'version'], VERSION_TIMEOUT_MS);
    const failure = failureOf(result);
    if (failure !== null) {
      // git version 超时只记「查不了」，照 checkVersion 的口径带 timedOut，让 gitLine 说「没查完」。
      version = makeItem('version', STATUS_UNKNOWN, `git version 没跑通（${failure}）`, {
        timedOut: result.timedOut === true,
      });
    } else {
      const parsed = versionOf(result.stdout);
      version = makeItem(
        'version',
        parsed === null ? STATUS_UNKNOWN : STATUS_OK,
        parsed === null ? 'git version 跑通了，但没看到版本号' : `版本 ${parsed}`,
        { version: parsed },
      );
    }
  }

  const login = makeItem('login', STATUS_UNKNOWN, 'Git 官方页面没给登录态查询办法，查不了');
  const quota = makeItem('quota', STATUS_UNKNOWN, 'Git 官方页面没给额度口径，查不了');
  const row = buildRow('git', 'Git', [installed, version, login, quota], [installed, version]);
  return { ...row, line: gitLine(installed, version, registryPath !== null && onPath === null) };
}

/** 规格「句子写法」：只写后果，不写路径、命令、退出码；路径和命令留在原始输出。 */
function gitLine(installed, version, offPath) {
  if (offPath) return 'Git 装了但没加进 PATH，工作副本功能用不了';
  if (installed.status === STATUS_PROBLEM) return 'Git 没装，工作副本功能用不了';
  if (version.timedOut) return 'Git 这次没查完，重新检查试试';
  if (version.status === STATUS_PROBLEM) return 'Git 装了但跑不起来，工作副本功能用不了';
  return 'Git 装了，工作副本能用';
}

/** 文件系统错误只翻译成后果；原始 message 留给 checks[].detail 的原始输出。 */
export function dataDirFailureSummary(error) {
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : '';
  if (code === 'EACCES' || code === 'EPERM') return '没有写入权限';
  if (code === 'ENOSPC') return '磁盘满了';
  if (code === 'ENOENT') return '数据目录还没建出来';
  if (code === 'EBUSY') return '被别的程序占着';
  return code === '' ? '写不进数据目录' : '写不进数据目录（错误码 ' + code + '）';
}

async function checkDataDir(dependencies) {
  const probe = typeof dependencies.probeDataDir === 'function' ? dependencies.probeDataDir : null;
  let result;
  if (probe === null) {
    result = {
      ok: false,
      detail: '体检没拿到数据目录探针',
      summary: '体检没拿到数据目录探针',
      unavailable: true,
    };
  } else {
    try {
      result = await probe();
    } catch (error) {
      result = {
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
        summary: dataDirFailureSummary(error),
      };
    }
  }
  const ok = result?.ok === true;
  const unavailable = result?.unavailable === true;
  const summary = String(result?.summary ?? result?.detail ?? '写不进数据目录');
  const installed = ok
    ? makeItem('installed', STATUS_OK, '数据目录能读能写，历史和文件都存得下', {
        executablePath: typeof result.path === 'string' ? result.path : null,
      })
    : unavailable
      ? makeItem('installed', STATUS_UNKNOWN, summary)
      : makeItem('installed', STATUS_PROBLEM, String(result?.detail ?? summary), {
          fix: '换个能写的数据目录后重新检查',
        });
  const row = buildRow('data-dir', '数据目录', [installed]);
  return {
    ...row,
    line: ok
      ? '数据目录能读能写，历史和文件都存得下'
      : unavailable
        ? '数据目录这次没查：' + summary
        : '数据目录' + summary + '，历史和文件存不下',
  };
}

/**
 * 主会话的模型那一行：管家走本机 Magpie 时探 Magpie 地址，改用自建模型服务时测那条服务连不连得上，
 * 都得实测，不能恒报「查不了」。探针由服务注入（派活插件报 Magpie 地址并探活，模型服务插件测自建服务）；
 * 连得上记「正常」并写连的是哪，连不上记「有问题」并写原因和修法，探针本身不给出结论记「查不了」。
 */
async function checkButlerModel(dependencies) {
  const probe =
    typeof dependencies?.probeButlerModel === 'function' ? dependencies.probeButlerModel : null;
  if (probe === null) {
    const check = makeItem(
      'installed',
      STATUS_UNKNOWN,
      '体检没拿到主会话模型的连通探针（派活或模型服务），主会话用的模型连没连上没查到',
    );
    return {
      ...buildRow('model', '主会话的模型', [check]),
      line: '主会话的模型这次没查：没拿到连通探针',
    };
  }
  let result;
  try {
    result = await probe();
  } catch (error) {
    result = { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  const ok = result?.ok === true;
  const unavailable = result?.unavailable === true;
  const where =
    typeof result?.where === 'string' && result.where.trim() !== '' ? result.where.trim() : '';
  const reason = String(result?.reason ?? result?.detail ?? '主会话用的模型连不上');
  const row = buildRow('model', '主会话的模型', [
    ok
      ? makeItem('installed', STATUS_OK, where === '' ? '连得上' : `连的是${where}`)
      : unavailable
        ? makeItem('installed', STATUS_UNKNOWN, reason)
        : makeItem('installed', STATUS_PROBLEM, reason, { fix: BUTLER_MODEL_FIX }),
  ]);
  if (ok) {
    return {
      ...row,
      line: where === '' ? '主会话的模型连得上' : `主会话的模型连得上，连的是${where}`,
    };
  }
  if (unavailable) {
    return { ...row, line: `主会话的模型这次没查：${reason}` };
  }
  return { ...row, line: `主会话的模型连不上：${reason}。修法：${BUTLER_MODEL_FIX}` };
}

/**
 * 应用本体那一行：界面连没连上要实测，不能恒报正常。
 * 探针由调用方注入（向界面发一次快照请求，或者看当前 WebSocket 连接状态）；
 * 连不上记「有问题」并写原因，探针本身不给出结论记「查不了」，没注入探针也如实写「这次没查」。
 */
async function checkApp(dependencies) {
  const probe = typeof dependencies?.probeApp === 'function' ? dependencies.probeApp : null;
  if (probe === null) {
    const check = makeItem(
      'installed',
      STATUS_UNKNOWN,
      '体检没拿到界面连通的检查口子（快照请求或连接状态），界面和数据连没连上没查到',
    );
    return {
      ...buildRow('app', '应用本体', [check]),
      line: '应用本体这次没查：没拿到界面连通的检查口子',
    };
  }
  let result;
  try {
    result = await probe();
  } catch (error) {
    result = {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  const ok = result?.ok === true;
  const unavailable = result?.unavailable === true;
  const summary = String(result?.summary ?? result?.detail ?? '界面和数据连不上');
  const check = ok
    ? makeItem('installed', STATUS_OK, '快照请求通了，界面和数据都连得上')
    : unavailable
      ? makeItem('installed', STATUS_UNKNOWN, summary)
      : makeItem('installed', STATUS_PROBLEM, summary, {
          fix: '重开风；还连不上就看体检的原始输出',
        });
  return {
    ...buildRow('app', '应用本体', [check]),
    line: ok
      ? '应用本体已经起来了，界面和数据都连得上'
      : unavailable
        ? `应用本体这次没查：${summary}`
        : `应用本体连不上：${summary}`,
  };
}

/** 登不上、跑不起来时的后果：用户听得懂的一句，不写「主脑」「派活」这类内部说法。 */
function cannotWork() {
  return '现在用不了它';
}

/** 体检行里显示的成员名：命令行工具和同名桌面软件分开，没单独指定时沿用注册表 label。 */
function memberHealthLabel(target, fallbackLabel) {
  return typeof target.displayLabel === 'string' && target.displayLabel !== ''
    ? target.displayLabel
    : fallbackLabel;
}

/** 规格「句子写法」：一句话说清现在什么情况、所以能不能干活；名字在前，不写「名：状态」。 */
function memberLine(id, target, label, installed, version, login) {
  const gap = /[\u4e00-\u9fff）]$/u.test(label) ? '' : ' ';
  if (installed.status === STATUS_PROBLEM) return `这台电脑上没装 ${label}，装好后才能干活`;
  if (installed.status !== STATUS_OK) return `${label}${gap}装没装这次没法查`;
  if (version.timedOut || login.timedOut) return `${label}${gap}这次没查完，重新检查试试`;
  if (target.builtin === true && typeof target.installedLine === 'string')
    return target.installedLine;
  if (version.status === STATUS_PROBLEM) return `${label}${gap}装了，但跑不起来，${cannotWork()}`;
  if (login.status === STATUS_PROBLEM) return `${label}${gap}装了，但还没登录，${cannotWork()}`;
  if (login.status === STATUS_OK) return `${label}${gap}装了，也登录了，能接活`;
  return `${label}${gap}装了；登没登录要在它自己的窗口里看`;
}

/**
 * checks 全进原始输出；counted 是定这一行状态的那几项。成员的额度、Git 的登录和额度、风的版本和登录
 * 查不了是常态，算进去会把写着「能接活」「工作副本能用」的行拖成「查不了」。
 */
function buildRow(id, label, checks, counted = checks) {
  const status = worstOf(counted.map((check) => check.status));
  const culprit = counted.find((check) => check.status === status) ?? null;
  const fix = status === STATUS_PROBLEM && culprit !== null ? culprit.fix : null;
  const versionItem = checks.find((check) => check.name === 'version');
  const version = versionItem === undefined ? null : versionItem.version;
  let line = `${label}：${status}`;
  if (status === STATUS_OK) {
    line = version === null ? `${label}：正常` : `${label}：正常，版本 ${version}`;
  } else if (culprit !== null) {
    line = `${label}：${status}，${culprit.detail}`;
    if (fix !== null) {
      line = `${line}。修法：${fix}`;
    }
  }
  return { id, label, level: levelOf(id), status, line, fix, checks };
}

async function checkMember(member, target, dependencies) {
  const installed = await checkInstalled(target, dependencies);
  const version = await checkVersion(target, dependencies, installed);
  const login = await checkLogin(target, dependencies, installed);
  const quota = makeItem('quota', STATUS_UNKNOWN, target.quotaDetail);
  // 登录查不了（Qoder、CodeBuddy 这类官方没有命令行查法，或者查询命令没跑通）不参与定成员行的状态：
  // 装了、版本正常就是能干活，不该因为查不到登录态把这一行拖成「查不了」。
  const counted =
    target.builtin === true
      ? [installed]
      : login.status === STATUS_UNKNOWN
        ? [installed, version]
        : [installed, version, login];
  const label = memberHealthLabel(target, member.label);
  const row = buildRow(member.id, label, [installed, version, login, quota], counted);
  if (member.id !== 'antigravity') {
    return { ...row, line: memberLine(member.id, target, label, installed, version, login) };
  }
  const line =
    installed.status === STATUS_OK
      ? target.installedLine
      : installed.status === STATUS_PROBLEM
        ? '这台电脑上没装 Antigravity 命令行（agy），装好后才能干活；桌面版另算'
        : `${label}装没装这次没法查`;
  return { ...row, line };
}

/**
 * 跑一遍体检。成员列表由调用方从成员注册表读来，体检只认收录了官方查询办法的成员，
 * 注册表里没有的不查；Git 不是成员，但工作副本靠它，单独查一项。
 */
export async function runHealthCheck(dependencies) {
  const members = Array.isArray(dependencies.members) ? dependencies.members : [];
  const now = typeof dependencies.now === 'function' ? dependencies.now : () => Date.now();
  const startedAt = now();
  const onRow = typeof dependencies.onRow === 'function' ? dependencies.onRow : () => undefined;
  const rows = [];
  const skipped = [];
  const plans = [];
  for (const input of members) {
    const id = typeof input.id === 'string' ? input.id : '';
    const label = typeof input.label === 'string' && input.label !== '' ? input.label : id;
    if (id === 'git') {
      skipped.push({ id, label, reason: 'Git 由体检单独查，注册表里同名成员不重复' });
      continue;
    }
    if (!Object.hasOwn(HEALTH_TARGETS, id)) {
      skipped.push({ id, label, reason: '体检没收录这个成员的官方查询办法，跳过' });
      continue;
    }
    plans.push({ id, label });
  }
  // 应用本体、数据目录、Git、主会话的模型都会各出一行，进度总数一开始就算准。
  const total = plans.length + 4;
  const addRow = (row) => {
    rows.push(row);
    onRow(row, rows.length, total);
  };
  addRow(await checkApp(dependencies));
  addRow(await checkDataDir(dependencies));
  for (const plan of plans) {
    addRow(await checkMember(plan, HEALTH_TARGETS[plan.id], dependencies));
  }
  addRow(await checkGit(dependencies));
  addRow(await checkButlerModel(dependencies));
  return { checkedAt: now(), rows, skipped, durationMs: now() - startedAt };
}
