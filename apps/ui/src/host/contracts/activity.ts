/**
 * 群插件真正要用的活动能力：通知、用量和开始订阅事件。
 * 只从中性 host/kit 取类型与 store；这里不反向引用任何 components。
 */
import { serviceRef } from '../define';
import type { ActivityItem } from '../kit/activity-store';

export { startActivity, requestOpenInbox, setViewingSession } from '../kit/activity-store';
export type { ActivityItem } from '../kit/activity-store';

/** 群插件提供「跳到这条活动消息」的中性导航能力，宿主据此装配通知。 */
export const ACTIVITY_JUMP = serviceRef<(item: ActivityItem) => void>('groups.activityJump');
