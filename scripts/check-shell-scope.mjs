#!/usr/bin/env node
/**
 * 本体范围检查：门槛在 AGENTS.md 第 13 行「先定基座，再写插件」。
 * 两处范围：apps/shell/src 里每个文件、apps/ui/src/components 下的一级目录，都得是「留在本体」的那几类；
 * 新加的没登记就报错，说清门槛在哪、该放进哪个插件。还没搬走的列在 PENDING 里，只许减不许加：搬走一个删一行。
 * 再核一遍「列为插件的功能 → 插件目录」对照，目录不在就报错。
 * 用法：node scripts/check-shell-scope.mjs（lint 里会跑）。
 */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHELL_SRC = join(ROOT, 'apps', 'shell', 'src');
const UI_COMPONENTS = join(ROOT, 'apps', 'ui', 'src', 'components');

const GATE = 'AGENTS.md 第 13 行「先定基座，再写插件」';

/** 留在本体的：底座、整体优化和工具、安全底线、整个风的系统行为。名字是去掉 .ts 的文件名。 */
export const HOST_FILES = new Map([
  ['app-info', '底座：应用名和版本'],
  ['base-events', '底座：和基座传话'],
  ['butler-secret-push', '安全底线：管家密钥交给基座'],
  ['butler-secrets', '安全底线：密钥加密存取'],
  ['daemon', '底座：拉起基座'],
  ['data-blocker-page', '底座：数据文件夹打不开时的页面'],
  ['data-dir', '底座：数据文件夹'],
  ['data-root', '底座：数据文件夹位置'],
  ['dispatch-config', '底座：成员配置文件的存取'],
  ['feng-home', '底座：风执行器的家'],
  ['first-run', '底座：第一次打开'],
  ['host-status', '底座：基座状态'],
  ['login-item', '系统行为：开机自启'],
  ['login-launcher', '系统行为：开机自启的启动方式'],
  ['member-health', '底座：成员装没装的体检'],
  ['memory-template', '底座：第一次打开时的记忆文件夹模板'],
  ['navigation', '安全底线：窗口导航限制'],
  ['model-secret', '安全底线：模型服务密钥只在外壳用'],
  ['notify', '系统行为：系统通知'],
  ['plain-fs', '底层工具：文件读写'],
  ['plugin-command-whitelist', '安全底线：插件命令白名单'],
  ['plugin-control-input', '底座：插件开关'],
  ['plugin-scheme', '底座：插件页面协议'],
  ['portable-layout', '底座：便携版目录'],
  ['portable-update', '底座：更新'],
  ['portable', '底座：便携版'],
  ['preview-scheme', '底座：预览窗格协议'],
  ['preview-state', '底座：预览窗格'],
  ['preview-view', '底座：预览窗格'],
  ['recovery', '底座：安全模式'],
  ['release-zip', '底座：更新包解压'],
  ['renderer-events', '底座：界面事件'],
  ['safe-storage', '安全底线：加密存取'],
  ['settings-client', '底座：设置存取'],
  ['shell-log', '底层工具：窗口壳日志（更新失败落盘）'],
  ['start-menu', '系统行为：开始菜单入口'],
  ['startup-stage', '底座：启动阶段记录'],
  ['task-center-journal', '底座：任务中心离线补写'],
  ['task-mcp-pipe', '底座：任务中心管道'],
  ['knowledge-mcp-forward', '底座：任务中心管道转给资料库插件'],
  ['knowledge-ipc-forward', '底座：界面资料库通道转给资料库插件'],
  ['model-services-ipc-forward', '底座：界面模型服务通道转给模型服务插件'],
  ['title-bar', '底座：标题栏'],
  ['tray', '底座：托盘'],
  ['ui-protocol', '底座：界面协议'],
  ['user-extensions', '底座：用户自己的插件和主题'],
  ['wake-lock', '系统行为：干活时不让电脑睡'],
  ['window-placement', '底座：窗口位置'],
  ['host-bridge', '底座：替插件代办系统能力的口子'],
  ['image-analyze', '底座：给插件代办看图片'],
  ['canvas-import', '底座：给插件代办把选中的图片拷进画布素材'],
  ['canvas-export', '底座：给插件代办把画布图片按安全文件名写进选中的文件夹'],
  ['knowledge-file-validator', '安全底线：受控文件「知识库」来源校验'],
  ['task-delivery-file-validator', '安全底线：受控文件「任务交付」来源校验'],
  ['task-handoff-host', '底座：替插件代办任务资料包的 token 仓、写包、读会话'],
  ['global-shortcut', '底座：系统级快捷键只有主进程能注册'],
  [
    'quick-memo-window',
    '底座：随手记速记小窗和悬浮按钮的呼出、截图落盘，记录本身在 plugins/quick-memo',
  ],
  ['quick-memo-pages', '底座：随手记速记小窗和悬浮按钮的两张页面'],
  ['foreground-window', '系统行为：呼出随手记时只读当前前台窗口的标题和程序名'],
  ['gemini-extension', '底座：Chrome 加载的 Gemini 扩展放在用户目录的稳定那份，换版不重装'],
]);

/** 该搬进插件、还没搬的：只许删不许加，现在归零。 */
export const PENDING = new Map([]);

/** 留在本体的界面目录：框架、外壳、底座、安全底线、系统行为。名字是 apps/ui/src/components 下的一级目录名。 */
export const HOST_UI_DIRS = new Map([
  ['health', '底座：成员装没装的体检卡'],
  ['inbox', '底座：任务中心的活动记录'],
  ['plugin-center', '外壳：管插件开和关的整页'],
  ['plugin-page', '框架：插件页面的容器'],
  ['preview', '底座：预览窗格'],
  ['quick-ask', '底座：随手问快捷键聚焦对话输入框，随手记快捷键被占时的提示'],
  ['reading', '系统行为：阅读模式的字号行距，用设置开关控制'],
  ['recovery', '底座：安全模式界面'],
  ['settings', '设置外壳：设置导航和各设置分组'],
  ['side-panel', '外壳：对话右栏'],
  ['status', '状态栏、命令面板和提示条'],
  ['tray', '外壳：托盘菜单留给界面的事（托盘点「新对话」后由界面开新对话）'],
  ['update', '底座：更新提示和更新行'],
]);

/** 该搬进插件的界面目录，值是目标插件目录：只许删不许加，搬走一个删一行。 */
export const PENDING_UI = new Map([]);

/** 列为插件的功能 → 插件目录：AGENTS.md 第 13 行点名的几类，目录不在就报错，别把功能塞回本体。 */
export const PLUGIN_TARGETS = new Map([
  ['资料库', 'plugins/knowledge'],
  ['定时任务', 'plugins/schedule'],
  ['审批', 'plugins/approvals'],
  ['Gemini 网页版', 'plugins/gemini-bridge'],
  ['Magpie', 'plugins/magpie-agent'],
  ['Marvis', 'plugins/member-marvis'],
  ['模型服务', 'plugins/model-services'],
  ['Claude 命令行', 'plugins/member-claude'],
  ['Codex 命令行', 'plugins/member-codex'],
]);

/** 列为插件、插件目录还没建的：只许删不许加，目录建好就删一行。 */
export const PENDING_PLUGINS = new Map([]);

/** @param {readonly string[]} names apps/shell/src 下的文件名 */
export function shellScopeProblems(names) {
  const problems = [];
  for (const name of names) {
    if (!name.endsWith('.ts') || name.endsWith('.test.ts') || name.endsWith('.d.ts')) continue;
    const stem = name.slice(0, -3);
    if (HOST_FILES.has(stem) || PENDING.has(stem)) continue;
    problems.push(
      `apps/shell/src/${name}：本体里新加了文件。门槛在 ${GATE}：用户能单独开关的功能就做成插件，后端放进 plugins/<插件>/server；确实属于底座、整体优化、安全底线或系统行为，在 scripts/check-shell-scope.mjs 的 HOST_FILES 登记并写明是哪一类。`,
    );
  }
  return problems;
}

/** @param {readonly string[]} dirs apps/ui/src/components 下的一级目录名 */
export function uiScopeProblems(dirs) {
  const problems = [];
  for (const dir of dirs) {
    if (HOST_UI_DIRS.has(dir) || PENDING_UI.has(dir)) continue;
    problems.push(
      `apps/ui/src/components/${dir}/：本体界面里新加了目录。门槛在 ${GATE}：用户能单独开关的功能，界面放进对应插件的 client 目录（如 plugins/schedule/client），目录先登记到 scripts/check-shell-scope.mjs 的 PENDING_UI；只有框架、外壳、底座、安全底线、系统行为才登记 HOST_UI_DIRS 并写明是哪一类。`,
    );
  }
  return problems;
}

function pluginDirExists(dir) {
  try {
    return statSync(join(ROOT, dir)).isDirectory();
  } catch {
    return false;
  }
}

/** @param {(dir: string) => boolean} exists 插件目录在不在，单测里换成假的 */
export function pluginTargetProblems(exists = pluginDirExists) {
  const problems = [];
  for (const [feature, dir] of PLUGIN_TARGETS) {
    if (PENDING_PLUGINS.has(feature) || exists(dir)) continue;
    problems.push(
      `「${feature}」按 ${GATE} 列为插件，但插件目录 ${dir}/ 不在：把它的后端和界面放进 ${dir}/（server、client），别塞回 apps/shell/src 或 apps/ui/src/components；目录确实还没建，就先在 scripts/check-shell-scope.mjs 的 PENDING_PLUGINS 记一行。`,
    );
  }
  return problems;
}

/** apps/ui/src/components 下的一级目录名，只算目录，不算散着的文件。 */
function uiComponentDirs() {
  return readdirSync(UI_COMPONENTS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

function main() {
  const problems = [
    ...shellScopeProblems(readdirSync(SHELL_SRC)),
    ...uiScopeProblems(uiComponentDirs()),
    ...pluginTargetProblems(),
  ];
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log(
    `本体范围检查通过：界面留 ${HOST_UI_DIRS.size} 个目录，还有 ${PENDING_UI.size} 个界面和 ${new Set(PENDING.values()).size} 个文件待搬进插件`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
