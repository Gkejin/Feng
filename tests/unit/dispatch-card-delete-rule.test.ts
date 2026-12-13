import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const mod = (await import(dispatchUrl)) as unknown as {
  cardWithRules: (
    memberId: string,
    card: string,
    task?: { writeScope?: string[]; readOnly?: boolean },
  ) => Promise<string>;
};
const { cardWithRules } = mod;

/** 两份派活固定规矩：真环境那份和仓库默认那份口径要一样。 */
const ruleUrls = [
  new URL('../../apps/风/系统提示词/派活固定规矩.txt', import.meta.url),
  new URL('../../apps/风/系统提示词/默认/派活固定规矩.txt', import.meta.url),
];

describe('删文件一律送回收站', () => {
  it('派活卡头带删文件送回收站那句，只读件也带，并附送法', async () => {
    for (const task of [{ writeScope: ['README.md'] }, { readOnly: true }]) {
      const text = await cardWithRules('feng', '【任务卡】清理旧文件', task);
      expect(text).toContain('删文件一律送回收站，不用 rm、del、Remove-Item、rimraf');
      expect(text).toContain('只有测试代码自己建的临时目录由测试收尾时自己删');
      expect(text).toContain('Add-Type -AssemblyName Microsoft.VisualBasic');
      expect(text).toContain("'SendToRecycleBin'");
    }
  });

  it('两份派活固定规矩同一口径，不再写永久删除', () => {
    for (const url of ruleUrls) {
      const text = readFileSync(url, 'utf8');
      const first = text.split('\n')[0] ?? '';
      expect(first).toContain('删文件一律送回收站');
      expect(first).toContain('SendToRecycleBin');
      expect(text).not.toContain('永久删除');
      expect(text).not.toContain('不走回收站');
    }
  });
});
