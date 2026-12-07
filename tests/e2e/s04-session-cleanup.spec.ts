// 覆盖：plugins/session-cleanup
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp, reviewShots } from './helpers/appWindow';

const CLEAN_SCRIPT = join(
  process.cwd(),
  'plugins',
  'session-cleanup',
  'scripts',
  '清理辅助蜂群会话.cjs',
);

/**
 * 回收站换成临时目录（清理脚本认 PAI_CLEAN_TRASH）：e2e 不往真回收站里塞东西，
 * 测试的东西不混进用户的回收站。
 */
function trashHas(trash: string, name: string): boolean {
  return existsSync(trash) && readdirSync(trash).some((entry) => entry.startsWith(name));
}

test('S04：清理帮手对话只列风与 Marvis，单选和批量都进回收站', async () => {
  test.setTimeout(300_000);
  const stamp = String(Date.now());
  const root = mkdtempSync(join(tmpdir(), 's04-cleanup-'));
  const fengDir = join(root, 'feng');
  const home = join(root, 'home');
  const marvisUser = join(root, 'marvis-user');
  const ledger = join(root, 'ledger');
  const receipts = join(root, 'receipts');
  const temp = join(root, 'temp');
  const trash = join(root, 'trash');
  for (const dir of [fengDir, join(home, '.claude'), marvisUser, ledger, receipts, temp]) {
    mkdirSync(dir, { recursive: true });
  }
  const names = [
    's04-feng-a-' + stamp + '.jsonl',
    's04-feng-b-' + stamp + '.jsonl',
    's04-feng-c-' + stamp + '.jsonl',
  ];
  // 群里跟风聊天留下的会话没登记，不进清理集合；也改到 8 天前，验它不会被清掉
  const chatName = 's04-feng-chat-' + stamp + '.jsonl';
  // 清理脚本只删 7 天以前的对话：前两条改到 8 天前，第三条留在 3 小时前，验「选了却留着」写原因
  for (const [index, name] of names.entries()) {
    const file = join(fengDir, name);
    writeFileSync(file, JSON.stringify({ at: '2026-01-01 00:00' }) + '\n');
    const hours = index < 2 ? 8 * 24 : 3;
    const old = new Date(Date.now() - hours * 60 * 60 * 1000);
    utimesSync(file, old, old);
  }
  const chatFile = join(fengDir, chatName);
  writeFileSync(chatFile, JSON.stringify({ at: '2026-01-01 00:00' }) + '\n');
  const chatOld = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  utimesSync(chatFile, chatOld, chatOld);
  const claudeName = 's04-claude-' + stamp;
  const marvisName = 's04-marvis-' + stamp;
  writeFileSync(join(home, '.claude', claudeName), '{}\n');
  const registry = join(root, 'registry.json');
  writeFileSync(
    registry,
    JSON.stringify({
      [names[0]!.replace('.jsonl', '')]: { cli: '风', cwd: fengDir, at: '2026-01-01 00:00' },
      [names[1]!.replace('.jsonl', '')]: { cli: '风', cwd: fengDir, at: '2026-01-01 00:00' },
      [names[2]!.replace('.jsonl', '')]: { cli: '风', cwd: fengDir, at: '2026-01-01 00:00' },
      [claudeName]: { cli: 'claude', cwd: join(home, '.claude'), at: '2026-01-01 00:00' },
      [marvisName]: { cli: 'marvis', cwd: marvisUser, at: '2026-01-01 00:00' },
    }),
  );
  const marvisScript = join(root, 'fake-marvis.cjs');
  writeFileSync(
    marvisScript,
    `if (process.argv.includes('--list-convs')) {
  process.stdout.write(JSON.stringify({ ok: true, convs: [{ id: '${marvisName}', status: 'completed' }] }));
} else if (process.argv.includes('--delete')) {
  process.stdout.write('{}');
}
`,
  );
  writeFileSync(join(root, 'queue.json'), '[]');

  let electronApp: Awaited<ReturnType<typeof launchApp>>['electronApp'] | undefined;
  try {
    const launched = await launchApp({
      env: {
        PAI_CLEAN_HOME: home,
        PAI_CLEAN_FENG: fengDir,
        PAI_CLEAN_REGISTRY: registry,
        PAI_CLEAN_MARVIS: marvisScript,
        PAI_CLEAN_MARVIS_USER: marvisUser,
        PAI_CLEAN_LEDGER_ROOT: ledger,
        PAI_CLEAN_QUEUE: join(root, 'queue.json'),
        PAI_CLEAN_RECEIPTS: receipts,
        PAI_CLEAN_TEMP: temp,
        PAI_CLEAN_SCRIPT: CLEAN_SCRIPT,
        PAI_CLEAN_TRASH: trash,
      },
    });
    electronApp = launched.electronApp;
    const page = launched.page;
    const pluginData = join(launched.dataDir ?? root, 'session-cleanup');
    mkdirSync(pluginData, { recursive: true });
    writeFileSync(join(pluginData, '设置.json'), JSON.stringify({ script: CLEAN_SCRIPT }));

    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    const section = page.getByTestId('s04-session-cleanup');
    await expect(section).toBeVisible();
    await expect(page.getByTestId('s04-session-row')).toHaveCount(4);
    await expect(page.getByTestId('s04-count')).toHaveText('共 4 条');
    // Claude 的对话和没登记的风群聊会话根本不进列表，也就不会被选中、被清理。
    await expect(section.getByText(claudeName)).toHaveCount(0);
    await expect(section.getByText(chatName.replace('.jsonl', ''))).toHaveCount(0);
    await expect(section.getByTestId('s04-session-cli').filter({ hasText: 'Marvis' })).toHaveCount(
      1,
    );
    // 最后活动时间只写本地时间，不露 ISO 原样。
    const when = page.getByTestId('s04-session-time').first();
    await expect(when).toHaveText(/^(今天 \d{2}:\d{2}|\d{2}-\d{2} \d{2}:\d{2})$/);
    await expect(when).not.toContainText('T');
    // 大小只写 KB / MB，0 写「空」。
    await expect(page.getByTestId('s04-session-size').first()).toHaveText(
      /^(\d+ KB|\d+(\.\d)? MB|空)$/,
    );

    // 截图开关只认 CAPTURE_UI_SHOTS：平时跑用例不拍；拍的话浅深两色 × 1280、1024 各一张
    const shots = (stage: string): Promise<void> =>
      reviewShots({
        electronApp: electronApp!,
        page,
        screen: 'S04',
        subject: '辅助蜂群对话-' + stage,
        arrange: async () => {
          await page
            .getByTestId('s04-session-cleanup')
            .evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
        },
      });
    await shots('列表');

    // 单选：只勾风的第一条，清掉后原位置没了、回收站里有。
    const first = page.getByTestId('s04-session-row').first();
    await expect(first.getByText('风')).toBeVisible();
    await first.locator('input[type=checkbox]').check();
    await expect(page.getByTestId('s04-clean-selected')).toHaveText('清理选中的 1 条');
    await page.getByTestId('s04-clean-selected').click();
    await expect(page.getByTestId('s04-cleaned')).toHaveText(
      '清理了 1 条：文件移到了电脑的回收站，能从那里还原；Marvis 对话由 Marvis 自己删，不能还原',
    );
    await expect.poll(() => existsSync(join(fengDir, names[0]!))).toBe(false);
    await expect.poll(() => trashHas(trash, names[0]!)).toBe(true);
    await expect(page.getByTestId('s04-session-row')).toHaveCount(3);
    await expect(page.getByTestId('s04-count')).toHaveText('共 3 条');
    await expect(section.getByText(claudeName)).toHaveCount(0);

    // 批量：全选剩下三条；8 天前的风对话和 Marvis 对话清掉，3 小时前的那条留着并写原因；Claude 的原文件还在。
    await expect(page.getByTestId('s04-clean-selected')).toHaveText('清理选中的');
    await page.getByTestId('s04-select-all').click();
    await expect(page.getByTestId('s04-clean-selected')).toHaveText('清理选中的 3 条');
    await shots('选中几条');
    await page.getByTestId('s04-clean-selected').click();
    await expect(page.getByTestId('s04-cleaned')).toHaveText(
      '清理了 2 条：文件移到了电脑的回收站，能从那里还原；Marvis 对话由 Marvis 自己删，不能还原',
    );
    await expect.poll(() => existsSync(join(fengDir, names[1]!))).toBe(false);
    await expect.poll(() => trashHas(trash, names[1]!)).toBe(true);
    const kept = page.getByTestId('s04-kept');
    await expect(kept).toContainText('有 1 条按清理规则留下了：');
    await expect(kept).toContainText(/「风」.+的对话：不到 7 天/);
    await expect(kept).not.toContainText(names[2]!.replace('.jsonl', ''));
    expect(existsSync(join(fengDir, names[2]!))).toBe(true);
    // 没登记的风群聊会话既没进列表，也没被自动清理碰到
    expect(existsSync(chatFile)).toBe(true);
    expect(trashHas(trash, chatName)).toBe(false);
    await expect.poll(() => existsSync(join(home, '.claude', claudeName))).toBe(true);
    await shots('清理后');
  } finally {
    if (electronApp) await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('S04：清理脚本跑不起来时，组底红字写原因，不只是没反应', async () => {
  const root = mkdtempSync(join(tmpdir(), 's04-broken-'));
  const { electronApp, page } = await launchApp({
    env: { PAI_CLEAN_SCRIPT: join(root, '没有这个脚本.cjs'), PAI_CLEAN_TRASH: join(root, 'trash') },
  });
  try {
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    const error = page.getByTestId('s04-error');
    await expect(error).toContainText(/^没能读到帮手对话列表：自动清理没能完成（原因：/);
    // 只写一行，不把整段堆栈放到设置页上
    expect((await error.innerText()).includes('\n')).toBe(false);
  } finally {
    await electronApp.close();
    rmSync(root, { recursive: true, force: true });
  }
});
