/*
 * vite.config.js
 *
 * Vite build config for this multi-page site (not a single-page app).
 * rollupOptions.input lists every real HTML entry point Vite should
 * build/bundle: index.html (home), standings.html, contacto.html,
 * reservas.html, reserva.html (one booking) and suscripcion.html. If a new top-level page is added later, it needs to be
 * added here too, or Vite won't include it in the production build
 * (`vite build`) output — the dev server (`vite`) serves any file by
 * path regardless, so a missing entry here can go unnoticed until you
 * actually run a production build.
 *
 * vite-partials.js inlines the shared header/menu/nav, footer and
 * background video (partials/*.html) into every page — a new page gets
 * them with <!-- @partial site-header --> etc.
 *
 * DEMO: the same pages with made-up data and nothing real behind them
 * (demo/, documentation/demo.md). Built with `npm run demo:build`, and by
 * Vercel for the `demo` branch only. inerciahn.com (VERCEL_ENV=production)
 * is never a demo.
 */

import { defineConfig } from 'vite'
import { resolve } from 'path'
import partials from './vite-partials.js'

export function isDemo(mode, env = process.env) {
  if (env.VERCEL_ENV === 'production') return false
  return mode === 'demo' || env.VERCEL_GIT_COMMIT_REF === 'demo'
}

const root = (file) => resolve(__dirname, file)

const demoBoot = {
  name: 'inercia-demo',
  transformIndexHtml: {
    order: 'pre',
    handler: () => [
      { tag: 'meta', attrs: { name: 'robots', content: 'noindex' }, injectTo: 'head' },
      { tag: 'script', attrs: { type: 'module', src: '/demo/boot.js' }, injectTo: 'head-prepend' }
    ]
  }
}

export default defineConfig(({ mode }) => {
  const demo = isDemo(mode)

  return {
    define: { __DEMO__: JSON.stringify(demo) },
    resolve: {
      alias: demo
        ? Object.fromEntries(['app', 'auth', 'firestore', 'storage']
          .map((name) => [`firebase/${name}`, root(`demo/firebase/${name}.js`)]))
        : {}
    },
    plugins: [
      partials({ dir: root('partials') }),
      ...(demo ? [demoBoot] : [])
    ],
    build: {
      rollupOptions: {
        input: {
          main: root('index.html'),
          standings: root('standings.html'),
          contacto: root('contacto.html'),
          reservas: root('reservas.html'),
          reserva: root('reserva.html'),
          suscripcion: root('suscripcion.html'),
          404: root('404.html')
        }
      }
    }
  }
})
