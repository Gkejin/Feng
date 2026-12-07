/** 全文搜索框按回车就搜；输入法选字时的回车是选字，不算，免得拿半截拼音去搜。 */
export function searchesOnKey(key: string, composing: boolean): boolean {
  return key === 'Enter' && !composing;
}
