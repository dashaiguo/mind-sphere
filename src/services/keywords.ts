import { useMindStore } from '../store/useMindStore';
import type { IdeaNode } from '../types';
import { extractKeywords } from './ai';

/**
 * 球内关键词提取调度：
 * - 启动 / 导入时把缺少关键词的节点合并成一批请求，节省免费额度与限流次数；
 * - 编辑节点后防抖再请求，避免连续输入反复调用；
 * - 没有 API Key、请求失败或返回异常时静默降级，球内继续显示原文。
 */

const 单节点防抖 = 1000;
const 首次补齐防抖 = 250;
const 批处理间隔 = 120;
const 每批上限 = 8;

const 定时器 = new Map<string, number>();
const 待处理 = new Set<string>();
const 处理中 = new Set<string>();
const 强制提取 = new Set<string>();
const 已失败 = new Map<string, string>(); // 节点 id -> 提取失败的原文
const 已见文本 = new Map<string, string>();

let 批处理定时器: number | null = null;
let 正在处理 = false;
let 配置签名 = '';

function 当前配置签名(): string {
  const { config } = useMindStore.getState();
  return `${config.baseUrl}|${config.model}|${config.apiKey.trim()}`;
}

function 需要提取(n: IdeaNode): boolean {
  return n.text.trim().length > 0 && !(n.keywords?.length && n.keywordsFor === n.text);
}

function 安排批处理(延迟: number) {
  if (批处理定时器 !== null || 正在处理) return;
  批处理定时器 = window.setTimeout(() => {
    批处理定时器 = null;
    void 处理队列();
  }, 延迟);
}

function 清理已删除节点(节点列表: IdeaNode[]) {
  const 存在 = new Set(节点列表.map((n) => n.id));
  for (const id of Array.from(已见文本.keys())) {
    if (!存在.has(id)) {
      已见文本.delete(id);
      已失败.delete(id);
      强制提取.delete(id);
      const t = 定时器.get(id);
      if (t !== undefined) {
        window.clearTimeout(t);
        定时器.delete(id);
      }
      待处理.delete(id);
    }
  }
}

function 检查节点(节点列表: IdeaNode[]) {
  const { config } = useMindStore.getState();
  const 签名 = 当前配置签名();
  if (签名 !== 配置签名) {
    if (配置签名 !== '') {
      已失败.clear();
      已见文本.clear();
    }
    配置签名 = 签名;
  }
  const 有Key = !!config.apiKey.trim();

  for (const n of 节点列表) {
    const 上次 = 已见文本.get(n.id);
    const 文本变了 = 上次 !== n.text;
    if (有Key) 已见文本.set(n.id, n.text);
    if (!有Key) continue;

    if (!需要提取(n)) {
      已失败.delete(n.id);
      continue;
    }
    if (已失败.get(n.id) === n.text) continue;

    const 已排队 = 定时器.has(n.id) || 待处理.has(n.id) || 处理中.has(n.id);
    if (已排队) {
      if (!文本变了) continue;
      const 旧定时器 = 定时器.get(n.id);
      if (旧定时器 !== undefined) {
        window.clearTimeout(旧定时器);
        定时器.delete(n.id);
      }
      if (处理中.has(n.id)) continue; // 正在请求中，完成后会重新检查并排队
    }

    const 延迟 = 上次 === undefined || !文本变了 ? 首次补齐防抖 : 单节点防抖;
    const timer = window.setTimeout(() => {
      定时器.delete(n.id);
      待处理.add(n.id);
      安排批处理(批处理间隔);
    }, 延迟);
    定时器.set(n.id, timer);
  }

  清理已删除节点(节点列表);
}

async function 处理队列() {
  if (正在处理) return;
  if (!useMindStore.getState().config.apiKey.trim()) {
    待处理.clear();
    return;
  }
  正在处理 = true;
  try {
    while (待处理.size > 0) {
      const ids: string[] = [];
      for (const id of 待处理) {
        if (ids.length >= 每批上限) break;
        ids.push(id);
      }
      for (const id of ids) {
        待处理.delete(id);
        处理中.add(id);
      }

      const 快照 = useMindStore.getState().nodes;
      const items: { id: string; text: string }[] = [];
      for (const id of ids) {
        const n = 快照.find((x) => x.id === id);
        if (!n) continue;
        if (!需要提取(n) && !强制提取.has(id)) continue;
        if (!n.text.trim()) continue;
        items.push({ id, text: n.text });
      }

      if (items.length > 0) {
        try {
          const 结果 = await extractKeywords(items);
          const 最新 = useMindStore.getState();
          for (const it of items) {
            const 当前 = 最新.nodes.find((x) => x.id === it.id);
            const 关键词 = 结果[it.id];
            强制提取.delete(it.id);
            if (!当前 || 当前.text !== it.text || !关键词?.length) continue;
            最新.updateNode(it.id, { keywords: 关键词, keywordsFor: it.text });
            已失败.delete(it.id);
          }
        } catch (err) {
          for (const it of items) {
            if (!强制提取.has(it.id)) 已失败.set(it.id, it.text);
            强制提取.delete(it.id);
          }
          // 失败时静默降级为原文显示，只在控制台留一条诊断信息
          console.warn('[MindSphere] 关键词提取失败：', err instanceof Error ? err.message : err);
        }
      }

      for (const id of ids) 处理中.delete(id);
      // 请求期间文本又改过的节点，这里重新检查后排队
      检查节点(useMindStore.getState().nodes);
      清理已删除节点(useMindStore.getState().nodes);
      if (待处理.size > 0) await new Promise((r) => window.setTimeout(r, 60));
    }
  } finally {
    正在处理 = false;
    if (待处理.size > 0) 安排批处理(批处理间隔);
  }
}

/** 手动重新提取某个节点的关键词（忽略之前的失败记录） */
export function 提取单个节点关键词(id: string): boolean {
  const { config, nodes } = useMindStore.getState();
  const n = nodes.find((x) => x.id === id);
  if (!n || !n.text.trim() || !config.apiKey.trim()) return false;
  已失败.delete(id);
  强制提取.add(id);
  已见文本.set(id, n.text);
  const 旧定时器 = 定时器.get(id);
  if (旧定时器 !== undefined) {
    window.clearTimeout(旧定时器);
    定时器.delete(id);
  }
  if (!处理中.has(id)) 待处理.add(id);
  安排批处理(10);
  return true;
}

/** 在应用启动时调用一次：监听节点文本和 AI 配置变化，自动补齐关键词 */
export function 初始化关键词提取(): () => void {
  const 触发 = () => {
    const { nodes } = useMindStore.getState();
    检查节点(nodes);
  };
  const 退订 = useMindStore.subscribe((state, prev) => {
    if (state.nodes !== prev.nodes || state.config !== prev.config) 触发();
  });
  触发();
  return () => {
    退订();
    if (批处理定时器 !== null) {
      window.clearTimeout(批处理定时器);
      批处理定时器 = null;
    }
    for (const t of 定时器.values()) window.clearTimeout(t);
    定时器.clear();
  };
}
