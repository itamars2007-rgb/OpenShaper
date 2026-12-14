import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  FILE_TOOL_DEFINITIONS,
  FILE_TOOL_NAMES,
  boardFilesFromEnv,
  formatFileToolError,
  handleFileTool,
} from './file-tools.mjs';

// File tools run here in Node (no browser round trip). The store is created on
// first use so a missing library folder never prevents the server from starting.
let boardFiles;
const getBoardFiles = () => (boardFiles ??= boardFilesFromEnv());
// Overridable for tests, so a test run never reaches the live app.
const TRANSPORT_URL = process.env.OPENSHAPER_TRANSPORT_URL || 'http://127.0.0.1:47831';

// create_board may wait on the app's confirm dialog (finding 4.7): give the user time.
const COMMAND_TIMEOUT_MS = { create_board: 120000 };

async function sendCommand(action, args = {}) {
  const timeoutMs = COMMAND_TIMEOUT_MS[action];
  const response = await fetch(`${TRANSPORT_URL}/command`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:5173',
    },
    body: JSON.stringify(timeoutMs ? { action, args, timeoutMs } : { action, args }),
    signal: AbortSignal.timeout((timeoutMs ?? 15000) + 5000),
  });

  const data = await response.json();

  if (!response.ok || data.error) {
    throw new Error(data.error || 'Bridge request failed');
  }

  return data.result;
}

const server = new Server(
  { name: 'openshaper', version: '1.0.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'set_target_volume',
      description:
        'Adjust surfboard volume in liters by modifying deck thickness and cross-section profiles. Preserves length, width, outline, bottom rocker, section positions and fin specifications. Calculated volume tolerance is 0.01 liters. One undo step. Rejects unsupported targets.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          liters: {
            type: 'number',
            exclusiveMinimum: 0,
          },
        },
        required: ['liters'],
      },
    },
    {
      name: 'get_templates',
      description: 'List native surfboard starting templates.',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'create_board',
      description:
        'Create a new board from a native template. Replaces the active document and clears undo history. Ask the user to save the current board first. ' +
        'When a board is open the app asks the user to confirm; this call waits up to 2 minutes for that answer. ' +
        'Returns status cancelled when the user declines.',
      inputSchema: {
        type: 'object',
        properties: {
          template: {
            type: 'string',
            description: 'Exact template name returned by get_templates',
          },
        },
        required: ['template'],
      },
    },
    {
      name: 'get_cross_sections',
      description:
        'List all cross-section indices and positions in cm from the tail. Read before editing sections.',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'add_cross_section',
      description:
        'Insert a native shape-preserving editable cross-section at a position in cm from the tail. Undoable.',
      inputSchema: {
        type: 'object',
        properties: {
          position: { type: 'number', exclusiveMinimum: 0 },
        },
        required: ['position'],
      },
    },
    {
      name: 'move_cross_section',
      description:
        'Move an interior cross-section to a new position in cm from the tail. Read current indices first and verify the returned position.',
      inputSchema: {
        type: 'object',
        properties: {
          index: { type: 'integer', minimum: 1 },
          position: { type: 'number', exclusiveMinimum: 0 },
        },
        required: ['index', 'position'],
      },
    },
    {
      name: 'delete_cross_section',
      description: 'Delete an interior cross-section. Undoable. Read current indices first.',
      inputSchema: {
        type: 'object',
        properties: {
          index: { type: 'integer', minimum: 1 },
        },
        required: ['index'],
      },
    },
    {
      name: 'get_fins',
      description:
        'Read fin setup and all fin specifications. Lengths in cm, angles in degrees. Fin indices are zero-based.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'set_fin_setup',
      description:
        'Set fin configuration. Changing setup creates native default fin specifications.',
      inputSchema: {
        type: 'object',
        properties: {
          setup: {
            enum: ['none', 'single', 'twin', 'thruster', 'quad', '2+1', '5-fin'],
          },
        },
        required: ['setup'],
      },
    },
    {
      name: 'set_fin_system',
      description: 'Choose fin mounting system.',
      inputSchema: {
        type: 'object',
        properties: {
          system: {
            enum: ['glass-on', 'fcs-ii', 'fcs-x2', 'futures'],
          },
        },
        required: ['system'],
      },
    },
    {
      name: 'set_fin_symmetry',
      description: 'Enable or disable mirrored side-fin editing.',
      inputSchema: {
        type: 'object',
        properties: {
          symmetrical: { type: 'boolean' },
        },
        required: ['symmetrical'],
      },
    },
    {
      name: 'update_fin',
      description:
        'Edit one fin by zero-based index. Distances in cm and angles in degrees. Read get_fins first. Symmetry may update the opposite fin too. Sweep is extra rake beyond the native profile.',
      inputSchema: {
        type: 'object',
        properties: {
          index: { type: 'integer', minimum: 0 },
          patch: {
            type: 'object',
            additionalProperties: false,
            properties: {
              trailingFromTail: { type: 'number', minimum: 0 },
              insetFromRail: { type: 'number', minimum: 0 },
              base: { type: 'number', minimum: 1, maximum: 40 },
              depth: { type: 'number', minimum: 1, maximum: 40 },
              sweep: { type: 'number', minimum: -30, maximum: 60 },
              toe: { type: 'number', minimum: -10, maximum: 15 },
              cant: { type: 'number', minimum: 0, maximum: 30 },
              profile: {
                enum: ['thruster', 'single', 'noserider', 'keel'],
              },
              foil: {
                enum: ['flat', '80/20', '50/50'],
              },
            },
          },
        },
        required: ['index', 'patch'],
      },
    },
    {
      name: 'get_geometry',
      description:
        'Read complete editable surfboard geometry. Units are centimeters. Longitudinal x starts at the tail.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'get_curve',
      description:
        'Read a Bezier curve including all knots, tangent handles, continuous/other flags and locks, plus its revision (pass it to replace_curve as expectedRevision) and knot count.',
      inputSchema: {
        type: 'object',
        properties: {
          target: {
            type: 'object',
            properties: {
              kind: { enum: ['outline', 'deck', 'bottom', 'crossSection'] },
              index: { type: 'integer', minimum: 0 },
            },
            required: ['kind'],
          },
        },
        required: ['target'],
      },
    },
    {
      name: 'replace_curve',
      description:
        'Replace an editable Bezier curve (outline incl. swallow tail, bottom/rocker, deck, or an interior cross-section). ' +
        'Units: cm. Read it with get_curve first. Knots that keep a "source" (index in the current curve) inherit every field ' +
        'you omit: end, handles (a moved end carries its handles), continuous, other and lock; "new" knots need end and both ' +
        'handles. Omitted sources are removed; sources must stay in order. Without any source (original call shape) knots are ' +
        'matched by exact end position; if a knot with a lock or other flag is moved or removed that way the call is refused ' +
        '(MATCH_AMBIGUOUS) until you give sources, or other and lock (null = none). A locked handle may change length, not ' +
        'direction (LOCK_CONFLICT). Pass expectedRevision from get_curve to refuse stale edits, dryRun to preview. A failed ' +
        'edit leaves board and history unchanged; a successful one is one undo step. The result keeps the board summary and ' +
        'adds an "edit" report (matches, removed, preserved locks/flags, junction adjustments, other curves that followed).',
      inputSchema: {
        type: 'object',
        properties: {
          target: {
            type: 'object',
            properties: {
              kind: { enum: ['outline', 'deck', 'bottom', 'crossSection'] },
              index: { type: 'integer', minimum: 0 },
            },
            required: ['kind'],
          },
          spline: {
            type: 'object',
            properties: {
              knots: {
                type: 'array',
                minItems: 2,
                maxItems: 100,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    source: { anyOf: [{ type: 'integer', minimum: 0 }, { const: 'new' }] },
                    end: {
                      type: 'object',
                      properties: { x: { type: 'number' }, y: { type: 'number' } },
                      required: ['x', 'y'],
                    },
                    tangentToPrev: {
                      type: 'object',
                      properties: { x: { type: 'number' }, y: { type: 'number' } },
                      required: ['x', 'y'],
                    },
                    tangentToNext: {
                      type: 'object',
                      properties: { x: { type: 'number' }, y: { type: 'number' } },
                      required: ['x', 'y'],
                    },
                    continuous: { type: 'boolean' },
                    other: { type: 'boolean' },
                    lock: {
                      anyOf: [
                        { type: 'null' },
                        {
                          type: 'object',
                          additionalProperties: false,
                          properties: {
                            prev: {
                              type: 'object',
                              properties: { x: { type: 'number' }, y: { type: 'number' } },
                              required: ['x', 'y'],
                            },
                            next: {
                              type: 'object',
                              properties: { x: { type: 'number' }, y: { type: 'number' } },
                              required: ['x', 'y'],
                            },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            },
            required: ['knots'],
          },
          expectedRevision: { type: 'string' },
          dryRun: { type: 'boolean' },
          allowInvalidResult: {
            type: 'boolean',
            description:
              'Accept a result that fails board checks (e.g. deck below bottom) as warnings; only for intermediate steps of a multi-curve rebuild.',
          },
        },
        required: ['target', 'spline'],
      },
    },
    {
      name: 'edit_board_curves',
      description:
        'Apply several edits as ONE operation (atomic): replace curves (same target/spline as replace_curve) and ' +
        'add / move / delete interior cross-sections, in order; section indices refer to the state after the previous ' +
        'operation. Use it whenever curves must change together, e.g. bottom and deck for a rocker change that keeps the ' +
        'foil: intermediate states may be invalid, only the final board is checked. The final board is validated with ' +
        'validate_board and refused (FINAL_STATE_INVALID, nothing changed) if it fails a critical (E) check that it passed ' +
        'before; failures the board already had are reported, not blocking. A failed operation (OPERATION_FAILED, with its ' +
        'index and the reports of the ones before) leaves board and history unchanged. Refused if the board changes in the ' +
        'app meanwhile (DOCUMENT_CHANGED). Success is one undo step. expectedRevisions (keys outline, bottom, deck, ' +
        'crossSection:<i>; values from get_curve) refuse stale edits; dryRun previews with the same report. Units: cm. ' +
        'replace_bottom_keep_foil (spline = the new bottom, same length) changes the rocker and moves the deck with it so ' +
        'every thickness stays as it was (REQ-03): the deck keeps its knots, smooth knots stay smooth, handles change by ' +
        'at most 25%; its report gives the largest thickness change along the board (foil.maxChangeCm) and at the ' +
        'stations. Use it instead of replacing bottom and deck by hand.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          operations: {
            type: 'array',
            minItems: 1,
            maxItems: 50,
            items: {
              type: 'object',
              properties: {
                op: {
                  enum: [
                    'replace_curve',
                    'replace_bottom_keep_foil',
                    'add_cross_section',
                    'move_cross_section',
                    'delete_cross_section',
                  ],
                },
                target: {
                  type: 'object',
                  properties: {
                    kind: { enum: ['outline', 'deck', 'bottom', 'crossSection'] },
                    index: { type: 'integer', minimum: 0 },
                  },
                  required: ['kind'],
                },
                spline: {
                  type: 'object',
                  properties: {
                    knots: {
                      type: 'array',
                      minItems: 2,
                      maxItems: 100,
                      items: {
                        type: 'object',
                        additionalProperties: false,
                        properties: {
                          source: { anyOf: [{ type: 'integer', minimum: 0 }, { const: 'new' }] },
                          end: {
                            type: 'object',
                            properties: { x: { type: 'number' }, y: { type: 'number' } },
                            required: ['x', 'y'],
                          },
                          tangentToPrev: {
                            type: 'object',
                            properties: { x: { type: 'number' }, y: { type: 'number' } },
                            required: ['x', 'y'],
                          },
                          tangentToNext: {
                            type: 'object',
                            properties: { x: { type: 'number' }, y: { type: 'number' } },
                            required: ['x', 'y'],
                          },
                          continuous: { type: 'boolean' },
                          other: { type: 'boolean' },
                          lock: {
                            anyOf: [
                              { type: 'null' },
                              {
                                type: 'object',
                                additionalProperties: false,
                                properties: {
                                  prev: {
                                    type: 'object',
                                    properties: { x: { type: 'number' }, y: { type: 'number' } },
                                    required: ['x', 'y'],
                                  },
                                  next: {
                                    type: 'object',
                                    properties: { x: { type: 'number' }, y: { type: 'number' } },
                                    required: ['x', 'y'],
                                  },
                                },
                              },
                            ],
                          },
                        },
                      },
                    },
                  },
                  required: ['knots'],
                },
                position: { type: 'number', description: 'cm from the tail (add/move)' },
                index: {
                  type: 'integer',
                  minimum: 1,
                  description: 'interior cross-section index (move/delete)',
                },
              },
              required: ['op'],
            },
          },
          expectedRevisions: { type: 'object', additionalProperties: { type: 'string' } },
          dryRun: { type: 'boolean' },
          targets: {
            type: 'object',
            additionalProperties: false,
            description: 'Optional validate_board targets (cm, litres) for the final check.',
            properties: {
              lengthCm: { type: 'number', exclusiveMinimum: 0 },
              maxWidthCm: { type: 'number', exclusiveMinimum: 0 },
              centerThicknessCm: { type: 'number', exclusiveMinimum: 0 },
              volumeL: { type: 'number', exclusiveMinimum: 0 },
              volumeToleranceL: { type: 'number', exclusiveMinimum: 0 },
            },
          },
        },
        required: ['operations'],
      },
    },
    {
      name: 'get_rail_presets',
      description: 'List native professional surfboard rail profiles.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'apply_rail',
      description:
        'Apply a native rail preset to an interior cross-section. Read geometry and available presets first.',
      inputSchema: {
        type: 'object',
        properties: {
          index: { type: 'integer', minimum: 1 },
          preset: { type: 'string' },
        },
        required: ['index', 'preset'],
      },
    },
    {
      name: 'redo',
      description: 'Redo the last undone board edit.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'get_board_metrics',
      description:
        'Read extended metrics of the open board (read-only). Units are in every field name ' +
        '(Cm, Cm2, L); positions are cm from the tail tip; an imperial block gives exact inches and ' +
        'shaper display strings. Includes widths, thicknesses, stringer rocker (absolute and above its ' +
        'lowest point), the lowest point of the whole bottom surface (concave included), volume, ' +
        'volume coefficient V/(L x max width x max thickness), geometric volume centroid (not the ' +
        'physical centre of gravity), planform (projected) area, 3D envelope area with a finer-mesh ' +
        'convergence check, a station profile (T0..N0 per the geometry standard, plus wide point, ' +
        'max thickness and lowest point; out-of-range and overlapping stations flagged), and ' +
        'structure counts (sections, knots, locks, other flags, reference points, fins).',
      inputSchema: { type: 'object', additionalProperties: false, properties: {} },
    },
    {
      name: 'get_rocker_profile',
      description:
        'Read the rocker profile of the open board (read-only): curvature of the bottom and the deck ' +
        'along the length (1/m, every stepCm, default 1 cm; smallest radius), the G2 jump at every ' +
        'interior knot (curvature on each side), and at the standard stations (T6..N6, C) and every ' +
        'interior cross-section: stringer rocker, thickness (foil), and rail rocker at the tuck and at ' +
        'the rail apex (Board-Geometry-Standard 1.5 §7.3, as V-07c). Rail heights are from the stringer: ' +
        'negative in a concave, positive in a vee. Sections come from the lofted surface the mesh and ' +
        'STL use. Use it to compare a board before and after a rocker, volume or resize edit.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          stepCm: {
            type: 'number',
            minimum: 0.5,
            maximum: 20,
            description: 'Curvature sample spacing in cm (default 1).',
          },
        },
      },
    },
    {
      name: 'validate_board',
      description:
        'Validate the geometry of the open board against Board-Geometry-Standard §11 ' +
        '(read-only; never changes the board). Returns geometryStatus PASS / WARNING / FAIL, the ' +
        'qualifications that limit a PASS (critical checks that could not run, e.g. no targets given), ' +
        'and every check with code (S-structure, V-standard, M-mesh), type (E error / W warning / I info), ' +
        'status, value, tolerance and method. Mesh topology and volume are checked on the STL the app ' +
        'exports; self-intersection is best effort on the display mesh (none found is not a proof). ' +
        'manufacturing is always NOT_RUN: a PASS is not a CNC-readiness assessment. Optional targets ' +
        '(cm, litres) enable the V-01 dimension and volume checks. V-07c reports the bottom profile of ' +
        'every interior section (type Flat / Single / Double / Vee / Rolled, depth in mm); with ' +
        'targets.sections from the spec it warns when a section does not match, e.g. after apply_rail.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          targets: {
            type: 'object',
            additionalProperties: false,
            properties: {
              lengthCm: { type: 'number', exclusiveMinimum: 0 },
              maxWidthCm: { type: 'number', exclusiveMinimum: 0 },
              centerThicknessCm: { type: 'number', exclusiveMinimum: 0 },
              volumeL: { type: 'number', exclusiveMinimum: 0 },
              volumeToleranceL: {
                type: 'number',
                exclusiveMinimum: 0,
                description:
                  'Absolute volume tolerance in litres. Default ±1%; use 0.01 right after set_target_volume.',
              },
              sections: {
                type: 'array',
                maxItems: 50,
                description:
                  'Bottom shape per section from the spec (V-07c). Matched to the nearest section within ±2 cm. ' +
                  'depthMm is the height above the chord for Double, else the depth at the tuck.',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    x: { type: 'number', description: 'Section position from the tail (cm)' },
                    type: { type: 'string', enum: ['Flat', 'Single', 'Double', 'Vee', 'Rolled'] },
                    depthMm: { type: 'number', minimum: 0 },
                    toleranceMm: {
                      type: 'number',
                      exclusiveMinimum: 0,
                      description: 'Default 0.5',
                    },
                  },
                  required: ['x', 'type'],
                },
              },
            },
          },
        },
      },
    },
    {
      name: 'get_board',
      description: 'Read the current surfboard dimensions, volume and rocker.',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'resize_board',
      description:
        'Resize the current surfboard. All dimensions are in centimeters. rocker says what happens to ' +
        'the rocker: scale (default, as before: rocker heights are multiplied by the thickness factor), ' +
        'keep (nose and tail rocker stay the same in cm; only the deck moves, every thickness gets the ' +
        'thickness factor), relative (rocker heights follow the length factor). A shaper usually ' +
        'means keep: pass it unless the user asks otherwise.',
      inputSchema: {
        type: 'object',
        properties: {
          length: { type: 'number', minimum: 50, maximum: 600 },
          width: { type: 'number', minimum: 15, maximum: 120 },
          thickness: { type: 'number', minimum: 1, maximum: 25 },
          rocker: { enum: ['scale', 'keep', 'relative'] },
        },
        required: ['length', 'width', 'thickness'],
      },
    },
    {
      name: 'undo',
      description: 'Undo the last surfboard edit.',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    {
      name: 'get_bridge_status',
      description:
        'List the OpenShaper pages connected to the bridge (answered by the relay, not by a page). ' +
        'Board commands run only when exactly one page is connected; with more they are refused ' +
        'with MULTIPLE_PAGES and nothing runs. Call it at the start of a session.',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    },
    ...FILE_TOOL_DEFINITIONS,
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const { name, arguments: args = {} } = request.params;

    if (FILE_TOOL_NAMES.includes(name)) {
      try {
        const result = await handleFileTool(name, args, getBoardFiles(), { sendCommand });
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      } catch (error) {
        return {
          isError: true,
          content: [{ type: 'text', text: formatFileToolError(error) }],
        };
      }
    }

    if (name === 'get_bridge_status') {
      let status;
      try {
        const response = await fetch(`${TRANSPORT_URL}/status`, {
          headers: { Origin: 'http://localhost:5173' },
          signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        status = await response.json();
      } catch (e) {
        throw new Error(`TRANSPORT_DOWN: the bridge relay is not reachable (${e.message})`, {
          cause: e,
        });
      }
      const count = status.pages.length;
      const result = {
        connectedPages: count,
        ready: count === 1,
        pages: status.pages,
        note:
          count === 1
            ? 'One page connected: board commands go to it.'
            : count === 0
              ? 'No page connected: open http://localhost:5173 in one tab.'
              : 'More than one page connected: board commands are refused until only one tab is open.',
      };
      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    }

    if (
      ![
        'get_board',
        'resize_board',
        'undo',
        'redo',
        'get_geometry',
        'get_curve',
        'replace_curve',
        'get_rail_presets',
        'apply_rail',
        'get_fins',
        'set_fin_setup',
        'set_fin_system',
        'set_fin_symmetry',
        'update_fin',
        'get_cross_sections',
        'add_cross_section',
        'move_cross_section',
        'delete_cross_section',
        'get_templates',
        'create_board',
        'set_target_volume',
        'get_board_metrics',
        'get_rocker_profile',
        'validate_board',
        'edit_board_curves',
      ].includes(name)
    ) {
      throw new Error('Unknown tool');
    }

    if (name === 'resize_board') {
      for (const [key, min, max] of [
        ['length', 50, 600],
        ['width', 15, 120],
        ['thickness', 1, 25],
      ]) {
        if (!Number.isFinite(args[key]) || args[key] < min || args[key] > max) {
          throw new Error(`Invalid ${key}`);
        }
      }
      if (args.rocker !== undefined && !['scale', 'keep', 'relative'].includes(args.rocker)) {
        throw new Error('Invalid rocker');
      }
    }

    const result = await sendCommand(name, args);

    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
    };
  } catch (error) {
    return {
      isError: true,
      content: [{ type: 'text', text: String(error.message) }],
    };
  }
});

await server.connect(new StdioServerTransport());
