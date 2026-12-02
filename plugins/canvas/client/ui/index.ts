import { definePlugin } from '@host';
import { CanvasPage } from './CanvasPage';
import './canvas.css';

/** 画布：左栏底部一个入口，打开是一整页无限画布；第一版放文字块，后面几轮加图片、导出、生成。 */
export default definePlugin({
  id: 'canvas',
  title: '画布',
  backend: 'canvas',
  contributes: [
    {
      slot: 'app.page',
      component: CanvasPage,
      page: {
        id: 'main',
        label: '画布',
        icon: 'board',
        keywords: ['白板', '无限画布', '草图', '排版', '素材', '出图'],
      },
    },
  ],
});
