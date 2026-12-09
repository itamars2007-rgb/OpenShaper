import { createBoardStore } from '@openshaper/store';

/** App-wide board document store (single instance for the session). */
export const boardStore = createBoardStore();

if (import.meta.env.DEV && typeof window !== 'undefined') {
  import('./claude-bridge').then(({ claudeBridge }) => {
    Object.assign(window, { claudeBridge });
  });
}
