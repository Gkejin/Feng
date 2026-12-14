// 覆盖：plugins/knowledge apps/ui/src/components/settings
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launchApp, setWindowWidth } from './helpers/appWindow';
import { makeFengHome } from './helpers/fengHome';

/**
 * 资料库问答（测试计划「资料库问答」一节）：隔离的临时资料库放 9 篇带多级标题的中文笔记，
 * 本机环回起一个假的 OpenAI 兼容服务（/v1/models、/v1/embeddings），向量按主题词定死，
 * 只有一篇「西红柿」笔记跟问题「番茄」一个字都不沾，只能靠按意思找到。
 * 七步：进问答、搜、不用这段和撤销、全排除置灰、再多找 5 段、交给风、存进记忆、空结果引导。
 */

const MODEL = 'fake-embed';
/** 主题词定向量的维：番茄和西红柿算同一个意思；没有主题词的按文字散到后面几维，互相几乎不沾。 */
const TOPICS: readonly RegExp[] = [/番茄|西红柿/u, /咖啡/u, /自行车/u, /书架/u];
const DIMS = 64;

function vectorOf(text: string): number[] {
  const vector = Array.from({ length: DIMS }, () => 0);
  let topical = false;
  TOPICS.forEach((pattern, index) => {
    if (pattern.test(text)) {
      vector[index] = 1;
      topical = true;
    }
  });
  if (!topical) {
    let hash = 0;
    for (const char of text) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
    vector[TOPICS.length + (hash % (DIMS - TOPICS.length))] = 1;
  }
  return vector;
}

/** 「直接回答」用的假对话：答好、回出错、拖着不回（等到资料库那边超时）。 */
type ChatMode = 'ok' | 'error' | 'slow';

/** 假回答：带【1】【2】，点了跳到送去的第 1、2 段。 */
const FAKE_ANSWER = '番茄先催芽再育苗【1】，苗床要保温、出苗后逐步通风【2】。';

interface FakeService {
  readonly server: Server;
  readonly baseUrl: string;
  chatMode: ChatMode;
  /** 收到过几次对话请求。 */
  chatCalls: number;
  /** 掐掉拖着没回的请求。 */
  readonly dropHeld: () => void;
}

async function startFakeEmbeddings(): Promise<FakeService> {
  // 拖着不回的那几个请求：收尾时一起掐掉，不让服务关不掉。
  const held = new Set<ServerResponse>();
  const fake = { chatMode: 'ok' as ChatMode, chatCalls: 0 };
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    request.on('end', () => {
      response.setHeader('content-type', 'application/json');
      if (request.method === 'GET' && request.url?.endsWith('/models') === true) {
        response.end(JSON.stringify({ object: 'list', data: [{ id: MODEL, object: 'model' }] }));
        return;
      }
      if (request.method === 'POST' && request.url?.endsWith('/embeddings') === true) {
        const parsed = JSON.parse(body) as { input: string | string[] };
        const inputs = Array.isArray(parsed.input) ? parsed.input : [parsed.input];
        response.end(
          JSON.stringify({
            object: 'list',
            model: MODEL,
            data: inputs.map((text, index) => ({
              object: 'embedding',
              index,
              embedding: vectorOf(text),
            })),
          }),
        );
        return;
      }
      if (request.method === 'POST' && request.url?.endsWith('/chat/completions') === true) {
        fake.chatCalls += 1;
        if (fake.chatMode === 'slow') {
          held.add(response);
          return;
        }
        if (fake.chatMode === 'error') {
          response.statusCode = 500;
          response.end(JSON.stringify({ error: { message: 'fake chat broke' } }));
          return;
        }
        response.end(
          JSON.stringify({
            id: 'chat-1',
            object: 'chat.completion',
            model: MODEL,
            choices: [{ index: 0, message: { role: 'assistant', content: FAKE_ANSWER } }],
          }),
        );
        return;
      }
      response.statusCode = 404;
      response.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return Object.assign(fake, {
    server,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    dropHeld: (): void => {
      for (const response of held) response.destroy();
      held.clear();
    },
  });
}

/** 9 篇笔记：番茄相关的段落分散在 7 篇里（够翻一页），一篇只写西红柿，一篇无关。 */
function writeNotes(directory: string): void {
  const tomato = (index: number): string =>
    [
      `# 菜园笔记 ${index}`,
      '',
      `## 番茄第 ${index} 茬`,
      '',
      `第 ${index} 茬番茄的育苗要点：苗床保温，番茄出苗后逐步通风。`,
      '',
      '### 记录',
      '',
      `这一茬番茄一共种了 ${index * 3} 株，番茄长势记在表里。`,
      '',
    ].join('\n');
  for (let index = 1; index <= 7; index += 1) {
    writeFileSync(join(directory, `菜园-${index}.md`), tomato(index), 'utf8');
  }
  writeFileSync(
    join(directory, '红果子.md'),
    ['# 红果子', '', '## 西红柿', '', '西红柿喜欢阳光，结果期多浇水，果子红透再摘。', ''].join(
      '\n',
    ),
    'utf8',
  );
  writeFileSync(
    join(directory, '书房.md'),
    ['# 书房', '', '## 书架', '', '书架按颜色排，常看的放在伸手够得到的一层。', ''].join('\n'),
    'utf8',
  );
}

/**
 * 主进程里打开文件、在文件夹中显示只记一笔，不真开编辑器和资源管理器（写法同 m8-s26-preview.spec.ts）。
 * 外壳只放行资料库登记过的路径：没登记就拒，这里就记不到。
 */
async function mockFileShell(electronApp: ElectronApplication): Promise<void> {
  await electronApp.evaluate(({ shell }) => {
    const calls: string[] = [];
    (globalThis as unknown as { __knowledgeFileCalls?: string[] }).__knowledgeFileCalls = calls;
    Object.defineProperty(shell, 'openPath', {
      configurable: true,
      value: (path: string) => {
        calls.push('打开：' + path);
        return Promise.resolve('');
      },
    });
    Object.defineProperty(shell, 'showItemInFolder', {
      configurable: true,
      value: (path: string) => {
        calls.push('在文件夹中显示：' + path);
      },
    });
  });
}

/** 路径比对用的样子：临时目录可能是 8.3 短名（ADMINI~1），按真实长路径、小写比。 */
function samePath(path: string): string {
  return normalize(realpathSync.native(path)).toLowerCase();
}

async function fileCalls(electronApp: ElectronApplication): Promise<string[]> {
  const calls = await electronApp.evaluate(
    () => (globalThis as unknown as { __knowledgeFileCalls?: string[] }).__knowledgeFileCalls ?? [],
  );
  return calls.map((call) => {
    const at = call.indexOf('：');
    return call.slice(0, at + 1) + samePath(call.slice(at + 1));
  });
}

/** 点「打开原文」「在文件夹中显示」：两次都记下这篇笔记的绝对路径，界面上没有报错。 */
async function openAndReveal(
  electronApp: ElectronApplication,
  scope: ReturnType<Page['getByTestId']>,
  panel: ReturnType<Page['getByTestId']>,
  path: string,
): Promise<void> {
  const before = (await fileCalls(electronApp)).length;
  const expected = samePath(path);
  await scope.getByRole('button', { name: '打开原文' }).click();
  await expect(panel.getByRole('status')).toContainText('已打开「');
  await scope.getByRole('button', { name: '在文件夹中显示' }).click();
  await expect(panel.getByRole('status')).toContainText('已在文件夹中显示');
  await expect
    .poll(async () => (await fileCalls(electronApp)).slice(before))
    .toEqual(['打开：' + expected, '在文件夹中显示：' + expected]);
  await expect(panel.getByRole('alert')).toHaveCount(0);
}

async function openAsk(page: Page) {
  await page.getByRole('button', { name: '资料库', exact: true }).click();
  const panel = page.getByTestId('knowledge-center');
  await expect(panel).toBeVisible();
  await panel.getByRole('tab', { name: '问答' }).click();
  return panel;
}

async function closeKnowledge(page: Page): Promise<void> {
  // 资料库是整页：点页头「← 回到对话」收起。
  await page.getByTestId('plugin-page-back').click();
  await expect(page.getByTestId('knowledge-center')).toBeHidden();
}

async function ask(page: Page, question: string): Promise<void> {
  const panel = page.getByTestId('knowledge-center');
  await panel.getByRole('textbox', { name: '在资料库里提问' }).fill(question);
  await panel.getByRole('button', { name: '找原文' }).click();
  await expect(panel.getByRole('button', { name: '找原文' })).toBeEnabled();
}

test('资料库问答：字面加按意思找、不用这段和撤销、再多找 5 段、交给风、存进记忆、空结果引导', async () => {
  test.setTimeout(330_000);
  const fixture = makeFengHome();
  const directory = join(fixture.root, '资料');
  mkdirSync(directory, { recursive: true });
  writeNotes(directory);
  const fake = await startFakeEmbeddings();
  const { electronApp, page } = await launchApp();
  try {
    await expect
      .poll(() => page.evaluate(() => window.fengApp.getHostStatus()))
      .toMatchObject({ connected: true });
    await page.evaluate(
      (dir) => window.fengApp.patchSettings({ 'knowledge.directory': dir }),
      directory,
    );
    await mockFileShell(electronApp);

    // 全部资料：刷新资料后点开一篇，点「打开原文」「在文件夹中显示」，外壳放行这篇（c3c6b25 修的那处）。
    await page.getByRole('button', { name: '资料库', exact: true }).click();
    const center = page.getByTestId('knowledge-center');
    await center.getByRole('tab', { name: '全部资料' }).click();
    await center.getByRole('button', { name: '刷新资料' }).click();
    await center.getByRole('button', { name: '红果子', exact: true }).click();
    const detail = center.locator('.knowledge-detail');
    await expect(detail.getByRole('heading', { name: '红果子' })).toBeVisible();
    await openAndReveal(electronApp, detail, center, join(directory, '红果子.md'));
    await closeKnowledge(page);

    // 第 7 步先做：按意思找一开，向量没有分数下限，乱问也会给几段，空结果只在只按字面找时出得来。
    let panel = await openAsk(page);
    await ask(page, '量子纠缠超导体');
    const empty = panel.getByTestId('knowledge-empty-steps');
    await expect(empty).toBeVisible();
    await expect(empty.getByRole('button', { name: '去「全部资料」' })).toBeVisible();
    await expect(empty.getByRole('button', { name: '换一个文件夹' })).toBeVisible();
    await expect(panel.getByTestId('knowledge-semantic-note')).toContainText(
      '只查了字面和标题索引',
    );
    await closeKnowledge(page);

    // 接上假的 OpenAI 兼容服务：走设置页「添加服务」，密钥存进这台测试机的临时数据目录，选它算向量。
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await page.getByPlaceholder('搜索设置').fill('API 密钥');
    const section = page.locator('[data-group="模型服务"]');
    await section.getByRole('button', { name: '添加服务' }).click();
    const dialog = page.getByRole('dialog', { name: '添加模型服务' });
    await dialog.getByRole('radio', { name: 'OpenAI 兼容' }).click();
    await dialog.getByLabel('服务密钥').fill(['test', 'key', 'not', 'real', '4321'].join('-'));
    await dialog.getByRole('button', { name: '改地址' }).click();
    await dialog.getByLabel('地址', { exact: true }).fill(fake.baseUrl);
    await dialog.getByRole('button', { name: '连接并取模型列表' }).click();
    await dialog.getByRole('checkbox', { name: MODEL }).check();
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog).toHaveCount(0);
    const serviceId = await page.evaluate(async () => {
      const raw = (await window.fengApp.getSettings()).values['models.services'];
      const list = JSON.parse(typeof raw === 'string' ? raw : '[]') as { id: string }[];
      return list[0]?.id ?? '';
    });
    expect(serviceId).not.toBe('');
    await page.evaluate(
      (value) => window.fengApp.patchSettings({ 'knowledge.embeddingModel': value }),
      `${serviceId}/${MODEL}`,
    );
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeHidden();

    // 第 1、2 步：进问答问「番茄」，第一次问会顺手整理向量；整理好以后再问，回包写明叠加了按意思找。
    panel = await openAsk(page);
    const note = panel.getByTestId('knowledge-semantic-note');
    await expect
      .poll(
        async () => {
          await ask(page, '番茄怎么育苗');
          return (await note.textContent()) ?? '';
        },
        { intervals: [2_000], timeout: 60_000 },
      )
      .toContain('叠加了按意思找');
    const head = panel.getByTestId('knowledge-result-head');
    await expect(head).toHaveText('找到 5 段（一次最多 5 段）');
    const rows = panel.getByRole('list', { name: '找到的原文' }).locator('> li');
    await expect(rows).toHaveCount(5);
    await expect(rows.first().locator('.knowledge-passage-meta').first()).toContainText(
      '包含关键词：',
    );

    // 第 3 步：第 1 段不用、撤销放回；全部不用时三个出口置灰并提示至少留一段，撤销一段就能用。
    const kept = (): ReturnType<typeof rows.filter> =>
      rows.filter({ has: page.getByRole('button', { name: '不用这段' }) });
    await rows.first().getByRole('button', { name: '不用这段' }).click();
    await expect(rows.first()).toHaveAttribute('data-excluded', 'true');
    await rows.first().getByRole('button', { name: '撤销' }).click();
    await expect(rows.first()).not.toHaveAttribute('data-excluded', 'true');
    while ((await kept().count()) > 0) {
      await kept().first().getByRole('button', { name: '不用这段' }).click();
    }
    await expect(panel.locator('li[data-excluded="true"]')).toHaveCount(5);
    for (const name of ['交给风回答', '存进记忆', '复制原文和出处']) {
      await expect(panel.getByRole('button', { name })).toBeDisabled();
    }
    await expect(panel).toContainText('至少留一段');
    for (let index = 0; index < 5; index += 1) {
      await panel
        .locator('li[data-excluded="true"]')
        .first()
        .getByRole('button', { name: '撤销' })
        .click();
    }
    await expect(panel.locator('li[data-excluded="true"]')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '交给风回答' })).toBeEnabled();

    // 第 3 步之后：找到的第一段点「打开原文」「在文件夹中显示」，记下的是那篇笔记的绝对路径。
    const firstSource = (await rows.first().locator('strong').textContent()) ?? '';
    const firstNote = /菜园笔记 (\d+)/u.exec(firstSource)?.[1];
    expect(firstNote, `第一段的出处认不出是哪篇：${firstSource}`).toBeDefined();
    await openAndReveal(electronApp, rows.first(), panel, join(directory, `菜园-${firstNote}.md`));

    // 直接回答：主力模型指到假服务，重开问答（结果原样摆回、重读设置），按保留的几段作答。
    const chatBefore = await page.evaluate(
      async () => (await window.fengApp.getSettings()).values['knowledge.chatModel'],
    );
    await page.evaluate(
      (value) => window.fengApp.patchSettings({ 'knowledge.chatModel': value }),
      `${serviceId}/${MODEL}`,
    );
    await closeKnowledge(page);
    panel = await openAsk(page);
    // 提问框和「找原文」排一行：输入框占满左边，高度和按钮相当（不被对话框的竖排表单拉成一块）。
    const questionBox = panel.getByRole('textbox', { name: '在资料库里提问' });
    const findButton = panel.getByRole('button', { name: '找原文' });
    for (const width of [1024, 1440]) {
      await setWindowWidth(electronApp, width);
      await questionBox.scrollIntoViewIfNeeded();
      const box = await questionBox.boundingBox();
      const button = await findButton.boundingBox();
      const form = await questionBox.evaluate(
        (node) => node.parentElement?.getBoundingClientRect().width ?? 0,
      );
      expect(box, '提问框没画出来').not.toBeNull();
      expect(
        Math.abs((box?.y ?? 0) - (button?.y ?? 0)),
        `${width} 宽时提问框和找原文不在一行`,
      ).toBeLessThan(8);
      expect(box?.height ?? 0, `${width} 宽时提问框被拉高了`).toBeLessThan(60);
      expect(box?.width ?? 0, `${width} 宽时提问框缩在一角`).toBeGreaterThan(form / 2);
      await page.screenshot({ path: test.info().outputPath(`问答页顶部-${width}.png`) });
    }
    await setWindowWidth(electronApp, 1024);
    const answerButton = panel.getByRole('button', { name: '直接回答', exact: true });
    await expect(answerButton).toBeEnabled();
    fake.chatMode = 'ok';
    await answerButton.click();
    const answerBox = panel.getByTestId('knowledge-answer');
    await expect(answerBox).toContainText('番茄先催芽再育苗');
    // 按钮在底下、回答在上面：答到了滚过去、焦点落在回答上。
    await expect(answerBox).toBeFocused();
    await expect(answerBox).toBeInViewport();
    // 回答在结果上方。
    const answerTop = (await answerBox.boundingBox())?.y ?? Infinity;
    const headTop = (await head.boundingBox())?.y ?? -Infinity;
    expect(answerTop).toBeLessThan(headTop);
    await page.screenshot({ path: test.info().outputPath('直接回答-答好-1024.png') });
    await setWindowWidth(electronApp, 1440);
    await answerBox.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('直接回答-答好-1440.png') });
    await setWindowWidth(electronApp, 1024);
    // 点【1】跳到送去的第 1 段（没标不用这段，就是列表第 1 段），焦点落在那里。
    await answerBox.getByRole('button', { name: '跳到第 1 段原文' }).click();
    await expect(rows.first()).toBeFocused();
    await page.screenshot({ path: test.info().outputPath('直接回答-跳到第1段-1024.png') });

    // 出错：只报原因，原文和上一次回答都在。
    fake.chatMode = 'error';
    await answerButton.click();
    const failedNote = panel.getByRole('status').filter({ hasText: '没能直接回答' });
    await expect(failedNote).toBeVisible();
    await expect(failedNote).toBeFocused();
    await expect(failedNote).toBeInViewport();
    await expect(rows).toHaveCount(5);
    await expect(answerBox).toContainText('番茄先催芽再育苗');
    await page.screenshot({ path: test.info().outputPath('直接回答-出错-1024.png') });

    // 拖着不回：按钮写「正在回答…」、能取消；再点一次等到资料库那边超时，说没答成，原文照旧在。
    fake.chatMode = 'slow';
    await answerButton.click();
    await expect(panel.getByRole('button', { name: '正在回答…' })).toBeDisabled();
    await page.screenshot({ path: test.info().outputPath('直接回答-正在回答-1024.png') });
    await panel.getByRole('button', { name: '取消', exact: true }).click();
    await expect(answerButton).toBeEnabled();
    await answerButton.click();
    await expect(panel.getByRole('status').filter({ hasText: '没能直接回答' })).toBeVisible({
      timeout: 60_000,
    });
    await expect(rows).toHaveCount(5);
    fake.dropHeld();
    fake.chatMode = 'ok';

    // 没配主力模型：按钮置灰，下面一句原因带「去设置」。
    await page.evaluate(() => window.fengApp.patchSettings({ 'knowledge.chatModel': '' }));
    await closeKnowledge(page);
    panel = await openAsk(page);
    await expect(answerButton).toBeDisabled();
    await expect(panel).toContainText('要先在设置里选好「资料库主力模型」才能直接回答');
    await expect(panel.getByRole('button', { name: '去设置', exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('直接回答-没配模型-1024.png') });
    await page.evaluate(
      (value) => window.fengApp.patchSettings({ 'knowledge.chatModel': value }),
      typeof chatBefore === 'string' ? chatBefore : 'feng',
    );
    await closeKnowledge(page);
    panel = await openAsk(page);

    // 第 4 步：再多找 5 段，段数变多；只写「西红柿」的那篇靠按意思找到。
    await panel.getByTestId('knowledge-find-more').click();
    await expect.poll(() => rows.count()).toBeGreaterThan(5);
    await expect(head).toContainText('一次最多 10 段');
    const semanticOnly = rows.filter({ hasText: '西红柿喜欢阳光' });
    await expect(semanticOnly).toHaveCount(1);
    await expect(semanticOnly).toContainText('按意思找到的');

    // 第 5 步：交给风回答，回到主对话、输入框预填带【1】和出处的那段话；重开问答，上次的问题和结果还在。
    await panel.getByRole('button', { name: '交给风回答' }).click();
    await expect(page.getByTestId('knowledge-center')).toBeHidden();
    // 跳回对话后出一条轻提示：只填进输入框，要人自己点发送。
    // 提示条经门户放进提示栈，不在资料库那层的 DOM 里，按类名找。
    await expect(page.locator('.knowledge-butler-hint[role="status"]')).toContainText(
      '已填进输入框，核对后点发送',
    );
    const composer = page.getByRole('textbox', { name: '消息输入框' });
    await expect(composer).toHaveValue(/请只根据下面几段原文回答：番茄怎么育苗/);
    await expect(composer).toHaveValue(/【1】.*菜园笔记/);
    await composer.fill('');
    panel = await openAsk(page);
    await expect(panel.getByTestId('knowledge-last-ask')).toContainText('番茄怎么育苗');
    await expect(panel.getByRole('list', { name: '找到的原文' }).locator('> li')).not.toHaveCount(
      0,
    );

    // 第 6 步：存进记忆，资料库关掉、记忆页开一条新便签，正文是带【1】出处的那几段。
    await panel.getByRole('button', { name: '存进记忆' }).click();
    await expect(page.getByTestId('knowledge-center')).toBeHidden();
    const memoryPage = page.getByTestId('memory-page');
    await expect(memoryPage).toBeVisible();
    await expect(memoryPage.getByTestId('memory-label')).toHaveValue('番茄怎么育苗');
    await expect(memoryPage.getByTestId('memory-doc-content')).toHaveValue(/【1】.*菜园笔记/);
  } finally {
    await electronApp.close();
    fake.dropHeld();
    await new Promise<void>((resolve) => fake.server.close(() => resolve()));
  }
});

test('设置页搜「资料文件夹」：点结果收起设置，打开资料库整页的设置分区并定位到那一项', async () => {
  const { electronApp, page } = await launchApp();
  try {
    await expect(page.locator('.statusbar[data-connection="已连接"]')).toBeVisible();
    await page.keyboard.press('Control+Comma');
    await expect(page.getByRole('dialog', { name: '设置' })).toBeVisible();
    await page.getByTestId('settings-search').fill('资料文件夹');
    const hit = page
      .getByTestId('settings-moved-hit')
      .filter({ hasText: '在资料库 › 设置' })
      .first();
    await expect(hit).toBeVisible();
    await hit.click();
    await expect(page.getByRole('dialog', { name: '设置' })).toHaveCount(0);
    await expect(page.getByTestId('plugin-page-knowledge-main')).toBeVisible();
    await expect(
      page.locator(
        '[data-testid="plugin-settings-knowledge"] [data-settings-key="knowledge.directory"]',
      ),
    ).toBeVisible();
  } finally {
    await electronApp.close();
  }
});
