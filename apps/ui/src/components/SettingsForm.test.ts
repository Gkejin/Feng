import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SETTING_DEFINITIONS } from '@feng/contracts';
// @ts-expect-error 插件入口是普通 .mjs，没有单独的声明文件。
import { SETTINGS_DECLARATIONS } from '../../../../plugins/settings/server/index.mjs';
import {
  OPTION_LABELS,
  OPTION_LABELS_NOT_NEEDED,
  SettingsFieldTemplate,
  SettingsForm,
  acceptValidSettings,
  fileNameOf,
  schemaFromDeclarations,
} from './SettingsForm';

const definitions = SETTING_DEFINITIONS as readonly {
  readonly key: string;
  readonly group: string;
  readonly kind: string;
  readonly defaultValue: string | number | boolean | readonly string[];
  readonly aliases: readonly string[];
  readonly description: string;
}[];

const TEXT_DECLARATIONS = [
  {
    id: 'u8',
    group: '文本控件',
    schema: {
      properties: {
        'u8.text': { type: 'string' },
        'u8.textarea': { type: 'array', items: { type: 'string' } },
      },
    },
  },
] as const;

function renderForm(): string {
  const values = Object.fromEntries(definitions.map((item) => [item.key, item.defaultValue]));
  return renderToStaticMarkup(
    createElement(SettingsForm, {
      declarations: SETTINGS_DECLARATIONS as never,
      values,
    }),
  );
}

// 声明里已拿掉停用项与成员并发项；渲染器只渲染声明里剩下的字段。
const visibleCount = (
  SETTINGS_DECLARATIONS as readonly { schema: { properties?: Record<string, unknown> } }[]
).reduce(
  (total, declaration) => total + Object.keys(declaration.schema.properties ?? {}).length,
  0,
);

describe('统一 Schema 渲染器', () => {
  it('整份声明只生成一棵 Schema，枚举规范化成合法 JSON Schema', () => {
    const schema = schemaFromDeclarations(SETTINGS_DECLARATIONS as never) as {
      properties: Record<
        string,
        { properties: Record<string, { type?: string; enum?: readonly string[] }> }
      >;
    };
    const fieldCount = Object.values(schema.properties).reduce(
      (total, group) => total + Object.keys(group.properties).length,
      0,
    );
    expect(fieldCount).toBe(visibleCount);
    expect(visibleCount).toBeLessThan(definitions.length);
    const theme = schema.properties['appearance']?.properties['theme'];
    expect(theme?.type).toBe('string');
    expect(theme?.enum).toEqual(['light', 'dark', 'system']);
  });

  it('写不写说明只看声明，不再按文字比对过滤', () => {
    const schema = schemaFromDeclarations(SETTINGS_DECLARATIONS as never) as {
      properties: Record<string, { properties: Record<string, { description?: string }> }>;
    };
    const fields = Object.values(schema.properties).flatMap((group) =>
      Object.entries(group.properties),
    );
    const byKey = new Map(fields);
    expect(byKey.get('memory.shareAcrossGroups')?.description).toBe('');
    expect(byKey.get('memory.rulesPath')?.description).toBe('');
    expect(byKey.get('reading.fontSize')?.description).toBe('字号和间距一起按阶梯放大');
  });

  it('每项一处名字与说明，控件按内容分型', () => {
    const html = renderForm();
    expect(
      html.match(
        /class="settings-field(?: settings-field-stacked)?(?: settings-field-disabled)?"/g,
      ) ?? [],
    ).toHaveLength(visibleCount);
    // 插件清单也复用这两层样式，但不是 Schema 字段；数量按实际渲染算，不写死插件个数。
    const pluginRows = html.match(/class="settings-plugin-row"/g) ?? [];
    const labelIds = Array.from(
      html.matchAll(/class="settings-field-label" id="(settings_[^"]+-label)"/g),
      (match) => match[1],
    );
    expect(labelIds).toHaveLength(visibleCount);
    expect(new Set(labelIds).size).toBe(visibleCount);
    expect(html.match(/class="settings-field-control"/g) ?? []).toHaveLength(
      visibleCount + pluginRows.length,
    );

    // 当前声明使用开关、数字、下拉，以及文件选择和插件清单两种专用控件。
    expect(html).toContain('role="switch"');
    expect(html).toContain('settings-control-number');
    expect(html).toContain('settings-control-select');
    expect(html).toContain('settings-file-button');
    expect(html).toContain('settings-plugin-list');

    // 名字只在左侧出现一次；说明不挂灰色小字，放在名字的悬停提示里，读屏另有一份只给它念的；
    // 声明里删掉的说明不渲染（走查第 81 条）。
    expect(html.match(/规则文本文件路径/g) ?? []).toHaveLength(0);
    expect(html.match(/私有记忆是否跨群共享/g) ?? []).toHaveLength(0);
    // 说明不挂灰色小字，放在名字的悬停提示里，读屏另有一份只给它念的。
    expect(html).toContain('title="字号和间距一起按阶梯放大"');
    expect(html).toMatch(/<span class="sr-only" id="[^"]+-desc">字号和间距一起按阶梯放大<\/span>/);
    // 只看按声明渲染的设置项那几行；插件清单那一块另有安排。
    const fieldRows =
      html.match(/<div class="settings-field[ "][^]*?<div class="settings-field-control">/g) ?? [];
    expect(fieldRows.length).toBeGreaterThan(0);
    for (const row of fieldRows) expect(row).not.toContain('settings-field-description');
    // 阅读三项是带单位的滑块（走查 34、57）：界面缩放写百分数，行高写倍数，行宽按对话正文写每行约几个字。
    expect(html.match(/type="range"/g) ?? []).toHaveLength(3);
    expect(html).toMatch(/class="settings-range-value"[^>]*>\d+ %</);
    expect(html).toMatch(/class="settings-range-value"[^>]*>\d\.\d 倍</);
    expect(html).toMatch(/class="settings-range-value"[^>]*>对话每行约 \d+ 字</);
    expect(html).toContain('aria-labelledby=');
    expect(html).toContain('aria-describedby=');
  });

  it('手写声明覆盖 text 与 textarea 两个控件分支', () => {
    const html = renderToStaticMarkup(
      createElement(SettingsForm, {
        declarations: TEXT_DECLARATIONS,
        values: {
          'u8.text': '纯文本',
          'u8.textarea': ['第一行', '第二行'],
        },
      }),
    );
    const labelIds = Array.from(
      html.matchAll(/class="settings-field-label" id="(settings_[^"]+-label)"/g),
      (match) => match[1],
    );
    expect(labelIds).toHaveLength(2);
    expect(new Set(labelIds).size).toBe(2);
    expect(html.match(/class="settings-control settings-control-text"/g) ?? []).toHaveLength(1);
    expect(html.match(/class="settings-control settings-control-textarea"/g) ?? []).toHaveLength(1);
    expect(html).toContain('value="纯文本"');
    expect(html).toContain('第一行\n第二行');
  });

  it('开始菜单入口不在时，提示行排在「什么时候提醒」那一项下面（规格 07 第 104 行）', () => {
    const values = Object.fromEntries(definitions.map((item) => [item.key, item.defaultValue]));
    const html = renderToStaticMarkup(
      createElement(SettingsForm, {
        declarations: SETTINGS_DECLARATIONS as never,
        values,
        notifyWarning: '这台电脑上没放开始菜单入口，系统通知弹不出来',
      }),
    );
    const warning = html.indexOf('settings-notify-warning');
    const mode = html.indexOf('什么时候提醒');
    const sound = html.indexOf('声音');
    expect(warning).toBeGreaterThan(mode);
    expect(warning).toBeLessThan(sound);
    expect(html).toContain('放一个');
  });

  it('FieldTemplate 单独渲染时，开关用 aria 指向左侧名字说明', () => {
    const html = renderToStaticMarkup(
      createElement(SettingsFieldTemplate, {
        id: 'settings_notify_notify.sound',
        label: '声音',
        rawDescription: '通知是否带声音',
        fieldPathId: { $id: 'settings_notify_notify.sound', path: ['notify', 'notify.sound'] },
        schema: { type: 'boolean' },
        formData: true,
        disabled: false,
        readonly: false,
        onChange: () => undefined,
        onKeyRename: () => undefined,
        onKeyRenameBlur: () => undefined,
        onRemoveProperty: () => undefined,
      } as never),
    );
    expect(html).toContain('class="settings-field-label"');
    expect(html).toContain('通知是否带声音');
    expect(html).toContain('role="switch"');
    expect(html).toContain('aria-labelledby="settings_notify_notify.sound-label"');
    expect(html).toContain('aria-describedby="settings_notify_notify.sound-desc"');
    expect(html).toContain('is-on');
  });

  it('规则文本路径是选择文件控件，显示文件名可清除', () => {
    expect(fileNameOf('D:\\\\rules\\\\MEMORY.md')).toBe('MEMORY.md');
    expect(fileNameOf('/home/me/rules.md')).toBe('rules.md');
    const html = renderForm();
    expect(html).toContain('选择文件');
    expect(html).toContain('settings-file-button');
  });

  it('失焦校验：坏值只拦那一项，其余照常生效', () => {
    const { accepted, rejected } = acceptValidSettings({
      'reading.fontSize': 999,
      theme: 'dark',
      'notify.sound': false,
      'notify.quietHours': '25:00-99:99',
    });
    expect(accepted).toEqual({ theme: 'dark', 'notify.sound': false });
    expect(rejected.map((item) => item.key)).toEqual(['reading.fontSize', 'notify.quietHours']);
  });

  it('单项坏值不影响同组其它项生效', () => {
    const single = acceptValidSettings({ 'reading.fontSize': 150, theme: 'no-such-theme' });
    expect(single.accepted).toEqual({ 'reading.fontSize': 150 });
    expect(single.rejected).toHaveLength(1);
    expect(single.rejected[0]?.key).toBe('theme');
  });
});

describe('下拉选项不露英文原值', () => {
  it('契约里每个 enum 设置的英文取值都配了中文；画成别的控件的列在 OPTION_LABELS_NOT_NEEDED', () => {
    const missing: string[] = [];
    for (const definition of SETTING_DEFINITIONS) {
      if (definition.kind !== 'enum' || OPTION_LABELS_NOT_NEEDED.has(definition.key)) continue;
      const allowed = (definition as { readonly allowed?: readonly string[] }).allowed ?? [];
      for (const value of allowed) {
        if (/[a-z]/iu.test(value) && OPTION_LABELS[definition.key]?.[value] === undefined) {
          missing.push(`${definition.key}=${value}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
