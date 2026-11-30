import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // 界面插件（plugins/<编号>/client/ui）只经它拿宿主接口，见 src/host/index.ts。
      '@host': fileURLToPath(new URL('./src/host/index.ts', import.meta.url)),
    },
    // 插件目录在 apps/ui 外面、自己不装 react：一律用这里这份，免得打进两份。
    dedupe: ['react', 'react-dom'],
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
