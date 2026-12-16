/** 三种模式的图标：底栏模式按钮、模式浮层、斜杠菜单「模式」一类用同一份。 */
import type { ChatMode } from './composer-scope';

export const MODE_ICON: Readonly<Record<ChatMode, 'message' | 'list' | 'gauge'>> = {
  normal: 'message',
  plan: 'list',
  goal: 'gauge',
};
