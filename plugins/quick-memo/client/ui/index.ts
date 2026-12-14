import { definePlugin } from '@host';
import { QuickMemoPage } from './QuickMemoPage';
import './quick-memo.css';

/** 随手记：左栏底部一个入口，打开是一整页随手记清单；速记小窗由外壳管，记下的条目在这里整理。 */
export default definePlugin({
  id: 'quick-memo',
  title: '随手记',
  backend: 'quick-memo',
  contributes: [
    {
      slot: 'app.page',
      component: QuickMemoPage,
      page: {
        id: 'main',
        label: '随手记',
        icon: 'pencil',
        keywords: ['速记', '记一笔', '便条', '灵感', '待办', '汇总', '截图'],
      },
    },
  ],
});
