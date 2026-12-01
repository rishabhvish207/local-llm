import { build } from 'esbuild';

await build({
  entryPoints: ['src/main/main.ts', 'src/preload/preload.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  entryNames: '[name]',
  target: 'node24',
  external: ['electron'],
});
