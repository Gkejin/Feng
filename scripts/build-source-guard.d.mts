export interface SourceGuardDeps {
  git(args: string[]): string;
  readFile(path: string): string | Uint8Array;
}

export interface SourceSnapshot {
  /** HEAD 提交号；git 帮手取不到时是空串。 */
  head: string;
  /** git status --porcelain --untracked-files=all 的原始状态文本。 */
  status: string;
  /** 未提交文件路径到内容 sha1 的映射。 */
  files: Readonly<Record<string, string>>;
}

export function sourceSnapshot(deps: SourceGuardDeps): SourceSnapshot;

/** tests/、docs/ 和单测文件（*.test.ts、*.test.tsx、*.test.mjs、*.test.js）不算改动。 */
export function sourceChangesDuring(
  before: SourceSnapshot,
  after: SourceSnapshot,
  changedBetween?: string[],
): string[];
