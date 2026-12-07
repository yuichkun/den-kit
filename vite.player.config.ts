// The player's own build (dist/player/, after den-kit's): player.html and its files
// at relative paths, with a manifest that lists them, so den-kit can copy the player
// into a work's playable build (src/editor/playable.ts). Its files go in the folder
// the playable build keeps for them (PLAYER_FOLDER), apart from the work's files.
import { defineConfig } from 'vite-plus';
import vue from '@vitejs/plugin-vue';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundledPackages } from './scripts/licenses.ts';
import { PLAYER_FOLDER } from './src/work/playable.ts';

const kit = dirname(fileURLToPath(import.meta.url));
// The packages the player bundles, for the desktop app's license notices (scripts/licenses.ts).
const packages = bundledPackages(kit);

export default defineConfig({
  root: kit,
  base: './',
  // den-kit's own public files (the showcase) are not the player's.
  publicDir: false,
  plugins: [
    vue({ template: { compilerOptions: { isCustomElement: tag => tag.startsWith('dk-') } } }),
    packages.plugin(),
  ],
  resolve: { dedupe: ['@unworklet/core'] },
  worker: { format: 'es', plugins: () => [packages.worker()] },
  build: {
    outDir: join(kit, 'dist/player'),
    emptyOutDir: true,
    assetsDir: PLAYER_FOLDER.slice(0, -1),
    target: 'es2022',
    manifest: 'manifest.json',
    chunkSizeWarningLimit: 20000,
    reportCompressedSize: false,
    rolldownOptions: { input: { player: join(kit, 'player.html') } },
  },
});
