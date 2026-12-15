import type { MagpieAgentFs } from './files.mjs';

export declare const FENG_SETTINGS_FILE: '设置.json';
export declare const SNAPSHOT_FILE: '风设置快照.json';
export declare const WATCH_INTERVAL_MS: number;
export type FengModelSnapshot = Readonly<Record<string, string | boolean | null>>;
export declare function fengSettingsPath(fengHome: string): string;
export declare function modelSnapshotOf(text: string): FengModelSnapshot | null;
export declare function describeModelChange(
  previous: FengModelSnapshot | null | undefined,
  next: FengModelSnapshot | null | undefined,
): string[];
export declare function migratedSettingsText(text: string): string | null;
export declare function createFengSettingsGuard(options: {
  readonly fs: Pick<MagpieAgentFs, 'exists' | 'readText' | 'writeTextAtomic'>;
  readonly dataFs?: Pick<MagpieAgentFs, 'exists' | 'readText' | 'writeTextAtomic'>;
  readonly snapshotPath?: string;
  readonly fengHome: string;
  readonly log: (level: 'info' | 'warn', message: string) => void;
}): { check(): Promise<void> };
