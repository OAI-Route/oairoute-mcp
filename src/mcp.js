/**
 * OAIRoute Docs MCP Server —— Cloudflare Pages Function
 *
 * 部署后地址：https://www.oairoute.com/mcp
 * 协议：MCP Streamable HTTP（无状态实现，POST 一次请求返回一次 JSON-RPC 响应）
 *
 * 设计取舍：
 *   · 无状态：不签发 Mcp-Session-Id，也不要求客户端回带。文档检索是无状态场景，
 *     有状态实现还要引入 Durable Object，成本与复杂度都不划算。
 *   · 只支持 POST：GET（SSE 长连接）返回 405。主流客户端（Cursor / Claude Code /
 *     VS Code / Codex / OpenCode）都走 POST，够用。
 *   · 数据源是线上文档站：llms.txt 做目录，llms-full.txt 做全文，单页 .md 做精读。
 *     不把 1MB 正文打进函数，改期只改文档站即可。
 */

const PROTOCOL_VERSION = '2025-06-18';
const DOCS_BASE = 'https://docs.oairoute.com';
const SERVER_INFO = { name: 'oairoute-docs', version: '1.0.0' };
const MAX_BODY = 64 * 1024;
const MAX_SNIPPET = 1400;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS, DELETE',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id',
  'Access-Control-Max-Age': '86400',
};

const TOOLS = [
  {
    name: 'list_docs',
    description:
      '列出 OAIRoute 文档站的全部页面（标题 + Markdown 路径）。先调这个找路径，再用 get_doc 拉正文。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_doc',
    description:
      '按 Markdown 路径取一篇文档的完整正文。path 形如 api/text/chat-completions.md，取自 list_docs。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文档 Markdown 路径，例如 api/text/chat-completions.md' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_docs',
    description:
      '在 OAIRoute 全站文档里做关键词检索，返回命中段落所在的章节标题与原文片段。适合先定位概念再精读。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索词，空格分隔多个词时按与命中数排序' },
        limit: { type: 'integer', description: '返回条数，默认 5，最多 10', minimum: 1, maximum: 10 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
];

// ── 上游取数：模块级缓存，同一 isolate 内复用，跨请求不再回源 ──────────────
let fullTextCache = null; // { text, at }
const FULL_TTL = 10 * 60 * 1000;

async function fetchText(path) {
  const res = await fetch(DOCS_BASE + path, {
    headers: { accept: 'text/plain, text/markdown, */*' },
    cf: { cacheTtl: 600, cacheEverything: true },
  });
  if (!res.ok) throw new Error(`上游取数失败 ${path}: HTTP ${res.status}`);
  return res.text();
}

async function getFullText() {
  const now = Date.now();
  if (fullTextCache && now - fullTextCache.at < FULL_TTL) return fullTextCache.text;
  const text = await fetchText('/llms-full.txt');
  fullTextCache = { text, at: now };
  return text;
}

// ── 工具实现 ────────────────────────────────────────────────────────────
async function listDocs() {
  return await fetchText('/llms.txt');
}

async function getDoc(args) {
  const p = String((args && args.path) || '').trim().replace(/^\/+/, '');
  // 只放行文档站自己的四类目录，避免这个端点变成任意代理
  if (!/^(api|guide|integrations|support)\/[a-z0-9][a-z0-9./-]*\.md$/i.test(p) || p.includes('..')) {
    throw new Error(`路径不合法：${p || '(空)'}。请先用 list_docs 取合法路径。`);
  }
  return await fetchText('/' + p);
}

function excerpt(chunk, terms, width) {
  const lower = chunk.toLowerCase();
  let pos = -1;
  for (const t of terms) {
    const i = lower.indexOf(t);
    if (i !== -1 && (pos === -1 || i < pos)) pos = i;
  }
  if (pos === -1) return chunk.slice(0, width);
  const start = Math.max(0, pos - Math.floor(width / 3));
  const body = chunk.slice(start, start + width);
  return (start > 0 ? '…' : '') + body + (start + width < chunk.length ? '…' : '');
}

function chunkTitle(chunk) {
  for (const line of chunk.split('\n')) {
    if (line.startsWith('# ')) return line.slice(2).trim();
    if (line.trim() && !line.startsWith('#')) return line.trim().slice(0, 60);
  }
  return '(未命名章节)';
}

// 标题 → Markdown 路径。llms-full.txt 的章节顺序和 llms.txt 目录顺序不一致，
// 所以按标题对齐而不是按下标对齐；标题重复时取目录里第一个。
function buildTitleIndex(indexText) {
  const map = new Map();
  const re = /^- \[(.+?)\]\((.+?\.md)\)/gm;
  let m;
  while ((m = re.exec(indexText))) {
    const title = m[1].trim();
    if (!map.has(title)) map.set(title, m[2]);
  }
  return map;
}

/**
 * 打分：命中的「不同检索词数」优先于总出现次数。
 * 旧版只数出现次数，导致关键词密集的无关章节（例如素材库）压过真正讲该主题的章节。
 * 标题命中额外加权，因为标题命中几乎总是最相关的。
 */
function scoreChunk(chunk, title, terms) {
  const lowerChunk = chunk.toLowerCase();
  const lowerTitle = title.toLowerCase();
  let distinct = 0;
  let occurrences = 0;
  for (const t of terms) {
    const n = lowerChunk.split(t).length - 1;
    if (n > 0) distinct += 1;
    occurrences += n;
  }
  if (!distinct) return 0;
  const titleHits = terms.filter((t) => lowerTitle.includes(t)).length;
  return distinct * 100 + titleHits * 60 + Math.min(occurrences, 40);
}

async function searchDocs(args) {
  const query = String((args && args.query) || '').trim();
  if (!query) throw new Error('query 不能为空');
  const limit = Math.min(Math.max(Number((args && args.limit) || 5) || 5, 1), 10);
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 1);
  if (!terms.length) throw new Error('检索词太短，请至少给两个字符');

  const [full, index] = await Promise.all([getFullText(), listDocs()]);
  const titleToPath = buildTitleIndex(index);
  const chunks = full.split('\n---\n');
  const scored = chunks
    .map((c) => {
      const title = chunkTitle(c);
      return { chunk: c, title, score: scoreChunk(c, title, terms) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  if (!scored.length) {
    return `没有命中「${query}」。可以先用 list_docs 看目录，或换同义词（如 计费 / 价格 / pricing）。`;
  }

  return scored
    .map((x, i) => {
      const body = excerpt(x.chunk, terms, MAX_SNIPPET);
      const path = titleToPath.get(x.title);
      const where = path ? `\n路径：${path}` : '';
      return `### ${i + 1}. ${x.title}${where}\n\n${body}`;
    })
    .join('\n\n');
}

const IMPL = { list_docs: listDocs, get_doc: getDoc, search_docs: searchDocs };

// ── JSON-RPC 分发 ───────────────────────────────────────────────────────
function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } };
}

async function handleRpc(msg) {
  const { id, method, params } = msg || {};
  if (!method) return rpcError(id, -32600, '缺少 method');

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          'OAIRoute 是一个 OpenAI 兼容的多模型 API 网关。需要查接口用法时先 search_docs 或 list_docs，再用 get_doc 读原文；回答里给出的代码与参数以文档为准。',
      },
    };
  }

  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  }

  if (method === 'tools/call') {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    const impl = IMPL[name];
    if (!impl) return rpcError(id, -32602, `未知工具：${name}`);
    try {
      const text = await impl(args);
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } };
    } catch (e) {
      // 工具执行失败走 isError，让模型看到原因而不是整体报错
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: String((e && e.message) || e) }], isError: true },
      };
    }
  }

  return rpcError(id, -32601, `不支持的方法：${method}`);
}

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS, ...extra },
  });
}

export async function onRequest(context) {
  const { request } = context;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  if (method !== 'POST') {
    // GET 是 SSE 长连接、DELETE 是结束会话，本实现无状态，统一拒绝
    return json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: '该 MCP 端点只接受 POST' } },
      405,
      { Allow: 'POST, OPTIONS' }
    );
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY) return json(rpcError(null, -32600, '请求体过大'), 413);

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (e) {
    return json(rpcError(null, -32700, 'JSON 解析失败'), 400);
  }

  // 支持批量：逐个处理，过滤通知（无 id 的返回 null）
  if (Array.isArray(payload)) {
    const out = [];
    for (const msg of payload) {
      if (msg && msg.id === undefined) {
        // 通知类（如 notifications/initialized）不产生响应
        continue;
      }
      out.push(await handleRpc(msg));
    }
    if (!out.length) return new Response(null, { status: 202, headers: CORS });
    return json(out);
  }

  if (!payload || payload.id === undefined) {
    // notifications/initialized 等通知：按规范回 202 空响应
    return new Response(null, { status: 202, headers: CORS });
  }

  return json(await handleRpc(payload));
}

export const onRequestOptions = onRequest;
