/**
 * 插槽和跳转目标的总表：宿主和各插件按这里的名字和参数对接。加插槽、加跳转目标只改这一处。
 */
import type { WorkBlock } from './timeline';

export const REGION_IDS = ['left', 'center', 'right'] as const;
export type RegionId = (typeof REGION_IDS)[number];

type NoProps = Record<never, never>;

export interface SlotProps {
  /** 顶栏那句全局状态：每个插件一段，宿主用「 · 」连起来。 */
  readonly 'app.status': NoProps;
  /** 底部状态栏连接状态右边的一段：成员的总体状态这类全局情况。 */
  readonly 'app.statusbar': NoProps;
  /** 对话框、浮层：画在三栏之外。 */
  readonly 'app.overlay': NoProps;
  /** 插件的整页工作区（画布这类）：左栏底部一个入口，打开后盖住三栏，页头的返回由宿主画。 */
  readonly 'app.page': NoProps;
  /** 设置页里的插件小节（辅助蜂群对话清理）。 */
  readonly 'settings.section': NoProps;
  /** 设置页「成员」末尾那一块：记忆同步到哪些 AI 客户端。 */
  readonly 'settings.member-tier': NoProps;
  readonly 'region.left': NoProps;
  readonly 'region.center': NoProps;
  readonly 'region.right': NoProps;
  /** 成员一轮里的工具调用和计划。 */
  readonly 'timeline.work': {
    readonly block: WorkBlock;
    readonly live: boolean;
    readonly memberLabel: string;
    readonly onStop?: (() => void) | undefined;
  };
  /** 一轮里等你批准的那一步。 */
  readonly 'timeline.approval': {
    readonly approvalId: string;
    readonly title: string;
    /** 时间线上这一步记的审批状态：卡不在手上（比如风重启过）时照它画已失效、已撤回。 */
    readonly status?: string;
    /** 已失效的由来：restart 是风重启过。 */
    readonly expiredBy?: string;
    /** 这一步的种类：question 是成员问你问题（问答卡），卡没到时也说「需要您的输入」。 */
    readonly kind?: string;
  };
  /** 一轮里等你点头的任务决策门。 */
  readonly 'timeline.decision': NoProps;
  /** 一轮里等你点头的计划。 */
  readonly 'timeline.plan': {
    readonly taskId: string;
    readonly memberLabel: string;
    readonly steps: readonly string[];
    /** 成员这一轮还在跑：计划没到之前才说「还在路上」。 */
    readonly live?: boolean;
    /** 指定哪一份计划（计划模式那句「计划交给你批了」带的计划编号）；不给按 taskId 找最近的。 */
    readonly planId?: string;
  };
  /** 你那句话右上角的几个动作与只退文件后的说明行。 */
  readonly 'timeline.user-actions': {
    /** 这句话的消息编号。 */
    readonly userId: string;
    /** 这句话所在的对话。 */
    readonly sessionId: string;
    /** 这句发给的第一个成员：退文件只问这个成员的恢复点；没记下发给谁时是空串。 */
    readonly memberId: string;
    readonly at: number;
    /** 时间线里这句之后还没收起的条数（还原菜单写「从这句起的 N 条收起」时再加上这句本身）。 */
    readonly laterCount: number;
    /** 这个对话有成员正在回话：还原三项都不能点，先停下这一轮。 */
    readonly running: boolean;
    readonly onStop: () => void;
    readonly onEdit: () => void;
    /** 从这句分出一个新对话；不给就不出这个按钮。 */
    readonly onFork?: () => void;
  };
  /** 收起那一行上面：退文件在等批准、退成了还是没退成。 */
  readonly 'timeline.rewound-notice': {
    /** 收起从哪句话起（这句话的消息编号）。 */
    readonly messageId: string;
  };

  /** 对话头右侧、群设置按钮左边的一排小控件。 */
  readonly 'chat.header-actions': NoProps;
  /** 时间线末尾。 */
  readonly 'timeline.footer': NoProps;
}

export type SlotName = keyof SlotProps;

export const SLOT_NAMES: readonly SlotName[] = [
  'app.status',
  'app.statusbar',
  'app.overlay',
  'app.page',
  'settings.section',
  'settings.member-tier',
  'region.left',
  'region.center',
  'region.right',
  'timeline.work',
  'timeline.approval',
  'timeline.decision',
  'timeline.plan',
  'chat.header-actions',
  'timeline.user-actions',
  'timeline.rewound-notice',
  'timeline.footer',
];

export interface NavParams {
  /** 切到这个对话所在的群。 */
  readonly session: { readonly sessionId: string };
  /** S25：切到那条消息本身；目标不在已加载页时由时间线往前翻。 */
  readonly message: { readonly sessionId: string; readonly itemId: string };
  /** S34：切到设置页某一项并闪一下。 */
  readonly settings: { readonly targetId: string };
  /** 打开状态栏「用量」浮层，看各成员占用和几点重置（时间线额度用完那行的「看用量」）。 */
  readonly usage: Readonly<Record<never, never>>;
  /** 把一张本机图片放进画布：打开画布整页，落到最近打开的那张，摆在视野正中。 */
  readonly canvas: { readonly path: string };
}

export type NavKind = keyof NavParams;
