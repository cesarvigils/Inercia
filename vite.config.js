import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = (path) => fileURLToPath(new URL(path, import.meta.url));

/*
 * Demo del panel: datos inventados en vez de Firebase (demo/). Solo la rama
 * `admin-demo` en Vercel, o `npm run demo` acá. Producción nunca es demo.
 */
const isDemo = (mode) =>
    process.env.VERCEL_ENV !== 'production' && (mode === 'demo' || process.env.VERCEL_GIT_COMMIT_REF === 'admin-demo');

export default defineConfig(({ mode }) => {
    const demo = isDemo(mode);
    return {
        define: { __AC_DEMO__: JSON.stringify(demo) },
        build: { outDir: 'dist' },
        resolve: {
            alias: demo
                ? Object.fromEntries(['app', 'auth', 'firestore', 'storage'].map((name) => [`firebase/${name}`, root(`demo/firebase/${name}.js`)]))
                : {}
        },
        plugins: demo
            ? [{
                  name: 'inercia-admin-demo',
                  transformIndexHtml: {
                      order: 'pre',
                      handler: () => [{ tag: 'script', attrs: { type: 'module', src: '/demo/boot.js' }, injectTo: 'head-prepend' }]
                  }
              }]
            : []
    };
});
