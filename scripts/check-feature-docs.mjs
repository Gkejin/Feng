// 功能单一出处检查：每个单元做了什么、怎么测、打算做什么只写在 docs/功能/<单元>.json 一处。
// 1. 项目里只留仓库根 README.md（平台入口，管产品总览）；模块、目录不放 README，目录入口叫「索引.md」。
// 2. 能装载的插件（package.json 带 fengApp）都有自己的功能文件；功能文件对得上一个单元。
// 3. 每条功能写了功能、入口、端到端、手测；要点、计划是数组，计划不写成已完成。
// 4. tests/e2e 下每份端到端都挂在某条功能上：新写了测试没登记功能、功能漏登记，提交时就拦下。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FEATURE_DIR, readmeSectionText } from './gen-code-docs.mjs';

export { FEATURE_DIR };

/** 不归本项目文档规矩的目录：依赖、产物、第三方原样代码，和程序跑起来才生成的东西。 */
const IGNORED = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  'vendor',
  '.cache',
  '运行数据',
  '发布',
]);

/** 改自 Gemini Web Bridge CLI（MIT）的 Chrome 扩展，原样保留第三方说明。 */
const SKIP_PATH_PREFIX = 'plugins/gemini-bridge/extension/';

/** 单元所在的目录：功能文件名就是单元的文件夹名。 */
const UNIT_DIRS = ['apps', 'packages', 'plugins', 'tools'];

function walkReadmes(root, dir, found) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walkReadmes(root, path, found);
    else if (entry.isFile() && entry.name.toLowerCase() === 'readme.md') {
      found.push(relative(root, path).replaceAll('\\', '/'));
    }
  }
  return found;
}

/** 根以外的 README：一律不该有。 */
export function strayReadmes(root) {
  return walkReadmes(root, root, [])
    .filter((file) => file.toLowerCase() !== 'readme.md' && !file.startsWith(SKIP_PATH_PREFIX))
    .map(
      (file) =>
        `${file}：项目里只留仓库根 README，模块的功能写进 ${FEATURE_DIR}/，目录入口叫 索引.md`,
    );
}

function readJsonSafe(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/** 全部单元：{ name, location, plugin }。 */
export function listUnits(root) {
  const units = [];
  for (const group of UNIT_DIRS) {
    const dir = join(root, group);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      // 没有 package.json 的文件夹也算单元（启动器是 C#、chat 只有界面代码），只要不是空的。
      const pkg = readJsonSafe(join(dir, entry.name, 'package.json'));
      if (pkg === undefined && readdirSync(join(dir, entry.name)).length === 0) continue;
      units.push({
        name: entry.name,
        location: `${group}/${entry.name}`,
        plugin: group === 'plugins' && Boolean(pkg?.fengApp),
      });
    }
  }
  return units;
}

/** 读全部功能文件：文件名（不带 .json）→ 内容；坏 JSON 记成 null。 */
export function readFeatureFiles(root) {
  const dir = join(root, FEATURE_DIR);
  const files = new Map();
  if (!existsSync(dir)) return files;
  for (const name of readdirSync(dir).sort((a, b) => a.localeCompare(b, 'en'))) {
    if (!name.endsWith('.json')) continue;
    files.set(name.slice(0, -'.json'.length), readJsonSafe(join(dir, name)) ?? null);
  }
  return files;
}

/** 全部功能条目摊平成一张表，每条带上所属单元。 */
export function readAllFeatures(root) {
  const list = [];
  for (const [unit, record] of readFeatureFiles(root)) {
    if (record === null || !Array.isArray(record.功能)) continue;
    for (const feature of record.功能) list.push({ ...feature, 单元: record.单元 ?? unit });
  }
  return list;
}

const isText = (value) => typeof value === 'string' && value.trim() !== '';
const isTextList = (value) => Array.isArray(value) && value.every(isText);

export function featureProblems(root) {
  const problems = [];
  const units = listUnits(root);
  const byName = new Map(units.map((unit) => [unit.name, unit]));
  const files = readFeatureFiles(root);
  for (const unit of units) {
    if (unit.plugin && !files.has(unit.name)) {
      problems.push(`${unit.location}：缺 ${FEATURE_DIR}/${unit.name}.json`);
    }
  }
  for (const [name, record] of files) {
    const file = `${FEATURE_DIR}/${name}.json`;
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
      problems.push(`${file}：不是合法的 JSON 对象`);
      continue;
    }
    const unit = byName.get(name);
    if (unit === undefined)
      problems.push(`${file}：对不上任何单元（apps/packages/plugins/tools 下的文件夹名）`);
    else if (record.单元 !== unit.location) problems.push(`${file}：「单元」应写 ${unit.location}`);
    if (!Array.isArray(record.功能)) problems.push(`${file}：缺「功能」数组`);
    else if (record.功能.length === 0 && unit?.plugin === true) {
      problems.push(
        `${file}：能装载的插件至少登记一条功能（用户能做的动作），不然台账和手测单都漏掉它`,
      );
    }
    if (!isTextList(record.要点)) problems.push(`${file}：「要点」得是文字数组`);
    if (!isTextList(record.计划)) problems.push(`${file}：「计划」得是文字数组`);
    if (record.详见 !== undefined && !existsSync(join(root, record.详见))) {
      problems.push(`${file}：「详见」指向的 ${record.详见} 不存在`);
    }
    for (const [index, feature] of (Array.isArray(record.功能) ? record.功能 : []).entries()) {
      const where = `${file} 第 ${index + 1} 条功能`;
      if (!isText(feature?.功能)) problems.push(`${where}：缺「功能」`);
      if (!isText(feature?.入口)) problems.push(`${where}：缺「入口」`);
      if (!isTextList(feature?.端到端)) problems.push(`${where}：「端到端」得是 spec 文件名数组`);
      if (!isTextList(feature?.手测)) problems.push(`${where}：「手测」得是编号数组`);
      for (const spec of Array.isArray(feature?.端到端) ? feature.端到端 : []) {
        if (isText(spec) && !existsSync(join(root, 'tests/e2e', spec))) {
          problems.push(`${where}：端到端 ${spec} 不在 tests/e2e/ 里`);
        }
      }
    }
  }
  return problems;
}

/** 没挂到任何功能上的端到端：多半是功能漏登记。 */
export function unlistedSpecs(root) {
  const dir = join(root, 'tests/e2e');
  if (!existsSync(dir)) return [];
  const listed = new Set(readAllFeatures(root).flatMap((feature) => feature.端到端 ?? []));
  return readdirSync(dir)
    .filter((name) => name.endsWith('.spec.ts') && !listed.has(name))
    .map((name) => `tests/e2e/${name}：没挂到 ${FEATURE_DIR}/ 的任何一条功能上，先登记它测的功能`);
}

/** 仓库根 README 管产品总览：得有非空的「已实现」「计划开发」两节。 */
export function rootReadmeProblems(root) {
  const path = join(root, 'README.md');
  if (!existsSync(path)) return ['README.md：仓库根缺 README'];
  const text = readFileSync(path, 'utf8');
  return ['已实现', '计划开发'].flatMap((title) =>
    readmeSectionText(text, title) === '' ? [`README.md：缺「${title}」小节或内容为空`] : [],
  );
}

export function allProblems(root) {
  return [
    ...strayReadmes(root),
    ...rootReadmeProblems(root),
    ...featureProblems(root),
    ...unlistedSpecs(root),
  ];
}

const invokedFile =
  process.argv[1] === undefined ? '' : fileURLToPath(pathToFileURL(process.argv[1]));
if (invokedFile === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const problems = allProblems(root);
  if (problems.length > 0) {
    console.error('功能单一出处检查没过：');
    for (const item of problems) console.error('  - ' + item);
    process.exitCode = 1;
  } else {
    console.log('功能单一出处检查通过');
  }
}
