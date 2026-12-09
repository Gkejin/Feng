import { describe, expect, it } from 'vitest';

const dispatchUrl = new URL('../../plugins/dispatch/server/index.mjs', import.meta.url).href;
const mod = (await import(dispatchUrl)) as unknown as {
  cardWithRules: (
    memberId: string,
    card: string,
    task?: {
      cwd?: string;
      exists?: (path: string) => Promise<boolean>;
      writeScope?: string[];
      readOnly?: boolean;
      center?: boolean;
    },
  ) => Promise<string>;
};
const { cardWithRules } = mod;

const card = '【任务卡】把 README 里的错字改掉';
const yes = () => Promise.resolve(true);

describe('派活卡首统一规矩', () => {
  it('风成员卡首有状态行、提交、浏览器、单测四条', async () => {
    const text = await cardWithRules('feng', card, { writeScope: ['README.md'] });
    expect(text).toContain('交回第一行写「状态：做完」或「状态：没做完：原因」，做完写提交号');
    expect(text).toContain('git commit -m "<说明>" -- <文件>');
    expect(text).toContain('不 git add');
    expect(text).toContain('不启动、不操作浏览器');
    expect(text).toContain('单测只跑改动碰到的文件，不跑整个 tests/unit，不跑全量端到端');
    expect(text).toContain('把 README 里的错字改掉');
  });

  it('只读件没有提交那条，状态行、浏览器、单测照有', async () => {
    for (const readOnlyTask of [{ writeScope: [] }, { readOnly: true }]) {
      const text = await cardWithRules('feng', card, readOnlyTask);
      expect(text).toContain('交回第一行写「状态：做完」');
      expect(text).not.toContain('git commit');
      expect(text).not.toContain('不 git add');
      expect(text).toContain('不启动、不操作浏览器');
      expect(text).toContain('单测只跑改动碰到的文件');
    }
  });

  it('Marvis 多一条先读 AGENTS.md', async () => {
    const text = await cardWithRules('marvis', card, {
      writeScope: ['README.md'],
      cwd: 'D:/仓库',
      exists: yes,
    });
    expect(text).toContain('动手前先读 D:/仓库/AGENTS.md，照里面的规矩做');
    expect(text).toContain('交回第一行写「状态：做完」');
    expect(text).toContain('git commit -m "<说明>" -- <文件>');
    expect(text).toContain('可以开 Edge');
    expect(text).not.toContain('不启动、不操作浏览器');
    expect(text).toContain('单测只跑改动碰到的文件');
  });

  it('只读件带只读规矩和判错前对规格那两句，不带提交、有意行为、related 三句', async () => {
    for (const readOnlyTask of [{ writeScope: [] }, { readOnly: true }]) {
      const text = await cardWithRules('feng', card, readOnlyTask);
      expect(text).toContain(
        '只读件：不改仓库里的任何文件、不提交，结论只写在交回里（要用的临时文件放系统临时目录、用完删）；仓库 AGENTS.md 里调研结论写进 docs/ 那条对只读件不适用',
      );
      expect(text).toContain(
        '判成错之前先对规格、docs 里的说明、现有单测和注释：写明是有意这样的不算错',
      );
      expect(text).not.toContain(
        '要改的行为如果规格、docs 里的说明、现有单测或注释写明是有意这样的',
      );
      expect(text).not.toContain('npx vitest related');
    }
  });

  it('有写范围的件带有意行为先别改和提交前跑受影响单测那两句', async () => {
    const text = await cardWithRules('feng', card, { writeScope: ['README.md'] });
    expect(text).toContain(
      '要改的行为如果规格、docs 里的说明、现有单测或注释写明是有意这样的，先别改，停下交回写清冲突',
    );
    expect(text).toContain(
      'npx vitest related <改过的源文件> --run --config config/vitest.config.ts --maxWorkers=2',
    );
    expect(text).toContain('带坏的测试在写范围里就照新行为改；在写范围外的不改、这次也不提交');
    expect(text).not.toContain('只读件：不改仓库里的任何文件');
    expect(text).not.toContain('判成错之前先对规格');
  });

  it('每句新规矩在卡首只出现一次', async () => {
    const readonlyText = await cardWithRules('feng', card, { writeScope: [] });
    for (const phrase of [
      '只读件：不改仓库里的任何文件、不提交',
      '判成错之前先对规格、docs 里的说明、现有单测和注释',
      '自己建的临时脚本和临时文件放系统临时目录，交回前删掉，交回里不留「要不要删」',
    ]) {
      expect(readonlyText.split(phrase).length - 1).toBe(1);
    }
    const writeText = await cardWithRules('feng', card, { writeScope: ['README.md'] });
    for (const phrase of [
      '要改的行为如果规格、docs 里的说明、现有单测或注释写明是有意这样的',
      '改了源码的，提交前再跑一遍受影响的单测：npx vitest related',
      '自己建的临时脚本和临时文件放系统临时目录，交回前删掉，交回里不留「要不要删」',
    ]) {
      expect(writeText.split(phrase).length - 1).toBe(1);
    }
  });

  it('挂中心的改写件不带提交那句，related 那句写成交回前', async () => {
    const text = await cardWithRules('feng', card, {
      writeScope: ['README.md'],
      center: true,
    });
    expect(text).not.toContain('git commit -m "<说明>" -- <文件>');
    expect(text).not.toContain('只用 git commit');
    expect(text).not.toContain('不 git add');
    expect(text).toContain('改了源码的，交回前再跑一遍受影响的单测：npx vitest related');
    expect(text).not.toContain('提交前再跑一遍受影响的单测');
    expect(text).not.toContain('0 个才提交');
    expect(text).toContain(
      '要改的行为如果规格、docs 里的说明、现有单测或注释写明是有意这样的，先别改，停下交回写清冲突',
    );
    expect(text).toContain('把 README 里的错字改掉');
  });

  it('经 dispatch_task 直派、没挂中心的改写件照旧加提交那句', async () => {
    const text = await cardWithRules('feng', card, { writeScope: ['README.md'] });
    expect(text).toContain('git commit -m "<说明>" -- <文件>');
    expect(text).toContain('不 git add');
    expect(text).toContain('改了源码的，提交前再跑一遍受影响的单测：npx vitest related');
    expect(text).not.toContain('交回前再跑一遍受影响的单测');
  });

  it('中心件卡首的 related 和有意行为两句各只出现一次', async () => {
    const text = await cardWithRules('feng', card, {
      writeScope: ['README.md'],
      center: true,
    });
    for (const phrase of [
      '改了源码的，交回前再跑一遍受影响的单测：npx vitest related',
      '要改的行为如果规格、docs 里的说明、现有单测或注释写明是有意这样的',
      '自己建的临时脚本和临时文件放系统临时目录，交回前删掉，交回里不留「要不要删」',
    ]) {
      expect(text.split(phrase).length - 1).toBe(1);
    }
  });

  it('没带写范围按有写范围处理，提交那条照加', async () => {
    const text = await cardWithRules('feng', card, {});
    expect(text).toContain('git commit -m "<说明>" -- <文件>');
  });

  it('仓库没有 AGENTS.md 时 Marvis 不加那句话', async () => {
    const text = await cardWithRules('marvis', card, {
      writeScope: ['README.md'],
      cwd: 'D:/仓库',
      exists: () => Promise.resolve(false),
    });
    expect(text).not.toContain('AGENTS.md');
    expect(text).toContain('交回第一行写「状态：做完」');
  });
});
