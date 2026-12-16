import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 文案里的数字两边留半角空格：界面设计规范 05 第 375 行「已改 4 项」「共 14 件」。
// 截图复核一张张挑过好几回（U43f3「停了不到1分钟」「排队的1件没动」），这里在源码里先挡：
// 去掉注释后，汉字紧挨阿拉伯数字，或汉字紧挨一个算数字的占位（模板 ${…}、JSX {…}）就报。
// 占位里带引号的（三元出标点或整句）不算数字。真要紧挨的，在那一行写注释「文案检查：放行」并写原因。
// 读用户配置文件的旧键名不是界面字：那一行行尾写注释「旧配置键照读」，旧叫法就不查。
// 插件清单 plugins/*/package.json 的 fengApp.title、fengApp.summary 会显示在设置页，两条都查。
// 插件客户端 plugins/*/client/ui/index.ts 里 definePlugin 的 title 用在插件出故障的提示卡，
// 和设置页插件列表显示的清单名字保持一致，全应用命名统一。

const HAN = '\\u4e00-\\u9fff';
const NUMERIC =
  /(?:count|Count|length|size|total|Total|limit|Limit|minutes|Minutes|seconds|Seconds|hours|Hours|days|Days|percent|Percent|number|Number|index|Index|toFixed|Math\.|\bn\b|\bN\b)/;
const PASS = '文案检查：放行';
const OLD_KEY_READ = '旧配置键照读';
const DIGIT_NEXT_TO_HAN = new RegExp(`[${HAN}][0-9]|[0-9][${HAN}]`, 'g');
const PLACEHOLDER = new RegExp(`([${HAN}])?\\$?\\{([^{}]*)\\}([${HAN}])?`, 'g');

/** 去掉行尾注释和行内块注释；引号、反引号里的 // 不算注释。 */
function codePart(line) {
  let quote = '';
  let out = '';
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    const next = line[i + 1];
    if (quote !== '') {
      out += char;
      if (char === '\\') {
        out += next ?? '';
        i += 1;
      } else if (char === quote) {
        quote = '';
      }
      continue;
    }
    if (char === '/' && next === '/') break;
    if (char === '/' && next === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    out += char;
  }
  return out;
}

/** 一行源码里的毛病，每处一句。注释行、写了放行的行不看。 */
export function copySpacingIssues(line) {
  const trimmed = line.trim();
  if (trimmed.startsWith('*') || trimmed.startsWith('/*') || line.includes(PASS)) return [];
  const code = codePart(line);
  const issues = [];
  for (const match of code.matchAll(DIGIT_NEXT_TO_HAN)) {
    issues.push(`「${match[0]}」数字和汉字之间要留半角空格`);
  }
  for (const match of code.matchAll(PLACEHOLDER)) {
    const [whole, before, expression = '', after] = match;
    if (before === undefined && after === undefined) continue;
    if (/['"`]/.test(expression) || !NUMERIC.test(expression)) continue;
    issues.push(`「${whole.trim()}」数字占位和汉字之间要留半角空格`);
  }
  return issues;
}

/**
 * 一样东西全应用只用一个名字，避免不同页面叫法分裂；
 * 命名由团队统一裁定。左边是改掉的旧叫法，右边是现在的名字；改名时在这里加一行，旧叫法回到界面就报。
 * 设置搜索的 aliases、命令面板的 keywords 里故意留旧名当别名，那几行不查；注释不查。
 */
export const RETIRED_NAMES = Object.freeze({
  本地体检: '体检',
  重新检测: '重新检查',
  关上预览: '关闭预览',
  记忆块: '便签',
  任务板: '任务清单',
  任务清单: '任务中心',
  知识中心: '资料库',
  知识目录: '资料文件夹',
  知识库目录: '资料文件夹',
  定时暂停接活: '定时休息',
  收件箱: '通知',
  全部只读: '禁止改文件',
  全部清掉: '全部删除',
  对话复盘: '对话复查',
  笔记网络: '全部资料',
  交给管家回答: '交给风回答',
  旁问一句: '顺便问一句',
  网页版助手: '网页帮手',
  '接进 Magpie': 'Magpie 换模型',
  让管家看看: '问风怎么处理',
  顺便问一句: '分出新对话',
  导出这个对话: '导出对话',
  这个群的成员: '群成员',
  已用容量: '已用篇幅',
  检查点: '恢复点',
  撤销合并: '撤销并回',
  目标分支: '原项目',
  正式文件: '原项目',
  暂停领活: '派出',
  接着领活: '派出',
  // 任务中心不自动派了（2026-12-14）：开关整个去掉，排队的活由主助手点名派或用户点「派出」。
  自动派给成员: '派出',
  重新排队: '重新派出',
  交接包: '打包导出这项任务的资料',
  看差异: '查看修改内容',
  新生成的产物: '新生成的文件',
  // 2026-12-16 界面架构重整：用户亲自对话的那个会话叫「主会话」，「主助手」「主脑」这类叫法退掉（见 UI_RETIRED_NAMES）。
  主脑: '主会话',
  待接手: '排队中',
  遇到问题: '卡住',
  待重新安排: '待重排',
  无响应: '失联',
  护眼: '暖灰',
  纸面: '米白',
  '用 Magpie 换模型': 'Magpie 换模型',
  'Magpie 智能体': 'Magpie 换模型',
  'ACP 成员驱动': '成员连接',
  审批队列后端: '审批',
  派活规则后端: '分工规则',
  群与消息时间线后端: '会话',
  统一危险动作闸门: '危险动作拦截',
  卸载验收探针: '卸载检查（开发用）',
  'Claude 专用成员': 'Claude Code 成员',
  风成员后端: '风成员',
  'Marvis 专用成员': 'Marvis 成员',
  执行条渲染后端: '执行条',
  辅助蜂群会话清理后端: '清理帮手对话',
  代码工作副本后端: '工作副本',
  界面框架: '基础界面',
  '连接你的 Gemini': 'Gemini 网页版',
  已移走的成员: '未知成员',
  实时改设计: '边看边改',
  恢复主题包: '清除自定义调整',
  模型路由: '按任务选模型',
  分配前预检: '试试会派给谁',
  加一个执行成员: '加一个帮手',
  日记与知识: '日记与资料库',
  知识问答按意思找用的模型: '资料库按意思找用的模型',
  不能撤回: '不可撤回',
  可撤销: '可撤回',
  记为记忆: '存进记忆',
  回到列表: '返回列表',
  换个参数: '换个命令',
  换个路径: '换个位置',
  放附件: '添加附件',
  可回退: '可撤回',
  从这句分出去: '从这句分出新对话',
  再出一次: '再做一次',
  出新版: '做新版',
  对话信息: '对话概览',
  // 2026-12-16 界面架构重整：随手记的「已归档」「回收站」统一叫「归档」，删除先归档、彻底删除只在归档里做。
  移入回收站: '归档',
  // 2026-12-16 界面架构重整（设置收尾）：后端报给界面的体检行、报错、确认卡、派活理由里的「管家」「主助手」改叫主会话；
  // 提示词和数据里的旧叫法还在，整词仍只在界面源码查（UI_RETIRED_NAMES），这里登记已在全仓换掉的说法。
  管家的模型: '主会话的模型',
  管家用的模型: '主会话用的模型',
  管家群不能删: '主会话所在的小组不能删',
  管家已就绪: '主会话已就绪',
  管家要修一处: '风要在主会话里修一处',
  归主助手: '归主会话里的',
});

const ALIAS_LIST = /(aliases|keywords)\s*:\s*\[/;

/**
 * 只在界面源码（apps/ui/src、plugins/*\/client）和插件清单里查的退役叫法：后端提示词、数据键还在用的，
 * 等后端组改完再挪进 RETIRED_NAMES。来由是界面架构重整「设计约束」第 4、5 条：
 * 用户聊天里的口头说法（「和风一样」「主助手」）不做成界面文字，下拉直接显示实际在用的模型或成员。
 */
export const UI_RETIRED_NAMES = Object.freeze({
  和风一样: '直接写实际在用的模型',
  风自己的设置: '直接写实际在用的模型',
  主助手: '主会话',
  管家: '主会话',
  在想: '思考',
  // 2026-12-16 界面架构重整：去掉小组这一层，左栏直接列会话。后端提示、数据还叫群和小组，只拦界面。
  帮手小组: '会话',
  小组设置: '会话成员',
  小组成员: '已接入的产品',
});

/**
 * 界面上复述控件意思的字（界面架构重整「设计约束」第 1 条）：开关旁的「开 / 关」、自己消息上的「你」、
 * 开关旁的「在岗」、每步的「成功」、勾选框旁的「已安装 · 未勾选」。整段字面量或整段 JSX 文字等于它们才报；
 * 读数据的 ['在岗'] 键、写在对象键位置的不算。搜索结果、改动记录这种没有控件可看的地方，那一行写「文案检查：放行」。
 */
export const ECHO_LABELS = Object.freeze(['开', '关', '你', '在岗', '成功', '已安装 · 未勾选']);

/** Electron 快捷键原文：界面上一律用按键帽显示（shortcut-label.ts 换成 Ctrl、Shift…），原文不进界面。 */
const RAW_ACCELERATOR = /CommandOrControl|CommandOrCtrl|CmdOrCtrl/;

const ECHO_WORDS = ECHO_LABELS.join('|');
// 引号里正好是这几个字（前面不是 [ 或字母数字、后面不跟 : 或 ]，排除数据键）；或 JSX 标签之间正好是这几个字。
const ECHO_PATTERN = new RegExp(
  `(?<![\\[\\w])(['"\`])(${ECHO_WORDS})\\1(?!\\s*[:\\]])|>\\s*(${ECHO_WORDS})\\s*<`,
  'g',
);

/** 一份界面源码里的口头说法、复述字和快捷键原文，每处一句「行号: 说明」。注释和写了放行的行不看。 */
export function uiCopyIssues(text) {
  const issues = [];
  let inAliases = false;
  text.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim();
    if (ALIAS_LIST.test(line)) {
      inAliases = !line.slice(line.indexOf('[')).includes(']');
      return;
    }
    if (inAliases) {
      if (line.includes(']')) inAliases = false;
      return;
    }
    if (trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('{/*')) return;
    if (line.includes(PASS) || line.includes(OLD_KEY_READ)) return;
    const code = codePart(line);
    for (const [old, current] of Object.entries(UI_RETIRED_NAMES)) {
      if (code.includes(old)) issues.push(`${index + 1}: 「${old}」界面上不用，改成「${current}」`);
    }
    for (const match of code.matchAll(ECHO_PATTERN)) {
      const word = match[2] ?? match[3];
      issues.push(`${index + 1}: 「${word}」复述了控件已经表达的意思，删掉（设计约束第 1 条）`);
    }
    if (ECHO_LABELS.includes(trimmed)) {
      issues.push(`${index + 1}: 「${trimmed}」复述了控件已经表达的意思，删掉（设计约束第 1 条）`);
    }
    if (RAW_ACCELERATOR.test(code)) {
      issues.push(`${index + 1}: 快捷键原文不进界面，用 shortcutLabel 换成按键帽`);
    }
  });
  return issues;
}

/** 一份源码里还在用的旧叫法，每处一句「行号: 说明」。 */
export function retiredNameIssues(text) {
  const issues = [];
  let inAliases = false;
  text.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim();
    if (ALIAS_LIST.test(line)) {
      inAliases = !line.slice(line.indexOf('[')).includes(']');
      return;
    }
    if (inAliases) {
      if (line.includes(']')) inAliases = false;
      return;
    }
    if (trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('{/*')) return;
    if (line.includes(PASS) || line.includes(OLD_KEY_READ)) return;
    const code = codePart(line);
    for (const [old, current] of Object.entries(RETIRED_NAMES)) {
      if (code.includes(old)) issues.push(`${index + 1}: 「${old}」已改名「${current}」`);
    }
  });
  return issues;
}

/** 插件清单里会显示在设置页的字段：插件名和下面那句说明。 */
const MANIFEST_FIELDS = ['title', 'summary'];

/** 一段会显示给人的清单文字里的旧叫法和数字空格毛病。 */
function manifestValueIssues(value) {
  const issues = [];
  for (const [old, current] of Object.entries(RETIRED_NAMES)) {
    if (value.includes(old)) issues.push(`「${old}」已改名「${current}」`);
  }
  for (const [old, current] of Object.entries(UI_RETIRED_NAMES)) {
    if (value.includes(old)) issues.push(`「${old}」界面上不用，改成「${current}」`);
  }
  issues.push(...copySpacingIssues(value));
  return issues;
}

/** 一份插件清单里的毛病，每处一句「fengApp.title: 说明」。 */
function manifestCopyIssues(manifest) {
  const app = manifest?.fengApp ?? {};
  const issues = [];
  for (const field of MANIFEST_FIELDS) {
    const value = app[field];
    if (typeof value !== 'string') continue;
    for (const issue of manifestValueIssues(value)) issues.push(`fengApp.${field}: ${issue}`);
  }
  return issues;
}

/** plugins 下每个插件目录的名字。 */
function pluginDirs(repoRoot) {
  let entries;
  try {
    entries = readdirSync(join(repoRoot, 'plugins'), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

/** plugins 下每份插件清单的路径。 */
function pluginManifests(repoRoot) {
  const found = [];
  for (const dir of pluginDirs(repoRoot)) {
    const file = join(repoRoot, 'plugins', dir, 'package.json');
    if (existsSync(file)) found.push(file);
  }
  return found;
}

/** 客户端入口里 definePlugin({...}) 的 title 字面量；取不到就是不写。 */
const CLIENT_TITLE = /definePlugin\s*\(\s*\{[\s\S]*?\btitle\s*:\s*(['"`])((?:\\.|(?!\1)[^\\])*?)\1/;

function clientTitle(text) {
  const at = text.indexOf('definePlugin(');
  if (at < 0) return undefined;
  const match = CLIENT_TITLE.exec(text.slice(at));
  return match?.[2];
}

/** 客户端标题和清单名字不一样的地方，每处一句。没有 package.json 或取不到 title 的跳过。 */
export function pluginTitleIssues(repoRoot) {
  const issues = [];
  for (const dir of pluginDirs(repoRoot)) {
    const client = join(repoRoot, 'plugins', dir, 'client', 'ui', 'index.ts');
    const manifestFile = join(repoRoot, 'plugins', dir, 'package.json');
    if (!existsSync(client) || !existsSync(manifestFile)) continue;
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    } catch {
      continue;
    }
    const manifestTitle = manifest?.fengApp?.title;
    if (typeof manifestTitle !== 'string') continue;
    const title = clientTitle(readFileSync(client, 'utf8'));
    if (title === undefined || title === manifestTitle) continue;
    issues.push(
      `plugins/${dir}/client/ui/index.ts: 客户端标题「${title}」和清单名字「${manifestTitle}」不一致`,
    );
  }
  return issues;
}

const SCAN_ROOTS = [
  join('apps', 'ui', 'src'),
  join('apps', 'shell'),
  join('apps', 'base', 'src'),
  join('packages', 'contracts', 'src'),
  'plugins',
];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.git', 'release']);

/** 会画到界面上的源码：宿主界面和各插件的 client 目录。 */
export function isUiSource(name) {
  const path = name.split(sep).join('/');
  return path.startsWith('apps/ui/src/') || /^plugins\/[^/]+\/client\//.test(path);
}

function walk(dir, found) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const target = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(target, found);
    } else if (/\.(ts|tsx|mjs)$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name)) {
      found.push(target);
    }
  }
  return found;
}

/** 扫整个仓库会显示给人的源码，返回「文件:行: 说明」。 */
export function copySpacingProblems(repoRoot) {
  const problems = [];
  for (const root of SCAN_ROOTS) {
    for (const file of walk(join(repoRoot, root), [])) {
      const text = readFileSync(file, 'utf8');
      const name = relative(repoRoot, file).split(sep).join('/');
      for (const issue of retiredNameIssues(text)) problems.push(`${name}:${issue}`);
      if (isUiSource(name))
        for (const issue of uiCopyIssues(text)) problems.push(`${name}:${issue}`);
      const lines = text.split(/\r?\n/);
      lines.forEach((line, index) => {
        for (const issue of copySpacingIssues(line)) {
          problems.push(`${relative(repoRoot, file).split(sep).join('/')}:${index + 1}: ${issue}`);
        }
      });
    }
  }
  for (const file of pluginManifests(repoRoot)) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    const name = relative(repoRoot, file).split(sep).join('/');
    for (const issue of manifestCopyIssues(manifest)) problems.push(`${name}:${issue}`);
  }
  problems.push(...pluginTitleIssues(repoRoot));
  return problems;
}

/** 只查传进来的这些文件（绝对路径或相对仓库根），返回「文件:行: 说明」；lint-staged 传暂存文件时用。 */
export function copySpacingProblemsInFiles(repoRoot, files) {
  const problems = [];
  for (const file of files) {
    const absolute = isAbsolute(file) ? file : join(repoRoot, file);
    let text;
    try {
      text = readFileSync(absolute, 'utf8');
    } catch {
      continue;
    }
    const name = isAbsolute(file) ? file : relative(repoRoot, absolute).split(sep).join('/');
    for (const issue of retiredNameIssues(text)) problems.push(`${name}:${issue}`);
    if (isUiSource(relative(repoRoot, absolute))) {
      for (const issue of uiCopyIssues(text)) problems.push(`${name}:${issue}`);
    }
    text.split(/\r?\n/).forEach((line, index) => {
      for (const issue of copySpacingIssues(line)) {
        problems.push(`${name}:${index + 1}: ${issue}`);
      }
    });
  }
  return problems;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const defaultRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const args = process.argv.slice(2);
  // 带 --files 只查这些文件（lint-staged 传暂存文件），不带时照旧全仓查，可选第一个参数指仓库根。
  const problems =
    args[0] === '--files'
      ? copySpacingProblemsInFiles(defaultRoot, args.slice(1))
      : copySpacingProblems(args[0] ?? defaultRoot);
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    console.error(
      `文案检查没过：${problems.length} 处（数字和汉字紧挨着见规格 05 第 375 行；旧叫法见本脚本 RETIRED_NAMES、UI_RETIRED_NAMES；复述字和快捷键原文见 ECHO_LABELS；插件客户端标题要和清单名字一致）`,
    );
    process.exit(1);
  }
}
