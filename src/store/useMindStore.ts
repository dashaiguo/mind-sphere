import { create } from 'zustand';
import { nanoid } from 'nanoid';
import type { IdeaNode, IdeaEdge, AIConfig, ChatMessage } from '../types';
import { MAX_RADIUS, MIN_RADIUS, PALETTE, 核心球色, 兼容配色, 是完整色值 } from '../types';
import { 读取本地画布, 写入本地画布 } from '../services/storage';

/** 明暗主题：只影响界面与球内文字，不影响球体本身 */
export type Theme = 'light' | 'dark';
const 主题存储键 = 'mindsphere:theme';

function 读取主题(): Theme {
  try {
    return localStorage.getItem(主题存储键) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

const 初始主题 = 读取主题();
if (typeof document !== 'undefined') document.documentElement.dataset.theme = 初始主题;

/** 统一约束半径，避免新建/编辑绕过滑块上限 */
function 规范半径(value: unknown, fallback = 44): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(MAX_RADIUS, Math.max(MIN_RADIUS, n)) : fallback;
}

/**
 * 画布世界范围：始终保持铺满可见视口。
 * 初始为视口大小（100% 缩放时正好铺满屏幕）；缩小时随视野一起向外扩展（缩小 = 画布变大，球的活动范围变大），
 * 放大时画布不回缩；球只能活动在画布范围内。
 */
export const 画布世界 = { left: 0, top: 0, right: 900, bottom: 700 };
/** 球体边缘与画布边界的最小间隙（世界像素） */
export const 画布边距 = 12;

/** 把一块可见世界区域并入画布（只会扩大，不会缩小） */
export function 扩展画布世界(left: number, top: number, right: number, bottom: number): void {
  画布世界.left = Math.min(画布世界.left, left);
  画布世界.top = Math.min(画布世界.top, top);
  画布世界.right = Math.max(画布世界.right, right);
  画布世界.bottom = Math.max(画布世界.bottom, bottom);
}

/** 把球心坐标约束进画布范围内（考虑球半径，球比画布还大时居中） */
export function 约束到画布(x: number, y: number, radius: number): { x: number; y: number } {
  const 边 = radius + 画布边距;
  const 宽 = 画布世界.right - 画布世界.left;
  const 高 = 画布世界.bottom - 画布世界.top;
  return {
    x:
      宽 <= 边 * 2
        ? (画布世界.left + 画布世界.right) / 2
        : Math.min(画布世界.right - 边, Math.max(画布世界.left + 边, x)),
    y:
      高 <= 边 * 2
        ? (画布世界.top + 画布世界.bottom) / 2
        : Math.min(画布世界.bottom - 边, Math.max(画布世界.top + 边, y)),
  };
}

/** 主思想球半径：比普通球略大，但不夸张 */
const 主思想球半径 = 72;

/** 创建一颗全新的主思想球，落在当前画布世界中心 */
function 创建主思想球(): IdeaNode {
  const 中心 = 约束到画布(
    (画布世界.left + 画布世界.right) / 2,
    (画布世界.top + 画布世界.bottom) / 2,
    主思想球半径
  );
  return {
    id: nanoid(6),
    text: '主思想',
    x: 中心.x,
    y: 中心.y,
    radius: 主思想球半径,
    color: 核心球色,
    kind: 'core',
    keywords: ['主思想'],
    keywordsFor: '主思想',
  };
}

/**
 * 保证节点列表中始终有且仅有一颗主思想球。
 * - 没有 core：把第一个节点标记为 core；列表为空则新建一颗。
 * - 多颗 core：保留第一颗，其余降级为普通想法。
 */
function 确保唯一主思想球(nodes: IdeaNode[]): IdeaNode[] {
  if (nodes.length === 0) return [创建主思想球()];
  if (!nodes.some((n) => n.kind === 'core')) {
    return nodes.map((n, i) =>
      i === 0 ? { ...n, kind: 'core' as const, color: 核心球色 } : n
    );
  }
  let 已保留 = false;
  return nodes.map((n) => {
    if (n.kind !== 'core') return n;
    if (已保留) return { ...n, kind: 'idea' as const };
    已保留 = true;
    return { ...n, color: 核心球色 };
  });
}

// 默认使用 OpenRouter 上的免费 DeepSeek 模型（OpenAI 兼容、支持浏览器直连、免费额度按限流计）
// 如需换回 DeepSeek 官方或其他兼容服务，在 AI 助手的「设置」里修改 Base URL 与模型名即可
const DEFAULT_CONFIG: AIConfig = {
  baseUrl: 'https://openrouter.ai/api/v1',
  apiKey: '',
  model: 'deepseek/deepseek-v4.1-flash-1017:free',
};

function loadConfig(): AIConfig {
  try {
    const raw = localStorage.getItem('mindsphere:ai-config');
    return raw ? { ...DEFAULT_CONFIG, ...JSON.parse(raw) } : DEFAULT_CONFIG;
  } catch {
    return DEFAULT_CONFIG;
  }
}

interface MindState {
  nodes: IdeaNode[];
  edges: IdeaEdge[];
  selectedId: string | null;
  config: AIConfig;
  chat: ChatMessage[];
  aiThinking: boolean;
  theme: Theme;

  toggleTheme: () => void;
  addNode: (partial?: Partial<IdeaNode>) => string;
  updateNode: (id: string, patch: Partial<IdeaNode>) => void;
  removeNode: (id: string) => void;
  moveNode: (id: string, x: number, y: number) => void;
  moveNodesBulk: (updates: Record<string, { x: number; y: number }>) => void;
  importCanvas: (nodes: IdeaNode[], edges: IdeaEdge[]) => void;
  clearCanvas: () => void;
  selectNode: (id: string | null) => void;

  addEdge: (from: string, to: string) => void;
  removeEdge: (id: string) => void;

  setConfig: (config: AIConfig) => void;
  addChat: (message: ChatMessage) => void;
  clearChat: () => void;
  setAIThinking: (v: boolean) => void;
}

const START_NODES: IdeaNode[] = [
  { id: nanoid(6), text: '我的核心想法', x: 620, y: 360, radius: 58, color: PALETTE[0], kind: 'idea', keywords: ['核心想法'], keywordsFor: '我的核心想法' },
  { id: nanoid(6), text: '相关线索 A', x: 380, y: 220, radius: 40, color: PALETTE[1], kind: 'idea', keywords: ['线索 A'], keywordsFor: '相关线索 A' },
  { id: nanoid(6), text: '相关线索 B', x: 880, y: 480, radius: 44, color: PALETTE[2], kind: 'idea', keywords: ['线索 B'], keywordsFor: '相关线索 B' },
];

const START_EDGES: IdeaEdge[] = [
  { id: nanoid(6), from: START_NODES[0].id, to: START_NODES[1].id, label: '关联' },
  { id: nanoid(6), from: START_NODES[0].id, to: START_NODES[2].id, label: '衍生' },
];

// 启动时优先恢复上次保存在本地的画布；无论何种状态都保证唯一主思想球
const 已存画布 = 读取本地画布();
const 初始节点 = 确保唯一主思想球(已存画布?.nodes ?? START_NODES);

export const useMindStore = create<MindState>((set, get) => ({
  nodes: 初始节点,
  edges: 已存画布?.edges ?? START_EDGES,
  selectedId: null,
  config: loadConfig(),
  chat: [],
  aiThinking: false,
  theme: 初始主题,

  toggleTheme: () => {
    const 下一个 = useMindStore.getState().theme === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem(主题存储键, 下一个);
    } catch {
      // 隐私模式下无法持久化时仍允许当次切换
    }
    set({ theme: 下一个 });
  },

  addNode: (partial) => {
    const id = nanoid(6);
    const count = get().nodes.length;
    const radius = 规范半径(partial?.radius);
    const 位置 = 约束到画布(
      partial?.x ?? 300 + Math.random() * 600,
      partial?.y ?? 200 + Math.random() * 400,
      radius
    );
    const node: IdeaNode = {
      id,
      text: partial?.text ?? '新想法',
      x: 位置.x,
      y: 位置.y,
      radius,
      color: 是完整色值(partial?.color)
        ? 兼容配色(partial.color)
        : PALETTE[count % PALETTE.length],
      // 主思想球只能由 clearCanvas 创建，普通新增不会被标记为 core
      kind: partial?.kind === 'ai' ? 'ai' : 'idea',
    };
    set((s) => ({ nodes: [...s.nodes, node], selectedId: id }));
    return id;
  },

  updateNode: (id, patch) =>
    set((s) => ({
      nodes: s.nodes.map((n) => {
        if (n.id !== id) return n;
        // 主思想球角色与专属配色不可被编辑接口改写，也不能把普通球改成 core
        const 保护字段 =
          n.kind === 'core'
            ? { kind: 'core' as const, color: 核心球色 }
            : patch.kind === 'core'
              ? { kind: n.kind }
              : {};
        return {
          ...n,
          ...patch,
          ...保护字段,
          ...(patch.radius !== undefined ? { radius: 规范半径(patch.radius) } : {}),
        };
      }),
    })),

  removeNode: (id) => {
    const target = get().nodes.find((n) => n.id === id);
    if (!target || target.kind === 'core') return;
    set((s) => ({
      nodes: s.nodes.filter((n) => n.id !== id),
      edges: s.edges.filter((e) => e.from !== id && e.to !== id),
      selectedId: s.selectedId === id ? null : s.selectedId,
    }));
  },

  moveNode: (id, x, y) =>
    set((s) => ({ nodes: s.nodes.map((n) => (n.id === id ? { ...n, x, y } : n)) })),

  moveNodesBulk: (updates) =>
    set((s) => ({
      nodes: s.nodes.map((n) => (updates[n.id] ? { ...n, ...updates[n.id] } : n)),
    })),

  importCanvas: (nodes, edges) => {
    // 先把导入节点夹回当前可视画布，再从 store 层保证唯一主思想球
    const 归位节点 = nodes.map((n) => {
      const p = 约束到画布(n.x, n.y, n.radius);
      return p.x === n.x && p.y === n.y ? n : { ...n, x: p.x, y: p.y };
    });
    const 规整节点 = 确保唯一主思想球(归位节点);
    const 有效id = new Set(规整节点.map((n) => n.id));
    set({
      nodes: 规整节点,
      edges: edges.filter((e) => 有效id.has(e.from) && 有效id.has(e.to)),
      selectedId: null,
    });
  },

  clearCanvas: () => set({ nodes: [创建主思想球()], edges: [], selectedId: null }),

  selectNode: (id) => set({ selectedId: id }),

  addEdge: (from, to) => {
    if (from === to) return;
    const exists = get().edges.some(
      (e) => (e.from === from && e.to === to) || (e.from === to && e.to === from)
    );
    if (exists) return;
    set((s) => ({ edges: [...s.edges, { id: nanoid(6), from, to }] }));
  },

  removeEdge: (id) => set((s) => ({ edges: s.edges.filter((e) => e.id !== id) })),

  setConfig: (config) => {
    localStorage.setItem('mindsphere:ai-config', JSON.stringify(config));
    set({ config });
  },

  addChat: (message) => set((s) => ({ chat: [...s.chat, message] })),
  clearChat: () => set({ chat: [] }),
  setAIThinking: (v) => set({ aiThinking: v }),
}));

/* ---------- 自动保存画布到 localStorage（节流，避免漂移时每帧写入） ---------- */

let 保存定时器: number | null = null;

function 调度保存() {
  if (保存定时器 !== null) return;
  保存定时器 = window.setTimeout(() => {
    保存定时器 = null;
    const s = useMindStore.getState();
    写入本地画布(s.nodes, s.edges);
  }, 1200);
}

useMindStore.subscribe((state, prev) => {
  if (state.nodes !== prev.nodes || state.edges !== prev.edges) {
    调度保存();
  }
});

if (typeof window !== 'undefined') {
  // 关闭/刷新页面前立刻落盘一次，保留最后的改动
  window.addEventListener('pagehide', () => {
    const s = useMindStore.getState();
    写入本地画布(s.nodes, s.edges);
  });
}
