/**
 * 点名名单：输入框里打「@」弹出的和 @ 按钮列的是同一份。在册成员排前、按登记的先后，
 * 小组里有、在册名单里没有的接在后面；按 @ 后面打的字筛，忽略空格和大小写。
 * 没点名时输入框下那句交给谁，也按这份名单取名字和在不在岗。
 */
import { useMemo } from 'react';
import type { GroupView, MemberOption } from '@host';
import { useWorkspace } from './workspace';

/** 名单里的一行：成员编号、显示名、在不在岗。 */
export interface MentionChoice {
  readonly id: string;
  readonly label: string;
  readonly onDuty: boolean;
}

/** 在册成员和小组成员合成一份，按编号去重；名字用在册的，在不在岗先看小组里的，没写算在岗。 */
export function mergeMentionChoices(
  registered: readonly MemberOption[],
  groupMembers: readonly MemberOption[],
): readonly MentionChoice[] {
  const inGroup = new Map(groupMembers.map((member) => [member.id, member]));
  const seen = new Set<string>();
  const choices: MentionChoice[] = [];
  for (const member of [...registered, ...groupMembers]) {
    if (seen.has(member.id)) continue;
    seen.add(member.id);
    const onDuty = inGroup.get(member.id)?.onDuty ?? member.onDuty;
    choices.push({ id: member.id, label: member.label, onDuty: onDuty !== false });
  }
  return choices;
}

function squash(text: string): string {
  return text.replace(/\s+/gu, '').toLowerCase();
}

/** 按 @ 后面打的字筛：名字或编号去掉空格、不分大小写，包含这些字就留下；没打字全留。 */
export function filterMentionChoices<T extends { readonly id: string; readonly label: string }>(
  choices: readonly T[],
  keyword: string,
): readonly T[] {
  const wanted = squash(keyword);
  if (wanted === '') return choices;
  return choices.filter(
    (choice) => squash(choice.label).includes(wanted) || squash(choice.id).includes(wanted),
  );
}

/** 输入框下那句：没点名时这句交给谁；默认成员不在岗或不在名单里，说清发出去没人接。 */
export function addresseeOf(
  choices: readonly MentionChoice[],
  memberId: string,
): { readonly text: string; readonly warn: boolean } {
  const target = choices.find((choice) => choice.id === memberId);
  if (target === undefined) {
    return { text: '没点名时要发给的成员不在名单里，发出去没人接', warn: true };
  }
  return target.onDuty
    ? { text: `没点名，发给 ${target.label}`, warn: false }
    : { text: `没点名，发给 ${target.label}，但它不在岗，发出去没人接`, warn: true };
}

/** 当前小组能点名的一份名单：在册成员加上小组成员。 */
export function useMentionList(group: GroupView | null): readonly MentionChoice[] {
  const registered = useWorkspace((store) => store.availableMembers);
  const members = group?.members;
  return useMemo(() => mergeMentionChoices(registered, members ?? []), [registered, members]);
}
