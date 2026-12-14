import { definePlugin } from '@host';
import { NovelPage } from './NovelPage';
import './novel.css';

/** 写小说：左栏底部一个入口，打开是一整页写作台（大纲与设定 · 正文 · 场景卡与检查）。 */
export default definePlugin({
  id: 'novel',
  title: '写小说',
  backend: 'novel',
  contributes: [
    {
      slot: 'app.page',
      component: NovelPage,
      page: {
        id: 'main',
        label: '写小说',
        icon: 'pencil',
        keywords: ['小说', '长篇', '写作', '大纲', '设定', '人设', '伏笔', '续写'],
      },
    },
  ],
});
