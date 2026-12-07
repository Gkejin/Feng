/** 全文搜索框按回车就搜；输入法选字时的回车是选字，不算，免得拿半截拼音去搜。 */
export function searchesOnKey(key: string, composing: boolean): boolean {
  return key === 'Enter' && !composing;
}

/** 全文搜索能不能发：写了字、页上没别的事在忙（含正在搜）才发，免得连点发两次。 */
export function searchAllowed(query: string, busy: string): boolean {
  return query.trim() !== '' && busy === '';
}
