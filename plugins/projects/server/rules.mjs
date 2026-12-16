/**
 * 按路径找项目和派活规矩：给派活、工作副本这些插件查「这个目录属于哪个登记项目、该附加什么首句」。
 * 纯函数，不读盘。
 */
import { isInsideRoot, normalizeRoot, pathKey } from './paths.mjs';

/** 开源项目派活首句附加的公开仓库红线。 */
export const OPEN_SOURCE_FIRST_LINE = Object.freeze([
  '这是公开的开源仓库：代码、注释、文档、提交说明里不写本机绝对路径、个人账号和邮箱、密钥令牌，也不写聊天原话和个人隐私。',
  '测试和示例数据一律用占位内容（比如「某人」、example.com、C:/Users/me）。',
  '改完并回主仓前风会自动跑防泄露检查，命中会被拦下。',
]);

/** 私人项目不加公开红线，只提醒按项目自己的规矩办。 */
export const PRIVATE_FIRST_LINE = Object.freeze([
  '这是私人项目：按项目根目录 AGENTS.md 里的规矩办。',
]);

/** 打开只读保护后追加的一句。 */
export const READONLY_GUARD_LINE =
  '这个项目开了只读保护：只看不改，不要写入或删除这个文件夹里的任何文件。';

/**
 * 找 target 落在哪个登记项目里：有嵌套登记时取最深（路径最长）的那个。
 * 找不到回 null。
 */
export function findProjectByPath(projects, target) {
  const normalized = normalizeRoot(target);
  if (normalized === null) return null;
  let best = null;
  for (const project of projects) {
    if (!isInsideRoot(project.rootPath, normalized)) continue;
    if (best === null || pathKey(project.rootPath).length > pathKey(best.rootPath).length)
      best = project;
  }
  return best;
}

/**
 * 某个目录的派活规矩。找不到登记项目回 null（调用方照原样走，不附加任何规矩）。
 * gate：'full' 并回前跑全套防泄露检查；'secrets' 只查密钥。
 */
export function rulesOf(project) {
  if (project === null || project === undefined) return null;
  const openSource = project.visibility === 'open-source';
  const firstLine = [...(openSource ? OPEN_SOURCE_FIRST_LINE : PRIVATE_FIRST_LINE)];
  if (project.readonlyGuard === true) firstLine.push(READONLY_GUARD_LINE);
  return {
    projectId: project.id,
    name: project.name,
    visibility: project.visibility,
    rootPath: project.rootPath,
    remoteUrl: project.remoteUrl ?? null,
    memoryProject: project.memoryProject ?? null,
    readonlyGuard: project.readonlyGuard === true,
    gate: project.gateEnabled === true ? 'full' : 'secrets',
    firstLine,
  };
}
