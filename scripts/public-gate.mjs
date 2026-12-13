#!/usr/bin/env node
/**
 * 公开到 GitHub 前的只读门禁。任一检查不通过就退出 1，全部通过退出 0。
 */
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPTS = join(ROOT, 'scripts');
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const CHECKS = [
  ['令牌和私钥', 'scan-secrets.mjs'],
  ['私人路径', 'check-private-paths.mjs'],
  ['被跟踪的用户数据', null],
  ['超过 5 MB 的跟踪文件', null],
  ['既未跟踪也未忽略的文件', null],
  ['许可证清单', 'third-party-licenses.mjs'],
];

/** @param {string} value */
function escapeRegExp(value) {
  return value.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
}

/**
 * @param {string} cwd
 * @param {string[]} args
 */
function git(cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

/**
 * @param {string} cwd
 * @param {string[]} args
 */
function trackedFiles(cwd, args = []) {
  const result = git(cwd, ['ls-files', '-z', ...args]);
  if (result.error || result.status !== 0) {
    throw new Error(result.error?.message ?? result.stderr.trim() ?? 'git ls-files 执行失败');
  }
  return result.stdout.split('\0').filter((file) => file !== '');
}

/**
 * @param {string} cwd
 * @param {{script: string, args: string[]}} command
 */
function runScript(cwd, command) {
  return spawnSync(process.execPath, [join(SCRIPTS, command.script), ...command.args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
}

/** @param {ReturnType<typeof spawnSync>} result */
function commandDetails(result) {
  const lines = [];
  if (result.error) lines.push(result.error.message);
  const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
  if (output) lines.push(output);
  if (result.status !== 0 && lines.length === 0) lines.push('命令执行失败');
  return lines;
}

/**
 * @param {string} cwd
 * @param {string[]} files
 * @param {string} username
 */
function localUserPathProblems(cwd, files, username) {
  if (username === '') return [];
  const userPatterns = [escapeRegExp(username)];
  // Windows 8.3 短名：用户名去掉空格和点后取前 6 个字符，再接 ~ 和数字
  if (username.length > 8 || /[ .]/u.test(username)) {
    userPatterns.push(escapeRegExp(username.replace(/[ .]/gu, '').slice(0, 6)) + '~\\d+');
  }
  const pattern = new RegExp(
    '[A-Za-z]:[\\\\/]+Users[\\\\/]+(?:' + userPatterns.join('|') + ')[\\\\/]+',
    'iu',
  );
  const problems = [];
  for (const file of files) {
    let text;
    try {
      if (lstatSync(join(cwd, file)).size > 32 * 1024 * 1024) continue;
      const buffer = readFileSync(join(cwd, file));
      if (buffer.includes(0)) continue;
      text = buffer.toString('utf8');
    } catch {
      continue;
    }
    text.split(/\r?\n/u).forEach((line, index) => {
      if (pattern.test(line)) problems.push(file + ':' + (index + 1) + ': 出现本机用户目录');
    });
  }
  return problems;
}

/** @param {string[]} files */
function userDataProblems(files) {
  return files.filter(
    (file) =>
      file.split('/').some((part) => part === '运行数据' || part === '数据') ||
      /\.(?:db|sqlite)$/iu.test(file),
  );
}

/**
 * @param {string} cwd
 * @param {string[]} files
 */
function largeFileProblems(cwd, files) {
  const problems = [];
  for (const file of files) {
    try {
      const stat = lstatSync(join(cwd, file));
      if (stat.isFile() && stat.size > MAX_FILE_BYTES) {
        problems.push(file + '：' + stat.size + ' 字节（超过 5 MB）');
      }
    } catch {
      // 已从索引删除的跟踪文件没有可检查的工作区大小。
    }
  }
  return problems;
}

/**
 * @param {{
 *   cwd?: string,
 *   username?: string,
 *   runScript?: typeof runScript,
 *   log?: (line: string) => void,
 * }} [deps]
 */
export function runPublicGate(deps = {}) {
  const cwd = deps.cwd ?? ROOT;
  const username = deps.username ?? userInfo().username;
  const execute = deps.runScript ?? runScript;
  const log = deps.log ?? console.log;
  let files = [];
  let trackedError = '';
  try {
    files = trackedFiles(cwd);
  } catch (error) {
    trackedError = error instanceof Error ? error.message : String(error);
  }

  let failed = false;
  for (const [name, script] of CHECKS) {
    const details = [];
    let ok;
    if (script !== null) {
      const args =
        script === 'scan-secrets.mjs'
          ? ['--target', cwd]
          : script === 'check-private-paths.mjs'
            ? [cwd]
            : ['--check'];
      const result = execute(cwd, { script, args });
      ok = !result.error && result.status === 0;
      details.push(...commandDetails(result));
    } else if (name === '被跟踪的用户数据') {
      if (trackedError) {
        ok = false;
        details.push(trackedError);
      } else {
        details.push(...userDataProblems(files));
        ok = details.length === 0;
      }
    } else if (name === '超过 5 MB 的跟踪文件') {
      if (trackedError) {
        ok = false;
        details.push(trackedError);
      } else {
        details.push(...largeFileProblems(cwd, files));
        ok = details.length === 0;
      }
    } else {
      try {
        details.push(...trackedFiles(cwd, ['--others', '--exclude-standard']));
        ok = details.length === 0;
      } catch (error) {
        ok = false;
        details.push(error instanceof Error ? error.message : String(error));
      }
    }

    if (name === '私人路径') {
      if (trackedError) {
        ok = false;
        details.push(trackedError);
      } else {
        const privateDetails = localUserPathProblems(cwd, files, username);
        details.push(...privateDetails);
        if (privateDetails.length > 0) ok = false;
      }
    }

    log(ok ? '过：' + name : '不过：' + name);
    if (!ok) {
      failed = true;
      for (const detail of details) log('  - ' + detail);
    }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = runPublicGate();
}
