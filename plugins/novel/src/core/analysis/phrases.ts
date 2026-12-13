/**
 * 内置的“AI 味”词表。每条是一个正则，按类别归组。
 * 词表只负责“标出来”，改不改由作者决定；作品可以追加自己的词，也可以把某些说法加进白名单。
 */
import type { IssueCategory, Severity } from '../types.ts';

export interface PhraseRule {
  category: IssueCategory;
  severity: Severity;
  pattern: RegExp;
  message: string;
}

const r = (category: IssueCategory, severity: Severity, source: string, message: string): PhraseRule => ({
  category,
  severity,
  pattern: new RegExp(source, 'gu'),
  message,
});

export const CLICHE_RULES: PhraseRule[] = [
  // 表情与身体反应套话
  r('cliche', 'warn', '嘴角(?:微微|不禁|忍不住)?(?:上扬|勾起|扬起)(?:一抹|一丝)?(?:弧度|笑意)?', '“嘴角上扬”类表情套话，换成这个人物特有的反应'),
  r('cliche', 'warn', '眼中闪过一(?:丝|抹|道)[^，。！？]{0,6}', '“眼中闪过一丝”是高频套话'),
  r('cliche', 'warn', '眸(?:子|中|光)(?:里|中)?(?:闪过|划过|泛起)', '“眸中闪过”类套话'),
  r('cliche', 'warn', '心(?:中|里|头)(?:一|微微)?(?:颤|震|紧|沉)', '“心中一颤”类套话，用动作或对白代替'),
  r('cliche', 'warn', '(?:倒吸|深吸)了?一口(?:凉|冷)?气', '“倒吸一口凉气/深吸一口气”是高频套话'),
  r('cliche', 'info', '(?:身体|浑身)(?:微微)?一(?:僵|震|颤)', '“身体一僵”类套话'),
  r('cliche', 'info', '空气(?:仿佛|似乎)?(?:都)?(?:凝固|安静)了', '“空气仿佛凝固”是高频套话'),
  r('cliche', 'info', '(?:时间|一切)(?:仿佛|似乎)(?:都)?(?:静止|停止|凝固)了', '“时间仿佛静止”是高频套话'),
  r('cliche', 'info', '针落可闻', '“针落可闻”是高频套话'),
  r('cliche', 'info', '一股(?:莫名的|难以言喻的|说不清的)', '“一股莫名的…”把感受说空了'),
  r('cliche', 'info', '(?:难以言喻|无法言喻|不可名状)', '“难以言喻”等于没写，写出具体是什么'),
  // 升华与预告
  r('ending', 'warn', '(?:他|她|我|他们|她们|我们)(?:并)?不知道的是', '“他不知道的是”属于全知预告，会破坏视角'),
  r('ending', 'warn', '(?:命运的齿轮|齿轮)(?:开始|悄然)?转动', '“命运的齿轮开始转动”是典型 AI 升华'),
  r('ending', 'warn', '(?:这一切|一切)(?:才)?(?:刚刚)?开始', '“一切才刚刚开始”式结尾预告'),
  r('ending', 'info', '(?:新的|崭新的)(?:篇章|旅程|开始)', '“新的篇章”式升华'),
  r('ending', 'info', '(?:或许|也许)，?这(?:就是|便是)', '“或许这就是…”式总结升华'),
  // 句式模板
  r('template', 'info', '不是[^，。！？；]{1,20}，而是', '“不是…而是…”句式，密度高时很像 AI'),
  r('template', 'info', '与其说[^，。！？；]{1,20}，不如说', '“与其说…不如说…”句式'),
  r('template', 'info', '(?:仿佛|就像|如同)在(?:诉说|讲述|诉述)着?', '“仿佛在诉说着”是空泛比喻'),
  // 直接说出情绪
  r('emotion_telling', 'info', '(?:感到|感觉到|觉得)一阵', '“感到一阵…”直接说出情绪，改成可见的反应'),
  r('emotion_telling', 'info', '心中(?:充满|涌起|涌上|升起)了?', '“心中充满了…”直接说出情绪'),
  r('emotion_telling', 'info', '(?:五味杂陈|百感交集|思绪万千)', '概括情绪的成语，读者看不到具体内容'),
];

/** 单独计密度的词：一章里少量出现没问题，扎堆才是问题。 */
export const DENSITY_WORDS: string[] = ['仿佛', '似乎', '不禁', '下意识地', '缓缓地', '微微', '淡淡的', '一丝'];

/** “不是…而是…”类模板每千字超过这个数就提示。 */
export const TEMPLATE_PER_1000 = 1;
/** 密度词每千字超过这个数就提示。 */
export const DENSITY_PER_1000 = 3;
