/**
 * 台账跑的逐条结果：每个用例跑完同步追加一行 JSON，收尾报错、工作进程崩了也丢不了已跑完的结果。
 * 文件由 FENG_E2E_LEDGER_JSONL 给（台账跑时设），台账读它以它为准，JSON 报告只补它没有的那些。
 * 没设它就是直接跑的 npx playwright test：逐条结果留在内存里，收尾按 HEAD 算指纹自己记进测过账本
 * （scripts/e2e-ledger.mjs 的 recordDirectRun），不用记得改走「跑」。只跑了一部分用例的
 * （-g、--grep、文件:行、--last-failed、--only-changed）、更新截图基线的、只列用例的、云端的都不记，见 directSkipReason。
 *
 * 每个文件先写一行 plan（这个文件的计划用例数）：只跑了一两条就半途退出时，
 * 逐条结果里全是 passed 也会因为条数不够判成「没跑完」，不记过、触发重跑（2026-12-11 t2141）。
 *
 * 每条带用例编号 testId 和第几次重试 retry：云端 retries 为 1，同一条用例失败后重跑一次会写两行，
 * 汇总时同一用例只认最后一次（scripts/e2e-ledger.mjs 的 resultsFromJsonl），重试才过的不算没过（复审 R19）。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import process from 'node:process';

const ENV_KEY = 'FENG_E2E_LEDGER_JSONL';

/**
 * 直接跑时这一次该不该记账：回不记的原因，该记回空串。
 * 只跑了一个文件里的几条（-g、文件:行）时，onBegin 拿到的计划数也只有这几条，会被当成整套跑完记过，所以不记。
 * 云端（CI=true）由全量检查设逐条文件、本机「云端并入」记，不在云端机器上写账本。
 */
export function directSkipReason(argv = process.argv, env = process.env) {
  if (String(env?.['CI'] ?? '') === 'true') return '云端跑';
  for (const raw of argv.slice(2)) {
    const arg = String(raw);
    const flag = arg.split('=')[0];
    if (['-g', '--grep', '--grep-invert', '--last-failed', '--only-changed'].includes(flag))
      return '只跑了部分用例（' + flag + '）';
    if (flag === '-u' || flag === '--update-snapshots') return '在更新截图基线';
    if (flag === '--list') return '只列用例';
    if (/\.[cm]?[jt]sx?:\d+(:\d+)?$/u.test(arg)) return '只跑了文件里的某几行（' + arg + '）';
  }
  return '';
}
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

/** 用例所在文件按仓库根相对路径给（tests/e2e/…），和账本里记的套名一个口径。
 * 不按 config.rootDir 拼相对路径：这台机器上 rootDir 是 testDir（tests/e2e），
 * 从它上级拼出来是 e2e/xxx.spec.ts，账本一套都对不上（2026-12-11 副本跑 6 组结果全丢就是这么来的）。
 */
export function specFileOf(rootDir, file) {
  const abs = isAbsolute(file) ? file : resolve(rootDir, file);
  const normalized = abs.replaceAll('\\', '/');
  const at = normalized.lastIndexOf('/tests/e2e/');
  if (at >= 0) return normalized.slice(at + 1);
  return relative(dirname(rootDir), abs).replaceAll('\\', '/');
}

export default class LedgerReporter {
  /** options 是配置里给的第二项；root、argv 只给单测换账本所在的仓库根和命令行。 */
  constructor(options = {}) {
    this.file = String(process.env[ENV_KEY] ?? '');
    this.rootDir = '';
    this.root = typeof options?.root === 'string' ? options.root : repoRoot;
    this.argv = Array.isArray(options?.argv) ? options.argv : process.argv;
    // 直接跑时逐条结果先留在内存里，收尾一并记账。
    this.lines = [];
  }

  writeEntry(entry) {
    const line = JSON.stringify(entry);
    if (this.file === '') {
      this.lines.push(line);
      return;
    }
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      appendFileSync(this.file, line + '\n');
    } catch {
      // 记不下就靠 JSON 报告兜底，别把跑测试本身搞崩。
    }
  }

  /** suite 是 Playwright onBegin 的第二参数，含所有 project / 文件 / 用例；按文件数出计划用例数。 */
  onBegin(config, suite) {
    this.rootDir = String(config?.rootDir ?? '');
    // 端到端输出在这轮自己的目录里；直接 playwright 跑也打得出路径，交回能引用。
    const raw = String(config?.outputDir ?? '').replaceAll('\\', '/');
    const outputDir = raw.startsWith('./')
      ? resolve(repoRoot, raw)
      : resolve(repoRoot, '.cache', raw);
    process.stdout.write('\n[e2e 输出目录] ' + outputDir.replaceAll('\\', '/') + '\n');
    const planned = new Map();
    const visit = (node) => {
      if (node === null || typeof node !== 'object') return;
      const tests = Array.isArray(node.tests)
        ? node.tests
        : (node.specs ?? []).flatMap((spec) => spec?.tests ?? []);
      for (const test of tests) {
        const file = specFileOf(this.rootDir, String(test?.location?.file ?? ''));
        if (file === '') continue;
        planned.set(file, (planned.get(file) ?? 0) + 1);
      }
      for (const child of node.suites ?? []) visit(child);
    };
    visit(suite);
    for (const [file, count] of planned) this.writeEntry({ kind: 'plan', file, planned: count });
  }

  onTestEnd(test, result) {
    this.writeEntry({
      kind: 'test',
      file: specFileOf(this.rootDir, String(test?.location?.file ?? '')),
      testId: String(test?.id ?? ''),
      retry: Number(result?.retry ?? 0) || 0,
      status: String(result?.status ?? ''),
    });
  }

  /** 直接跑的收尾：记进测过账本。记账出错只打一行，不改这次跑测试的结果。 */
  async onEnd() {
    if (this.file !== '') return;
    const skip = directSkipReason(this.argv);
    if (skip !== '') {
      process.stdout.write('[测过账本] ' + skip + '，这次不记账\n');
      return;
    }
    if (this.lines.length === 0) return;
    try {
      const ledgerUrl = new URL('scripts/e2e-ledger.mjs', pathToFileURL(repoRoot)).href;
      const { recordDirectRun } = await import(ledgerUrl);
      const written = recordDirectRun(this.root, this.lines.join('\n'));
      const specs = Object.entries(written);
      const failed = specs.filter(([, e]) => e.result !== '过').length;
      process.stdout.write(
        '[测过账本] 直接跑的结果已记账 ' +
          specs.length +
          ' 套：过 ' +
          (specs.length - failed) +
          '，没过 ' +
          failed +
          '\n',
      );
    } catch (error) {
      process.stdout.write(
        '[测过账本] 记账没成：' + (error instanceof Error ? error.message : String(error)) + '\n',
      );
    }
  }
}
