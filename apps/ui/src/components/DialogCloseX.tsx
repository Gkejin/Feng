import { Dialog } from '../host';
import { Icon } from '../host/kit/icons';

/**
 * 弹窗右上角的 ×：几张独立弹窗（知识中心、定时任务、撤回中心）统一这样关，Esc 也能关（挑刺 2026-12-01 第 18 条）。
 * 名字就叫「关闭」，读屏和测试按名字都找得到。
 */
export function DialogCloseX() {
  return (
    <Dialog.Close className="dialog-close-x" aria-label="关闭" title="关闭（Esc）">
      <Icon name="x" />
    </Dialog.Close>
  );
}
