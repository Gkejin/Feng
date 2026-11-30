// 编启动器：便携版根目录那个几十 KB 的「风.exe」。
// 用 Windows 自带的 .NET Framework 4 编译器 csc.exe，不装任何东西；不是 Windows 就跳过。
// 用法：node scripts/build-launcher.mjs [--out <exe 路径>]，默认出到 apps/启动器/dist/风.exe。
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
export const LAUNCHER_SOURCE = join(repoRoot, 'apps', '启动器', '启动器.cs');
export const LAUNCHER_ICON = join(repoRoot, 'apps', 'shell', 'assets', 'icons', 'app.ico');
export const DEFAULT_LAUNCHER_OUT = join(repoRoot, 'apps', '启动器', 'dist', '风.exe');
/** 启动器上限：用户要的是「最多只有几百 k」，超过 1 MB 就当出错。 */
export const LAUNCHER_MAX_BYTES = 1024 * 1024;

/** 找 Windows 自带的 C# 编译器，先 64 位再 32 位；找不到给 null。 */
export function findCsc(env = process.env) {
  const windows = env.SystemRoot ?? env.windir ?? 'C:\\Windows';
  for (const framework of ['Framework64', 'Framework']) {
    const candidate = join(windows, 'Microsoft.NET', framework, 'v4.0.30319', 'csc.exe');
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** package.json 的 1.2.3 写成 Windows 版本资源要的 1.2.3.0；带预发布后缀的只取数字部分。 */
export function fileVersionOf(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version));
  if (match === null) throw new Error(`版本号认不出：${version}`);
  return `${match[1]}.${match[2]}.${match[3]}.0`;
}

/**
 * 编一个 C# 程序。sources 是源文件绝对路径；target 是 winexe（不弹黑窗）或 exe（命令行程序，测试用）。
 * 中文字符串按 UTF-8 读（/codepage:65001），编不过就把编译器原话抛出来。
 */
export function compileCSharp({
  sources,
  out,
  target = 'winexe',
  icon,
  references = [],
  csc = findCsc(),
}) {
  if (csc === null) throw new Error('找不到 Windows 自带的 C# 编译器 csc.exe（.NET Framework 4）');
  mkdirSync(dirname(out), { recursive: true });
  const args = [
    '/nologo',
    `/target:${target}`,
    '/platform:anycpu',
    '/optimize+',
    '/codepage:65001',
    '/utf8output',
    `/out:${out}`,
    ...references.map((name) => `/reference:${name}`),
    ...(icon === undefined ? [] : [`/win32icon:${icon}`]),
    ...sources,
  ];
  try {
    execFileSync(csc, args, { stdio: 'pipe', windowsHide: true });
  } catch (error) {
    const output = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim();
    throw new Error(`C# 编译没过：${output || error.message}`, { cause: error });
  }
  if (!existsSync(out)) throw new Error(`编完没找到产物：${out}`);
  return out;
}

/** 编启动器：版本号和产品名写进版本资源，图标用风的图标；产物超过 1 MB 报错。 */
export function buildLauncher({ out = DEFAULT_LAUNCHER_OUT, version, csc = findCsc() } = {}) {
  const pkgVersion =
    version ?? JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version;
  const fileVersion = fileVersionOf(pkgVersion);
  const work = mkdtempSync(join(tmpdir(), 'feng-launcher-'));
  try {
    const info = join(work, 'AssemblyInfo.cs');
    writeFileSync(
      info,
      [
        'using System.Reflection;',
        '[assembly: AssemblyTitle("风")]',
        '[assembly: AssemblyProduct("风")]',
        '[assembly: AssemblyDescription("风的启动器")]',
        `[assembly: AssemblyVersion("${fileVersion}")]`,
        `[assembly: AssemblyFileVersion("${fileVersion}")]`,
        `[assembly: AssemblyInformationalVersion("${pkgVersion}")]`,
        '',
      ].join('\n'),
      'utf8',
    );
    compileCSharp({
      sources: [LAUNCHER_SOURCE, info],
      out: resolve(out),
      icon: LAUNCHER_ICON,
      references: ['System.Windows.Forms.dll'],
      csc,
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const size = statSync(out).size;
  if (size > LAUNCHER_MAX_BYTES) {
    throw new Error(`启动器 ${size} 字节，超过 1 MB 上限`);
  }
  return { out: resolve(out), size, version: pkgVersion };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'win32') {
    console.log('不是 Windows，跳过编启动器');
    process.exit(0);
  }
  const at = process.argv.indexOf('--out');
  const out =
    at > 0 && process.argv[at + 1] !== undefined ? process.argv[at + 1] : DEFAULT_LAUNCHER_OUT;
  const built = buildLauncher({ out });
  console.log(`启动器编好：${built.out}（${built.size} 字节，版本 ${built.version}）`);
}
