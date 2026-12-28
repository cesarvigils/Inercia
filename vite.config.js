import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = (path) => fileURLToPath(new URL(path, import.meta.url));

// Ramas de Vercel que se publican con datos inventados.
const DEMO_BRANCHES = ['admin-demo', 'claude/brave-ritchie-lha09h'];

/*
 * Demo del panel: datos inventados en vez de Firebase (demo/). Solo
 * DEMO_BRANCHES en Vercel, o `npm run demo` acá. Producción nunca es demo.
 */
const isDemo = (mode) =>
    process.env.VERCEL_ENV !== 'production' && (mode === 'demo' || DEMO_BRANCHES.includes(process.env.VERCEL_GIT_COMMIT_REF));

export default defineConfig(({ mode }) => {
    const demo = isDemo(mode);
    return {
        define: { __AC_DEMO__: JSON.stringify(demo) },
        // El kiosco se publica solo con el demo hasta que exista su servidor.
        build: { outDir: 'dist', target: 'es2022', rollupOptions: { input: [root('index.html'), ...(demo ? [root('kiosk.html')] : [])] } },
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
                      handler: (_html, { path }) => [{ tag: 'script', attrs: { type: 'module', src: path.includes('kiosk') ? '/demo/kiosk-boot.js' : '/demo/boot.js' }, injectTo: 'head-prepend' }]
                  }
              }]
            : []
    };
});
