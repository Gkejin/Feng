// 覆盖：plugins/dispatch plugins/memory plugins/memory/client/ui apps/ui/src/components/status apps/知识库
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';

/**
 * 从 GitHub 下风、手里已经有自己 Ai-Memory 的新用户：「数据\我的」里本来就有东西，第一次打开就认出并接上。
 * 记忆页看得到规则和技能，资料库找得到笔记，派活第一条带着这里的通用记忆；「我的」里的文件和提交记录一个不变。
 */

function write(root: string, path: string, text: string): void {
  const full = join(root, ...path.split('/'));
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text, 'utf8');
}

/** 每份文件（含 .git 里的）的内容指纹：第一次打开前后比一遍，证明应用一个字都没写进「我的」。 */
function fingerprint(root: string): string[] {
  const rows: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      // git 每次读状态都会刷新索引文件的时间戳，内容指纹不看它。
      else if (relative(root, full) !== join('.git', 'index')) {
        const digest = createHash('sha256').update(readFileSync(full)).digest('hex');
        rows.push(`${relative(root, full)} ${digest}`);
      }
    }
  };
  walk(root);
  return rows.sort();
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', ...args],
    { cwd, encoding: 'utf8' },
  ).trim();
}

test('带着自己数据的新用户：第一次打开就接上「我的」，里面的文件和提交记录一个不变', async () => {
  test.setTimeout(240_000);
  const dataDir = mkdtempSync(join(tmpdir(), 'feng-own-memory-'));
  try {
    const mine = join(dataDir, '我的');
    write(mine, '通用记忆.md', '# 通用记忆\n\n先说结论，再讲原因。\n');
    write(mine, '记忆/写代码.md', '# 写代码\n\n改完先跑检查。\n');
    write(
      mine,
      '技能/周报/SKILL.md',
      [
        '---',
        'name: weekly',
        'description: 每周五把做完的事列成周报',
        '---',
        '',
        '# 周报',
        '',
      ].join('\n'),
    );
    write(mine, '项目/风/派活.md', '# 派活笔记\n\n派活先看任务中心。\n');
    git(mine, ['init', '-q', '-b', 'main']);
    git(mine, ['add', '-A']);
    git(mine, ['commit', '-q', '-m', '我自己的记忆']);
    const head = git(mine, ['rev-parse', 'HEAD']);
    const before = fingerprint(mine);

    const launched = await launchApp({
      useTempDataDir: false,
      env: { FENG_DATA_DIR: dataDir, FENG_FIRST_RUN: '1' },
    });
    try {
      const { electronApp, page } = launched;
      await setWindowWidth(electronApp, 1440);

      // 设置自己接到「我的」：规则、知识目录都指过去，新对话带上规则。
      const settingsValue = async (key: string): Promise<unknown> =>
        (await page.evaluate(() => window.fengApp.getSettings())).values[key];
      await expect.poll(() => settingsValue('memory.rulesPath'), { timeout: 60_000 }).toBeTruthy();
      const same = (value: unknown): boolean =>
        typeof value === 'string' && realpathSync.native(value) === realpathSync.native(mine);
      expect(same(await settingsValue('memory.rulesPath'))).toBe(true);
      expect(same(await settingsValue('knowledge.directory'))).toBe(true);
      expect(await settingsValue('memory.loadRules')).toBe(true);

      // 记忆页：规则和技能都列出来。
      await page.getByTestId('open-memory-page').click();
      await expect(
        page.getByTestId('memory-rule-item').filter({ hasText: '写代码' }),
      ).toBeVisible();
      await expect(page.getByTestId('memory-skill-item').filter({ hasText: '周报' })).toBeVisible();
      await expect(page.getByTestId('memory-load-rules')).toBeChecked();
      // 分类和记忆文件夹同名：「记忆」单独一格；项目按项目分组、默认收起，点开才看见里面的文件。
      await expect(
        page.getByTestId('memory-dir-记忆').getByTestId('memory-rule-item'),
      ).not.toHaveCount(0);
      const project = page.locator('.memory-project-group').filter({ hasText: '风' });
      await expect(project.locator('summary')).toContainText('1 份');
      await project.locator('summary').click();
      await project.getByTestId('memory-page-file').filter({ hasText: '派活.md' }).click();
      await expect(page.locator('.memory-sheet-head p')).toHaveText('项目 · 项目/风/派活.md');
      await page.getByTestId('memory-back').click();

      // 资料库：笔记扫得到。
      await page.getByTestId('open-page-knowledge-main').click();
      const panel = page.getByTestId('knowledge-center');
      await panel.getByRole('button', { name: '刷新资料' }).click();
      // 资料库命令按 requestId 认领回执，刷新后要拿到这次扫到的自己的笔记。
      await expect(panel.getByRole('button', { name: '派活笔记' })).toBeVisible();
      await expect(panel.getByRole('button', { name: '复制为任务' }).first()).toBeVisible();
      await page.getByTestId('plugin-page-back').click();

      // 派活给成员：新对话的第一条带着「我的」通用记忆；同一条对话接着派的活不再带一遍。
      const logFile = join(dataDir, '假成员收到的话.jsonl');
      // 386172f 起点名的成员要在派活规则的名单里才派：先把假成员登记进去。
      await page.evaluate(async () => {
        await (
          window as unknown as {
            fengApp: { dispatchRulesCommand(value: Record<string, unknown>): Promise<unknown> };
          }
        ).fengApp.dispatchRulesCommand({
          op: 'set',
          data: {
            members: [
              {
                memberId: 'fake-member',
                enabled: true,
                tags: [],
                // 第一件派出去后还算在跑、占着名额：上限 1 时同一条对话的第二件会排队，名额给够。
                maxConcurrent: 4,
                keepSession: true,
                modelSelectable: false,
              },
            ],
            defaultMemberOrder: ['fake-member'],
          },
        });
      });
      const dispatchTask = async (taskId: string, text: string): Promise<void> => {
        await page.evaluate(
          async (payload) => {
            await (
              window as unknown as {
                fengApp: { dispatchCommand(value: Record<string, unknown>): Promise<unknown> };
              }
            ).fengApp.dispatchCommand(payload);
          },
          {
            op: 'dispatch',
            taskId,
            title: '核对规则',
            text,
            memberId: 'fake-member',
            sessionId: 'own-memory-session',
            logFile,
          },
        );
      };
      const received = (): { text: string }[] =>
        existsSync(logFile)
          ? readFileSync(logFile, 'utf8')
              .split('\n')
              .filter((line) => line.trim() !== '')
              .map((line) => JSON.parse(line) as { text: string })
          : [];
      await dispatchTask('own-memory-1', '第一件：列出今天的事');
      await expect.poll(() => received().length, { timeout: 60_000 }).toBe(1);
      expect(received()[0]?.text).toContain('先说结论，再讲原因。');
      expect(received()[0]?.text).toContain('第一件：列出今天的事');
      await dispatchTask('own-memory-2', '第二件：接着写周报');
      await expect.poll(() => received().length, { timeout: 60_000 }).toBe(2);
      expect(received()[1]?.text).toContain('第二件：接着写周报');
      expect(received()[1]?.text).not.toContain('先说结论，再讲原因。');
    } finally {
      await launched.electronApp.close();
    }

    expect(fingerprint(mine)).toEqual(before);
    expect(git(mine, ['rev-parse', 'HEAD'])).toBe(head);
    expect(git(mine, ['status', '--porcelain'])).toBe('');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
