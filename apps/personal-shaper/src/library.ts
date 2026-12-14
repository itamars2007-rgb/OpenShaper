/** Loads verified templates from the dev server's /library route. */
import { readBoardJson } from '@openshaper/io';
import type { BezierBoard } from '@openshaper/kernel';

export const GROVELER_BOARD = '/library/Board-Library/05-Groveler/groveler-ref_v1.0.built.board';

export async function fetchTemplate(url: string): Promise<BezierBoard> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return readBoardJson(await res.text()).board;
}
