/**
 * 点名菜单插进输入框的字：不露英文 all 和成员编号。
 * 插进去的字要能被点名解析（plugins/groups/mentions.mjs）整个认出来，它认 @所有人，也认去掉空格的成员名字。
 */

/** 点名所有成员插进框里的字。 */
export const MENTION_ALL = '所有人';

/** 点名解析认一个 @ 记号时遇到这些字就断开，名字里带了就整个认不出。 */
const MENTION_BREAKS = /[@，。！？；、,!?;()[\]{}<>《》“”‘’"'`]/u;

/** 点一个成员插进框里的字：名字去掉空格后能整个认出来就用名字；认不出才退回成员编号。 */
export function mentionToken(label: string, id: string): string {
  const name = label.replace(/\s+/gu, '');
  return name !== '' && !MENTION_BREAKS.test(name) ? name : id;
}
