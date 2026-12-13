import { renameSync, rmSync, writeFileSync } from 'node:fs';
import type { StartupFailure, StartupStage } from '@feng/contracts';
import { parseErrorLocation } from './startup-stage';

/**
 * 握手之后出错的失败记录：放在启动阶段文件同目录（阶段文件那时已经删了，只能另写一份）。
 * 壳 apps/shell/src/daemon.ts 按同一个名字读它，两处同值，改一边就得改另一边。
 */
export const STARTUP_FAILURE_FILE_NAME = '启动失败.json';

/** 失败详情：哪一步、什么错、出错的文件和行，形状照启动阶段文件里那份（StartupFailure）。 */
export function buildStartupFailure(stage: StartupStage, error: unknown): StartupFailure {
  const location = parseErrorLocation(error instanceof Error ? error.stack : undefined);
  return {
    stage,
    message: error instanceof Error ? error.message : String(error),
    ...location,
  };
}

/** 失败记录小、写入要原子：先写临时文件再改名，壳不会读到半份 JSON；写不成也不能把退出挡掉。 */
export function writeStartupFailure(filePath: string, stage: StartupStage, error: unknown): void {
  const tempPath = `${filePath}.tmp-${process.pid}`;
  try {
    writeFileSync(tempPath, `${JSON.stringify(buildStartupFailure(stage, error))}\n`, 'utf8');
    renameSync(tempPath, filePath);
  } catch {
    rmSync(tempPath, { force: true });
  }
}

/** 删掉旧的失败记录：这一趟已经握手、或下一趟已经起来，就不该留旧原因骗壳。删不掉不挡启动。 */
export function clearStartupFailure(filePath: string): void {
  try {
    rmSync(filePath, { force: true });
  } catch {
    // 删不掉的旧记录只是多读一次，不影响握手和关停。
  }
}
