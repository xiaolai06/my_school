import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * Vite 配置。
 *
 * 端口选择：5173/5174/5175 已被本机其它实例占用，
 * 因此默认使用 5180，可用 `PORT=xxxx npm run dev` 覆盖。
 */
export default defineConfig(() => {
  // config 文件所在目录，即 apps/web（无论从 src 直跑还是从 dist 运行都成立）
  const webRoot = fileURLToPath(new URL('.', import.meta.url));

  const envPort = process.env.PORT;
  const port = Number.parseInt(envPort ?? '5180', 10);

  const apiTarget = process.env.VITE_API_BASE_URL ?? 'http://127.0.0.1:3080';

  // 开发期把 /api 代理到后端，使其与生产环境「同源」一致：
  // 前端因此无需处理跨域，也不需要携带凭据的 CORS。
  const proxy = {
    '/api': { target: apiTarget, changeOrigin: true },
  };

  return {
    plugins: [react()],

    resolve: {
      alias: {
        '@': `${webRoot}src`,
      },
    },

    server: {
      host: '127.0.0.1',
      port: Number.isFinite(port) ? port : 5180,
      strictPort: true,
      proxy,
    },

    preview: {
      host: '127.0.0.1',
      port: (Number.isFinite(port) ? port : 5180) + 1,
      strictPort: true,
      proxy,
    },

    build: {
      target: 'es2022',
      sourcemap: true,
      rollupOptions: {
        output: {
          // 把不常变的依赖单独成块，利于浏览器长期缓存
          manualChunks: {
            react: ['react', 'react-dom', 'react-router-dom'],
          },
        },
      },
    },

    // UI/access 的正式 WebP 由同步脚本发布到 public/orulink，按页面引用。
    assetsInlineLimit: 4096,
  };
});
