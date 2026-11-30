/**
 * 提示词模板服务（界面框架插件提供）：设置页管模板，输入框里打「/」挑一条放进框。
 * 没装界面框架插件时没有这个服务，输入框照旧，只是没有模板可挑。
 */
import { serviceRef } from '../define';
import type { ReadonlyStore } from '../kit/store';

export interface PromptTemplate {
  readonly id: string;
  readonly name: string;
  readonly body: string;
  readonly useCount: number;
  readonly updatedAt: number;
}

export interface TemplatesData {
  /** 头一份列表到了：之前设置页画「正在读取」，不说「还没有模板」。 */
  readonly ready: boolean;
  /** 全部模板，设置页照它列。 */
  readonly all: readonly PromptTemplate[];
  /** 最近一次按「/」后面的字搜到的，排好了先后：名字开头对得上的在前，用得多的在前。 */
  readonly found: { readonly keyword: string; readonly templates: readonly PromptTemplate[] };
  /** 模板文件读不出来时的一句说明（坏文件已改名留档）；没事是空串。 */
  readonly notice: string;
}

export const EMPTY_TEMPLATES: TemplatesData = {
  ready: false,
  all: [],
  found: { keyword: '', templates: [] },
  notice: '',
};

export interface TemplatesService {
  readonly store: ReadonlyStore<TemplatesData>;
  /** 按「/」后面打的字搜；结果进 found。 */
  readonly search: (keyword: string) => void;
  /** 用了一条：记一次使用，常用的排前面。 */
  readonly use: (id: string) => void;
  /** 下面四个改模板：没成就抛错，原因是给人看的一句话。 */
  readonly create: (name: string, body: string) => Promise<void>;
  readonly rename: (id: string, name: string) => Promise<void>;
  readonly update: (id: string, body: string) => Promise<void>;
  readonly remove: (id: string) => Promise<void>;
}

export const TEMPLATES = serviceRef<TemplatesService>('ui-frame.templates');
