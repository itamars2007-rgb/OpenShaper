import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema
} from '@modelcontextprotocol/sdk/types.js';
import { sendCommand } from './claude-transport.mjs';

const server = new Server(
  { name: 'openshaper', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'get_board',
      description: 'Read the current surfboard dimensions, volume and rocker.',
      inputSchema: {
        type: 'object',
        properties: {}
      }
    },
    {
      name: 'resize_board',
      description: 'Resize the current surfboard. All dimensions are in centimeters.',
      inputSchema: {
        type: 'object',
        properties: {
          length: { type: 'number', minimum: 50, maximum: 600 },
          width: { type: 'number', minimum: 15, maximum: 120 },
          thickness: { type: 'number', minimum: 1, maximum: 25 }
        },
        required: ['length', 'width', 'thickness']
      }
    },
    {
      name: 'undo',
      description: 'Undo the last surfboard edit.',
      inputSchema: {
        type: 'object',
        properties: {}
      }
    }
  ]
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const { name, arguments: args = {} } = request.params;

    if (!['get_board', 'resize_board', 'undo'].includes(name)) {
      throw new Error('Unknown tool');
    }

    if (name === 'resize_board') {
      for (const [key, min, max] of [
        ['length', 50, 600],
        ['width', 15, 120],
        ['thickness', 1, 25]
      ]) {
        if (!Number.isFinite(args[key]) ||
            args[key] < min || args[key] > max) {
          throw new Error(`Invalid ${key}`);
        }
      }
    }

    const result = await sendCommand(name, args);

    return {
      content: [
        { type: 'text', text: JSON.stringify(result, null, 2) }
      ]
    };
  } catch (error) {
    return {
      isError: true,
      content: [
        { type: 'text', text: String(error.message) }
      ]
    };
  }
});

await server.connect(new StdioServerTransport());
