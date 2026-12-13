export interface CopyTreeOptions {
  readonly filter?: (source: string) => boolean;
}

export function copyTree(from: string, to: string, options?: CopyTreeOptions): void;
