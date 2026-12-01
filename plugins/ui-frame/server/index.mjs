import { parseIframePanelDeclaration } from '@feng/contracts';
import { createTemplateStore } from '../templates.mjs';
import { createOverallStatus, OVERALL_STATUS_EVENT } from '../status.mjs';

const PLUGIN_ID = 'ui-frame';
const UI_FRAME_COMMAND_EVENT = 'ui-frame/command';
const UI_FRAME_TEMPLATES_EVENT = 'ui-frame/templates';

// 宿主只认这三类落点；插件前端是独立 origin 的 iframe，不往这里塞 React 组件。
const DECLARATIONS = [
  {
    id: 'sample-sidebar',
    pluginId: 'sample-panel',
    slot: 'sidebar.panel',
    title: '示例面板',
    a11yTitle: '示例面板',
    url: 'plugin://sample-panel/client/index.html',
    maxHeight: 320,
    order: 10,
  },
  {
    id: 'sample-settings',
    pluginId: 'sample-panel',
    slot: 'settings.section',
    title: '示例设置',
    a11yTitle: '示例设置',
    url: 'plugin://sample-panel/client/index.html',
    maxHeight: 240,
    order: 20,
  },
  {
    id: 'sample-chat',
    pluginId: 'sample-panel',
    slot: 'chat.card',
    title: '示例卡片',
    a11yTitle: '示例卡片',
    url: 'plugin://sample-panel/client/index.html',
    maxHeight: 480,
    order: 30,
  },
];

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

/**
 * 运行模式：壳按打包与否显式给的源码回落开关（FENG_ALLOW_SOURCE_CLIENT）。
 * 开发态（未打包）为 '1'，正式运行（打包）为 '0'；示例插件只在开发态挂进插槽。
 */
function isDevMode(env = process.env) {
  return env['FENG_ALLOW_SOURCE_CLIENT'] === '1';
}

export default async function apply(ctx, resources) {
  // 示例插件（示例面板、示例设置、示例卡片）只在开发模式挂进插槽，正式运行不出现。
  const declarations = isDevMode() ? DECLARATIONS : [];
  for (const declaration of declarations) {
    if (parseIframePanelDeclaration(declaration) === null) {
      throw new Error(`这个扩展的界面位置配置不对，暂时无法显示（编号：${declaration.id}）`);
    }
  }
  const sorted = [...declarations].sort((left, right) => left.order - right.order);
  for (const declaration of sorted) {
    resources.slot.inject(declaration.slot, () => undefined);
  }
  resources.provide('slots', { declarations: sorted });
  ctx.effect(() => () => undefined, 'ui-frame:slots');

  // M17：模板与总体状态都听命令事件，结果用事件回传；服务槽里不放函数。
  ctx.effect(() => {
    const templates = createTemplateStore(resources.dataDir, ctx.fs());
    const status = createOverallStatus(ctx);
    const stopCommand = ctx.on(UI_FRAME_COMMAND_EVENT, async (payload) => {
      const record = isRecord(payload) ? payload : {};
      const op = str(record['op']);
      let result;
      if (op === 'listTemplates') {
        result = await templates.list();
      } else if (op === 'createTemplate') {
        result = await templates.create(str(record['name']), str(record['body']));
      } else if (op === 'renameTemplate') {
        result = await templates.rename(str(record['id']), str(record['name']));
      } else if (op === 'updateTemplate') {
        result = await templates.updateBody(str(record['id']), str(record['body']));
      } else if (op === 'deleteTemplate') {
        result = await templates.remove(str(record['id']));
      } else if (op === 'searchTemplates') {
        result = await templates.searchTemplates(str(record['keyword']));
      } else if (op === 'useTemplate') {
        result = await templates.useTemplate(str(record['id']));
      } else if (op === 'overallStatus') {
        ctx.emit(OVERALL_STATUS_EVENT, {
          type: OVERALL_STATUS_EVENT,
          pluginId: PLUGIN_ID,
          ...status.getStatus(),
        });
        return;
      } else {
        return;
      }
      // 改过模板的结果都带上整份列表，界面不用再要一次；请求编号原样带回，界面认得出是自己那一下的结果。
      const changed = op !== 'listTemplates' && op !== 'searchTemplates';
      const all = changed ? (await templates.list()).templates : undefined;
      ctx.emit(UI_FRAME_TEMPLATES_EVENT, {
        type: UI_FRAME_TEMPLATES_EVENT,
        pluginId: PLUGIN_ID,
        op,
        requestId: str(record['requestId']),
        ...(op === 'searchTemplates' ? { keyword: str(record['keyword']) } : {}),
        ...result,
        ...(all === undefined ? {} : { all }),
      });
    });
    return () => {
      stopCommand();
      status.dispose();
    };
  }, 'ui-frame:events');
}
