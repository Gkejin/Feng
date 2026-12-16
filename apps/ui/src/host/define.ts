/**
 * 界面插件怎么写：一份定义（编号、跟哪个后端、要哪些服务、启动时登记什么、往哪些插槽放组件）。
 * 宿主照定义装上、卸下；插件只经 PluginHost 和插槽跟外界打交道，不 import 别的插件。
 */
import type { ComponentType } from 'react';
import type { NavKind, NavParams, RegionId, SlotName, SlotProps } from './contracts/slots';
import type { Dict } from './kit/read';
import type { IconName } from './kit/icons';

export type Disposer = () => void;

/** 画布放图：画布名和每张图的文件名、base64 字节。 */
export interface CanvasAssetPayload {
  readonly canvas: string;
  readonly files: readonly { readonly fileName: string; readonly base64: string }[];
}

/** 画布导出：每个文件的文件名和 base64 字节；外壳弹选文件夹写进去。 */
export interface CanvasExportPayload {
  readonly files: readonly { readonly fileName: string; readonly base64: string }[];
}

/** 服务引用：编号写成「提供方插件编号.名字」，宿主据此拦下冒名登记；type 只给类型推断用。 */
export interface ServiceRef<T> {
  readonly id: string;
  readonly type?: T;
}

export function serviceRef<T>(id: string): ServiceRef<T> {
  return { id };
}

/** 一栏叫什么：读屏念的区域名、窄屏页签上的字、中宽时右缘抽屉条上的字。 */
export interface RegionMeta {
  readonly name: string;
  readonly tab: string;
  readonly rail?: string;
}

/** 整页工作区叫什么：左栏底部入口和页头写 label，命令面板列「打开 label」；id 在插件内唯一。 */
export interface PageMeta {
  readonly id: string;
  readonly label: string;
  readonly icon: IconName;
  /** 命令面板额外认的搜词。 */
  readonly keywords?: readonly string[];
}

/** 一栏的件数：窄屏页签和抽屉条上显示，label 给读屏念。 */
export interface Badge {
  readonly count: number;
  readonly label: string;
}

export interface Contribution<S extends SlotName> {
  readonly slot: S;
  readonly component: ComponentType<SlotProps[S]>;
  /** 同一插槽里的先后，小的在前，默认 0。 */
  readonly order?: number;
  /** 只对三栏插槽有用：这一栏叫什么。 */
  readonly region?: RegionMeta;
  /** 只对 app.page 有用：这页叫什么、用哪个图标；不写的贡献不出入口。 */
  readonly page?: PageMeta;
  /** 三栏插槽：这一栏的件数；app.page：左栏底入口上的件数。是个钩子，在插件里取数。 */
  readonly useBadge?: () => Badge | null;
}

export type AnyContribution = { [S in SlotName]: Contribution<S> }[SlotName];

/**
 * 一条命令：命令面板照 label 搜、把 shortcut 写在右边，run 干活。
 * label 与菜单/按钮同名；shortcut 只在真有键位时写，没有就不写（不写占位）。
 */
export interface CommandDefinition {
  readonly label: string;
  /** 面板额外认的搜词：别名、旧叫法，别写自己也不认的词。 */
  readonly keywords?: readonly string[];
  /** 写成「Ctrl+K」这种；和 07-六 键位表一致。 */
  readonly shortcut?: string;
  /**
   * 给了就在左栏底也放一个入口；图标和 testId 跟按钮原样写。
   * 左栏入口一排都是名词（记忆管理、定时任务）：label 写「打开…」时用 sideLabel 另给入口上的名字。
   */
  readonly sideShortcut?: {
    readonly icon: IconName;
    readonly testId: string;
    readonly sideLabel?: string;
  };
  readonly run: () => void;
}

/** 宿主给插件的全部接口；插件拿不到 window.fengApp，也拿不到别的插件。 */
export interface PluginHost {
  readonly pluginId: string;
  /** 收自己后端推来的事件，事件类型必须以「后端编号/」开头。 */
  readonly events: {
    readonly on: (type: string, listener: (event: Dict) => void) => Disposer;
  };
  /** 给自己的后端插件发命令。 */
  readonly backend: {
    readonly command: (payload: Record<string, unknown>) => Promise<unknown>;
    /** 只给画布：图片字节经外壳直接落进画布素材文件夹，不走 64 KB 上限的命令通道。 */
    readonly putCanvasAsset?: (payload: CanvasAssetPayload) => Promise<unknown>;
    /** 只给画布：导出的图、矢量图、视频经外壳直接写进选的文件夹，大图不再卡在命令通道。 */
    readonly exportCanvasFiles?: (payload: CanvasExportPayload) => Promise<unknown>;
  };
  /** 派活命令能力：只有插件清单声明过的 op 才能发。 */
  readonly dispatch: {
    readonly command: (op: string, payload: Record<string, unknown>) => Promise<unknown>;
  };
  /** 测试模式钩子：由宿主注入，插件不读 window/globalThis。 */
  readonly testing: {
    readonly command: (op: string, payload: Record<string, unknown>) => Promise<unknown>;
  };
  /** 跟基座的连接断了又连上时通知，用来重新要状态。 */
  readonly connection: {
    readonly on: (listener: (connected: boolean) => void) => Disposer;
  };
  readonly services: {
    readonly provide: <T>(ref: ServiceRef<T>, impl: T) => Disposer;
    readonly get: <T>(ref: ServiceRef<T>) => T | undefined;
  };
  /** 命令编号写成「插件编号.动作」；除编号外还要给面板显示的名字，run 返回有没有人接。 */
  readonly commands: {
    readonly register: (id: string, command: CommandDefinition) => Disposer;
    readonly run: (id: string) => boolean;
  };
  /** 跳转：一类目标只有一个插件接；request 返回有没有人接。 */
  readonly navigation: {
    readonly request: <K extends NavKind>(kind: K, params: NavParams[K]) => boolean;
    readonly handle: <K extends NavKind>(
      kind: K,
      handler: (params: NavParams[K]) => void,
    ) => Disposer;
  };
  /** 焦点：发请求的插件写目标，画那个目标的插件对上后落焦点、调 done。 */
  readonly focus: {
    readonly request: (target: string) => void;
    readonly done: (target: string) => void;
  };
  readonly layout: {
    /** 让某一栏露出来；开着整页时先收起整页。 */
    readonly show: (region: RegionId) => void;
    /** 开自己插件的一张整页（page.id）；这页没装上返回 false。 */
    readonly openPage: (pageId: string) => boolean;
  };
  /** 记一条带插件编号的错误；技术细节只进日志，不上界面。 */
  readonly log: {
    readonly error: (message: string, error?: unknown) => void;
  };
}

export interface UiPluginDefinition {
  /** 和插件目录名一样。 */
  readonly id: string;
  /** 出错时兜底界面上写的名字。 */
  readonly title: string;
  /** 跟着哪个基座插件开关；不写就一直开。 */
  readonly backend?: string;
  /** 插件清单声明可用的派活命令 op。 */
  readonly dispatchCommands?: readonly string[];
  /** 必需的服务：都有人提供了才装。 */
  readonly requires?: readonly ServiceRef<unknown>[];
  /** 装上时登记服务、命令、事件；返回的函数在卸下时调。不画界面。 */
  readonly activate?: (host: PluginHost) => Disposer | undefined;
  readonly contributes: readonly AnyContribution[];
}

export function definePlugin(definition: UiPluginDefinition): UiPluginDefinition {
  return definition;
}
