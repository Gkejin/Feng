import { describe, expect, it } from 'vitest';
import {
  applyFailure,
  applyStatusFrame,
  KEEP_CHATS_EMPTY,
  keepChatsFailureText,
  keepSwitchView,
  startToggle,
  type KeepChatsState,
} from './keep-chats';

function loaded(keepChats: boolean): KeepChatsState {
  return applyStatusFrame(KEEP_CHATS_EMPTY, { op: 'status', ok: true, keepChats });
}

describe('「用完删掉 Gemini 里的会话」开关', () => {
  it('开关值等于 !keepChats：默认用完就删，显示开', () => {
    expect(keepSwitchView(loaded(false))).toMatchObject({ checked: true, disabled: false });
    expect(keepSwitchView(loaded(true))).toMatchObject({ checked: false, disabled: false });
    // 老后端没带 keepChats：当 false，开关显示开。
    const old = applyStatusFrame(KEEP_CHATS_EMPTY, { op: 'status', ok: true });
    expect(keepSwitchView(old).checked).toBe(true);
  });

  it('没收到状态帧时不能点，写「正在读取…」', () => {
    expect(keepSwitchView(KEEP_CHATS_EMPTY)).toEqual({
      checked: false,
      busy: true,
      disabled: true,
      hint: '正在读取…',
    });
    expect(startToggle(KEEP_CHATS_EMPTY, false, 'r1')).toBe(KEEP_CHATS_EMPTY);
  });

  it('翻动后标切换中、不能重复点；同一请求的状态帧回来以它为准', () => {
    const toggled = startToggle(loaded(false), false, 'r1');
    expect(toggled.keepChats).toBe(true);
    expect(keepSwitchView(toggled)).toMatchObject({ checked: false, busy: true, disabled: true });
    expect(startToggle(toggled, true, 'r2')).toBe(toggled);
    // 别的状态帧（连接变了）不打断这次保存。
    expect(applyStatusFrame(toggled, { op: 'status', ok: true, keepChats: false })).toBe(toggled);
    const saved = applyStatusFrame(toggled, {
      op: 'status',
      ok: true,
      requestId: 'r1',
      keepChats: true,
    });
    expect(keepSwitchView(saved)).toMatchObject({ checked: false, busy: false, disabled: false });
  });

  it('回 ok:false 时翻回原值并带出原因', () => {
    const toggled = startToggle(loaded(false), false, 'r1');
    const failed = applyFailure(toggled, 'r1', '开关没存上：风的数据文件夹写不进去，稍后再点一次');
    expect(failed.keepChats).toBe(false);
    expect(keepSwitchView(failed).checked).toBe(true);
    expect(failed.keepError).toBe('开关没存上：风的数据文件夹写不进去，稍后再点一次');
    // 别的请求的失败不算。
    expect(applyFailure(toggled, 'r9', 'x')).toBe(toggled);
  });

  it('原因没带「没存上」时补上，空原因也有一句', () => {
    expect(keepChatsFailureText('磁盘满了')).toBe('没存上：磁盘满了');
    expect(keepChatsFailureText('')).toBe('没存上：风没说原因，稍后再点一次');
  });
});
