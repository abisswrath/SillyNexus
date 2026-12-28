import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        // React changes far less often than the app: its own chunk stays cached across SillyNexus updates.
        manualChunks: (id: string) => (/\/node_modules\/(react|react-dom|scheduler)\//.test(id) ? 'react' : undefined),
      },
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // Files share a process, which halves the run. A test that changes something global has to put it back.
    isolate: false,
  },
} as Parameters<typeof defineConfig>[0]);
