import { definePlugin } from '@host';
import { ButlerFilledHint, KnowledgePage } from './KnowledgePage';
import { startKnowledge } from './session';
import './knowledge-center.css';

/** 资料库：笔记、问答和图片搜索在一张整页里；左栏入口、命令面板和设置搜索都开这一页。 */
export default definePlugin({
  id: 'knowledge',
  title: '资料库',
  backend: 'knowledge',
  activate: startKnowledge,
  contributes: [
    {
      slot: 'app.page',
      component: KnowledgePage,
      page: {
        id: 'main',
        label: '资料库',
        icon: 'books',
      },
    },
    // 交给风回答后整页已收起，那条轻提示挂在这层。
    { slot: 'app.overlay', component: ButlerFilledHint },
  ],
});
