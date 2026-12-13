import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import {
  isUserPluginViews,
  TOKEN_HEADER,
  USER_THEME_MAX_BYTES,
  userThemeProblem,
  type UserPluginView,
  type UserThemeView,
} from '@feng/contracts';

/**
 * 风改自己，没有源码的那一半：数据文件夹里的插件和主题。
 * 插件由基座扫、装、卸，这里只把基座的清单转给界面；主题是普通 .css，壳读出来交给界面套上。
 */

/** 基座手里数据文件夹插件的清单和状态。口令只在主进程用，不进渲染进程。 */
export async function getUserPlugins(
  port: number,
  token: string,
): Promise<readonly UserPluginView[]> {
  const response = await fetch(`http://127.0.0.1:${port}/user-plugins`, {
    headers: { [TOKEN_HEADER]: token },
  });
  if (!response.ok) throw new Error(`读数据文件夹里的插件失败：HTTP ${response.status}`);
  const payload = JSON.parse(await response.text()) as unknown;
  if (!isUserPluginViews(payload)) throw new Error('基座给的插件清单格式不对');
  return payload;
}

export interface ThemeFileDeps {
  readdir(path: string): Promise<readonly string[]>;
  size(path: string): Promise<number>;
  read(path: string): Promise<string>;
}

const realDeps: ThemeFileDeps = {
  readdir: (path) => readdir(path),
  size: async (path) => (await stat(path)).size,
  read: (path) => readFile(path, 'utf8'),
};

/**
 * 主题文件夹里的每份 .css：能用的带上整份样式，用不了的说清原因。
 * 文件夹不在就当一份都没有；按名字排，界面照这个顺序列。
 */
export async function listUserThemes(
  dir: string,
  deps: ThemeFileDeps = realDeps,
): Promise<readonly UserThemeView[]> {
  let names: readonly string[];
  try {
    names = await deps.readdir(dir);
  } catch {
    return [];
  }
  const views: UserThemeView[] = [];
  for (const fileName of [...names].sort((a, b) => a.localeCompare(b, 'zh-CN'))) {
    if (extname(fileName).toLowerCase() !== '.css') continue;
    const name = basename(fileName, extname(fileName));
    const file = join(dir, fileName);
    try {
      const size = await deps.size(file);
      if (size > USER_THEME_MAX_BYTES) {
        views.push({
          name,
          file,
          problem: `文件太大（${Math.ceil(size / 1024)} KB），主题只放颜色变量，64 KB 以内`,
        });
        continue;
      }
      const css = await deps.read(file);
      const problem = userThemeProblem(name, css);
      views.push(problem === null ? { name, file, css } : { name, file, problem });
    } catch (error: unknown) {
      views.push({
        name,
        file,
        problem: `读不了：${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  return views;
}
