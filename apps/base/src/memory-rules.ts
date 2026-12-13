import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CORE_MEMORY_PATHS } from '@feng/contracts';

/** 规则文件最多读这么多字节，超过的截断并在正文里注明。 */
export const MAX_RULES_BYTES = 256 * 1024;

/** 读规则要用到的两样文件操作；测试换成假的。 */
export interface RulesFileSystem {
  isDirectory(path: string): boolean;
  readBytes(path: string): Uint8Array;
}

const realFileSystem: RulesFileSystem = {
  isDirectory: (path) => statSync(path).isDirectory(),
  readBytes: (path) => readFileSync(path),
};

/** 读规则的结果：正文，加上读不到/要转码/被截断时要让用户知道的问题。 */
export interface RulesTextResult {
  text: string;
  problem?: string;
  /** 实际读到的那份文件的绝对路径；没读到就不带。 */
  path?: string;
}

function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 按 BOM 和解码结果认编码：UTF-16 按 BOM 解，UTF-8 解乱了再按 gb18030 试，仍乱就请另存为 UTF-8。 */
function decodeRuleBytes(bytes: Uint8Array): RulesTextResult {
  let body = bytes;
  // 去 UTF-8 BOM。
  if (body.length >= 3 && body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) {
    body = body.subarray(3);
  }
  // UTF-16 BOM 有小端、大端两种，按对应的解码器解，并把 BOM 本身去掉。
  if (body.length >= 2 && body[0] === 0xff && body[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(body.subarray(2)) };
  }
  if (body.length >= 2 && body[0] === 0xfe && body[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(body.subarray(2)) };
  }
  // 正常按 UTF-8 解，没有替换字符就是干净的 UTF-8。
  const utf8 = new TextDecoder('utf-8').decode(body);
  if (!utf8.includes('\ufffd')) return { text: utf8 };
  // UTF-8 解出替换字符：可能是 GBK/GB18030，再按 gb18030 试一次。
  let gb: string;
  try {
    gb = new TextDecoder('gb18030').decode(body);
  } catch {
    return { text: utf8, problem: '请另存为 UTF-8' };
  }
  if (gb.includes('\ufffd')) return { text: gb, problem: '请另存为 UTF-8' };
  return { text: gb };
}

function readOne(path: string, fs: RulesFileSystem): RulesTextResult {
  const bytes = fs.readBytes(path);
  let { text, problem } = decodeRuleBytes(bytes);
  if (bytes.length > MAX_RULES_BYTES) {
    text = text.slice(0, MAX_RULES_BYTES) + '\n\n[规则超过 256KB，已截断，请精简。]';
    problem = problem ? problem + '；规则超过 256KB，已截断' : '规则超过 256KB，已截断';
  }
  const result: RulesTextResult = { text, path: resolve(path) };
  if (problem !== undefined) result.problem = problem;
  return result;
}

/**
 * 「加载记忆规则」带进新对话的规则正文，连读取时的问题一起给出。
 * 设置里的规则路径可以是一份文件，也可以是「我的」这样的记忆文件夹：
 * 文件就读它；文件夹先读「记忆/通用记忆.md」，没有再读最外层的通用记忆.md。
 * 超过 256KB 截断并注明；去掉 UTF-8 BOM；认得 UTF-16、GBK/GB18030，转不了就提示另存为 UTF-8；
 * 读不到给原因，不静默给空串。
 */
export function readRulesTextDetailed(
  path: string,
  fs: RulesFileSystem = realFileSystem,
): RulesTextResult {
  if (path === '') return { text: '', problem: '规则路径为空' };
  try {
    const target = resolve(path);
    const candidates = fs.isDirectory(target)
      ? CORE_MEMORY_PATHS.map((relative) => join(target, ...relative.split('/')))
      : [target];
    let reason = '';
    for (const candidate of candidates) {
      try {
        return readOne(candidate, fs);
      } catch (err) {
        reason = reasonOf(err);
      }
    }
    return { text: '', problem: '读不到规则文件：' + reason };
  } catch (err) {
    return { text: '', problem: '读不到规则文件：' + reasonOf(err) };
  }
}

/** 旧接口：只取正文，现有调用方不用改；要看读不到/要转码/截断的原因请用 readRulesTextDetailed。 */
export function readRulesText(path: string, fs: RulesFileSystem = realFileSystem): string {
  return readRulesTextDetailed(path, fs).text;
}
