import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 根目录 package.json 是整仓唯一版本号：换版后握手和地址文件都跟着变，窗口认得出旧后台。 */
function readRepoVersion(): string {
  try {
    // 源码在 apps/base/src、编译产物在 apps/base/dist，两者往上三级都是仓库根。
    const manifest = JSON.parse(
      readFileSync(join(__dirname, '../../../package.json'), 'utf8'),
    ) as { version?: unknown };
    return typeof manifest.version === 'string' && manifest.version.trim() !== ''
      ? manifest.version
      : '0.0.0-dev';
  } catch {
    // 打包后读不到仓库根 package.json：不挡启动，报开发占位版本。
    return '0.0.0-dev';
  }
}

export const BASE_VERSION = readRepoVersion();
