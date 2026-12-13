/**
 * 界面框架插件装上时建的那一份：模板库仓库（交给输入框和设置页）、成员总体状态仓库（交给底部状态栏）。
 * 卸下就整份丢掉，下次装上重新要。
 */
import {
  asDict,
  count,
  createStore,
  EMPTY_TEMPLATES,
  list,
  TEMPLATES,
  text,
  useStore,
  type Disposer,
  type PluginHost,
  type PromptTemplate,
  type StoreApi,
  type TemplatesData,
  type TemplatesService,
} from '@host';

const TEMPLATES_EVENT = 'ui-frame/templates';
const OVERALL_EVENT = 'ui-frame/overall-status';
/** 改模板等回话最多等这么久：模板库每次都读写一个小文件，正常一眨眼就回。 */
const REPLY_WAIT_MS = 8000;

/** 四种总体状态：要你回话、卡住了、在干活、都就绪。 */
export type OverallState = '需输入' | '阻塞' | '运行中' | '就绪';

export interface OverallData {
  /** 收到过头一份：之前状态栏这一段不画。 */
  readonly ready: boolean;
  readonly status: OverallState;
  /** 各档里的成员编号。 */
  readonly members: Readonly<Record<OverallState, readonly string[]>>;
}

const NO_MEMBERS: Readonly<Record<OverallState, readonly string[]>> = {
  需输入: [],
  阻塞: [],
  运行中: [],
  就绪: [],
};

const EMPTY_OVERALL: OverallData = { ready: false, status: '就绪', members: NO_MEMBERS };

const EMPTY_OVERALL_STORE = createStore<OverallData>(() => EMPTY_OVERALL);
let overallStore: StoreApi<OverallData> | null = null;

export function useOverall<T>(selector: (data: OverallData) => T): T {
  return useStore(overallStore ?? EMPTY_OVERALL_STORE, selector);
}

function parseTemplate(value: unknown): PromptTemplate | null {
  const record = asDict(value);
  const id = text(record['id']);
  const name = text(record['name']);
  if (id === '' || name === '') return null;
  return {
    id,
    name,
    body: text(record['body']),
    useCount: count(record['useCount']),
    updatedAt: count(record['updatedAt']),
  };
}

function templatesOf(value: unknown): readonly PromptTemplate[] {
  return list(value)
    .map(parseTemplate)
    .filter((item): item is PromptTemplate => item !== null);
}

function isOverallState(value: unknown): value is OverallState {
  return value === '需输入' || value === '阻塞' || value === '运行中' || value === '就绪';
}

function overallOf(event: Record<string, unknown>): OverallData {
  const raw = asDict(event['members']);
  const members = { ...NO_MEMBERS };
  for (const state of Object.keys(NO_MEMBERS) as OverallState[]) {
    members[state] = list(raw[state]).filter((id): id is string => typeof id === 'string');
  }
  return {
    ready: true,
    status: isOverallState(event['status']) ? event['status'] : '就绪',
    members,
  };
}

interface Waiter {
  readonly resolve: (event: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** 装上：建两个仓库、登记模板服务、接两类事件，再向后端要一次模板列表和总体状态。 */
export function startUiFrame(host: PluginHost): Disposer {
  const templates = createStore<TemplatesData>(() => EMPTY_TEMPLATES);
  const overall = createStore<OverallData>(() => EMPTY_OVERALL);
  overallStore = overall;
  const waiters = new Map<string, Waiter>();
  let seq = 0;
  /** 最近一次搜的字：晚到的旧结果不盖掉新的。 */
  let latestKeyword = '';

  function send(op: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    seq += 1;
    const requestId = `tpl-${Date.now().toString(36)}-${seq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(requestId);
        // 只说原因：设置页那句「没能…」后面自己接「再点一次试试」。
        reject(new Error('模板库等太久没回应'));
      }, REPLY_WAIT_MS);
      waiters.set(requestId, { resolve, reject, timer });
      host.backend.command({ op, requestId, ...payload }).catch((error: unknown) => {
        clearTimeout(timer);
        waiters.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  async function change(op: string, payload: Record<string, unknown>): Promise<void> {
    const reply = await send(op, payload);
    if (reply['ok'] === false) {
      throw new Error(text(reply['error'], '原因不明'));
    }
  }

  function refresh(): void {
    host.backend.command({ op: 'listTemplates' }).catch(() => undefined);
    host.backend.command({ op: 'overallStatus' }).catch(() => undefined);
  }

  const stopTemplates = host.events.on(TEMPLATES_EVENT, (event) => {
    const op = text(event['op']);
    const notice = text(event['notice']);
    if (op === 'listTemplates') {
      templates.setState({ ready: true, all: templatesOf(event['templates']), notice });
    } else if (op === 'searchTemplates') {
      const keyword = text(event['keyword']);
      if (keyword === latestKeyword) {
        templates.setState({ found: { keyword, templates: templatesOf(event['templates']) } });
      }
    }
    if (Array.isArray(event['all'])) {
      templates.setState({ ready: true, all: templatesOf(event['all']), notice });
    }
    const requestId = text(event['requestId']);
    const waiter = waiters.get(requestId);
    if (waiter !== undefined) {
      clearTimeout(waiter.timer);
      waiters.delete(requestId);
      waiter.resolve(event);
    }
  });
  const stopOverall = host.events.on(OVERALL_EVENT, (event) => {
    overall.setState(overallOf(event));
  });
  const stopConnection = host.connection.on((connected) => {
    if (connected) refresh();
  });

  const service: TemplatesService = {
    store: templates,
    search: (keyword) => {
      latestKeyword = keyword;
      host.backend.command({ op: 'searchTemplates', keyword }).catch(() => undefined);
    },
    use: (id) => {
      host.backend.command({ op: 'useTemplate', id }).catch(() => undefined);
    },
    create: (name, body) => change('createTemplate', { name, body }),
    rename: (id, name) => change('renameTemplate', { id, name }),
    update: (id, body) => change('updateTemplate', { id, body }),
    remove: (id) => change('deleteTemplate', { id }),
  };
  const stopService = host.services.provide(TEMPLATES, service);
  refresh();

  return () => {
    stopService();
    stopTemplates();
    stopOverall();
    stopConnection();
    for (const waiter of waiters.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('基础界面插件关掉了'));
    }
    waiters.clear();
    if (overallStore === overall) overallStore = null;
  };
}
