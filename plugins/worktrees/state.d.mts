export function configureStateDeps(deps: {
  readonly exists: (path: string) => boolean | Promise<boolean>;
}): void;

export function reconcileRecords<
  T extends { readonly worktreePath: string; readonly status: string },
>(
  records: readonly T[],
  gitWorktrees: readonly { readonly path: string; readonly prunable: boolean }[],
  caseInsensitive?: boolean,
  exists?: (path: string) => boolean,
): readonly (T & { readonly status: string })[];
export function formatErrors(
  errors: readonly { readonly step: string; readonly message: string }[],
): string;
