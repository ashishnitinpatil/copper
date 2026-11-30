import { defineConfig } from 'vite';
import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  // Copper's own port (Cu = 29), clear of other dev servers; Google's OAuth
  // origins and API key allow exactly this one, so never fall back to another.
  server: { port: 2929, strictPort: true },
  plugins: [
    // cr-sqlite registers its IndexedDB store with durability "relaxed", which
    // lets a save report done before IndexedDB has it — closing the tab right
    // after can lose that save. Use the store's normal mode: a save is on disk
    // when it returns.
    {
      name: 'crsqlite-durable-saves',
      transform(code, id) {
        if (!id.includes('@vlcn.io/crsqlite-wasm/dist/index.js')) return;
        const relaxed = '{ durability: "relaxed" }';
        if (!code.includes(relaxed)) throw new Error('crsqlite-wasm changed: re-check its IndexedDB durability');
        return code.replace(relaxed, '{ durability: "default" }');
      },
    },
    // After any schema change, cr-sqlite's automigrateTo VACUUMs: it rewrites
    // the whole database, all of it held in memory until it commits. On a phone
    // with a big book that kept the app on its loading screen for minutes, and
    // started over each time the app was closed. Nothing needs it; skip it.
    {
      name: 'crsqlite-no-vacuum-on-migrate',
      transform(code, id) {
        if (!id.includes('@vlcn.io/crsqlite-wasm/dist/DB.js')) return;
        const vacuum = 'await this.exec(`VACUUM;`);';
        if (!code.includes(vacuum)) throw new Error('crsqlite-wasm changed: re-check automigrateTo’s VACUUM');
        return code.replace(vacuum, '');
      },
    },
    react(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Copper',
        short_name: 'Copper',
        description: 'Copper is a local-first personal finance tracker you and your AI keep together, synced privately through your own Google Drive.',
        theme_color: '#1c1410',
        background_color: '#1c1410',
        display: 'standalone',
        orientation: 'portrait',
        scope: '/',
        start_url: '/',
        categories: ['finance', 'productivity', 'utilities'],
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        shortcuts: [
          { name: 'Add expense', short_name: 'Add', url: '/add', icons: [{ src: '/icon-192.png', sizes: '192x192' }] },
          { name: 'Review queue', short_name: 'Review', url: '/review', icons: [{ src: '/icon-192.png', sizes: '192x192' }] },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,wasm}'],
        // Landing/social imagery isn't needed offline — keep it out of the precache bundle.
        globIgnores: ['**/brand/**', '**/og-image.png'],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        navigateFallback: '/index.html',
        // The sign-in popup's /api/auth/* pages come from the Worker, never the app shell.
        // Files opened directly (sitemap.xml, llms.txt, a full-size screenshot)
        // come from the host too, not the app's "not found" page.
        navigateFallbackDenylist: [/^\/api\//, /\/[^/?]+\.[a-z0-9]+(\?.*)?$/i],
        cleanupOutdatedCaches: true,
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  optimizeDeps: {
    exclude: ['@vlcn.io/crsqlite-wasm'],
  },
});
