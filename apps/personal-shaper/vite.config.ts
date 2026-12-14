import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { chatMiddleware, DEFAULT_BUDGET_USD, DEFAULT_MODEL } from './server/chat';
import { libraryMiddleware } from './server/library';

// Local prototype only: nothing here is built for deployment.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, '');
  // The Personal-Shaper documents folder (templates and rules live there, not in this repo).
  const docsDir = resolve(import.meta.dirname, env.PS_DOCS_DIR ?? '../../../Personal-Shaper');

  const library: Plugin = {
    name: 'personal-shaper-server',
    configureServer(server) {
      server.middlewares.use(libraryMiddleware(docsDir));
      // The Claude API key stays here (.env, gitignored); the browser never sees it.
      server.middlewares.use(
        chatMiddleware({
          docsDir,
          apiKey: env.ANTHROPIC_API_KEY || undefined,
          model: env.PS_MODEL || DEFAULT_MODEL,
          budgetUsd: Number(env.PS_SESSION_BUDGET_USD) || DEFAULT_BUDGET_USD,
          origins: ['http://127.0.0.1:5180', 'http://localhost:5180'],
        }),
      );
    },
  };

  return {
    plugins: [react(), library],
    // The engine tools used by the MCP server, read-only (Projects/15 §3).
    resolve: { alias: { '@ps-web': resolve(import.meta.dirname, '../web/src') } },
    server: { port: 5180, strictPort: true, host: '127.0.0.1' },
  };
});
