import { definePlugin } from '@host';

/** 画布：主区一个页签的画板，第 0 轮先留空壳，界面贡献后面几轮再填。 */
export default definePlugin({
  id: 'canvas',
  title: '画布',
  backend: 'canvas',
  contributes: [],
});
