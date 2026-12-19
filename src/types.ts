export type NodeKind = 'idea' | 'ai' | 'core';

/** 球体半径范围（像素），细节面板滑块与本地/导入数据共用同一上限 */
export const MIN_RADIUS = 16;
export const MAX_RADIUS = 500;

export interface IdeaNode {
  id: string;
  text: string;
  x: number;
  y: number;
  radius: number;
  color: string;
  kind: NodeKind;
  /** AI 提取的球内关键词（最多 3 个） */
  keywords?: string[];
  /** 提取关键词时对应的原文，用于判断关键词是否过期 */
  keywordsFor?: string;
}

export interface IdeaEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

/** AI 提问方式：发散新想法 / 围绕对象深入拓展 / 直接问答 */
export type AIMode = 'diverge' | 'expand' | 'qa';
/** AI 作用范围：当前选中的单个球，或整张画布 */
export type AIScope = 'node' | 'canvas';

export interface AIConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

/** AI 返回的结构化建议 */
export interface AIProposal {
  analysis: string;
  issues: string[];
  newIdeas: { text: string; connectTo?: string[] }[];
}

/** 主思想球专属配色：陨石铜，和普通调色板区分但同时保持低饱和磨砂感 */
export const 核心球色 = '#b87345';

export const PALETTE = [
  '#e8a05b', // 蜜桃橙
  '#6b9fd3', // 雾霭蓝
  '#5ab9a6', // 灰薄荷
  '#9b83c4', // 柔葡萄紫
  '#e294ab', // 豆沙粉
  '#e6bf66', // 奶油黄
  '#dd8872', // 陶土橘
  '#7bb2c9', // 雾天空青
];

/**
 * 由节点 id 稳定派生一个“星体XXXX”编号：同一个球在任何页面刷新后编号不变，
 * 同名球也能靠它区分。编号取 id 尾段，冲突时自动加长。
 */
export function 星体编号(id: string, allIds: string[] = []): string {
  const 清洗 = (v: string) => v.replace(/[^a-zA-Z0-9]/g, '').toUpperCase() || '0000';
  const 本球 = 清洗(id);
  for (let 长度 = 4; 长度 <= Math.min(8, 本球.length); 长度++) {
    const 码 = 本球.slice(-长度);
    const 冲突 = allIds.some((other) => other !== id && 清洗(other).endsWith(码));
    if (!冲突) return `星体${码}`;
  }
  return `星体${本球}`;
}

/** 校验是否为完整的 #rrggbb 色值 */
export function 是完整色值(hex: unknown): hex is string {
  return typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex);
}

/**
 * 旧配色兼容：把任意 #rrggbb 颜色映射到当前调色板中最接近的颜色。
 * 已经是当前调色板成员的颜色原样返回（统一小写），用于加载旧画布、导入文件与新节点。
 */
export function 兼容配色(hex: string): string {
  const 小写 = hex.toLowerCase();
  const 已存在 = PALETTE.find((c) => c === 小写);
  if (已存在) return 已存在;

  const r = parseInt(小写.slice(1, 3), 16);
  const g = parseInt(小写.slice(3, 5), 16);
  const b = parseInt(小写.slice(5, 7), 16);
  let 最近 = PALETTE[0];
  let 最小距离 = Infinity;
  for (const c of PALETTE) {
    const cr = parseInt(c.slice(1, 3), 16);
    const cg = parseInt(c.slice(3, 5), 16);
    const cb = parseInt(c.slice(5, 7), 16);
    // 按人眼敏感度加权的 RGB 距离，保证旧颜色迁移后视觉最接近
    const dr = r - cr;
    const dg = g - cg;
    const db = b - cb;
    const 距离 = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
    if (距离 < 最小距离) {
      最小距离 = 距离;
      最近 = c;
    }
  }
  return 最近;
}
