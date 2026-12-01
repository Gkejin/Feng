/**
 * 成员头像：接进来的外部产品用它们自己的官方图标，按成员编号认；没有图标的成员照旧只显示名字。
 * 用户 2026-12-02 定：安装包里直接带各家官方图标当成员头像。
 */
import antigravity from '../../assets/members/antigravity.png';
import claude from '../../assets/members/claude.png';
import gemini from '../../assets/members/gemini.png';
import marvis from '../../assets/members/marvis.png';

const ICONS: Readonly<Record<string, string>> = { antigravity, claude, gemini, marvis };

/** 成员编号对应的头像地址；编号带后缀的（例如 antigravity-claude）按前缀认。没有就是空串。 */
export function memberIcon(memberId: string): string {
  const exact = ICONS[memberId];
  if (exact !== undefined) return exact;
  const prefix = memberId.split(/[-_:]/)[0] ?? '';
  return ICONS[prefix] ?? '';
}
