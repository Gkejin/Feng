import type { DeliveryArtifact } from '@feng/contracts';

export function collectDelivery(deps: {
  readonly changedFiles: readonly string[];
  readonly addedFiles: readonly string[];
  readonly root: string;
  readonly base: string;
  readonly git: (args: string[]) => Promise<string>;
  readonly size: (path: string) => Promise<number>;
  readonly readText: (path: string) => Promise<string>;
}): Promise<{
  readonly changedFiles: string[];
  readonly artifacts: DeliveryArtifact[];
  readonly diffs: Record<string, string>;
}>;
