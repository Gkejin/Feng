#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// fuse 真源只有根 package.json 的 build.electronFuses 一份；左侧键名对齐 @electron/fuses 的 FuseV1Options。
const FUSE_KEYS = [
  ['RunAsNode', 'runAsNode'],
  ['EnableNodeCliInspectArguments', 'enableNodeCliInspectArguments'],
  ['OnlyLoadAppFromAsar', 'onlyLoadAppFromAsar'],
];
const EXPECTED_KEYS = FUSE_KEYS.map(([display]) => display);

const PACKAGE_PATH = fileURLToPath(new URL('../package.json', import.meta.url));

function parseAppArg(argv) {
  const index = argv.indexOf('--app');
  if (index < 0) {
    return null;
  }
  return argv[index + 1] ?? null;
}

function loadConfig() {
  const parsed = JSON.parse(readFileSync(PACKAGE_PATH, 'utf8'));
  const fuses = parsed?.build?.electronFuses;
  if (typeof fuses !== 'object' || fuses === null || Array.isArray(fuses)) {
    throw new Error('package.json 缺少 build.electronFuses 配置');
  }
  const config = {};
  for (const [display, key] of FUSE_KEYS) {
    if (typeof fuses[key] !== 'boolean') {
      throw new Error(`package.json 的 build.electronFuses 缺少布尔项 ${key}`);
    }
    config[display] = fuses[key];
  }
  return config;
}

/**
 * 当前 @electron/fuses 没有 readFuses：读已打包应用的熔丝要走 getCurrentFuseWire。
 * 它给的是 FuseV1Options 编号到 FuseState（ASCII 1/0）的映射，这里翻回配置里的布尔值。
 */
async function readInstalledFuses(appPath) {
  let imported;
  try {
    imported = await import('@electron/fuses');
  } catch {
    throw new Error('缺少 @electron/fuses，无法读取打包应用的 fuse；请先安装依赖再翻转');
  }
  const getCurrentFuseWire = imported.getCurrentFuseWire ?? imported.default?.getCurrentFuseWire;
  const options = imported.FuseV1Options ?? imported.default?.FuseV1Options;
  if (typeof getCurrentFuseWire !== 'function' || options === undefined) {
    throw new Error('@electron/fuses 没提供 getCurrentFuseWire / FuseV1Options');
  }
  // FuseState 的 ENABLE/DISABLE 是 ASCII 的 '1'/'0'，这个包没从主入口导出该枚举。
  const ENABLED = 49;
  const DISABLED = 48;
  const wire = (await getCurrentFuseWire(appPath)) ?? {};
  return Object.fromEntries(
    EXPECTED_KEYS.map((key) => {
      const state = wire[options[key]];
      const value = state === ENABLED ? true : state === DISABLED ? false : state;
      return [key, value];
    }),
  );
}

const config = loadConfig();
for (const key of EXPECTED_KEYS) {
  console.log(`${key}=${String(config[key])}`);
}

const appArg = parseAppArg(process.argv.slice(2));
if (appArg === null) {
  console.log('未打包，暂不强制');
} else {
  if (!existsSync(appArg)) {
    console.error(`找不到打包应用：${appArg}`);
    process.exitCode = 1;
  } else {
    const current = await readInstalledFuses(appArg);
    const mismatches = EXPECTED_KEYS.filter((key) => current[key] !== config[key]);
    if (mismatches.length > 0) {
      for (const key of mismatches) {
        console.error(
          `fuse 不符合配置：${key} 期望 ${String(config[key])}，实测 ${String(current[key])}`,
        );
      }
      process.exitCode = 1;
    } else {
      console.log(
        `三项 fuse 均符合配置（RunAsNode=${String(config['RunAsNode'])}、EnableNodeCliInspectArguments=${String(config['EnableNodeCliInspectArguments'])}、OnlyLoadAppFromAsar=${String(config['OnlyLoadAppFromAsar'])}）`,
      );
    }
  }
}
