import type { IdeaNode, IdeaEdge } from '../types';
import { MAX_RADIUS, MIN_RADIUS, PALETTE, 兼容配色, 是完整色值 } from '../types';

const STORAGE_KEY = 'mindsphere:canvas-v1';

export interface CanvasData {
  nodes: IdeaNode[];
  edges: IdeaEdge[];
}

export interface CanvasExportFile extends CanvasData {
  app: string;
  version: number;
  exportedAt: string;
}

/** 把未知输入规范化为合法的节点数组（丢弃无效项、补全默认值、去重 id） */
function 规范化节点(raw: unknown): IdeaNode[] {
  if (!Array.isArray(raw)) return [];
  const 结果: IdeaNode[] = [];
  const 已见 = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    if (typeof o.id !== 'string' || !o.id || 已见.has(o.id)) continue;
    if (typeof o.text !== 'string') continue;
    const x = Number(o.x);
    const y = Number(o.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const radius = Number(o.radius);
    const color = 是完整色值(o.color)
      ? 兼容配色(o.color)
      : PALETTE[结果.length % PALETTE.length];
    已见.add(o.id);
    const 关键词 = Array.isArray(o.keywords)
      ? o.keywords
          .filter((k): k is string => typeof k === 'string')
          .map((k) => k.trim())
          .filter(Boolean)
          .slice(0, 3)
      : [];
    结果.push({
      id: o.id,
      text: o.text,
      x,
      y,
      radius: Number.isFinite(radius)
        ? Math.min(MAX_RADIUS, Math.max(MIN_RADIUS, radius))
        : 44,
      color,
      kind: o.kind === 'core' ? 'core' : o.kind === 'ai' ? 'ai' : 'idea',
      ...(关键词.length > 0
        ? {
            keywords: 关键词,
            keywordsFor: typeof o.keywordsFor === 'string' ? o.keywordsFor : o.text,
          }
        : {}),
    });
  }
  return 结果;
}

/** 规范化连线：只保留两端节点都存在、且不重复的连线 */
function 规范化连线(raw: unknown, nodes: IdeaNode[]): IdeaEdge[] {
  if (!Array.isArray(raw)) return [];
  const 节点id = new Set(nodes.map((n) => n.id));
  const 结果: IdeaEdge[] = [];
  const 已见 = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    if (typeof o.id !== 'string' || !o.id) continue;
    const from = typeof o.from === 'string' ? o.from : '';
    const to = typeof o.to === 'string' ? o.to : '';
    if (!from || !to || from === to) continue;
    if (!节点id.has(from) || !节点id.has(to)) continue;
    const 键 = [from, to].sort().join('|');
    if (已见.has(键)) continue;
    已见.add(键);
    结果.push({
      id: o.id,
      from,
      to,
      label: typeof o.label === 'string' ? o.label : undefined,
    });
  }
  return 结果;
}

/** 解析并校验一份画布数据（用于本地恢复与文件导入），非法则返回 null */
export function 解析画布数据(data: unknown): CanvasData | null {
  if (!data || typeof data !== 'object') return null;
  const o = data as Record<string, unknown>;
  if (!Array.isArray(o.nodes) && !Array.isArray(o.edges)) return null;
  const nodes = 规范化节点(o.nodes);
  const edges = 规范化连线(o.edges, nodes);
  return { nodes, edges };
}

/** 从 localStorage 读取上次保存的画布 */
export function 读取本地画布(): CanvasData | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return 解析画布数据(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** 把画布写入 localStorage */
export function 写入本地画布(nodes: IdeaNode[], edges: IdeaEdge[]): void {
  try {
    const 数据: CanvasData = { nodes, edges };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(数据));
  } catch {
    // 存储空间不足或被禁用时静默忽略，不影响使用
  }
}

/** 生成导出文件内容 */
export function 构建导出文件(nodes: IdeaNode[], edges: IdeaEdge[]): CanvasExportFile {
  return {
    app: 'MindSphere',
    version: 1,
    exportedAt: new Date().toISOString(),
    nodes,
    edges,
  };
}
