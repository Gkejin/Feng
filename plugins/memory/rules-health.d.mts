export interface RuleHealthDocument {
  readonly path: string;
  readonly content: string;
}

export interface RuleHealthLocation {
  readonly file: string;
  readonly line: number;
}

export interface RuleHealthIssue {
  readonly code:
    'memory-rule-duplicate-sentence' | 'memory-rule-broken-reference' | 'memory-rule-conflict';
  readonly severity: 'warning';
  readonly message: string;
  readonly location: RuleHealthLocation;
  readonly locations?: readonly RuleHealthLocation[];
}

export declare function checkRuleDocuments(
  documents: readonly RuleHealthDocument[],
  exists: (path: string) => boolean | Promise<boolean>,
  options?: {
    readonly locationLimit?: number;
    /** 记忆仓库根目录第一层的名字，用来认没写成链接的仓库内路径。 */
    readonly rootEntries?: readonly string[];
    /** 记忆面板里的记忆块：只拿来和规则对矛盾，不查重复句和断链。 */
    readonly blockDocuments?: readonly RuleHealthDocument[];
  },
): Promise<RuleHealthIssue[]>;
