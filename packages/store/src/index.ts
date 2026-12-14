/** @openshaper/store — board document, command/undo, derived-spec selectors. */
export {
  createBoardStore,
  type BoardState,
  type HistoryEntry,
  type RejectedEdit,
  type Selection,
} from './board-store';
export {
  addRefPoint,
  addRefPoints,
  deleteRefPoint,
  nextRefPointId,
  refPointDraftAt,
  refPointInPane,
  updateRefPoint,
  alignTangentsHorizontal,
  alignTangentsVertical,
  canDeleteKnot,
  canLockKnot,
  deleteKnot,
  enforceJunctions,
  extendKnotTangent,
  fairKnot,
  getTargetSpline,
  insertCrossSection,
  insertKnotAt,
  moveKnotEnd,
  moveKnotTangent,
  moveCrossSectionPosition,
  removeCrossSection,
  sameTarget,
  scaleBoard,
  sectionsOutOfRange,
  setKnotContinuous,
  setKnotLock,
  setKnotTangentLength,
  zeroKnotTangent,
  withCrossSections,
  withSpline,
  type RefPointDraft,
  type SplineTarget,
} from './edits';
export { selectSpecs, type BoardSpecs } from './selectors';
export {
  fixInsertedSection,
  handleAngleDeg,
  ALIGN_FROM_DEG,
  CORNER_DEG,
  type InsertFix,
} from './section-insert-g1';
export { fitDeckToFoil, fitDeckToMap, HANDLE_STRETCH, type DeckMap } from './deck-foil-fit';
export { fitTargetVolume } from './target-volume';
export { resizeBoard, RESIZE_ROCKER_MODES, type ResizeRocker } from './resize-rocker';
