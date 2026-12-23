// Bundles the coin launch code for the /admin page.
import { build } from 'esbuild';

await build({
  entryPoints: ['launchpad/src/launch.js'], bundle: true, outfile: 'public/dist/launch.js', format: 'iife', globalName: 'SocialLaunch',
  platform: 'browser', target: 'es2020', minify: true, inject: ['launchpad/src/shim.js'],
  define: { global: 'globalThis', 'process.env.NODE_ENV': '"production"' }, logLevel: 'info',
});
