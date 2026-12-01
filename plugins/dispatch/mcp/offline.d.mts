/** 离线时能记下、等风打开再补写的动作。 */
export const JOURNAL_ACTIONS: readonly string[];
/** 只读读出任务中心：库不在、表不在都当空。 */
export function readTaskCenter(settingsDir: string): {
  tasks: Record<string, unknown>[];
  paused: boolean;
};
/** 还没补写进去的那几条。 */
export function readJournal(settingsDir: string): Record<string, unknown>[];
/** 风没开时的任务中心桥：看走只读库，改记进待写文件。 */
export function createOfflineBridge(
  dataDir: string,
  now?: () => number,
): { sendCommand: (command: unknown) => Promise<unknown> };
