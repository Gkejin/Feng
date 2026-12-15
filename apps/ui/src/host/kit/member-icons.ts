/**
 * 成员头像：接进来的外部产品用它们自己的官方图标，按成员编号认；风用自己的应用图标。
 * 随安装包内置各家官方图标作为成员头像；Codex 还没有官方图，没有图标的成员由 MemberAvatar 画字印。
 */
import antigravity from '../../assets/members/antigravity.png';
import claude from '../../assets/members/claude.png';
import feng from '../../assets/members/feng.png';
import gemini from '../../assets/members/gemini.png';
import marvis from '../../assets/members/marvis.png';

const ICONS: Readonly<Record<string, string>> = { antigravity, claude, feng, gemini, marvis };

/** 成员编号对应的头像地址；编号带后缀的（例如 antigravity-claude）按前缀认。没有就是空串。 */
export function memberIcon(memberId: string): string {
  const exact = ICONS[memberId];
  if (exact !== undefined) return exact;
  const prefix = memberId.split(/[-_:]/)[0] ?? '';
  return ICONS[prefix] ?? '';
}
