// How a build marks the code a crash report can name. A report says where in den-kit's built code
// an error happened (consent/crash-report.ts). Sentry reads that place in the source with the
// file's source map, and finds the map by a debug ID that the file and its map share.
//
// Sentry's bundler plugins write the ID into each bundle and its map while it is built. They do
// nothing else here: they upload nothing, make no release in Sentry and send nothing about the
// build. Two builds use them: the page's (vite.config.ts), for the chunks of den-kit's page, and
// the app's (scripts/build-desktop.ts), for its main process. Nothing else reports errors, so
// nothing else is marked: not the bundles of the workers, which compile and run the code of a
// work, and not the player, which den-kit copies into the works people export.
//
// The maps are written beside the bundles and never ship (electron-builder.yml,
// scripts/package-web.ts). scripts/source-maps.ts gathers them for a release.
import type { BuildOptions } from 'esbuild';
import { sentryEsbuildPlugin } from '@sentry/bundler-plugins/esbuild';
import { sentryVitePlugin } from '@sentry/bundler-plugins/vite';

const MARK_ONLY = {
  telemetry: false,
  sourcemaps: { upload: false, delete: false },
  // den-kit names its release when Sentry starts (consent/crash-report.ts). The plugins leave
  // releases alone when they are given no name.
  release: { name: '' },
};

/** The Vite plugins that mark the chunks of a page. Vite keeps them out of the page's worker bundles. */
export const viteDebugIds = () => sentryVitePlugin(MARK_ONLY);

/**
 * The esbuild options that mark a bundle and write its source map. The plugin puts a module of its
 * own in front of the entry point, and esbuild takes a CommonJS bundle's strict mode from its entry
 * point, so the banner is what keeps den-kit's code in strict mode.
 */
export const esbuildDebugIds = () =>
  ({
    sourcemap: true,
    banner: { js: '"use strict";' },
    plugins: [sentryEsbuildPlugin(MARK_ONLY)],
  }) satisfies BuildOptions;
