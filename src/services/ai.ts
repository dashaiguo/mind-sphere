import type { IdeaNode, IdeaEdge, ChatMessage, AIConfig, AIProposal, AIMode, AIScope } from '../types';
import { useMindStore } from '../store/useMindStore';

/** 把整张画布序列化成结构化文本，作为 AI 的上下文 */
export function serializeCanvas(nodes: IdeaNode[], edges: IdeaEdge[]): string {
  const idToText = new Map(nodes.map((n) => [n.id, n.text]));
  const nodeLines = nodes
    .map((n, i) => `${i + 1}. [id:${n.id}] ${n.text}`)
    .join('\n');
  const edgeLines = edges
    .map((e) => `- ${idToText.get(e.from) ?? e.from}  →  ${idToText.get(e.to) ?? e.to}${e.label ? `（${e.label}）` : ''}`)
    .join('\n');
  return [
    '【画布上的想法】',
    nodeLines || '（暂无想法）',
    '',
    '【想法之间的关系】',
    edgeLines || '（暂无连线）',
  ].join('\n');
}

/** 把单个球及其一跳邻居序列化成上下文；单球模式只让 AI 看这个局部 */
export function serializeNodeContext(node: IdeaNode, nodes: IdeaNode[], edges: IdeaEdge[]): string {
  const idToText = new Map(nodes.map((n) => [n.id, n.text]));
  const 相关 = edges
    .filter((e) => e.from === node.id || e.to === node.id)
    .map((e) => {
      const otherId = e.from === node.id ? e.to : e.from;
      const other = idToText.get(otherId);
      return `- ${node.text}  →  ${other ?? otherId}${e.label ? `（${e.label}）` : ''}`;
    })
    .join('\n');
  return [
    '【当前聚焦的想法】',
    `[id:${node.id}] ${node.text}`,
    '',
    '【与它直接相关的想法】',
    相关 || '（暂无直接连线）',
  ].join('\n');
}

const 建议格式 = `在回复的最后，务必附加一个 JSON 代码块（用 \`\`\`json 包裹），格式严格如下，即使没有建议也要给出空数组：
{
  "analysis": "你对当前范围的简要分析",
  "issues": ["发现的问题1", "发现的问题2"],
  "newIdeas": [
    { "text": "一个新想法", "connectTo": ["要连接的已有想法的 id"] }
  ]
}
connectTo 中的 id 必须是上下文里真实存在的想法 id。`;

const SYSTEM_PROMPTS: Record<AIMode, string> = {
  diverge: `你是一位思维发散助手。用户给你一个想法或一张思维画布，你的任务是尽可能打开思路：提出多个不同角度、不同方向的新想法，并说明它们之间的可能联系。不要只做总结，要给出有启发性的新可能性。请用中文回复。\n\n${建议格式}`,
  expand: `你是一位深度思考助手。用户给你一个想法或一张思维画布，你的任务是围绕它深入拓展：补充背景、细化含义、找依据与反例、串联相关想法，并提出下一步可以补充的内容。不要天马行空，要紧扣给定范围。请用中文回复。\n\n${建议格式}`,
  qa: `你是一位思维画布的问答助手。请基于用户给定的范围（一个想法或整张画布）直接回答用户的问题：先给结论，再给理由；信息不足时明确说明，不要编造。请用中文回复。不要输出 JSON 代码块，也不要追加任何“建议添加到画布”的结构。`,
};

export interface AIResult {
  text: string;
  proposal: AIProposal | null;
}

export interface AIAskOptions {
  mode: AIMode;
  scope: AIScope;
  /** scope === 'node' 时使用的球体 id */
  nodeId?: string | null;
}

export async function askAI(userInput: string, options: AIAskOptions): Promise<AIResult> {
  const { config, nodes, edges, chat } = useMindStore.getState();
  const 聚焦节点 = options.scope === 'node'
    ? nodes.find((n) => n.id === options.nodeId)
    : undefined;
  const 使用单球 = options.scope === 'node' && !!聚焦节点;
  const 上下文 = 使用单球
    ? serializeNodeContext(聚焦节点!, nodes, edges)
    : serializeCanvas(nodes, edges);
  const 范围说明 = 使用单球
    ? `以下是当前聚焦的想法及其直接关联：\n\n${上下文}`
    : `以下是当前画布的内容：\n\n${上下文}`;

  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPTS[options.mode] },
    { role: 'user', content: 范围说明 },
    ...chat.slice(-12),
    { role: 'user', content: userInput },
  ];

  const 温度 = options.mode === 'diverge' ? 0.9 : options.mode === 'qa' ? 0.5 : 0.7;

  // 浏览器直接调用 OpenAI 兼容接口
  const res = await fetch(`${config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({ model: config.model, messages, temperature: 温度 }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);
  const raw: string = data.choices?.[0]?.message?.content ?? '';

  return { text: raw, proposal: parseProposal(raw) };
}

/** 从回复文本中提取 JSON 建议块，并把展示文本里的该块去掉 */
export function parseProposal(raw: string): AIProposal | null {
  const match = raw.match(/```json\s*([\s\S]*?)```/i);
  if (!match) return null;
  try {
    const obj = JSON.parse(match[1]);
    return {
      analysis: obj.analysis ?? '',
      issues: Array.isArray(obj.issues) ? obj.issues : [],
      newIdeas: Array.isArray(obj.newIdeas) ? obj.newIdeas : [],
    };
  } catch {
    return null;
  }
}

export function stripProposalBlock(raw: string): string {
  return raw.replace(/```json\s*[\s\S]*?```/i, '').trim();
}

/* ---------- 球内关键词提取 ---------- */

export interface KeywordSource {
  id: string;
  text: string;
}

const KEYWORD_SYSTEM_PROMPT = `你是一个中文关键词提取助手，负责把想法节点的内容浓缩成适合放进圆形气泡里的短关键词。

要求：
1. 每条内容提取 2~3 个中文关键词（短语优先于单字），每个关键词 2~4 个字，关键词总字数不超过 8 个字。
2. 关键词要能概括核心概念，不要标点、编号、引号或换行。
3. 如果原文本身已经是很短的词组（不超过 6 个字），可以只提取 1~2 个关键词。
4. 只输出 JSON，不要输出任何解释或 Markdown 代码块，格式严格如下：
{"items":[{"id":"节点id","keywords":["关键词1","关键词2"]}]}
输入中每个节点都必须返回一项，id 原样返回，顺序一致。`;

/** 清洗单个关键词：去引号标点、限制字数 */
function 清洗关键词(原始: unknown): string | null {
  if (typeof 原始 !== 'string') return null;
  const 清理 = 原始
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'“”‘’《》【】\[\]()（）·、,，。.;；:：!！?？/\\|~～-]+|[\s"'“”‘’《》【】\[\]()（）·、,，。.;；:：!！?？/\\|~～-]+$/g, '')
    .trim();
  if (!清理) return null;
  const 字符 = Array.from(清理);
  return 字符.length > 5 ? 字符.slice(0, 5).join('') : 清理;
}

/** 从模型回复中解析每个节点的关键词，兼容直接 JSON、代码块和数组 */
function 解析关键词回复(raw: string): Record<string, string[]> {
  let 对象: any = null;
  const 尝试 = (s: string) => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };
  对象 = 尝试(raw.trim());
  if (!对象) {
    const 代码块 = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (代码块) 对象 = 尝试(代码块[1].trim());
  }
  if (!对象) {
    const 花括号 = raw.match(/\{[\s\S]*\}/);
    if (花括号) 对象 = 尝试(花括号[0]);
    else {
      const 方括号 = raw.match(/\[[\s\S]*\]/);
      if (方括号) 对象 = 尝试(方括号[0]);
    }
  }
  const 列表: any[] = Array.isArray(对象)
    ? 对象
    : Array.isArray(对象?.items)
      ? 对象.items
      : Array.isArray(对象?.results)
        ? 对象.results
        : [];
  const 结果: Record<string, string[]> = {};
  for (const 项 of 列表) {
    if (!项 || typeof 项 !== 'object') continue;
    const id = typeof 项.id === 'string' ? 项.id : '';
    if (!id) continue;
    const 原始词 = Array.isArray(项.keywords)
      ? 项.keywords
      : typeof 项.keywords === 'string'
        ? 项.keywords.split(/[、,，\s]+/)
        : [];
    const 词: string[] = [];
    for (const w of 原始词) {
      const 清洗 = 清洗关键词(w);
      if (清洗 && !词.includes(清洗)) 词.push(清洗);
      if (词.length >= 3) break;
    }
    if (词.length > 0) 结果[id] = 词;
  }
  return 结果;
}

/** 批量提取球内关键词（一次请求处理多个节点，节省免费额度与限流次数） */
export async function extractKeywords(items: KeywordSource[]): Promise<Record<string, string[]>> {
  const { config } = useMindStore.getState();
  const 有效 = items
    .map((it) => ({ id: it.id, text: (it.text ?? '').trim() }))
    .filter((it) => it.id && it.text);
  if (有效.length === 0) return {};

  const res = await fetch(`${config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey.trim()}`,
    },
    body: JSON.stringify({
      model: config.model,
      temperature: 0.2,
      max_tokens: 400,
      messages: [
        { role: 'system', content: KEYWORD_SYSTEM_PROMPT },
        {
          role: 'user',
          content: JSON.stringify(有效.map((it) => ({ id: it.id, text: it.text.slice(0, 300) }))),
        },
      ],
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `HTTP ${res.status}`);
  }
  const raw: string = data?.choices?.[0]?.message?.content ?? '';
  return 解析关键词回复(raw);
}
