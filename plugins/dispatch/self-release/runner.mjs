/* global process */
/**
 * 出新版的跑腿程序：派活插件经基座的受控执行起它（node runner.mjs <源码文件夹> <记录文件>），
 * 它在源码里跑「npx pnpm pack:发布」，全部输出追加进记录文件，最后用同一个退出码退出。
 * 它是单独的进程，不在插件宿主里跑，所以能自己起子进程、写记录（和成员的 ACP 端一样）。
 *
 * 风自己的环境变量一律不带过去：出发布里的端到端会起好几个风，带着数据文件夹、基座端口和令牌、
 * 按 Node 跑的开关，就会连到真的数据或真的基座上；NODE_ENV 是 production 时 pnpm 还会把开发依赖清掉。
 */
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

/** 除了 FENG_ 开头的，这几项也不带：Electron 按 Node 跑的开关，和会让 pnpm 清掉开发依赖的 NODE_ENV。 */
const DROPPED = new Set([
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ASAR',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'NODE_ENV',
]);

/** 交给出发布的环境：照抄本进程的，去掉风自己的那些。 */
export function releaseEnv(env) {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key, value]) =>
        typeof value === 'string' && !/^FENG_/iu.test(key) && !DROPPED.has(key.toUpperCase()),
    ),
  );
}

/** 出发布的命令：Windows 上 npx 是个 .cmd，要经 cmd 起；整条命令加引号原样交给 cmd，中文脚本名不走样。 */
export function releaseCommand(platform = process.platform, comspec = process.env['ComSpec']) {
  return platform === 'win32'
    ? {
        command: comspec || 'cmd.exe',
        args: ['/d', '/s', '/c', '"npx pnpm pack:发布"'],
        verbatim: true,
      }
    : { command: 'npx', args: ['pnpm', 'pack:发布'], verbatim: false };
}

function main() {
  const [repo, logFile] = process.argv.slice(2);
  if (repo === undefined || logFile === undefined) {
    process.stderr.write('用法：runner.mjs <源码文件夹> <记录文件>\n');
    process.exit(2);
  }
  mkdirSync(dirname(logFile), { recursive: true });
  const fd = openSync(logFile, 'a');
  writeSync(fd, `开始出新版：${new Date().toISOString()}\n源码：${repo}\n\n`);
  const { command, args, verbatim } = releaseCommand();
  const child = spawn(command, args, {
    cwd: repo,
    env: releaseEnv(process.env),
    stdio: ['ignore', fd, fd],
    windowsHide: true,
    windowsVerbatimArguments: verbatim,
  });
  child.on('error', (error) => {
    writeSync(fd, `\n出新版起不来：${error.message}\n`);
    closeSync(fd);
    process.exit(1);
  });
  child.on('close', (code) => {
    writeSync(fd, `\n出新版退出码 ${code}\n`);
    closeSync(fd);
    process.exit(code ?? 1);
  });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
