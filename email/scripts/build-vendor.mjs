// Bundles vendor-src/firebase.js into public/vendor/firebase.js (ESM, minified).
// Run after changing the Firebase version: npm run build:vendor
import { build } from 'esbuild';

await build({
    entryPoints: ['vendor-src/firebase.js'],
    outfile: 'public/vendor/firebase.js',
    bundle: true,
    format: 'esm',
    minify: true,
    target: ['es2020'],
    legalComments: 'eof',
    logLevel: 'info'
});
