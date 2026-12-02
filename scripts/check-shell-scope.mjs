#!/usr/bin/env node
/**
 * 本体范围检查：apps/shell/src 里每个文件都得是「留在本体」的那几类（AGENTS.md「先定基座，再写插件」），
 * 新加的功能文件不在名单上就报错，提醒做成插件。还没搬走的列在 PENDING 里，只许减不许加：搬走一个删一行。
 * 用法：node scripts/check-shell-scope.mjs（lint 里会跑）。
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHELL_SRC = join(ROOT, 'apps', 'shell', 'src');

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
  ['start-menu', '系统行为：开始菜单入口'],
  ['startup-stage', '底座：启动阶段记录'],
  ['task-center-journal', '底座：任务中心离线补写'],
  ['task-mcp-pipe', '底座：任务中心管道'],
  ['gemini-mcp', '底座：任务中心管道转给 Gemini 网页版插件'],
  ['knowledge-mcp-forward', '底座：任务中心管道转给资料库插件'],
  ['knowledge-ipc-forward', '底座：界面资料库通道转给资料库插件'],
  ['title-bar', '底座：标题栏'],
  ['tray', '底座：托盘'],
  ['ui-protocol', '底座：界面协议'],
  ['user-extensions', '底座：用户自己的插件和主题'],
  ['wake-lock', '系统行为：干活时不让电脑睡'],
  ['window-placement', '底座：窗口位置'],
  ['host-bridge', '底座：替插件代办系统能力的口子'],
  ['image-analyze', '底座：给插件代办看图片'],
  ['canvas-import', '底座：给插件代办把选中的图片拷进画布素材'],
  ['knowledge-file-validator', '安全底线：受控文件「知识库」来源校验'],
  ['task-delivery-file-validator', '安全底线：受控文件「任务交付」来源校验'],
  ['task-handoff-host', '底座：替插件代办任务资料包的 token 仓、写包、读会话'],
  ['global-shortcut', '底座：系统级快捷键只有主进程能注册'],
]);

/** 该搬进插件、还没搬的（用户 2026-12-01 定的 5 个）：只许删不许加。 */
export const PENDING = new Map([
  ['task-handoff', '打包导出这项任务的资料'],
  ['task-delivery-files', '打包导出这项任务的资料'],
]);

/** @param {readonly string[]} names apps/shell/src 下的文件名 */
export function shellScopeProblems(names) {
  const problems = [];
  for (const name of names) {
    if (!name.endsWith('.ts') || name.endsWith('.test.ts') || name.endsWith('.d.ts')) continue;
    const stem = name.slice(0, -3);
    if (HOST_FILES.has(stem) || PENDING.has(stem)) continue;
    problems.push(
      `apps/shell/src/${name}：本体里新加了文件。照 AGENTS.md「先定基座，再写插件」的三句判断：是功能就做成插件；确实属于底座、整体优化、安全底线或系统行为，在 scripts/check-shell-scope.mjs 的 HOST_FILES 登记并写明是哪一类。`,
    );
  }
  return problems;
}

function main() {
  const problems = shellScopeProblems(readdirSync(SHELL_SRC));
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log(`本体范围检查通过：还有 ${new Set(PENDING.values()).size} 个功能待搬进插件`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
