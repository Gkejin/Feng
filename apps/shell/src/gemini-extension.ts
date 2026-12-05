import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** 插件编号：数据文件夹里的插件数据按它再分一层。 */
const PLUGIN_ID = 'gemini-bridge';
/** 扩展目录在插件数据里的那一段名，和 connector/config.mjs 的 EXTENSION_SUBDIR_NAME 一致。 */
const EXTENSION_SUBDIR_NAME = '扩展';

/**
 * Chrome 加载的 Gemini 扩展放在哪儿：风的数据文件夹里（设置/插件数据/gemini-bridge/扩展），
 * 便携版的数据跟着风走，扩展不落到 C 盘用户目录；不在「程序」里。
 * 换版只替换「程序」，这里的扩展代码按新版刷新，配对文件（src/bootstrap.js）原样留着，
 * 扩展不用重装、也不会指回旧版写的端口。
 */
export function stableExtensionDir(pluginDataDir: string): string {
  return join(pluginDataDir, PLUGIN_ID, EXTENSION_SUBDIR_NAME);
}

/** 配对文件是配对结果，同步代码时不碰它；写它只由连接器负责。 */
const BOOTSTRAP_REL = join('src', 'bootstrap.js');

/**
 * 把「程序」里那份扩展代码同步到稳定目录：只覆盖内容变了的同名文件，
 * 不删稳定目录里多出来的东西。返回刷新了几个文件。
 */
export function syncExtension(sourceDir: string, targetDir: string): number {
  const source = resolve(sourceDir);
  const target = resolve(targetDir);
  if (source === target || !existsSync(source)) return 0;
  let copied = 0;
  const walk = (rel: string): void => {
    for (const entry of readdirSync(join(source, rel), { withFileTypes: true })) {
      const childRel = rel === '' ? entry.name : join(rel, entry.name);
      const to = join(target, childRel);
      if (entry.isDirectory()) {
        mkdirSync(to, { recursive: true });
        walk(childRel);
        continue;
      }
      if (!entry.isFile() || childRel === BOOTSTRAP_REL) continue;
      const next = readFileSync(join(source, childRel));
      if (existsSync(to) && readFileSync(to).equals(next)) continue;
      mkdirSync(dirname(to), { recursive: true });
      writeFileSync(to, next);
      copied += 1;
    }
  };
  walk('');
  return copied;
}

/** 连接器默认端口，和 connector/config.mjs 的 DEFAULT_PORT 一致。 */
const DEFAULT_BRIDGE_PORT = 18765;
/** 配对文件里的桥路径，和 connector/config.mjs 的 BRIDGE_PATH 一致。 */
const BRIDGE_PATH = '/gemini-bridge';
/** 口令相对插件数据目录的位置：连接器 saveDir 是 <插件数据>/gemini-bridge，口令在 .连接器\口令。 */
const TOKEN_REL = join(PLUGIN_ID, '.连接器', '口令');

/** 「程序」里扩展代码的源目录：打包后跟着 .unpacked 那份，开发时就是仓库那份。 */
export function extensionSourceDir(isPackaged: boolean, appPath: string): string {
  return join(isPackaged ? `${appPath}.unpacked` : appPath, 'plugins', PLUGIN_ID, 'extension');
}

/** 端口和插件后端同一口径：FENG_GEMINI_PORT 合法就用，没给或不对就 18765。 */
export function bridgePortFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env['FENG_GEMINI_PORT'];
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d+$/.test(text)) return DEFAULT_BRIDGE_PORT;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : DEFAULT_BRIDGE_PORT;
}

/**
 * 启动/换版时把「程序」里的扩展代码备到稳定目录，并在缺配对文件时按口令补一份：
 * 源目录不在只记日志、不拦启动；口令在而 bootstrap 不在时按连接器同格式补写，
 * 连接器起来后照旧覆盖它。返回稳定目录。
 */
export function prepareExtensionDir(
  sourceDir: string,
  pluginDataDir: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const dir = stableExtensionDir(pluginDataDir);
  if (!existsSync(sourceDir)) {
    console.warn('Gemini 扩展源目录不在，跳过准备：', sourceDir);
    return dir;
  }
  syncExtension(sourceDir, dir);
  const tokenFile = join(pluginDataDir, TOKEN_REL);
  const bootstrapFile = join(dir, BOOTSTRAP_REL);
  if (!existsSync(bootstrapFile) && existsSync(tokenFile)) {
    const token = readFileSync(tokenFile, 'utf8').trim();
    if (token !== '') {
      const port = bridgePortFromEnv(env);
      const text =
        "self.FENG_BRIDGE = { url: 'ws://127.0.0.1:" +
        port +
        BRIDGE_PATH +
        "', token: '" +
        token +
        "' };";
      mkdirSync(dirname(bootstrapFile), { recursive: true });
      writeFileSync(bootstrapFile, text, 'utf8');
    }
  }
  return dir;
}
