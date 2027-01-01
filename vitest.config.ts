import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defineConfig } from 'vitest/config';

/**
 * Source files in this package are written with explicit `.js` specifiers (ESM convention,
 * `verbatimModuleSyntax`), but the actual files on disk are `.ts`. Vite does not rewrite a
 * relative `.js` specifier to `.ts` for files outside its own dependency crawl, and tests in
 * `__tests__/` import `../src/X.js` while those files live in `src/`. This plugin closes both
 * gaps so the test suite resolves against the real source rather than the built `dist/` --
 * keeping the tests a faithful check of what ships.
 */
function foundationSourceResolver() {
  return {
    name: 'ottili-foundation-core-source-resolver',
    resolveId(source: string, importer: string | undefined) {
      if (!importer || !source.startsWith('.')) return null;
      const importerDir = dirname(importer);
      const candidates: string[] = [];
      const bare = join(importerDir, source);
      candidates.push(bare);
      if (source.endsWith('.js')) candidates.push(bare.slice(0, -3) + '.ts');
      // Tests in `__tests__/` import the package's own modules with both `../src/X.js` and
      // bare `./X.js` spellings that point at the source tree, not at the test directory.
      // Resolve those to ../src/<name>.ts as well, so every test resolves against real source
      // rather than the built dist/ -- keeping the tests a faithful check of what ships.
      const stripped = source.replace(/^\.\.\//, '').replace(/^\.\//, '');
      const srcVariant = join(importerDir, '..', 'src', stripped);
      candidates.push(srcVariant);
      if (source.endsWith('.js')) candidates.push(srcVariant.slice(0, -3) + '.ts');
      for (const candidate of candidates) {
        if (existsSync(candidate)) return candidate;
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [foundationSourceResolver()],
  resolve: {
    alias: {
      '@ottili/foundation-core': fileURLToPath(new URL('./src', import.meta.url)),
      '@ottili/foundation-contracts': fileURLToPath(new URL('../foundation-contracts/src', import.meta.url)),
      '@ottili/contracts-core': fileURLToPath(new URL('../contracts-core/src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['__tests__/**/*.test.ts'],
  },
});
