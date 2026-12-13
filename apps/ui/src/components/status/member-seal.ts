/**
 * 成员印章：底色用成员自己的颜色，字照 sealText（英文多词取首字母，中文取第一个字）。
 * 用量浮层展开小组后的成员行、通知条目都照这一份取，跟额度卡片、右栏的印章一致。
 */
import { sealText, type MemberLook } from '@host';

export interface MemberSeal {
  readonly text: string;
  readonly background: string;
}

/** name 是界面上显示的名字（已经按 memberDisplayName 补过的那份）。 */
export function memberSeal(
  look: (memberId: string) => MemberLook,
  memberId: string,
  name: string,
): MemberSeal {
  return { text: sealText(name), background: look(memberId).color };
}
