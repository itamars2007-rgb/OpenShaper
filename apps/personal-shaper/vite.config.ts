import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { libraryMiddleware } from './server/library';

// Local prototype only: nothing here is built for deployment.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, '');
  // The Personal-Shaper documents folder (templates and rules live there, not in this repo).
  const docsDir = resolve(import.meta.dirname, env.PS_DOCS_DIR ?? '../../../Personal-Shaper');

  const library: Plugin = {
    name: 'personal-shaper-library',
    configureServer(server) {
      server.middlewares.use(libraryMiddleware(docsDir));
    },
  };

  return {
    plugins: [react(), library],
    server: { port: 5180, strictPort: true, host: '127.0.0.1' },
  };
});
