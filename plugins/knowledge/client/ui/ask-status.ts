/**
 * 资料库问答搜索框下那一行：现在按什么方式找。进页先用只查状态的那一问（不读资料、不调模型）写出来，
 * 搜完换成这次回包的话；没开按意思找时带「去设置 > 模型服务」，点了打开设置、定位到「资料库按意思找用的模型」并闪一下。
 * 规格见记忆仓库 项目/风/调研/界面参考/资料库问答/资料库问答.md 第 4 节①。
 */

export type SemanticStatus =
  | { readonly state: 'off' }
  | { readonly state: 'ready'; readonly total: number }
  | { readonly state: 'indexing'; readonly done: number; readonly total: number }
  | { readonly state: 'failed'; readonly reason: string };

/** 这次按意思找用没用上，一句话告诉用户。 */
export function semanticNote(status: SemanticStatus | null): string {
  if (status === null || status.state === 'off') {
    return '现在只按字面找。想按意思找，到设置的「模型服务」里选好「资料库按意思找用的模型」。';
  }
  if (status.state === 'ready') {
    return `按字面和按意思一起找的（${status.total} 段笔记都整理好了）。`;
  }
  if (status.state === 'indexing') {
    return `正在整理笔记，好按意思找（已整理 ${status.done}/${status.total} 段），这次先用整理好的部分。`;
  }
  // 原因里各自带着下一步（检查网络、重新保存密钥这类），这里只补一句这次是怎么找的。
  return `没能按意思找：${status.reason}。这次先按字面找了。`;
}

/** 没开按意思找时那颗按钮：落点是设置「模型服务」那一节，跟体检卡、命令失败横幅去模型服务同一个落点。 */
export const MODEL_SERVICES_TARGET = {
  label: '去设置 > 模型服务',
  targetId: 'models.services',
} as const;

export interface AskStatusLine {
  readonly text: string;
  /** 要不要带「去设置 > 模型服务」：只有没开按意思找时带。 */
  readonly toSettings: boolean;
}

/**
 * 那一行写什么：searched 为 false 是进页时只查状态问到的，true 是这次搜完回包里的；还没问到（null）不出这一行。
 * 进页：没开、正在整理、已开三种；搜完：没开、整理完、正在整理、没能按意思找四种，照回包那句写。
 */
export function askStatusLine(
  status: SemanticStatus | null,
  searched: boolean,
): AskStatusLine | null {
  if (status === null) return null;
  if (status.state === 'off') {
    return {
      text: searched ? semanticNote(status) : '现在只按字面找，没开按意思找。',
      toSettings: true,
    };
  }
  if (!searched && status.state === 'ready') {
    return { text: '按字面和按意思一起找。', toSettings: false };
  }
  return { text: semanticNote(status), toSettings: false };
}
