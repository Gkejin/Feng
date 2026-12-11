/**
 * 台账跑的逐条结果：每个用例跑完同步追加一行 JSON，收尾报错、工作进程崩了也丢不了已跑完的结果。
 * 文件由 FENG_E2E_LEDGER_JSONL 给（台账跑时设），config/playwright.config.ts 只在设了它时才挂这个 reporter。
 * 台账读它以它为准，JSON 报告只补它没有的那些。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import process from 'node:process';

const ENV_KEY = 'FENG_E2E_LEDGER_JSONL';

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

  onBegin(config) {
    this.rootDir = String(config?.rootDir ?? '');
  }

  onTestEnd(test, result) {
    if (this.file === '') return;
    const line = JSON.stringify({
      file: specFileOf(this.rootDir, String(test?.location?.file ?? '')),
      status: String(result?.status ?? ''),
    });
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      appendFileSync(this.file, line + '\n');
    } catch {
      // 记不下就靠 JSON 报告兜底，别把跑测试本身搞崩。
    }
  }
}
