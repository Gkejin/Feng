/**
 * Marvis 成员插件：界面只发一个命令「用风打开 Marvis」。
 * 风打开的 Marvis 带着调试端口，风才看得见它、帮你自动点确认卡；你直接双击打开的 Marvis 风连不上。
 * 结果不回在命令里，插件发一条 dispatch/notice 说打开了没有、没打开为什么。
 */

export const MEMBER_MARVIS_COMMAND_EVENT = 'member-marvis/command';
