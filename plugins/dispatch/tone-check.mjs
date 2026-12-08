/* global process */
/** M9 口吻检查：脚本路径从配置/环境来，仓库不写死 Ai-Memory 绝对路径；测试可注入假检查器。 */
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

function normalize(result, skipped = false) {
  if (typeof result === 'boolean') {
    return { ok: result, skipped, problems: [], reason: '' };
  }
  const value = result ?? {};
  const problems = Array.isArray(value.problems)
    ? value.problems.filter((item) => item !== '')
    : [];
  return {
    ok: typeof value.ok === 'boolean' ? value.ok : problems.length === 0,
    skipped: typeof value.skipped === 'boolean' ? value.skipped : skipped,
    problems,
    reason: typeof value.reason === 'string' ? value.reason : '',
  };
}

export function configuredScriptPath(options = {}) {
  if (typeof options.scriptPath === 'string' && options.scriptPath !== '') {
    return options.scriptPath;
  }
  const fromEnv = process.env['FENG_TONE_CHECK_SCRIPT'];
  return typeof fromEnv === 'string' && fromEnv !== '' ? fromEnv : '';
}

/**
 * 真脚本用法见脚本头：node 任务卡口吻检查.cjs <任务卡文件>，有问题逐行列出并以 1 退出。
 * 临时任务卡的读写与脚本执行都走调用方从基座拿到的受控能力（ctx.fs / resources.exec），
 * 本模块不直接导入 node:fs / node:child_process。
 */
export async function runScriptCheck(scriptPath, text, deps) {
  if (
    deps === null ||
    typeof deps !== 'object' ||
    typeof deps.fs?.mkdir !== 'function' ||
    typeof deps.fs?.writeText !== 'function' ||
    typeof deps.fs?.remove !== 'function' ||
    typeof deps.exec?.run !== 'function'
  ) {
    return {
      ok: false,
      skipped: false,
      problems: ['口吻检查缺少受控文件/执行能力，无法运行脚本'],
      reason: '',
    };
  }
  const resolved = isAbsolute(scriptPath) ? scriptPath : resolve(process.cwd(), scriptPath);
  const dir = join(
    tmpdir(),
    `pa-tone-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  const card = join(dir, 'task-card.md');
  try {
    await deps.fs.mkdir(dir);
    await deps.fs.writeText(card, text);
    const result = await deps.exec.run(process.execPath, [resolved, card]);
    if (result.timedOut === true) {
      return { ok: false, skipped: false, problems: ['口吻检查脚本超时，已终止'], reason: '' };
    }
    if (result.code === 0) {
      return { ok: true, skipped: false, problems: [], reason: '' };
    }
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    const problems = output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '');
    return {
      ok: false,
      skipped: false,
      problems: problems.length > 0 ? problems : [`口吻检查脚本退出码 ${String(result.code)}`],
      reason: '',
    };
  } catch (error) {
    return {
      ok: false,
      skipped: false,
      problems: [error instanceof Error ? error.message : String(error)],
      reason: '',
    };
  } finally {
    await deps.fs.remove(dir).catch(() => {});
  }
}

/**
 * 本机测试更新轻量增量拦截：直派卡同样拦截「全量单测 / 全量端到端 / 全仓检查 / 从零重装依赖 / 另建副本重装」
 * 以及不带目标文件的全量 vitest run / playwright test（避开「不跑…」「禁止…」这类正确禁令，放行正式版对外发布）。
 * 与任务中心独立实现，不跨插件导入 task-board。
 */
const LOCAL_TEST_INCREMENTAL_ERROR =
  '本机测试更新禁止写全量检查或重装依赖，请先看项目 AGENTS.md 与测试规范『什么时候测、什么时候打包』，改用轻量增量检查与 npx pnpm 出测试版';
const LOCAL_TEST_TASK_TYPE = /打包|关口|测试|验收/u;
const LOCAL_TEST_TYPE_LINE =
  /(?:^|\n)\s*(?:任务类型|类型)\s*[：:]\s*[^\n]*(?:打包|关口|测试|验收)/u;
const LOCAL_TEST_TEXT_HINT = /测试版|换版|本机测试/u;
const FORMAL_RELEASE_BAN =
  /(?:禁止|严禁|不许|不得|不能|不要|不用|不必|无需|切勿|勿|别|非|不是|不)[^。；，,\n]{0,8}(?:正式版|对外发布|推送)/gu;
const FORMAL_RELEASE_HINT = /正式版|对外发布|推送/u;
const LOCAL_TEST_PHRASES = [
  [/全量单(?:元)?测/gu, '全量单测'],
  [/全量端到端/gu, '全量端到端'],
  [/全仓检查/gu, '全仓检查'],
  [/从零重装依赖/gu, '从零重装依赖'],
  [/另建副本重装/gu, '另建副本重装'],
];
const FULL_CMD_PATTERN = /(?<![A-Za-z0-9_.-])(vitest\s+run|playwright\s+test)(?![A-Za-z0-9_.-])/giu;
const CLAUSE_BREAK = /[\n。；，,！!？?;]/u;
const DOUBLE_NEG_FORCE =
  /(?:禁止|严禁|不许|不得|不能|不可|不要|不用|别|切勿|勿|不)\s*(?:跳过|省去|省略|免去|免|漏掉?|忘记?|缺|少跑?)/u;
const NEG_WORD_PATTERN =
  /(?:禁止|严禁|不许|不得|不能|不可|不要|不用|不必|无需|切勿|杜绝|避免|而非|而不是|不是|免去|跳过|省去|勿|别|免|不)/gu;
const NEG_BREAK_AFTER =
  /(?:漏|忘|省略?|缺|少跑|但|不过|而是|仍需|仍要|还要|必须|务必|改跑|改为|并跑|并且|然后|接着|再跑|先跑)/u;
const SINGLE_NEG_WORDS = new Set(['不', '别', '勿', '免']);
const SINGLE_NEG_FOLLOW =
  /^(?:[\s「『“"'`([【（]*)(?:再|要|得|能|可|会|去|许|用|必|应|需要|适合|建议|允许|跑|执行|运行|做|写|走|带|装|重装|测|查|检|在|于|对|本机|任何|整套|全量|全仓|从零|另建|不带|npx|pnpm|vitest|playwright)/iu;
const VITEST_VALUE_FLAGS = new Set([
  '-c',
  '--config',
  '-r',
  '--root',
  '--dir',
  '--mode',
  '--reporter',
  '--reporters',
  '--outputfile',
  '--environment',
  '--pool',
  '--maxworkers',
  '--minworkers',
  '--maxthreads',
  '--minthreads',
  '--testtimeout',
  '--hooktimeout',
  '--teardowntimeout',
  '--bail',
  '--retry',
  '--sequence',
  '--shard',
  '--project',
  '--coverage.provider',
  '--exclude',
  '--include',
  '-t',
  '--testnamepattern',
]);
const PLAYWRIGHT_VALUE_FLAGS = new Set([
  '-c',
  '--config',
  '--reporter',
  '--output',
  '--workers',
  '-j',
  '--retries',
  '--repeat-each',
  '--timeout',
  '--global-timeout',
  '--max-failures',
  '-x',
  '--shard',
  '--project',
  '--tsconfig',
  '--trace',
  '-g',
  '--grep',
  '-gv',
  '--grep-invert',
]);
const VITEST_FILTER_FLAGS = new Set(['-t', '--testnamepattern']);
const PLAYWRIGHT_FILTER_FLAGS = new Set(['-g', '--grep']);

function isNegatedAt(text, index) {
  let start = index;
  while (start > 0 && !CLAUSE_BREAK.test(text[start - 1])) start -= 1;
  const prefix = text.slice(start, index);
  const matches = [...prefix.matchAll(NEG_WORD_PATTERN)];
  if (matches.length === 0) return false;
  const last = matches.at(-1);
  const word = last[0];
  const beforeLast = prefix.slice(0, last.index);
  if (
    (word === '跳过' || word === '省去' || word === '免去' || word === '免') &&
    /(?:禁止|严禁|不许|不得|不能|不可|不要|不用|别|切勿|勿|不)\s*$/u.test(beforeLast)
  ) {
    return false;
  }
  const afterNeg = prefix.slice(last.index + word.length);
  if (afterNeg.length > 36) return false;
  if (NEG_BREAK_AFTER.test(afterNeg)) return false;
  if (DOUBLE_NEG_FORCE.test(prefix.slice(last.index))) return false;
  if (SINGLE_NEG_WORDS.has(word) && afterNeg !== '' && !SINGLE_NEG_FOLLOW.test(afterNeg)) {
    return false;
  }
  return true;
}

function commandTokensAfter(tail) {
  const stopMatch = /[\r\n`。；，,！!？?）)」】>|;]|&&|\|\|/u.exec(tail);
  const segment = stopMatch === null ? tail : tail.slice(0, stopMatch.index);
  const tokens = [];
  const tokenPattern = /"([^"]*)"|'([^']*)'|(\S+)/gu;
  for (const match of segment.matchAll(tokenPattern)) {
    const raw = (match[1] ?? match[2] ?? match[3] ?? '').replace(/^['"`]+|['"`]+$/gu, '');
    if (raw !== '') tokens.push(raw);
  }
  return tokens;
}

function hasCommandTarget(kind, tail) {
  const valueFlags = kind === 'vitest' ? VITEST_VALUE_FLAGS : PLAYWRIGHT_VALUE_FLAGS;
  const filterFlags = kind === 'vitest' ? VITEST_FILTER_FLAGS : PLAYWRIGHT_FILTER_FLAGS;
  const tokens = commandTokensAfter(tail);
  let afterDoubleDash = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!afterDoubleDash && token === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && token.startsWith('-')) {
      const eq = token.indexOf('=');
      const flag = (eq >= 0 ? token.slice(0, eq) : token).toLowerCase();
      if (filterFlags.has(flag)) return true;
      if (eq < 0 && valueFlags.has(flag)) i += 1;
      continue;
    }
    if (!/[/.\\]/u.test(token) && /[\u4e00-\u9fff]/u.test(token)) break;
    return true;
  }
  return false;
}

function checkLocalTestCardText(text, options = {}) {
  const source = String(text ?? '');
  const taskType = typeof options.taskType === 'string' ? options.taskType : '';
  const title = typeof options.title === 'string' ? options.title : '';
  const goal = typeof options.goal === 'string' ? options.goal : '';
  const fullText = [taskType, title, goal, source].filter((item) => item !== '').join('\n');
  if (FORMAL_RELEASE_HINT.test(fullText.replace(FORMAL_RELEASE_BAN, ''))) return '';
  const inScope =
    LOCAL_TEST_TASK_TYPE.test(taskType) ||
    LOCAL_TEST_TYPE_LINE.test(source) ||
    LOCAL_TEST_TEXT_HINT.test(fullText);
  if (!inScope) return '';
  const hits = new Set();
  for (const [pattern, label] of LOCAL_TEST_PHRASES) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      if (!isNegatedAt(source, match.index)) {
        hits.add(label);
        break;
      }
    }
  }
  FULL_CMD_PATTERN.lastIndex = 0;
  for (const match of source.matchAll(FULL_CMD_PATTERN)) {
    if (isNegatedAt(source, match.index)) continue;
    const isVitest = match[1].toLowerCase().startsWith('vitest');
    const tail = source.slice(match.index + match[0].length);
    if (!hasCommandTarget(isVitest ? 'vitest' : 'playwright', tail)) {
      hits.add(isVitest ? '全量 vitest run' : '全量 playwright test');
    }
  }
  if (hits.size === 0) return '';
  return `${LOCAL_TEST_INCREMENTAL_ERROR}（命中「${[...hits].join('」「')}」）`;
}

export async function checkToneCard(text, options = {}) {
  const incrementalProblem = checkLocalTestCardText(text, options);
  if (incrementalProblem !== '') {
    if (typeof options.checker === 'function') {
      const custom = normalize(await options.checker(text));
      return normalize({
        ok: false,
        skipped: false,
        problems: [incrementalProblem, ...custom.problems],
        reason: custom.reason,
      });
    }
    return normalize({
      ok: false,
      skipped: false,
      problems: [incrementalProblem],
      reason: '',
    });
  }
  if (typeof options.checker === 'function') {
    return normalize(await options.checker(text));
  }
  const scriptPath = configuredScriptPath(options);
  if (scriptPath === '') {
    return normalize({
      ok: true,
      skipped: true,
      problems: [],
      reason:
        '没配置口吻检查脚本，本次跳过；可设置 FENG_TONE_CHECK_SCRIPT 或派活时传 toneCheckScript。',
    });
  }
  const result = await runScriptCheck(scriptPath, text, options.deps);
  return normalize(result);
}
