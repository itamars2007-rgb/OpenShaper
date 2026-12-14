/**
 * Applies a fit plan to the template with the same store actions the MCP
 * tools use (resize with rocker 'keep', then set_target_volume), and measures
 * the result. Engine code is used as-is (Projects/15 §3).
 */
import type { BezierBoard } from '@openshaper/kernel';
import { getLength, getMaxWidth } from '@openshaper/kernel';
import type { createBoardStore } from '@openshaper/store';
import { computeBoardMetrics } from '@ps-web/board-metrics';
import type { BoardFacts } from './rules-check';

type Store = ReturnType<typeof createBoardStore>;

export interface AppliedFit {
  facts: BoardFacts;
  volumeErrorL: number;
}

/** Template facts the board file does not carry (from the template's spec). */
export interface TemplateFacts {
  tail: string;
}

export function applyFit(
  store: Store,
  template: BezierBoard,
  target: { lengthCm: number; widthCm: number; volumeL: number },
  extra: TemplateFacts,
): AppliedFit {
  const s = store.getState();
  s.load(template);
  const b = store.getState().board!;
  // Thickness follows the width at first; set_target_volume then sets the volume.
  const fW = target.widthCm / getMaxWidth(b);
  s.scaleBoard(target.lengthCm / getLength(b), fW, fW, 'keep');
  const fit = store.getState().setTargetVolume(target.volumeL);
  const facts = measure(store.getState().board!, extra);
  return { facts, volumeErrorL: fit.after - target.volumeL };
}

export function measure(board: BezierBoard, extra: TemplateFacts): BoardFacts {
  const m = computeBoardMetrics(board);
  return {
    lengthCm: m.lengthCm,
    maxWidthCm: m.width.maxCm,
    maxThicknessCm: m.thickness.maxCm,
    volumeL: m.volumeL,
    volumeCoefficient: m.volumeCoefficient.value,
    widePointXCm: m.width.maxPosFromTailCm,
    n12WidthCm: m.width.at12inFromNoseCm,
    t12WidthCm: m.width.at12inFromTailCm,
    noseRockerCm: m.stringerRocker.aboveLowest.noseTipCm,
    tailRockerCm: m.stringerRocker.aboveLowest.tailTipCm,
    apexXCm: m.stringerRocker.lowestPoint.xFromTailCm,
    tail: extra.tail,
    finSetup: m.structure.finSetup ?? undefined,
  };
}
