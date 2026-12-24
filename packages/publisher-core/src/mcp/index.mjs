import readline from 'node:readline';
import { redactSecrets } from '../utils/redact.mjs';

export function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

export function jsonRpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message: redactSecrets(message) } };
}

/**
 * Create a reusable JSON-RPC 2.0 MCP server handler (protocol 2024-11-05).
 */
export function createMcpHandler({ serverInfo, tools = [], resources = [], prompts = [], onToolCall, onResourceRead, onPromptGet }) {
  return async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') {
      return jsonRpcError(null, -32600, 'Invalid Request');
    }
    const { id, method, params } = msg;
    if (method === 'notifications/initialized') return null;

    try {
      if (method === 'initialize') {
        return jsonRpcResult(id, {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {}, resources: {}, prompts: {} },
          serverInfo,
        });
      }
      if (method === 'tools/list') {
        return jsonRpcResult(id, { tools });
      }
      if (method === 'tools/call') {
        const output = await onToolCall(params?.name, params?.arguments || {});
        return jsonRpcResult(id, {
          content: [{ type: 'text', text: JSON.stringify(output, null, 2) }],
          isError: output?.ok === false,
        });
      }
      if (method === 'resources/list') {
        return jsonRpcResult(id, { resources });
      }
      if (method === 'resources/read' && onResourceRead) {
        const res = await onResourceRead(params?.uri);
        if (!res) return jsonRpcError(id, -32002, `未找到资源: ${params?.uri}`);
        return jsonRpcResult(id, res);
      }
      if (method === 'prompts/list') {
        return jsonRpcResult(id, { prompts });
      }
      if (method === 'prompts/get' && onPromptGet) {
        const res = await onPromptGet(params?.name, params?.arguments || {});
        if (!res) return jsonRpcError(id, -32002, `未找到 Prompt: ${params?.name}`);
        return jsonRpcResult(id, res);
      }
      return jsonRpcError(id, -32601, `Method not found: ${method}`);
    } catch (err) {
      return jsonRpcError(id, -32000, err?.message || String(err));
    }
  };
}

export async function startStdioMcpServer(handleMessage) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stdout.write(`${JSON.stringify(jsonRpcError(null, -32700, 'Parse error'))}\n`);
      return;
    }
    const resp = await handleMessage(parsed);
    if (resp) process.stdout.write(`${JSON.stringify(resp)}\n`);
  });
  return new Promise((resolve) => rl.on('close', resolve));
}
