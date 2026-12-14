import { BOARD_TEMPLATES } from './templates';
import {
  FIN_SETUPS,
  FIN_SYSTEMS,
  FIN_PROFILES_LIST,
  type FinSpec,
  type FinSetup,
  type FinSystem,
} from '@openshaper/kernel';
import { RESIZE_ROCKER_MODES, type ResizeRocker, type SplineTarget } from '@openshaper/store';
import { RAIL_PRESETS } from '@openshaper/kernel';

import { boardStore } from './store';
import { documentState, loadDocument, markSaved, serializeForSave } from './claude-files';
import { computeBoardMetrics } from './board-metrics';
import { validateBoard } from './board-validate';
import { rockerProfile } from './rocker-profile';
import { applyBoardEdit } from './board-edit';
import { applyCurveReplacement, describeCurve, type ReplaceCurveRequest } from './curve-edit';
import {
  getLength,
  getMaxWidth,
  getThickness,
  getVolume,
  getRockerAtPos,
} from '@openshaper/kernel';

export const claudeBridge = {
  getGeometry() {
    const b = boardStore.getState().board;
    if (!b) throw new Error('No board loaded');
    return b;
  },

  /**
   * Replace one curve (stage D): keeps locks, flags and handles the caller did not
   * change, refuses ambiguous knot matching, one undo step, exact rollback on failure.
   * The board summary stays at the top level as before; the edit report is added.
   */
  replaceCurve(
    target: SplineTarget,
    spline: unknown,
    options: Pick<ReplaceCurveRequest, 'expectedRevision' | 'dryRun' | 'allowInvalidResult'> = {},
  ) {
    const edit = applyCurveReplacement(boardStore, {
      target,
      spline: spline as ReplaceCurveRequest['spline'],
      ...options,
    });
    return { ...this.getBoard(), edit };
  },

  /** The curve as before, plus its revision (for expectedRevision) and knot count. */
  getCurve(target: SplineTarget) {
    const b = boardStore.getState().board;
    if (!b) throw new Error('No board loaded');
    return describeCurve(b, target);
  },

  getRailPresets() {
    return RAIL_PRESETS;
  },

  applyRail(index: number, preset: string) {
    const b = boardStore.getState().board;
    if (!b) throw new Error('No board loaded');

    if (!Number.isInteger(index) || index <= 0 || index >= b.crossSections.length - 1)
      throw new Error('Invalid section index');

    const p = RAIL_PRESETS.find((r) => r.id === preset);
    if (!p) throw new Error('Unknown rail preset');

    boardStore.getState().applyRailPreset(index, p.id);
    return this.getBoard();
  },

  redo() {
    boardStore.getState().redo();
    return this.getBoard();
  },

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

  resize(length: number, width: number, thickness: number, rocker: unknown = 'scale') {
    const b = boardStore.getState().board;
    if (!b) throw new Error('No board loaded');

    if (![length, width, thickness].every((v) => Number.isFinite(v) && v > 0))
      throw new Error('Invalid dimensions');
    if (!RESIZE_ROCKER_MODES.includes(rocker as ResizeRocker))
      throw new Error(`Invalid rocker: use ${RESIZE_ROCKER_MODES.join(', ')}`);

    boardStore
      .getState()
      .scaleBoard(
        length / getLength(b),
        width / getMaxWidth(b),
        thickness / getThickness(b),
        rocker as ResizeRocker,
      );

    return this.getBoard();
  },

  undo() {
    boardStore.getState().undo();
    return this.getBoard();
  },
};

const transportUrl = 'http://127.0.0.1:47831';
// Identifies this page to the transport, which refuses to run commands while more than
// one page is connected: otherwise commands would be split between tabs, silently.
const pageId =
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : String(Math.random()).slice(2);

async function pollClaude() {
  try {
    const visible = document.visibilityState === 'hidden' ? 0 : 1;
    const response = await fetch(`${transportUrl}/next?page=${pageId}&visible=${visible}`);
    if (!response.ok) return;

    const command = await response.json();
    if (!command) return;

    // The transport stamps each command with the time after which its caller has
    // given up. Never run a command that late: its result would go nowhere and a
    // mutation (a load above all) would happen behind the caller's back.
    if (typeof command.expiresAt === 'number' && Date.now() > command.expiresAt) {
      await fetch(`${transportUrl}/result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: command.id,
          error: 'EXPIRED: command arrived after its deadline; nothing ran',
        }),
      });
      return;
    }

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
            command.args.thickness,
            command.args.rocker ?? 'scale',
          );
          break;

        case 'undo':
          result = claudeBridge.undo();
          break;

        case 'get_geometry':
          result = claudeBridge.getGeometry();
          break;

        case 'get_curve':
          result = claudeBridge.getCurve(command.args.target);
          break;

        case 'replace_curve':
          result = claudeBridge.replaceCurve(command.args.target, command.args.spline, {
            expectedRevision: command.args.expectedRevision,
            dryRun: command.args.dryRun,
            allowInvalidResult: command.args.allowInvalidResult,
          });
          break;

        case 'set_target_volume': {
          const fit = boardStore.getState().setTargetVolume(command.args.liters);
          result = {
            ...fit,
            targetLiters: command.args.liters,
            errorLiters: Math.abs(fit.after - command.args.liters),
            board: claudeBridge.getBoard(),
          };
          break;
        }

        case 'get_templates':
          result = BOARD_TEMPLATES.map((t) => ({
            name: t.name,
          }));
          break;

        case 'create_board': {
          const template = BOARD_TEMPLATES.find((t) => t.name === command.args.template);
          if (!template) throw new Error('Unknown template');

          const detail = {
            template: template.name,
            status: 'no_handler',
          };

          window.dispatchEvent(new CustomEvent('claude-create-board', { detail }));

          if (detail.status !== 'loaded')
            throw new Error('Template creation status: ' + detail.status);

          result = {
            template: template.name,
            board: claudeBridge.getBoard(),
          };
          break;
        }
        case 'get_cross_sections':
        case 'add_cross_section':
        case 'move_cross_section':
        case 'delete_cross_section':
          result = editSections(command.action, command.args);
          break;
        case 'get_fins':
        case 'set_fin_setup':
        case 'set_fin_system':
        case 'set_fin_symmetry':
        case 'update_fin':
          result = editFins(command.action, command.args);
          break;

        case 'get_rail_presets':
          result = claudeBridge.getRailPresets();
          break;

        case 'apply_rail':
          result = claudeBridge.applyRail(command.args.index, command.args.preset);
          break;

        case 'redo':
          result = claudeBridge.redo();
          break;

        case 'serialize_board':
          result = serializeForSave();
          break;

        case 'mark_saved':
          result = markSaved(command.args?.token);
          break;

        case 'document_state':
          result = documentState();
          break;

        case 'get_board_metrics': {
          const state = boardStore.getState();
          if (!state.board) throw new Error('No board loaded');
          result = computeBoardMetrics(state.board, state.refPoints);
          break;
        }

        case 'edit_board_curves': {
          const edit = applyBoardEdit(boardStore, command.args ?? {});
          result = { ...claudeBridge.getBoard(), edit };
          break;
        }

        case 'get_rocker_profile': {
          const board = boardStore.getState().board;
          if (!board) throw new Error('No board loaded');
          result = rockerProfile(board, { stepCm: command.args?.stepCm });
          break;
        }

        case 'validate_board': {
          const state = boardStore.getState();
          if (!state.board) throw new Error('No board loaded');
          result = validateBoard(state.board, state.refPoints, { targets: command.args?.targets });
          break;
        }

        case 'load_board_document': {
          const loaded = await loadDocument({
            text: command.args?.text,
            name: command.args?.name,
            discardUnsaved: command.args?.discardUnsaved,
            acceptWarnings: command.args?.acceptWarnings,
            expiresAt: command.expiresAt,
          });
          result = { ...loaded, board: claudeBridge.getBoard() };
          break;
        }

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
        error,
      }),
    });
  } catch {
    // MCP server is not running yet.
  } finally {
    setTimeout(pollClaude, 1000);
  }
}

if (import.meta.env.DEV && typeof window !== 'undefined') {
  // A closed or reloaded page leaves at once instead of counting as connected until it
  // times out on the transport.
  window.addEventListener('pagehide', () => {
    navigator.sendBeacon?.(`${transportUrl}/bye?page=${pageId}`);
  });
  void pollClaude();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw MCP arguments, validated field by field below
function editFins(action: string, args: any) {
  const state = boardStore.getState();
  const board = state.board;
  if (!board) throw new Error('No board loaded');

  switch (action) {
    case 'get_fins':
      break;

    case 'set_fin_setup':
      if (!FIN_SETUPS.includes(args.setup)) throw new Error('Invalid fin setup');
      state.setFinSetup(args.setup as FinSetup);
      break;

    case 'set_fin_system':
      if (!FIN_SYSTEMS.includes(args.system)) throw new Error('Invalid fin system');
      state.setFinSystem(args.system as FinSystem);
      break;

    case 'set_fin_symmetry':
      if (typeof args.symmetrical !== 'boolean') throw new Error('Invalid symmetry');
      state.setFinSymmetrical(args.symmetrical);
      break;

    case 'update_fin': {
      const i = args.index;
      if (!Number.isInteger(i) || i < 0 || i >= board.fins.fins.length)
        throw new Error('Invalid fin index');

      const patch = args.patch;
      if (!patch || typeof patch !== 'object' || Array.isArray(patch))
        throw new Error('Invalid fin patch');

      const limits: Record<string, [number, number]> = {
        trailingFromTail: [0, getLength(board)],
        insetFromRail: [0, getMaxWidth(board) / 2],
        base: [1, 40],
        depth: [1, 40],
        sweep: [-30, 60],
        toe: [-10, 15],
        cant: [0, 30],
      };

      for (const [key, value] of Object.entries(patch)) {
        const range = limits[key];
        if (range) {
          if (
            typeof value !== 'number' ||
            !Number.isFinite(value) ||
            value < range[0] ||
            value > range[1]
          )
            throw new Error('Invalid ' + key);
        } else if (key === 'profile') {
          if (!FIN_PROFILES_LIST.some((p) => p === value)) throw new Error('Invalid profile');
        } else if (key === 'foil') {
          if (!['flat', '80/20', '50/50'].some((f) => f === value)) throw new Error('Invalid foil');
        } else {
          throw new Error('Unsupported field: ' + key);
        }
      }

      const next = { ...board.fins.fins[i], ...patch };
      if (next.trailingFromTail + next.base > getLength(board))
        throw new Error('Fin extends beyond board length');

      state.updateFin(i, patch as Partial<FinSpec>);
      break;
    }
  }

  return boardStore.getState().board!.fins;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw MCP arguments, validated field by field below
function editSections(action: string, args: any) {
  const state = boardStore.getState();
  const board = state.board;
  if (!board) throw new Error('No board loaded');

  const sections = board.crossSections;
  let addedIndex: number | undefined;

  if (action === 'add_cross_section' || action === 'move_cross_section') {
    if (!Number.isFinite(args.position) || args.position <= 0 || args.position >= getLength(board))
      throw new Error('Invalid section position');
  }

  if (action === 'move_cross_section' || action === 'delete_cross_section') {
    if (!Number.isInteger(args.index) || args.index <= 0 || args.index >= sections.length - 1)
      throw new Error('Invalid section index');
  }

  switch (action) {
    case 'get_cross_sections':
      break;

    case 'add_cross_section':
      addedIndex = state.addCrossSection(args.position);
      if (addedIndex < 0) throw new Error('Could not insert section');
      break;

    case 'move_cross_section':
      state.moveCrossSection(args.index, args.position);
      break;

    case 'delete_cross_section':
      if (sections.length <= 3) throw new Error('Keep at least one real section');
      state.deleteCrossSection(args.index);
      break;

    default:
      throw new Error('Unknown section action');
  }

  const current = boardStore.getState().board!;

  return {
    changed: current !== board,
    addedIndex,
    sections: current.crossSections.map((s, index) => ({
      index,
      positionCm: s.position,
      editable: index > 0 && index < current.crossSections.length - 1,
      knots: s.spline.knots.length,
    })),
    board: claudeBridge.getBoard(),
  };
}
