#!/usr/bin/env node
/**
 * 单测收得进检查：tests/unit 下文件名带 .test. 的每一份，都得落在 vitest 配置的 test.include 里。
 * 收不到的（.test.tsx、.tests.ts 这类）平时跑单测一次都不会跑，写了等于白写；这里逐行报文件名和改法，退出码 1。
 * 之所以要查：dispatch-rules-chat-default.test.tsx 当初只在临时加配置时才跑到。
 * include 从 package.json 的 test:unit 用的那份配置里读，匹配用 Node 自带的 fs.globSync（仓库没装 glob 匹配库）。
 * 用法：node scripts/check-test-collect.mjs（lint 里会跑）。
 */
import { existsSync, globSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const UNIT_DIR = 'tests/unit';
/** package.json 的 test:unit 用的是第一份；留着第二份防哪天配置挪回仓库根。 */
const CONFIG_CANDIDATES = ['config/vitest.config.ts', 'vitest.config.ts'];
/** 文件名里算「测试」的写法：.test.ts，连同手滑写成的 .tests.ts 一起算，后者平时一样跑不到。 */
const TEST_FILE_NAME = /\.tests?\.[^.]+$/u;

/** 仓库现用的 vitest 配置文件，相对仓库根。 */
export function vitestConfigFile(root = ROOT) {
  for (const candidate of CONFIG_CANDIDATES)
    if (existsSync(join(root, candidate))) return candidate;
  throw new Error(`找不到 vitest 配置：${CONFIG_CANDIDATES.join('、')} 都不在`);
}

/** 从配置文本里读 test.include；只扫 test 块里的那一个数组，注释行跳过。 */
export function readTestInclude(configText, configFile = CONFIG_CANDIDATES[0]) {
  const testAt = configText.search(/\btest:\s*\{/u);
  const after = testAt === -1 ? '' : configText.slice(testAt);
  const openAt = after.search(/\binclude:\s*\[/u);
  const bracketAt = openAt === -1 ? -1 : after.indexOf('[', openAt);
  const closeAt = bracketAt === -1 ? -1 : after.indexOf(']', bracketAt);
  if (closeAt === -1) throw new Error(`${configFile} 里没读到 test.include 数组`);
  const body = after.slice(bracketAt + 1, closeAt).replaceAll(/\/\/[^\n]*/gu, '');
  return [...body.matchAll(/'([^']*)'|"([^"]*)"/gu)].map((match) => match[1] ?? match[2]);
}

/** tests/unit 下每一份文件名带 .test. 的文件，相对仓库根、正斜杠。 */
function unitTestFiles(root) {
  const dir = join(root, UNIT_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && TEST_FILE_NAME.test(entry.name))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort();
}

/** include 里任意一条模式能收住的那些文件。 */
function collectedFiles(root, include) {
  const matched = globSync([...include], { cwd: root });
  return new Set(matched.map((path) => path.replaceAll('\\', '/')));
}

/** 收不到的测试文件：名字带 .test. 却不在 vitest 的 include 里。 */
export function uncollectedTests({ root = ROOT, include }) {
  const collected = collectedFiles(root, include);
  return unitTestFiles(root).filter((file) => !collected.has(file));
}

/** 每一处一条：文件名加一句改法。 */
export function collectProblems({ root = ROOT, include, configFile = CONFIG_CANDIDATES[0] }) {
  return uncollectedTests({ root, include }).map((file) => {
    const name = file.slice(file.lastIndexOf('/') + 1);
    const fix = name.includes('.tests.')
      ? '文件名的 .tests. 写错了，改成 .test.；确实要这么叫，就在 test.include 里加一条收它的模式'
      : `在 ${configFile} 的 test.include 里加 '${UNIT_DIR}/**/*.test.${name.slice(name.lastIndexOf('.test.') + '.test.'.length)}'，或把这份测试改成 include 已收的 .test.ts`;
    return `${file}：带 .test. 但 vitest 的 include 收不到，平时一次都不会跑。改法：${fix}`;
  });
}

function main() {
  const configFile = vitestConfigFile();
  const include = readTestInclude(readFileSync(join(ROOT, configFile), 'utf8'), configFile);
  const problems = collectProblems({ include, configFile });
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log(
    `单测收得进检查通过：${UNIT_DIR} 下 ${unitTestFiles(ROOT).length} 份测试都在 vitest 的 include 里（${include.length} 条模式）`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
