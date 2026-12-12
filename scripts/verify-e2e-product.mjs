// 用出好的程序（dist/win-unpacked）跑「A 组」e2e：三栏起来、管家群在、体检卡在、只起一个、每个插件都起来、搬家后数据跟着走、风执行器能起。
// 开关走 FENG_E2E_EXE：launchApp 与 single-instance.spec.ts 都认它；不给就是源码态。
// 为什么单独一个脚本：exe 路径要现找（每次出包目录名/文件名可能变），且只在产物态设这个环境变量。
// 测的是系统临时目录里的副本：Playwright 起 Electron 要靠 --inspect 连上主进程，出包时 EnableNodeCliInspectArguments 熔丝是关的
// （不让别人往装好的应用上挂调试器），直接起它会一直等不到调试口，用例全部超时。所以只复制程序文件，在副本上打开这一根熔丝来测，测完删掉；成品目录不动，它的熔丝由 verify:fuses 查。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { unpackedDirOf } from './build-output.mjs';
import { copyTree } from './copy-tree.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const unpacked = unpackedDirOf(root);

if (!existsSync(unpacked)) {
  console.error(`没有产物目录：${unpacked}`);
  console.error('先跑 npx pnpm pack:发布 出包');
  process.exit(2);
}

// 找成品目录顶层的 exe。只有一个就用它；多个优先与 build.productName 同名的那个。
const exeFiles = readdirSync(unpacked).filter((name) => name.toLowerCase().endsWith('.exe'));
if (exeFiles.length === 0) {
  console.error(`在 ${unpacked} 里没找到 exe`);
  process.exit(2);
}
let exeName = exeFiles[0];
if (exeFiles.length > 1) {
  const { productName } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).build;
  exeName = exeFiles.find((name) => name === `${productName}.exe`) ?? exeFiles[0];
}
const copyRoot = mkdtempSync(join(tmpdir(), 'feng-e2e-product-'));
let doubleClickStatus;
let status = 1;
try {
  const copyDir = join(copyRoot, 'app');
  // 有人直接双击过出好的程序时，旁边会多出「数据」：不跟着复制，测试用临时数据目录，不另留副本。
  const excluded = new Set([join(unpacked, '数据')]);
  copyTree(unpacked, copyDir, {
    filter: (source) => !excluded.has(source),
  });
  const fuses = await import('@electron/fuses');
  const { flipFuses, FuseVersion, FuseV1Options } =
    fuses.flipFuses === undefined ? fuses.default : fuses;
  const exePath = join(copyDir, exeName);
  await flipFuses(exePath, {
    version: FuseVersion.V1,
    [FuseV1Options.EnableNodeCliInspectArguments]: true,
  });
  console.log(`[产物 e2e] 测的是 ${join(unpacked, exeName)} 的副本，只多开了调试熔丝：${exePath}`);

  // 先照用户双击的样子打开一次：下面的用例都从管道起，带着标准输入输出，拦不住「一双击就崩」（2026-11-27 体验版就这样）。
  // 双击走资源管理器，不会继承终端里的测试覆盖；必须显式隔离，否则会写真实开始菜单、数据目录和私人派活配置。
  const doubleClickEnv = { ...process.env };
  delete doubleClickEnv['FENG_DATA_DIR'];
  delete doubleClickEnv['FENG_HOME'];
  delete doubleClickEnv['FENG_DISPATCH_CONFIG'];
  const startMenuDir = join(copyRoot, '开始菜单');
  mkdirSync(startMenuDir, { recursive: true });
  doubleClickEnv['FENG_START_MENU_DIR'] = startMenuDir;
  doubleClickEnv['FENG_E2E_FAKE_MEMBERS'] = '1';
  doubleClickEnv['FENG_MARVIS_FAKE'] = '1';
  doubleClickEnv['FENG_TEST_NOTIFY'] = '1';
  const doubleClick = spawnSync(
    process.execPath,
    [join(root, 'scripts', 'check-double-click-launch.mjs'), exePath],
    { cwd: root, env: doubleClickEnv, stdio: 'inherit' },
  );
  if (doubleClick.error !== undefined) console.error(doubleClick.error);
  doubleClickStatus = doubleClick.status ?? 1;

  // A 组七份 spec：对应三栏起来 / 管家群在 / 体检卡在 / 只起一个 / 每个插件都起来 / 换文件夹换盘数据跟着走 / 风执行器在包里跑得起来。
  // 插件起没起来、数据跟不跟 exe 走、包里漏没漏带风的依赖，只有产物上才测得准：源码态都从仓库读。
  const specs = [
    'tests/e2e/layout.spec.ts',
    'tests/e2e/o6-portable.spec.ts',
    'tests/e2e/o6d-first-run.spec.ts',
    'tests/e2e/single-instance.spec.ts',
    'tests/e2e/all-plugins-start.spec.ts',
    'tests/e2e/portable-move.spec.ts',
    'tests/e2e/feng-executor-packaged.spec.ts',
  ];

  const playwrightCli = join(root, 'node_modules', '@playwright', 'test', 'cli.js');
  // 用项目的测试配置：机器锁、真文件指纹、临时目录收尾、超时和产物目录都跟源码态一样；
  // 原来没给，Playwright 用默认配置，在仓库根目录留 test-results，也不拦用例写真文件（2026-11-28 查到）。
  const config = join(root, 'config', 'playwright.config.ts');
  const result = spawnSync(
    process.execPath,
    [playwrightCli, 'test', '--config', config, ...specs, '--workers=1'],
    {
      cwd: root,
      env: { ...process.env, FENG_E2E_EXE: exePath },
      stdio: 'inherit',
    },
  );
  if (result.error === undefined) {
    status = result.status ?? 1;
  } else {
    console.error(result.error);
  }
} finally {
  try {
    rmSync(copyRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch (error) {
    console.error(`[产物 e2e] 副本没删掉，下回开跑会另建临时目录：${copyRoot}`, error);
    status = 1;
  }
}
process.exit(status === 0 && doubleClickStatus === 0 ? 0 : 1);
