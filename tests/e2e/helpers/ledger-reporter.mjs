/**
 * 台账跑的逐条结果：每个用例跑完同步追加一行 JSON，收尾报错、工作进程崩了也丢不了已跑完的结果。
 * 文件由 FENG_E2E_LEDGER_JSONL 给（台账跑时设），config/playwright.config.ts 只在设了它时才挂这个 reporter。
 * 台账读它以它为准，JSON 报告只补它没有的那些。
 *
 * 每个文件先写一行 plan（这个文件的计划用例数）：只跑了一两条就半途退出时，
 * 逐条结果里全是 passed 也会因为条数不够判成「没跑完」，不记过、触发重跑（2026-12-11 t2141）。
 *
 * 每条带用例编号 testId 和第几次重试 retry：云端 retries 为 1，同一条用例失败后重跑一次会写两行，
 * 汇总时同一用例只认最后一次（scripts/e2e-ledger.mjs 的 resultsFromJsonl），重试才过的不算没过（复审 R19）。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';

const ENV_KEY = 'FENG_E2E_LEDGER_JSONL';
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
  constructor() {
    this.file = String(process.env[ENV_KEY] ?? '');
    this.rootDir = '';
  }

  writeEntry(entry) {
    if (this.file === '') return;
    const line = JSON.stringify(entry);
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
}
