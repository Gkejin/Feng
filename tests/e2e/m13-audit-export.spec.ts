// 覆盖：plugins/dispatch apps/ui/src/components/status
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './helpers/appWindow';

type TestWindow = Window & {
  fengApp: Window['fengApp'] & {
    approvalCommand(payload: Record<string, unknown>): Promise<unknown>;
    queryAudit(taskId?: string): Promise<readonly Record<string, unknown>[]>;
  };
};

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const EXPORT_SCRIPT = join(REPO_ROOT, 'scripts/audit-export.mjs');
const VERIFY_SCRIPT = join(REPO_ROOT, 'scripts/audit-verify.mjs');

const SESSION_ID = 'm13-export-session';
const TASK_ID = 'm13-export-task';
const APPROVAL_ID = 'ap-m13-export';
const MEMBER_ID = '假成员-小王';
const APPROVER = '用户';
const FILE_NAMES = ['甲.txt', '乙.txt', '丙.txt'] as const;

async function approval(page: Page, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async (command) => {
    await (window as unknown as TestWindow).fengApp.approvalCommand(command);
  }, payload);
}

async function audit(page: Page, taskId: string): Promise<readonly Record<string, unknown>[]> {
  return page.evaluate(
    async (id) => (window as unknown as TestWindow).fengApp.queryAudit(id),
    taskId,
  );
}

/**
 * M13 审计导出 e2e：一个假成员申请删除 3 个文件并获批，关掉应用后导出审计表，
 * 用来证明导出文本能同时回答「谁删的、几点删的、谁批的、删了哪 3 个文件」。
 */
test('M13 审计导出：3 个文件删除的申请人、时间、批准人都在导出文本里', async () => {
  const launched = await launchApp();
  const { electronApp, page } = launched;
  const dataDir = launched.dataDir;
  if (dataDir === undefined) {
    await electronApp.close();
    throw new Error('launchApp 必须用临时数据目录，避免污染真实数据');
  }
  const exportDir = mkdtempSync(join(tmpdir(), 'm13-audit-export-'));
  let closed = false;
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();

    const workCopy = join(dataDir, 'copy');
    const paths = FILE_NAMES.map((name) => join(workCopy, name));
    const card = {
      category: 'delete',
      command: `del ${paths.join(' ')}`,
      paths,
      workCopy,
      reversible: false,
      why: '清理过期文件',
      ifNot: '不删会留垃圾',
      alternative: '移到回收站',
    };

    await approval(page, {
      op: 'dispatch',
      sessionId: SESSION_ID,
      taskId: TASK_ID,
      memberId: MEMBER_ID,
      card,
    });
    await approval(page, {
      op: 'enqueue',
      sessionId: SESSION_ID,
      taskId: TASK_ID,
      approvalId: APPROVAL_ID,
      ...card,
    });
    await approval(page, {
      op: 'approve',
      sessionId: SESSION_ID,
      approvalId: APPROVAL_ID,
      reason: '批准删除',
    });

    // 审批是异步落审计表的，等 approval 行写完再关应用。
    await expect
      .poll(async () =>
        (await audit(page, TASK_ID)).some(
          (row) =>
            row['kind'] === 'approval' &&
            (row['payload'] as Record<string, unknown>)['status'] === 'approved',
        ),
      )
      .toBe(true);
    const rows = await audit(page, TASK_ID);
    const dispatchRow = rows.find((row) => row['kind'] === 'dispatch');
    expect(dispatchRow, '派活行应记录申请人').toBeDefined();
    const deletedAt = Number(dispatchRow?.['createdAt']);
    expect(Number.isFinite(deletedAt), '派活行应带时间戳').toBe(true);
    expect((dispatchRow?.['payload'] as Record<string, unknown> | undefined)?.['memberId']).toBe(
      MEMBER_ID,
    );

    await electronApp.close();
    closed = true;

    const dbPath = join(dataDir, 'settings.db');
    expect(existsSync(dbPath), `设置库应在 ${dbPath}`).toBe(true);
    const outPath = join(exportDir, 'audit-export.jsonl');
    execFileSync(process.execPath, [EXPORT_SCRIPT, '--db', dbPath, '--out', outPath], {
      encoding: 'utf8',
    });
    const text = readFileSync(outPath, 'utf8');

    for (const name of FILE_NAMES) {
      expect(text, `导出文本应包含文件名 ${name}`).toContain(name);
    }
    expect(text, `导出文本应包含申请人 ${MEMBER_ID}`).toContain(MEMBER_ID);
    expect(text, `导出文本应包含删除时间 ${deletedAt}`).toContain(String(deletedAt));
    expect(text, `导出文本应包含批准人 ${APPROVER}`).toContain(APPROVER);

    execFileSync(process.execPath, [VERIFY_SCRIPT, '--db', dbPath], { encoding: 'utf8' });
  } finally {
    if (!closed) {
      await electronApp.close().catch(() => undefined);
    }
    rmSync(exportDir, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});
