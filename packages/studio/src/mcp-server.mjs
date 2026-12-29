import readline from 'node:readline';
import {
  EXIT_CODES,
  PolicyBlockedError,
  PublishCoreError,
  diagnosePublishError,
  redactSecrets,
} from '@auto-publish/publisher-core';

export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_MAX_BATCH_ITEMS = 5;

export const MCP_ALLOWED_TOOLS = Object.freeze([
  {
    name: 'studio_list_articles',
    description:
      '只读扫描已配置的本地文章源目录，返回文章 sourceKey、解析标题、推荐平台与当前各平台推送记录。',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string', description: '可选，按目录源 ID 过滤' },
        query: { type: 'string', description: '可选，按文件名或标题关键词过滤' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_probe_platforms',
    description:
      '检查目标平台（juejin / zhihu / csdn / wechat / devto）凭据健康状态与平台熔断锁状态。',
    inputSchema: {
      type: 'object',
      properties: {
        platforms: {
          type: 'array',
          items: { type: 'string', enum: ['juejin', 'zhihu', 'csdn', 'wechat', 'devto'] },
          description: '可选，待检测平台列表；留空则检测全部平台',
        },
        liveNetwork: {
          type: 'boolean',
          description: '可选，是否发起实网探针（默认 false，仅查本地凭据与锁状态）',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_preview_draft',
    description:
      '对指定文章执行多平台无侵入编译与合规预检，返回各平台 previewHashes、告警/错误与可操作诊断。推送草稿前必须先调用此工具获取 previewHashes。',
    inputSchema: {
      type: 'object',
      required: ['sourceKey', 'platforms'],
      properties: {
        sourceKey: { type: 'string', description: '来自 studio_list_articles 的文章 sourceKey' },
        platforms: {
          type: 'array',
          minItems: 1,
          items: { type: 'string', enum: ['juejin', 'zhihu', 'csdn', 'wechat', 'devto'] },
        },
        overridesByPlatform: {
          type: 'object',
          description: '可选，按平台临时微调元信息（仅本次生效，绝不修改原稿；禁止传入 allowUpdatePublished）',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_push_draft',
    description:
      '将文章安全推送到目标平台草稿箱（严禁公开发布、严禁覆盖远端已发布文章）。必须先调用 studio_preview_draft 并传入对应 previewHashes。支持单篇或串行批量推送（单次上限 5 篇）。',
    inputSchema: {
      type: 'object',
      properties: {
        sourceKey: { type: 'string', description: '单篇模式：文章 sourceKey' },
        platforms: {
          type: 'array',
          items: { type: 'string', enum: ['juejin', 'zhihu', 'csdn', 'wechat', 'devto'] },
          description: '单篇模式：目标平台列表',
        },
        previewHashes: {
          type: 'object',
          description: '单篇模式：必填，来自 studio_preview_draft 的 { [platform]: previewHash } 映射',
        },
        overridesByPlatform: {
          type: 'object',
          description: '单篇模式：可选，与预检一致的临时微调元信息',
        },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: MCP_MAX_BATCH_ITEMS,
          description: `批量模式：串行推送队列，单次最多 ${MCP_MAX_BATCH_ITEMS} 篇`,
          items: {
            type: 'object',
            required: ['sourceKey', 'platforms', 'previewHashes'],
            properties: {
              sourceKey: { type: 'string' },
              platforms: {
                type: 'array',
                minItems: 1,
                items: { type: 'string', enum: ['juejin', 'zhihu', 'csdn', 'wechat', 'devto'] },
              },
              previewHashes: { type: 'object' },
              overridesByPlatform: { type: 'object' },
            },
            additionalProperties: false,
          },
        },
        dryRun: {
          type: 'boolean',
          description: '可选，是否仅演练不写入远端草稿箱（默认 false）',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_get_batch_status',
    description: '查询指定 batchId 的草稿推送任务进度、草稿直达链接（draft_url）及诊断信息。',
    inputSchema: {
      type: 'object',
      required: ['batchId'],
      properties: {
        batchId: { type: 'string', description: '由 studio_push_draft 返回的 batchId' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_list_records',
    description: '查询 SQLite 统一发版台账（与 Studio WebUI 实时共享），获取各平台草稿 ID、状态与 draft_url。',
    inputSchema: {
      type: 'object',
      properties: {
        platform: {
          type: 'string',
          enum: ['juejin', 'zhihu', 'csdn', 'wechat', 'devto', 'hexo', 'medium', 'reddit', 'hn'],
        },
        state: { type: 'string', enum: ['DRAFT', 'PUBLISHED', 'PENDING_RECONCILE', 'FAILED'] },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: '返回条数上限（默认 50）' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_export_hexo_draft',
    description:
      '将文章安全导出到已配置的本地 Hexo 仓库 source/_drafts/（默认 dryRun=true 仅演练预检；严禁覆盖磁盘已修改草稿，绝不执行 git push）。',
    inputSchema: {
      type: 'object',
      required: ['sourceKey'],
      properties: {
        sourceKey: { type: 'string', description: '来自 studio_list_articles 的文章 sourceKey' },
        slug: { type: 'string', description: '可选，小写连字符 slug（留空自动建议）' },
        categories: { type: 'array', items: { type: 'string' }, description: '可选，Hexo 分类列表' },
        tags: { type: 'array', items: { type: 'string' }, description: '可选，Hexo 标签列表' },
        disableNunjucks: { type: 'boolean', description: '可选，默认 true 防止 C++/模板花括号冲突' },
        dryRun: { type: 'boolean', description: '可选，默认 true 仅演练预检，传 false 才写入 source/_drafts/' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'studio_generate_copypack',
    description:
      '离线只读生成 Medium / Reddit / Hacker News 半自动发布包（CopyPack）与合规预检结果，不发起外网请求，不修改原稿。',
    inputSchema: {
      type: 'object',
      required: ['sourceKey'],
      properties: {
        sourceKey: { type: 'string', description: '来自 studio_list_articles 的文章 sourceKey' },
        overrides: {
          type: 'object',
          description: '可选，临时微调 canonicalUrl / subreddit / redditMode / hnType / submitUrl',
        },
      },
      additionalProperties: false,
    },
  },
]);

const ALLOWED_TOOL_NAMES = new Set(MCP_ALLOWED_TOOLS.map((t) => t.name));

/**
 * Strip privileged or publish-escalating override keys so MCP can never overwrite
 * remotely published articles or trigger public publishing.
 */
export function sanitizeMcpOverrides(overridesByPlatform = {}) {
  if (!overridesByPlatform || typeof overridesByPlatform !== 'object') return {};
  const cleaned = {};
  for (const [platform, ov] of Object.entries(overridesByPlatform)) {
    if (!ov || typeof ov !== 'object') continue;
    const copy = { ...ov };
    delete copy.allowUpdatePublished;
    delete copy.confirmPublish;
    delete copy.published;
    cleaned[platform] = copy;
  }
  return cleaned;
}

function normalizePushQueue(args = {}) {
  if (Array.isArray(args.items)) {
    if (args.items.length === 0) {
      throw new PolicyBlockedError('批量推送 items 不能为空。', [
        { level: 'ERROR', code: 'MCP_EMPTY_BATCH', field: 'items', message: 'items 至少包含 1 篇文章' },
      ]);
    }
    if (args.items.length > MCP_MAX_BATCH_ITEMS) {
      throw new PolicyBlockedError(
        `MCP 单次批量推送上限为 ${MCP_MAX_BATCH_ITEMS} 篇，当前提交了 ${args.items.length} 篇，请分批推送。`,
        [
          {
            level: 'ERROR',
            code: 'MCP_BATCH_LIMIT_EXCEEDED',
            field: 'items',
            message: `单次批量上限 ${MCP_MAX_BATCH_ITEMS} 篇`,
          },
        ]
      );
    }
    return args.items;
  }

  if (!args.sourceKey || !Array.isArray(args.platforms) || args.platforms.length === 0) {
    throw new PolicyBlockedError('缺少必填参数 sourceKey 或 platforms（或使用 items 批量模式）。', [
      { level: 'ERROR', code: 'MCP_INVALID_ARGS', field: 'sourceKey', message: '缺少 sourceKey 或 platforms' },
    ]);
  }
  return [
    {
      sourceKey: args.sourceKey,
      platforms: args.platforms,
      previewHashes: args.previewHashes,
      overridesByPlatform: args.overridesByPlatform,
    },
  ];
}

function validatePushItem(item, index) {
  if (!item || typeof item !== 'object') {
    throw new PolicyBlockedError(`第 ${index + 1} 项推送参数非法。`, [
      { level: 'ERROR', code: 'MCP_INVALID_ARGS', field: `items[${index}]`, message: '推送项必须为对象' },
    ]);
  }
  if (!item.sourceKey || !Array.isArray(item.platforms) || item.platforms.length === 0) {
    throw new PolicyBlockedError(`第 ${index + 1} 项缺少 sourceKey 或 platforms。`, [
      { level: 'ERROR', code: 'MCP_INVALID_ARGS', field: `items[${index}]`, message: '缺少 sourceKey 或 platforms' },
    ]);
  }
  const hashes = item.previewHashes;
  if (!hashes || typeof hashes !== 'object') {
    throw new PolicyBlockedError(
      `第 ${index + 1} 项（${item.sourceKey}）缺少 previewHashes。MCP 禁止盲推，请先调用 studio_preview_draft 获取 previewHashes。`,
      [{ level: 'ERROR', code: 'PREVIEW_HASH_REQUIRED', field: 'previewHashes', message: '必须先预检并传入 previewHashes' }]
    );
  }
  for (const p of item.platforms) {
    if (!hashes[p] || typeof hashes[p] !== 'string') {
      throw new PolicyBlockedError(
        `第 ${index + 1} 项（${item.sourceKey}）缺少平台 ${p} 的 previewHash，请先调用 studio_preview_draft。`,
        [{ level: 'ERROR', code: 'PREVIEW_HASH_REQUIRED', field: `previewHashes.${p}`, message: `缺少 ${p} 的 previewHash` }]
      );
    }
  }
}

function formatToolResult(payload, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

export function createMcpServer({
  service,
  input = process.stdin,
  output = process.stdout,
  serverInfo = { name: 'auto-publish-studio', version: '0.1.0' },
} = {}) {
  if (!service) {
    throw new PublishCoreError('createMcpServer 需要传入 PublishService 实例', {
      exitCode: EXIT_CODES.ERROR,
    });
  }

  let rl = null;
  let closed = false;

  async function callAllowedTool(name, args = {}) {
    if (name === 'studio_list_articles') {
      const res = await service.listArticles({
        sourceId: args.sourceId || null,
        query: args.query || '',
      });
      const articles = Array.isArray(res?.articles) ? res.articles : [];
      return formatToolResult({
        ok: true,
        count: articles.length,
        sources: res?.sources || [],
        articles,
      });
    }

    if (name === 'studio_probe_platforms') {
      const platforms = await service.probePlatforms(args.platforms || undefined, {
        liveNetwork: Boolean(args.liveNetwork),
      });
      return formatToolResult({ ok: true, platforms });
    }

    if (name === 'studio_preview_draft') {
      const preview = await service.previewDraft({
        sourceKey: args.sourceKey,
        platforms: args.platforms || [],
        overridesByPlatform: sanitizeMcpOverrides(args.overridesByPlatform),
      });
      return formatToolResult({ ok: true, preview });
    }

    if (name === 'studio_push_draft') {
      const queue = normalizePushQueue(args);
      queue.forEach((item, idx) => validatePushItem(item, idx));
      const dryRun = Boolean(args.dryRun);

      // Strictly serial execution queue with immediate circuit-break on auth/captcha/rate-limit/reconcile
      const CIRCUIT_BREAK_CODES = new Set([
        'AUTH_FAILED',
        'JUEJIN_AUTH_FAILED',
        'DEVTO_AUTH_FAILED',
        'AUTH_OR_CAPTCHA_REQUIRED',
        'WECHATSYNC_BRIDGE_UNREACHABLE',
        'WECHATSYNC_TOKEN_MISMATCH',
        'RATE_LIMITED',
        'LEDGER_PENDING_RECONCILE',
      ]);
      const results = [];
      let circuitBrokenReason = null;

      for (const item of queue) {
        if (circuitBrokenReason) {
          results.push({
            sourceKey: item.sourceKey,
            skipped: true,
            reason: 'skipped_circuit_break',
            detail: `前序文章触发 ${circuitBrokenReason}，已熔断跳过剩余队列`,
          });
          continue;
        }
        const sanitizedOverrides = sanitizeMcpOverrides(item.overridesByPlatform);
        const batch = await service.startPushBatch({
          sourceKey: item.sourceKey,
          platforms: item.platforms,
          previewHashes: item.previewHashes,
          overridesByPlatform: sanitizedOverrides,
          dryRun,
          force: false,
        });
        await batch.waitForCompletion();
        const status = service.getBatchStatus(batch.batchId);
        results.push({
          sourceKey: item.sourceKey,
          batchId: batch.batchId,
          allFinished: status.allFinished,
          jobs: status.jobs,
        });
        const breakerJob = (status.jobs || []).find(
          (j) =>
            j.stage === 'PENDING_RECONCILE' ||
            CIRCUIT_BREAK_CODES.has(j.error_code) ||
            j.exit_code === EXIT_CODES.AUTH_FAILED ||
            j.exit_code === EXIT_CODES.RATE_LIMITED ||
            j.exit_code === EXIT_CODES.RECONCILE_REQUIRED
        );
        if (breakerJob) {
          circuitBrokenReason = breakerJob.error_code || breakerJob.stage;
        }
      }

      const hasFailure =
        Boolean(circuitBrokenReason) ||
        results.some((r) =>
          (r.jobs || []).some((j) => j.stage === 'FAILED' || j.stage === 'PENDING_RECONCILE')
        );
      return formatToolResult(
        {
          ok: !hasFailure,
          dryRun,
          serialCount: results.filter((r) => !r.skipped).length,
          circuitBroken: Boolean(circuitBrokenReason),
          circuitBrokenReason,
          results,
          note: hasFailure
            ? '部分任务未完成或进入 PENDING_RECONCILE；如需解锁平台锁、核验对账或解绑草稿 ID，请在本地 Studio WebUI 中人工操作。'
            : '草稿已写入，请前往对应平台草稿箱人工终审后发布。',
        },
        false
      );
    }

    if (name === 'studio_get_batch_status') {
      const status = service.getBatchStatus(args.batchId);
      return formatToolResult({ ok: true, ...status });
    }

    if (name === 'studio_list_records') {
      const records = service.listRecords({
        platform: args.platform || null,
        state: args.state || null,
        limit: Math.min(200, Math.max(1, Number(args.limit || 50))),
      });
      return formatToolResult({ ok: true, count: records.length, records });
    }

    if (name === 'studio_export_hexo_draft') {
      if (!args.sourceKey || typeof args.sourceKey !== 'string') {
        throw new PolicyBlockedError('缺少必填参数 sourceKey。', [
          { level: 'ERROR', code: 'MCP_INVALID_ARGS', field: 'sourceKey', message: '缺少 sourceKey' },
        ]);
      }
      // Strictly default to dryRun=true and hardcode force=false so MCP can never overwrite modified drafts
      const dryRun = args.dryRun !== false;
      const res = await service.exportToHexoDraft({
        sourceKey: args.sourceKey,
        slug: typeof args.slug === 'string' ? args.slug : '',
        categories: Array.isArray(args.categories) ? args.categories : null,
        tags: Array.isArray(args.tags) ? args.tags : null,
        disableNunjucks: args.disableNunjucks,
        force: false,
        dryRun,
      });
      return formatToolResult(res);
    }

    if (name === 'studio_generate_copypack') {
      if (!args.sourceKey || typeof args.sourceKey !== 'string') {
        throw new PolicyBlockedError('缺少必填参数 sourceKey。', [
          { level: 'ERROR', code: 'MCP_INVALID_ARGS', field: 'sourceKey', message: '缺少 sourceKey' },
        ]);
      }
      // Hardcode verifyLive=false so MCP CopyPack remains strictly offline read-only (prevents SSRF)
      const res = await service.generateCopyPack({
        sourceKey: args.sourceKey,
        overrides: args.overrides && typeof args.overrides === 'object' ? args.overrides : {},
        verifyLive: false,
      });
      return formatToolResult({ ok: true, ...res });
    }

    throw new PublishCoreError(`未知工具：${name}`, { code: 'METHOD_NOT_FOUND', exitCode: EXIT_CODES.ERROR });
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      };
    }

    const { id, method, params } = msg;
    const isNotification = id === undefined;

    try {
      if (method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: params?.protocolVersion || MCP_PROTOCOL_VERSION,
            capabilities: {
              tools: {},
            },
            serverInfo,
          },
        };
      }

      if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
        return null;
      }

      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }

      if (method === 'tools/list') {
        return {
          jsonrpc: '2.0',
          id,
          result: { tools: MCP_ALLOWED_TOOLS },
        };
      }

      if (method === 'tools/call') {
        const toolName = String(params?.name || '').trim();
        if (!ALLOWED_TOOL_NAMES.has(toolName)) {
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32601,
              message: `工具 "${toolName}" 未对 MCP 开放。高危操作（解锁平台、对账绑定、解绑草稿 ID、覆盖已发布文章、修改设置）仅限 Studio WebUI 人工点击。`,
            },
          };
        }
        try {
          const result = await callAllowedTool(toolName, params?.arguments || {});
          return { jsonrpc: '2.0', id, result };
        } catch (toolErr) {
          const diag = diagnosePublishError(toolErr);
          return {
            jsonrpc: '2.0',
            id,
            result: formatToolResult(
              {
                ok: false,
                errorCode: diag.errorCode,
                exitCode: diag.exitCode,
                message: redactSecrets(toolErr?.message || String(toolErr)),
                issues: toolErr?.issues || undefined,
                diagnosis: diag,
              },
              true
            ),
          };
        }
      }

      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
    } catch (err) {
      if (isNotification) return null;
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32603,
          message: redactSecrets(err?.message || String(err)),
        },
      };
    }
  }

  function writeMessage(payload) {
    if (!payload || closed) return;
    output.write(`${JSON.stringify(payload)}\n`);
  }

  function start() {
    rl = readline.createInterface({ input, crlfDelay: Infinity });
    const inFlight = new Set();

    const processLine = async (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        writeMessage({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        });
        return;
      }
      const res = await handleMessage(parsed);
      if (res) writeMessage(res);
    };

    rl.on('line', (line) => {
      const task = processLine(line)
        .catch((err) => {
          writeMessage({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32603, message: redactSecrets(err?.message || String(err)) },
          });
        })
        .finally(() => {
          inFlight.delete(task);
        });
      inFlight.add(task);
    });

    return new Promise((resolve) => {
      rl.once('close', () => {
        Promise.allSettled([...inFlight]).finally(() => {
          closed = true;
          resolve();
        });
      });
    });
  }

  function close() {
    closed = true;
    if (rl) {
      rl.close();
      rl = null;
    }
  }

  return {
    handleMessage,
    start,
    close,
  };
}
