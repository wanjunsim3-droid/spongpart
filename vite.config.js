import { cp } from 'node:fs/promises';
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// Keep the original URLs used by inline styles and scripts while building only
// public site assets. Repository files and Worker runtime configuration stay out.
const publicAssets = [
  'CNAME', 'images', 'favicon.ico', 'favicon.svg', 'favicon-32x32.png',
  'favicon-192x192.png', 'favicon-512x512.png', 'apple-touch-icon.png'
];

export default defineConfig({
  base: './',
  publicDir: false,
  plugins: [{
    name: 'copy-site-assets',
    apply: 'build',
    writeBundle({ dir }) {
      return Promise.all(publicAssets.map(path =>
        cp(resolve(__dirname, path), resolve(dir, path), { recursive: true })
      ));
    }
  }],
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        ddanddara: resolve(__dirname, 'ddanddara.html'),
        admin: resolve(__dirname, 'admin.html')
      }
    }
  }
});
