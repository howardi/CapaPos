import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'branding/favicon.png', 'branding/uchpos-icon-192.png', 'branding/uchpos-icon-512.png'],
      manifest: {
        name: 'UchPOS',
        short_name: 'UchPOS',
        description: 'Offline-first inventory & POS for electronics retail',
        theme_color: '#0B1120',
        background_color: '#0B1120',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: 'branding/uchpos-icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'branding/uchpos-icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'branding/uchpos-icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        navigateFallback: '/index.html',
        cleanupOutdatedCaches: true,
      },
    }),
  ],
});
