/**
 * Downloads of the rider's board: the native .board document (opens in the
 * OpenShaper editor) and an STL mesh. Both use the editor's own writers
 * unchanged; nothing here claims the file is ready for production.
 */
import type { BezierBoard } from '@openshaper/kernel';
import { boardDocumentJson, exportBoard, slugifyName, type BoardMeta } from '@ps-web/file-io';
import type { RangeMark } from './brain/range-mark';
import type { BoardFacts } from './brain/rules-check';
import { markName, STRINGS } from './i18n';

const EN = STRINGS.en;

export const DESIGNER = 'Personal Shaper (prototype)';

const NOTICE =
  'Fitted by the Personal Shaper prototype from a verified Groveler template. ' +
  'Not tested in the water and not checked for CNC or production.';

/** Written into the file when the board left the family's usual ranges. */
const MARK_NOTICE = {
  unusual: 'Outside the usual range of its family in: ',
  outside: 'Past the limits of its family in: ',
};

/** File metadata for a fitted board; no rider data goes into the file. */
export function fileMeta(facts: BoardFacts, mark: RangeMark | null = null): BoardMeta {
  const names = mark?.ids.map((id) => EN[markName(id)]).join(', ');
  return {
    designer: DESIGNER,
    model: `Groveler ${facts.lengthCm.toFixed(1)}cm ${facts.volumeL.toFixed(1)}L`,
    comments: mark ? `${NOTICE} ${MARK_NOTICE[mark.level]}${names}.` : NOTICE,
  };
}

export function boardFileName(meta: BoardMeta): string {
  return `${slugifyName(meta.model)}.board`;
}

/** The .board text, exactly what the editor's File > Save writes. */
export function boardFileText(board: BezierBoard, meta: BoardMeta): string {
  return boardDocumentJson(board, meta);
}

function save(text: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function downloadBoardFile(board: BezierBoard, facts: BoardFacts, mark: RangeMark | null) {
  const meta = fileMeta(facts, mark);
  save(boardFileText(board, meta), boardFileName(meta), 'application/json');
}

export function downloadStl(board: BezierBoard, facts: BoardFacts, mark: RangeMark | null) {
  exportBoard(board, 'stl', fileMeta(facts, mark));
}
