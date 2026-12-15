/**
 * 出发布：npx pnpm pack:发布。
 * 在仓库同级的出包目录（git worktree，独立装依赖）里编、验、打，产物写回主仓的「发布」。
 * 主仓里没提交的改动不进包，出包期间主仓随便提交也不影响这棵树（scripts/build-dir.mjs）。
 * 清掉旧产物从头编 → electron-builder 出程序 → 编启动器放进「程序/启动器」→ 写版本文件 → 打包验收 → 整轮检查 →
 * 完整包、差量包、更新清单放进源码的「发布」。完整包第一层是「风」文件夹（「风/风.exe」「风/程序/…」），差量包不加这一层。
 * 包先出、先验，包的毛病几分钟就暴露；整轮检查放在后面，只跑这次改动影响到的（scripts/affected-checks.mjs）。没出成退出码是 1。
 * 只往出包目录的 dist 和主仓的「发布」写，不碰任何使用目录：使用目录只有更新程序动。
 * 带 --跳过检查 只出包、不跑正式版的整轮检查，调打包本身时用。
 * 带 --测试版（npx pnpm 出测试版）：给本机体验的测试版，采用增量编译（不清空旧产物），检查只跑类型、规范、改到的单测和 5 个冒烟端到端，
 *   版本文件和更新说明标上「测试版」；若「发布」里已有上一版更新清单则只出差量包、跳过重压完整包，本机的风用同一个更新程序换上。用户说「推送」才出正式版。
 * 带 --提交 <号> 指定出哪个提交（默认主仓 HEAD）；带 --只备出包目录 只建/切提交并装依赖，不编译、不出包，验收时用。
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { extname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { acquireBuildLock, unpackedDirOf } from './build-output.mjs';
import { buildLauncher, LAUNCHER_MAX_BYTES } from './build-launcher.mjs';
import { sourceChangesDuring, sourceSnapshot } from './build-source-guard.mjs';
import { ensureBuildDir, versionInfoOf } from './build-dir.mjs';
import { assertNotMarvisNode } from './node-guard.mjs';

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/u, '');
const publishDir = join(root, '发布');
const skipChecks = process.argv.includes('--跳过检查');
const testBuild = process.argv.includes('--测试版');
/** 测试版也重压完整包：现装的版本和差量包底版对不上、旧版更新程序又只认底版时用。 */
const forceFull = process.argv.includes('--完整包');
/** 指定出哪个提交；默认主仓 HEAD，出的永远是出包目录里那个提交。 */
const at = process.argv.indexOf('--提交');
const requestedCommit = at > 0 ? (process.argv[at + 1] ?? '') : '';
if (at > 0 && requestedCommit === '') throw new Error('--提交 后面要跟提交号');
/** 只建/切出包目录并装依赖，不编译不出包：给验收用。 */
const prepareOnly = process.argv.includes('--只备出包目录');
// 新出的文件头一次运行会被本机安全软件扫描（2026-12-09 实测头一次 113 秒、第二次 1.8 秒），90 秒不够。
const SMOKE_TIMEOUT_MS = 300_000;
const BUSY_RETRY_TIMES = 3;
const BUSY_RETRY_DELAY_MS = 5_000;
/**
 * 校验更新日志里有没有当前版本号的条目。
 * 只认行首的「## 0.1.7」「## 0.1.7（本轮待发）」这类标题，正文里提到版本号不算。
 * 纯函数：不读文件、不抛异常，单测直接传文本。
 */
export function checkChangelogHasVersion(changelogText, version) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  if (new RegExp(`^##\\s+${escaped}(?=\\s|（|\\(|$)`, 'mu').test(changelogText)) {
    return { ok: true, message: `CHANGELOG.md 里已有 ${version} 的条目` };
  }
  return {
    ok: false,
    message:
      `CHANGELOG.md 里没有「## ${version}」的条目。出正式版前先在 CHANGELOG.md 顶上加一节，` +
      `标题写「## ${version}（本轮待发）」或「## ${version}（日期）」，` +
      `再按「做了什么、出了什么问题、解决了什么、怎么解决的」补全四小节。`,
  };
}

/** 读更新日志再查版本条目；文件不在也当没写。 */
export function checkChangelogEntry(changelogPath, version) {
  let changelogText;
  try {
    changelogText = readFileSync(changelogPath, 'utf8');
  } catch {
    return {
      ok: false,
      message: `仓库根目录没有 CHANGELOG.md。出正式版前先新建，并按版本写一节「## ${version}（本轮待发）」，四小节写齐。`,
    };
  }
  return checkChangelogHasVersion(changelogText, version);
}

const TEXT_EXTENSIONS = new Set([
  '.json',
  '.js',
  '.cjs',
  '.mjs',
  '.txt',
  '.html',
  '.css',
  '.yml',
  '.yaml',
  '.ps1',
  '.cmd',
  '.bat',
  '.xml',
  '.ini',
]);

function step(title) {
  console.log(`\n== ${title}`);
}

/**
 * 按目录取 HEAD，默认主仓；写进更新清单和版本文件的提交要传 `dir`（出包目录）。
 * 出包目录是 detach 工作树，开工后主仓再进的提交进不了包，清单只能写开工时那个。
 */
export function releaseCommitOf(git, dir = root) {
  return String(git(['rev-parse', 'HEAD'], dir) ?? '').trim();
}

/**
 * 出包目录开工时的提交和工作区状态：更新清单和版本文件都写这一份。
 * 不能取写清单那一刻的主仓 HEAD：12-10、12-11 三次出包都写成出完时的主仓 HEAD，
 * 没打进包的提交被当成已发布，受影响的端到端和泄漏检查都不跑。
 * 主仓 HEAD 另记一份，两边不一样时由 buildHeadNoteOf 写一句日志。
 */
export function buildStateOf(git, root, dir = root) {
  const commit = releaseCommitOf(git, dir);
  const status = String(git(['status', '--porcelain'], dir) ?? '').trim();
  return {
    commit,
    status,
    dirty: status !== '',
    mainHead: dir === root ? commit : releaseCommitOf(git, root),
  };
}

/** 出包目录和主仓 HEAD 不一样时写一句日志：清单写的是哪个、主仓多出来的是哪个。 */
export function buildHeadNoteOf(state) {
  if (!state.mainHead || state.mainHead === state.commit) return '';
  return (
    `出包目录停在 ${state.commit.slice(0, 12)}，主仓 HEAD 已到 ${state.mainHead.slice(0, 12)}：` +
    '更新清单和版本文件写出包目录那个，主仓多出的提交没进包'
  );
}

/** 受影响检查跑在出包目录，主仓「发布」的位置从主仓根算：只在出包目录里跑时传过去。 */
export function releaseDirArgOf(root, buildDir) {
  if (buildDir === undefined || buildDir === root) return [];
  return ['--清单位置', join(root, '发布')];
}

/**
 * electron-builder 的选项：projectDir 指到出包目录，electron 本体、node_modules 和各应用 dist 都从
 * 出包目录取；只给 directories.output 的话 builder 默认按主仓打，和出包目录编出来的产物对不上（t1984）。
 * 单独导出纯函数，单测直接断言传出去的选项。
 */
export function electronBuildOptionsOf(dir) {
  return {
    dir: true,
    x64: true,
    projectDir: dir,
    config: { directories: { output: join(dir, 'dist') } },
  };
}

/** 编译、检查、打包都在出包目录里跑；dir 是工作树，不是主仓。 */
function runScriptIn(dir, name) {
  const execPath = process.env['npm_execpath'];
  const viaPnpm = execPath !== undefined && /pnpm/iu.test(execPath);
  const result = !viaPnpm
    ? spawnSync('npx', ['pnpm', 'run', name], { cwd: dir, stdio: 'inherit', shell: true })
    : /\.(?:exe|cmd)$/iu.test(execPath)
      ? spawnSync(execPath, ['run', name], {
          cwd: dir,
          stdio: 'inherit',
          shell: /\.cmd$/iu.test(execPath),
        })
      : spawnSync(process.execPath, [execPath, 'run', name], { cwd: dir, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${name} 没过，不出发布`);
}

function runNodeIn(dir, script, args = [], env) {
  const result = spawnSync(process.execPath, [join(dir, 'scripts', script), ...args], {
    cwd: dir,
    stdio: 'inherit',
    ...(env === undefined ? {} : { env }),
  });
  if (result.status !== 0) throw new Error(`${script} 没过，不出发布`);
}

/** 杀毒软件扫着刚写好的 风.exe 时报 EBUSY/EPERM；报错可能裹在 originalError、cause 里，一层层找。 */
function isFileBusyError(error) {
  const seen = new Set();
  const texts = [];
  const collect = (value) => {
    if (typeof value === 'string') {
      texts.push(value);
      return;
    }
    if (typeof value !== 'object' || value === null || seen.has(value)) return;
    seen.add(value);
    texts.push(String(value.message ?? ''), String(value.code ?? ''));
    collect(value.originalError);
    collect(value.cause);
  };
  collect(error);
  return texts.some((text) => /EBUSY|EPERM/u.test(text));
}

/**
 * electron-builder 收尾那步（@electron/fuses）要写 dist/win-unpacked/风.exe：程序刚拷进去，杀毒软件正扫着，
 * 就会报 EBUSY（resource busy or locked），过几秒再看已经没人占着。这类错等 5 秒整步重来，最多重来 3 次
 * （加头一次一共 4 次）；别的错照旧直接失败，不拿重试盖住真问题。
 */
async function withBusyRetry(action) {
  const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
  for (let retry = 0; ; retry += 1) {
    try {
      await action();
      return;
    } catch (error) {
      if (retry >= BUSY_RETRY_TIMES || !isFileBusyError(error)) throw error;
      console.log(`风.exe 被占着（多半是杀毒软件在扫），5 秒后重打第 ${retry + 1} 次`);
      await delay(BUSY_RETRY_DELAY_MS);
    }
  }
}

function git(args, cwd = root) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

/**
 * 源码守卫用的 git 调用：只去掉末尾换行，不 trim 行首——porcelain 状态行第一列是空格，
 * 整段 trim 会把行首状态位吃掉，路径就切歪了；统一带 -c core.quotepath=false，
 * 换台机器中文路径（docs/测试状态/…）不会被引号转义，取状态行和 diff 文件名都用它。
 */
function gitGuard(args, cwd = root) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).replace(/\r?\n$/u, '');
  } catch {
    return '';
  }
}

/** 这几份编译产物会整份进包；tsc 增量编译只管写，不删已删源码留下的旧文件。 */
const BUILD_OUTPUTS = [
  'packages/contracts/dist',
  'packages/store/dist',
  'apps/base/dist',
  'apps/shell/dist',
  'apps/ui/dist',
  'tools/design-shot/dist',
  'build/bundle',
];

/**
 * 出发布从头编：先清掉产物和增量编译记录，只清产物不清记录的话，tsc 以为都是新的，一个文件都不写。
 * 2026-11-30 查到壳和基座的产物里还留着删了源码的旧文件（不做了的朗读模块、改名前的握手模块），照旧会进包。
 */
function cleanBuildOutputs(dir) {
  for (const rel of [...BUILD_OUTPUTS, '.cache/tsbuildinfo']) {
    rmSync(join(dir, rel), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** 管家服务端 import @feng/agent-core，这个包只发 TS 源码，Node 不在 node_modules 下剥类型：出包时临时编成 JS。 */
async function withAgentCoreBuilt(dir, action) {
  const pkgPath = join(dir, 'packages', 'agent-core', 'package.json');
  const distDir = join(dir, 'packages', 'agent-core', 'dist');
  let original = readFileSync(pkgPath, 'utf8');
  // 上一次出包被中途结束时 finally 没跑到，包入口还指着 dist：先按提交版还原，免得把改过的当原样留下，
  // 源码态跑的风成员也会因为找不到 dist 一起来就退（2026-12-09 中途结束出包后两次踩到）。
  if (original.includes('"./dist/index.js"')) {
    try {
      original = execFileSync('git', ['show', 'HEAD:packages/agent-core/package.json'], {
        cwd: dir,
        encoding: 'utf8',
      });
      writeFileSync(pkgPath, original);
    } catch {
      // 没有 git 或取不到提交版：照旧用磁盘上那份。
    }
  }
  try {
    rmSync(distDir, { recursive: true, force: true });
    execFileSync(
      process.execPath,
      [
        join(dir, 'node_modules', 'typescript', 'bin', 'tsc'),
        '-p',
        join(dir, 'packages', 'agent-core', 'tsconfig.json'),
        '--noEmit',
        'false',
        '--rootDir',
        join(dir, 'packages', 'agent-core', 'src'),
        '--outDir',
        distDir,
        '--rewriteRelativeImportExtensions',
      ],
      { stdio: 'inherit' },
    );
    const manifest = JSON.parse(original);
    manifest.exports = { '.': { types: './src/index.ts', import: './dist/index.js' } };
    writeFileSync(pkgPath, `${JSON.stringify(manifest, null, 2)}\n`);
    await action();
  } finally {
    // electron-builder 收尾时可能还占着包入口，几次重试后再放弃；还原不了就大声报，别让改过的包入口被提交。
    let restored = false;
    for (let attempt = 0; attempt < 6 && !restored; attempt += 1) {
      try {
        writeFileSync(pkgPath, original);
        restored = true;
      } catch {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      }
    }
    if (!restored) console.error(`agent-core 的包入口没还原成，手工把 ${pkgPath} 改回原样`);
    rmSync(distDir, { recursive: true, force: true });
  }
}

/**
 * electron 只在开发和本机运行时往自己的 dist 里写 debug.log；出包时这份目录是整份复制进产品目录的，
 * build.files 的排除规则管不到这种随依赖带进来的文件。打包完成后把产品目录下所有 debug.log 删掉，别让它们进包。
 * 单独导出：对一个临时目录跑一遍就能验证删得干净。返回删掉的文件路径，方便调用方记一笔。
 */
export function removeDebugLogs(dir) {
  const removed = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.toLowerCase() === 'debug.log') {
        rmSync(full, { force: true });
        removed.push(full);
      }
    }
  };
  walk(dir);
  return removed;
}

/** 包里不能带本机的私人路径：出包目录位置、用户目录。查 asar 外的文本文件和 asar 里的文本文件。 */
function assertNoPrivatePaths(unpackedDir, sourceDir) {
  const needles = [sourceDir, homedir()]
    .flatMap((path) => [path, path.replaceAll('\\', '/'), path.replaceAll('\\', '\\\\')])
    .filter((needle) => needle.length > 3)
    .map((needle) => needle.toLowerCase());
  const leaks = [];
  const check = (label, text) => {
    const lower = text.toLowerCase();
    if (needles.some((needle) => lower.includes(needle))) leaks.push(label);
  };
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (
        TEXT_EXTENSIONS.has(extname(entry.name).toLowerCase()) &&
        statSync(full).size <= 2 * 1024 * 1024
      ) {
        check(relative(unpackedDir, full), readFileSync(full, 'utf8'));
      }
    }
  };
  walk(unpackedDir);
  const builderRequire = createRequire(createRequire(import.meta.url).resolve('electron-builder'));
  const asar = builderRequire('@electron/asar');
  const archive = join(unpackedDir, 'resources', 'app.asar');
  for (const file of asar.listPackage(archive)) {
    const name = file.replace(/^[\\/]/u, '');
    if (!TEXT_EXTENSIONS.has(extname(name).toLowerCase())) continue;
    let buffer;
    try {
      buffer = asar.extractFile(archive, name);
    } catch {
      continue;
    }
    if (buffer.length <= 2 * 1024 * 1024)
      check(`app.asar/${name.split(sep).join('/')}`, buffer.toString('utf8'));
  }
  if (leaks.length > 0) {
    throw new Error(
      `包里带了本机私人路径（${leaks.length} 个文件），先改掉再出发布：\n  ${leaks.slice(0, 20).join('\n  ')}`,
    );
  }
}

/** 出好的程序能起：用临时数据目录、藏着窗口起一次，等到基座握上手就关掉。 */
async function smokeStart(exe) {
  const dataDir = mkdtempSync(join(tmpdir(), 'feng-release-smoke-'));
  const child = spawn(exe, [], {
    env: {
      ...process.env,
      FENG_DATA_DIR: dataDir,
      FENG_E2E_HIDDEN: '1',
      ELECTRON_ENABLE_LOGGING: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  try {
    await new Promise((resolveStart, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`出好的程序 ${SMOKE_TIMEOUT_MS / 1000} 秒内没连上基座`)),
        SMOKE_TIMEOUT_MS,
      );
      const onData = (chunk) => {
        output += chunk.toString('utf8');
        if (output.includes('基座握上手')) {
          clearTimeout(timer);
          resolveStart();
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`出好的程序一起来就退出了（退出码 ${code}）`));
      });
    });
  } catch (error) {
    console.error(output.slice(-4000));
    throw error;
  } finally {
    if (child.exitCode === null)
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    await new Promise((resolveWait) => setTimeout(resolveWait, 1500));
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

/** 更新说明：上一版以来的提交标题；有没提交的改动也写一句。 */
function releaseNotes(previousCommit, dirty, head, gitFn = git) {
  const range = previousCommit === '' ? ['-n', '10'] : [`${previousCommit}..${head}`];
  const subjects = gitFn(['log', '--format=%s', ...range])
    .split(/\r?\n/u)
    .filter(Boolean);
  const lines = subjects.slice(0, 30).map((subject) => `- ${subject}`);
  if (dirty) lines.push('- 含还没提交的改动');
  const text = lines.join('\n');
  return text.length > 3900 ? `${text.slice(0, 3900)}\n- ……` : text;
}

async function main() {
  // PATH 上两个 Node：Marvis 自带的排前面时先停下，别拿错版本出包、跑检查。
  assertNotMarvisNode();
  const lock = await acquireBuildLock(root);
  let failed = false;
  try {
    // 出包目录：主仓同级的 detach 工作树，独立装依赖。主仓的脏文件和出包期间的提交都进不来。
    step('准备出包目录（建/切提交、装依赖）');
    const prepared = await ensureBuildDir({
      root,
      commit: requestedCommit,
      deps: {
        git: (args, cwd) => {
          const result = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {
            cwd,
            encoding: 'utf8',
            windowsHide: true,
          });
          if (result.status !== 0)
            throw new Error(
              'git ' + args.join(' ') + ' 失败：' + String(result.stderr ?? '').trim(),
            );
          return String(result.stdout ?? '').trim();
        },
        install: (dir) => {
          const execPath = process.env['npm_execpath'];
          const viaPnpm = execPath !== undefined && /pnpm/iu.test(execPath);
          const args = viaPnpm
            ? ['install', '--frozen-lockfile', '--prefer-offline']
            : ['pnpm', 'install', '--frozen-lockfile', '--prefer-offline'];
          const result = !viaPnpm
            ? spawnSync('npx', args, { cwd: dir, stdio: 'inherit', shell: true, windowsHide: true })
            : /\.(?:exe|cmd)$/iu.test(execPath)
              ? spawnSync(execPath, args, {
                  cwd: dir,
                  stdio: 'inherit',
                  shell: /\.cmd$/iu.test(execPath),
                  windowsHide: true,
                })
              : spawnSync(process.execPath, [execPath, ...args], {
                  cwd: dir,
                  stdio: 'inherit',
                  windowsHide: true,
                });
          if (result.status !== 0) throw new Error('出包目录装依赖失败');
          // pnpm 用缓存装 electron 时可能不跑它的下载脚本，node_modules/electron/dist 就是空的，
          // 到 electron-builder 才报「electronDist does not exist」（2026-12-15 出包目录重装依赖后遇到）。装完补跑一次。
          if (!existsSync(join(dir, 'node_modules', 'electron', 'dist'))) {
            const fetched = spawnSync(
              process.execPath,
              [join(dir, 'node_modules', 'electron', 'install.js')],
              { cwd: dir, stdio: 'inherit', windowsHide: true },
            );
            if (fetched.status !== 0) throw new Error('出包目录补装 Electron 本体失败');
          }
        },
        log: (message) => console.log('  ' + message),
      },
    });
    const dir = prepared.dir;
    // 版本、产品名都按出包目录那份 package.json 读：主仓没提交的改动和出包期间的提交都不进包。
    const buildManifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const version = buildManifest.version;
    const unpacked = unpackedDirOf(dir);
    step(
      '出包目录就绪：' +
        dir +
        '（提交 ' +
        prepared.commit.slice(0, 12) +
        '，用时 ' +
        prepared.elapsedMs +
        ' 毫秒）',
    );
    // 清单和版本文件都按开工这一刻出包目录的提交和工作区状态写，不取写清单时的主仓 HEAD：
    // 开工后主仓再进的提交进不了包，写进清单会被当成已发布（12-10、12-11 三次都这样）。
    const buildState = buildStateOf(git, root, dir);
    const headNote = buildHeadNoteOf(buildState);
    if (headNote !== '') console.log('  ' + headNote);
    if (prepareOnly) return;

    // 源码守卫改为盯出包目录：这里才是真正编译打包的源码，主仓的脏文件和提交与包无关。
    const guardDeps = {
      git: (args) => gitGuard(args, dir),
      readFile: (path) => readFileSync(join(dir, path)),
    };
    const before = sourceSnapshot(guardDeps);

    // 正式版出包前必须有当前版本的更新日志条目；测试版只在缺的时候提一句，不拦。
    const changelog = checkChangelogEntry(join(dir, 'CHANGELOG.md'), version);
    if (!changelog.ok) {
      if (testBuild) console.warn(`\n提示：${changelog.message}`);
      else throw new Error(changelog.message);
    }

    if (testBuild) {
      step('增量编译（测试版不清空旧产物）');
      runScriptIn(dir, 'build');
    } else {
      step('清掉旧产物，从头编一遍');
      cleanBuildOutputs(dir);
      runScriptIn(dir, 'build');
    }

    // 基座和插件服务端打成单文件要等源码编译完再打，且必须在 electron-builder 出程序之前：
    // 打好的 build/bundle 会随 build.files 进 asar，打包版基座按 FENG_BUNDLE_ROOT 装这些产物。
    step('打单文件：基座与插件服务端');
    runNodeIn(dir, 'build-servers.mjs');

    step('预生成 Node 编译缓存');
    runNodeIn(dir, 'build-compile-cache.mjs', ['--out', join(dir, 'build', 'compile-cache')]);

    // 先出程序、验包，再跑整轮检查：包本身的毛病（熔丝、缺文件、私人路径、起不来）几分钟就暴露，
    // 不用等整轮检查跑完才知道。整轮检查没过照样不写进「发布」。
    step('electron-builder 出程序');
    await withAgentCoreBuilt(dir, async () => {
      const builderRequire = createRequire(import.meta.url);
      const { build } = builderRequire('electron-builder');
      await withBusyRetry(() => build(electronBuildOptionsOf(dir)));
    });
    step('打包后清理：删掉 electron 带进来的 debug.log');
    const removedDebugLogs = removeDebugLogs(unpacked);
    if (removedDebugLogs.length > 0) console.log(`  删掉 ${removedDebugLogs.length} 个 debug.log`);
    const mainExe = join(unpacked, `${buildManifest.build.productName}.exe`);

    // electron-builder 出完程序、出包后核对之前再拍一次：前端会话在出包途中新建或改源码时，
    // 包里会混着改了一半的代码，出包后核对看着像缺文件，真原因是源码变了，这一包作废。
    const after = sourceSnapshot(guardDeps);
    const changedBetween =
      after.head === before.head
        ? []
        : gitGuard(['diff', '--name-only', `${before.head}..${after.head}`], dir)
            .split(/\r?\n/u)
            .filter(Boolean);
    const changedDuringBuild = sourceChangesDuring(before, after, changedBetween);
    if (changedDuringBuild.length > 0) {
      throw new Error(
        `出包途中源码有改动，这一包作废，等改完提交后重出：\n${changedDuringBuild.join('\n')}`,
      );
    }

    step('出包后核对：熔丝、插件文件、预加载');
    runNodeIn(dir, 'check-fuses.mjs', ['--app', mainExe]);
    runNodeIn(dir, 'check-packaged-plugins.mjs');
    runNodeIn(dir, 'check-preload-requires.mjs', [
      join(dir, 'apps', 'shell', 'dist', 'preload.js'),
    ]);
    runNodeIn(dir, 'check-preload-requires.mjs', [
      join(dir, 'apps', 'shell', 'dist', 'quick-memo-preload.js'),
    ]);

    step('编启动器、写版本文件');
    const launcher = buildLauncher({ out: join(unpacked, '启动器', '风.exe'), version }).out;
    if (statSync(launcher).size >= LAUNCHER_MAX_BYTES) throw new Error('启动器超过 1 MB');
    const builtAt = new Date().toISOString();
    const versionInfo = versionInfoOf(buildState.commit, buildState.status);
    const commit = versionInfo.commit;
    const dirty = versionInfo.dirty;
    writeFileSync(
      join(unpacked, '版本.json'),
      `${JSON.stringify({ product: '风', version, builtAt, commit, dirty, ...(testBuild ? { testBuild: true } : {}) }, null, 2)}\n`,
    );

    step('打包验收：没有数据文件夹、没有私人路径、出好的程序能起');
    if (existsSync(join(unpacked, '数据'))) throw new Error('程序文件夹里有「数据」，不能进包');
    assertNoPrivatePaths(unpacked, dir);
    await smokeStart(mainExe);

    if (testBuild) {
      step('测试版检查：类型、规范、改到的单测、5 个冒烟端到端');
      // affected-checks 跑在出包目录里，清单和差量包都在主仓「发布」：把位置指给它，
      // 否则它会按出包目录找清单、退成只查最近一次提交（t1984）。
      runNodeIn(dir, 'affected-checks.mjs', ['--测试版', ...releaseDirArgOf(root, dir)]);
    } else if (!skipChecks) {
      step('整轮检查：类型、规范、编译，受影响的单测和端到端');
      runScriptIn(dir, 'verify:发布');
    }

    step('写进「发布」');
    // 清单里的提交要真是打进包的那个：写出包目录开工时的 HEAD，不写此刻的主仓 HEAD。
    const releaseCommit = buildState.commit;
    const { writeRelease } = await import('./release-files.mjs');
    const previousManifestPath = join(publishDir, 'feng-update.json');
    const hasPreviousManifest = existsSync(previousManifestPath);
    let previousCommit = '';
    try {
      previousCommit = JSON.parse(readFileSync(previousManifestPath, 'utf8')).commit ?? '';
    } catch {
      previousCommit = '';
    }
    mkdirSync(publishDir, { recursive: true });
    const manifest = await writeRelease({
      programDir: unpacked,
      publishDir,
      info: { version, builtAt, commit: releaseCommit, dirty },
      notes:
        (testBuild ? '测试版：本机体验用，没对外发布\n' : '') +
        releaseNotes(previousCommit, dirty, buildState.commit, (args) => git(args, dir)),
      deltaOnly: testBuild && !forceFull && hasPreviousManifest,
    });
    const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    console.log(
      `\n出好了：风 ${manifest.version}${testBuild ? ' 测试版' : ''}（${manifest.builtAt}）`,
    );
    if (manifest.deltaOnly === true) {
      console.log(`  测试版只出差量包，跳过重压完整包（沿用底版 ${manifest.full.name}）`);
    } else {
      console.log(`  完整包 ${manifest.full.name} ${mb(manifest.full.size)}`);
    }
    console.log(
      manifest.delta === null
        ? '  没有差量包：「发布」里还没有上一版'
        : `  差量包 ${manifest.delta.name} ${mb(manifest.delta.size)}（从 ${manifest.delta.from} 来）`,
    );
    console.log(`  放在 ${publishDir}`);
    if (testBuild) {
      // 测试版出好后：先把云端全量检查的结果并进账本，再列这版要在界面上手测的功能。都只提示、不拦出包。
      for (const args of [
        ['云端并入'],
        ['手测单', ...(previousCommit === '' ? [] : ['--自', previousCommit])],
      ]) {
        const result = spawnSync(
          process.execPath,
          [join(root, 'scripts', 'e2e-ledger.mjs'), ...args],
          {
            cwd: root,
            stdio: 'inherit',
          },
        );
        if (result.status !== 0)
          console.warn(`  e2e-ledger ${args[0]} 没跑成（退出码 ${result.status}），不影响这版`);
      }
    }
  } catch (error) {
    console.error(`\n没出成：${error instanceof Error ? error.message : String(error)}`);
    failed = true;
  } finally {
    // 放锁出错只记一笔，不改出没出成的结论：命名管道随进程退出自己会没，锁不会一直占着。
    try {
      await lock.release();
    } catch (error) {
      console.error(`打包锁没放掉：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // electron-builder 用的 temp-file 在 beforeExit 上挂了 async-exit-hook，事件循环一空就 process.exit(0)：
  // 只设 process.exitCode 会被盖成 0，出新版就把没出成当成出好了。没出成自己退出，带上 1。
  if (failed) process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(`\n没出成：${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
