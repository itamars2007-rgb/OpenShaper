import { boardStore } from './store';
import {
  getLength,
  getMaxWidth,
  getThickness,
  getVolume,
  getRockerAtPos,
} from '@openshaper/kernel';

export const claudeBridge = {
  getBoard() {
    const b = boardStore.getState().board;
    if (!b) throw new Error('No board loaded');

    return {
      lengthCm: getLength(b),
      widthCm: getMaxWidth(b),
      thicknessCm: getThickness(b),
      volumeLiters: getVolume(b) / 1000,
      noseRockerCm: getRockerAtPos(b, getLength(b)),
      tailRockerCm: getRockerAtPos(b, 0),
    };
  },

  resize(length: number, width: number, thickness: number) {
    const b = boardStore.getState().board;
    if (!b) throw new Error('No board loaded');

    if (![length, width, thickness].every(
      v => Number.isFinite(v) && v > 0
    )) throw new Error('Invalid dimensions');

    boardStore.getState().scaleBoard(
      length / getLength(b),
      width / getMaxWidth(b),
      thickness / getThickness(b)
    );

    return this.getBoard();
  },

  undo() {
    boardStore.getState().undo();
    return this.getBoard();
  },
};

const transportUrl = 'http://127.0.0.1:47831';

async function pollClaude() {
  try {
    const response = await fetch(`${transportUrl}/next`);
    if (!response.ok) return;

    const command = await response.json();
    if (!command) return;

    let result;
    let error;

    try {
      switch (command.action) {
        case 'get_board':
          result = claudeBridge.getBoard();
          break;

        case 'resize_board':
          result = claudeBridge.resize(
            command.args.length,
            command.args.width,
            command.args.thickness
          );
          break;

        case 'undo':
          result = claudeBridge.undo();
          break;

        default:
          throw new Error('Unknown command');
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }

    await fetch(`${transportUrl}/result`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: command.id,
        result,
        error
      })
    });
  } catch {
    // MCP server is not running yet.
  } finally {
    setTimeout(pollClaude, 1000);
  }
}

if (import.meta.env.DEV && typeof window !== 'undefined') {
  void pollClaude();
}
