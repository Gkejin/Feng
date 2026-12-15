/**
 * 成员、产品头像：有官方图标的（Claude Code、Antigravity、Gemini、Marvis、风）一律画图标，
 * 没有的（目前是 Codex）才画字印。全软件出现成员或 AI 应用头像的地方都走这一个，不各画各的。
 * className 沿用各处原来的尺寸类名（seal、inbox-seal、quota-seal…），图标再加 member-icon 去掉色底、改小圆角。
 */
import type { CSSProperties } from 'react';
import { sealText } from './format';
import { memberIcon } from './member-icons';
import './member-avatar.css';

export interface MemberAvatarProps {
  /** 成员编号，按它认官方图标；带后缀的（antigravity-claude）按前缀认。 */
  readonly memberId: string;
  /** 显示名：没有图标时按它取字印。 */
  readonly label: string;
  /** 字印底色，通常是成员颜色。 */
  readonly color?: string;
  /** 字印上的字，不给就按名字取。 */
  readonly text?: string;
  readonly className?: string;
  readonly style?: CSSProperties;
  /** 端到端认元素用。 */
  readonly 'data-kind'?: string;
}

export function MemberAvatar({
  memberId,
  label,
  color,
  text,
  className = 'seal',
  style,
  'data-kind': kind,
}: MemberAvatarProps) {
  const icon = memberIcon(memberId);
  if (icon !== '') {
    return (
      <img
        className={className + ' member-icon'}
        src={icon}
        alt=""
        aria-hidden="true"
        draggable={false}
        data-member-icon={memberId}
        data-kind={kind}
        style={style}
      />
    );
  }
  return (
    <span
      className={className}
      style={color === undefined ? style : { background: color, ...style }}
      data-kind={kind}
      aria-hidden="true"
    >
      {text ?? sealText(label)}
    </span>
  );
}
