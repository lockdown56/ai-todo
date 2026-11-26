/**
 * Build the two faces of the bundle from `src/`.
 *
 * The Host half is plain ESM consumed by the Loader. The Client half is the
 * lazy-CJS factory the browser module system expects: one script that calls
 * `window.__ModuleLoader__.load({ id, factory })` and answers `require` from the
 * platform module table, so React is never bundled. Both write to `lib/`; a
 * single build emits each face after one clean, which keeps them in step.
 *
 * Styling stays a plain string: `x.css?inline` becomes a module exporting the
 * stylesheet text, injected by the page as a `<style>` element. That keeps the
 * build free of a CSS pipeline while leaving the theme tokens untouched.
 *
 * @module @local/task-board/tsdown.config
 */
import { readFile } from 'node:fs/promises'
import { defineConfig } from 'tsdown'

/** Plugin id: the loader row name, the module-table key, and the package name. */
const ID = '@local/task-board'

/**
 * Turn `x.css?inline` into a module whose default export is the stylesheet text.
 * @returns the tsdown plugin.
 */
function cssInline() {
  return {
    name: 'task-board-css-inline',
    async load(id: string) {
      if (!id.endsWith('.css?inline')) return null
      const text = await readFile(id.slice(0, -'?inline'.length), 'utf8')
      return `export default ${JSON.stringify(text)}`
    },
  }
}

export default defineConfig([
  {
    name: `${ID}/host`,
    entry: { index: 'src/host/index.ts' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    dts: false,
    clean: true,
    fixedExtension: false,
    // The volatile config field needs a schemastery schema at runtime, and a
    // linked install reads only `lib/`. Bundling it keeps the Host artifact a
    // single self-contained ESM file, so the plugin resolves no dependency of
    // its own in whatever profile mounts it.
    noExternal: ['@deepseek-ai/schemastery', '@deepseek-ai/cosmokit'],
  },
  {
    name: `${ID}/client`,
    entry: { client: 'src/client/index.tsx' },
    outDir: 'lib',
    format: ['cjs'],
    platform: 'browser',
    target: 'es2024',
    dts: false,
    clean: false,
    sourcemap: true,
    // React comes from the platform module table; the factory receives it
    // through `require`, so a second copy can never reach the page.
    deps: { neverBundle: ['react', 'react-dom', 'react/jsx-runtime'] },
    plugins: [cssInline()],
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(ID)}, factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
])
