/**
 * The shaper agent's tool schemas, sent to the Claude API by the dev server.
 * No imports: the server loads this file without the engine. The tools run in
 * the browser (tools.ts).
 */
/** The Messages API tool shape (strict: inputs always match the schema). */
export interface ToolSchema {
  name: string;
  description: string;
  strict: true;
  input_schema: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: false;
  };
}

export const LEVELS = ['beginner', 'intermediate', 'advanced', 'expert'] as const;
export const WAVES = ['small', 'medium', 'big'] as const;
export const PADDLE = ['weak', 'average', 'strong'] as const;

const num = (description: string) => ({ type: 'number', description });

export const TOOL_SCHEMAS: ToolSchema[] = [
  {
    name: 'get_board',
    description:
      "The current state: the rider's answers, the board's dimensions and rocker, every fit decision with its evidence tag, the family rule results, the geometry check, and the rocker limits. Call it before answering a question about the board or before changing it.",
    strict: true,
    input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'fit_board',
    description:
      'Fits the verified Groveler template to the rider from the four answers (the same fit the questionnaire runs). Use it when the rider gives or changes an answer. It may refuse (level, waves or weight outside the family) and says why. It replaces any earlier dimension or rocker change.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        weightKg: num('Rider weight in kg'),
        level: { type: 'string', enum: LEVELS },
        waves: {
          type: 'string',
          enum: WAVES,
          description: 'small: knee to waist; medium: waist to head; big: overhead',
        },
        paddle: { type: 'string', enum: PADDLE, description: 'Paddling fitness' },
      },
      required: ['weightKg', 'level', 'waves', 'paddle'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_dimensions',
    description:
      'Sets length, width and volume on the fitted board (give all three; repeat the current value for any that should not change). Thickness follows the volume. The family rules decide: a hard-limit failure is refused and the board stays as it was. A rocker change already made is kept.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        lengthCm: num('Overall length, cm'),
        widthCm: num('Maximum width, cm'),
        volumeL: num('Volume, litres'),
      },
      required: ['lengthCm', 'widthCm', 'volumeL'],
      additionalProperties: false,
    },
  },
  {
    name: 'set_rocker',
    description:
      'Sets nose and tail rocker (height of each tip above the lowest point of the bottom, cm) on the fitted board; give both. Values must be inside the hard limits that get_board lists, or the change is refused. Thickness, length, width and volume are kept.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        noseRockerCm: num('Nose rocker, cm'),
        tailRockerCm: num('Tail rocker, cm'),
      },
      required: ['noseRockerCm', 'tailRockerCm'],
      additionalProperties: false,
    },
  },
];
