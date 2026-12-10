import { defineConfig } from 'vite';

export default defineConfig({
  base: '/coolmath-cable-tidy/',
  build: {
    outDir: 'dist',
    assetsInlineLimit: 0,
    // two pages: the 2D game at the root and the first-person 3D prototype in /fps/ (Three.js)
    rolldownOptions: { input: { main: 'index.html', fps: 'fps/index.html' } },
    chunkSizeWarningLimit: 700,
  },
});
