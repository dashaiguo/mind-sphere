import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import Konva from 'konva';
import { Stage, Layer, Line, Shape } from 'react-konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import { useMindStore, 画布世界, 画布边距, 约束到画布, 扩展画布世界 } from '../store/useMindStore';
import { 星体编号, type IdeaNode } from '../types';
import BubbleNode, { type BubbleHandle } from './BubbleNode';

/** off = 普通模式；single = 连一条后自动退出；continuous = 可连续建立多条 */
export type 连线方式 = 'off' | 'single' | 'continuous';

interface Props {
  舞台尺寸: { width: number; height: number };
  连线模式: 连线方式;
  on结束连线: () => void;
}

export interface IdeaCanvasHandle {
  取中心世界坐标: () => { x: number; y: number };
}

/** 颜色转 rgba */
function 颜色透明(hex: string, alpha: number): string {
  const c = hex.replace('#', '');
  const r = parseInt(c.slice(0, 2), 16);
  const g = parseInt(c.slice(2, 4), 16);
  const b = parseInt(c.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** 生成两球之间的柔和曲线几何：从球体边缘出发，弯/直随方位与长度平滑变化 */
function 生成连线几何(
  ax0: number,
  ay0: number,
  ra: number,
  bx0: number,
  by0: number,
  rb: number
) {
  const dx = bx0 - ax0;
  const dy = by0 - ay0;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return null;
  const ux = dx / dist;
  const uy = dy / dist;

  // 从球体边缘稍外侧出发，留一点呼吸间隙
  const gapA = Math.min(ra + 8, dist * 0.3);
  const gapB = Math.min(rb + 8, dist * 0.3);
  const ax = ax0 + ux * gapA;
  const ay = ay0 + uy * gapA;
  const bx = bx0 - ux * gapB;
  const by = by0 - uy * gapB;

  const angle = Math.atan2(dy, dx);
  const 方位因子 = Math.sin(angle * 2 + 0.7);
  const 长度弧度 = Math.min(44, dist * 0.16);
  const bend = 方位因子 * 长度弧度;

  const mx = (ax + bx) / 2 - uy * bend;
  const my = (ay + by) / 2 + ux * bend;

  return { ax, ay, bx, by, mx, my };
}

/** 碰撞接触信息：接触法线由球心指向对方，depth 为当前压平深度（像素） */
export interface SquashInfo {
  nx: number;
  ny: number;
  depth: number;
}

/* ---------- 画布视图（平移 / 缩放） ---------- */

interface 视图状态 {
  x: number;
  y: number;
  scale: number;
}

const 最小缩放 = 0.3;
const 最大缩放 = 3;
/** 与 Konva 默认 dblClickWindow 一致：两次单击间隔在此窗口内才算连击 */
const 双击窗口 = 400;

function 夹取(v: number, 最小: number, 最大: number) {
  return Math.max(最小, Math.min(最大, v));
}

/** 单轴约束：画布必须始终铺满视口（画布左缘 ≤ 0 且右缘 ≥ 视口），在画布范围内允许平移 */
function 约束视图轴(偏移: number, 视口: number, 画布起: number, 画布止: number) {
  const 最小 = 视口 - 画布止;
  const 最大 = -画布起;
  if (最小 > 最大) return (最小 + 最大) / 2;
  return 夹取(偏移, 最小, 最大);
}

/**
 * 画布始终铺满视口：缩放范围 30%–300%，到达下限/上限即无法继续缩放；
 * 平移不超出画布范围，因此任何缩放级别下都看不到画布之外。
 */
function 限制视图(v: 视图状态, 舞台宽: number, 舞台高: number): 视图状态 {
  const scale = 夹取(v.scale, 最小缩放, 最大缩放);
  return {
    x: 约束视图轴(v.x, 舞台宽, 画布世界.left * scale, 画布世界.right * scale),
    y: 约束视图轴(v.y, 舞台高, 画布世界.top * scale, 画布世界.bottom * scale),
    scale,
  };
}

const IdeaCanvas = forwardRef<IdeaCanvasHandle, Props>(function IdeaCanvas(
  { 舞台尺寸, 连线模式, on结束连线 },
  ref
) {
  const nodes = useMindStore((s) => s.nodes);
  const edges = useMindStore((s) => s.edges);
  const selectedId = useMindStore((s) => s.selectedId);
  const 深色模式 = useMindStore((s) => s.theme === 'dark');
  const addNode = useMindStore((s) => s.addNode);
  const selectNode = useMindStore((s) => s.selectNode);
  const addEdge = useMindStore((s) => s.addEdge);
  const removeNode = useMindStore((s) => s.removeNode);
  const updateNode = useMindStore((s) => s.updateNode);
  const 连线中 = 连线模式 !== 'off';

  const [连线起点, set连线起点] = useState<string | null>(null);
  const [鼠标位置, set鼠标位置] = useState<{ x: number; y: number } | null>(null);
  const [编辑中, set编辑中] = useState<string | null>(null);
  const [悬停中, set悬停中] = useState<string | null>(null);
  const [拖拽中, set拖拽中] = useState<string | null>(null);
  const 卡片Ref = useRef<HTMLDivElement>(null);
  const [卡片布局, set卡片布局] = useState<{ left: number; top: number; 上方: boolean }>({
    left: 0,
    top: 0,
    上方: false,
  });
  const 悬停离开计时Ref = useRef<number | null>(null);
  const 舞台引用 = useRef<any>(null);
  const 层Ref = useRef<Konva.Layer>(null);
  const 拖拽Ref = useRef<{
    id: string;
    offsetX: number;
    offsetY: number;
    pointerX: number;
    pointerY: number;
    vx: number;
    vy: number;
    起始X: number;
    起始Y: number;
    移动过: boolean;
  } | null>(null);
  // 本次按下是否已经变成拖动：用于阻止拖动结束时的 click 选中并弹出卡片
  const 刚拖拽过Ref = useRef(false);
  // Konva 的双击窗口是全局的（不区分两次点击的目标），所以自己记录空白单击，
  // 只有两次都落在空白、且时间与位置都接近时才允许“双击空白新建”
  const 空白单击Ref = useRef<{ x: number; y: number; time: number } | null>(null);
  const 空白双击Ref = useRef(false);
  const 编辑中Ref = useRef<string | null>(null);
  const 悬停中Ref = useRef<string | null>(null);
  // 指针当前停在哪个球的悬停卡片上（含透明悬停桥）；离开计时到点时若仍停在卡片上则不清除悬停
  const 卡片悬停Ref = useRef<string | null>(null);
  const 尺寸Ref = useRef(舞台尺寸);
  const 惯性Ref = useRef<{ id: string; vx: number; vy: number } | null>(null);
  const 已知节点Ref = useRef<Set<string> | null>(null);
  const 出生时刻Ref = useRef(-Infinity);

  // 视图状态：Stage 变换用命令式更新，避免平移缩放时触发 React 重渲染；仅缩放百分比走 state
  const 视图Ref = useRef<视图状态>({ x: 0, y: 0, scale: 1 });
  const [缩放百分比, set缩放百分比] = useState(100);
  const 上次百分比Ref = useRef(100);
  const 最后视图交互Ref = useRef(-Infinity);
  const [正在平移, set正在平移] = useState(false);
  const 平移Ref = useRef<{
    startClientX: number;
    startClientY: number;
    startViewX: number;
    startViewY: number;
    moved: boolean;
  } | null>(null);
  // 进入/退出连线模式都清掉普通选中与起点：连线过程不该继承旧的高亮状态
  useEffect(() => {
    selectNode(null);
    set连线起点(null);
    // 连线模式不弹悬停卡片，清掉普通模式残留的悬停状态与计时
    if (悬停离开计时Ref.current !== null) {
      window.clearTimeout(悬停离开计时Ref.current);
      悬停离开计时Ref.current = null;
    }
    set悬停中(null);
    卡片悬停Ref.current = null;
  }, [连线模式, selectNode]);

  const 应用视图 = useCallback((next: 视图状态) => {
    const { width, height } = 尺寸Ref.current;
    const scale = 夹取(next.scale, 最小缩放, 最大缩放);
    if (Math.abs(scale - 视图Ref.current.scale) > 1e-6) {
      // 缩放改变视野范围：把新看到的区域并入画布（缩小时画布跟着变大、边界外扩，放大时不回缩），
      // 画布始终铺满视口，因此任何缩放级别都看不到画布之外
      const 左 = -next.x / scale;
      const 上 = -next.y / scale;
      扩展画布世界(左, 上, 左 + width / scale, 上 + height / scale);
    }
    const v = 限制视图({ ...next, scale }, width, height);
    视图Ref.current = v;
    const stage = 舞台引用.current;
    if (stage) {
      stage.scale({ x: v.scale, y: v.scale });
      stage.position({ x: v.x, y: v.y });
    }
    最后视图交互Ref.current = performance.now();
    const layer = 层Ref.current;
    if (layer) layer.drawScene();
    const 百分比 = Math.round(v.scale * 100);
    if (百分比 !== 上次百分比Ref.current) {
      上次百分比Ref.current = 百分比;
      set缩放百分比(百分比);
    }
  }, []);

  /** 画布容器坐标（相对舞台左上角）转世界坐标 */
  const 转世界坐标 = useCallback((px: number, py: number) => {
    const v = 视图Ref.current;
    return { x: (px - v.x) / v.scale, y: (py - v.y) / v.scale };
  }, []);

  // 供顶部「新想法」按钮使用：始终按当前视野取画布中心对应的世界坐标（夹在画布范围内）
  useImperativeHandle(ref, () => ({
    取中心世界坐标: () => {
      const W = 尺寸Ref.current.width;
      const H = 尺寸Ref.current.height;
      const 中心 = 转世界坐标(W / 2, H / 2);
      return {
        x: 夹取(中心.x, 画布世界.left, 画布世界.right),
        y: 夹取(中心.y, 画布世界.top, 画布世界.bottom),
      };
    },
  }), [转世界坐标]);

  // 画布范围始终覆盖当前可见视口：初始铺满 100% 视口，窗口变化时随视野扩大
  useLayoutEffect(() => {
    const v = 视图Ref.current;
    const 左 = -v.x / v.scale;
    const 上 = -v.y / v.scale;
    扩展画布世界(左, 上, 左 + 尺寸Ref.current.width / v.scale, 上 + 尺寸Ref.current.height / v.scale);
  }, [舞台尺寸]);

  // 实时位置（物理主循环唯一数据源）；仅低频同步回 store，避免每帧 React 重渲染
  const 位置Ref = useRef<Record<string, { x: number; y: number }>>({});
  const 上次同步位置Ref = useRef<Record<string, { x: number; y: number }>>({});
  const 球把手Ref = useRef<Record<string, BubbleHandle | undefined>>({});
  const 注册球把手 = useCallback((id: string, handle: BubbleHandle | null) => {
    if (handle) 球把手Ref.current[id] = handle;
    else delete 球把手Ref.current[id];
  }, []);

  // 连线批量绘制所需的实时数据
  const 节点映射Ref = useRef<Record<string, IdeaNode>>({});
  const 深色模式Ref = useRef(深色模式);
  const 连线列表Ref = useRef(edges);
  const 高亮Ref = useRef<{ selectedId: string | null; 连线起点: string | null; 焦点: string | null }>({
    selectedId: null,
    连线起点: null,
    焦点: null,
  });
  const 节点映射: Record<string, IdeaNode> = {};
  for (const n of nodes) 节点映射[n.id] = n;
  节点映射Ref.current = 节点映射;
  深色模式Ref.current = 深色模式;
  连线列表Ref.current = edges;
  // 焦点球：连线模式只认起点，绝不回退到 selectedId，
  // 否则连线结束后会沿用旧选中球，把与本次连线无关的邻居也点亮。
  const 焦点 = 连线中 ? 连线起点 : selectedId;
  const 关联节点 = new Set<string>();
  if (焦点) {
    for (const edge of edges) {
      if (edge.from === 焦点) 关联节点.add(edge.to);
      else if (edge.to === 焦点) 关联节点.add(edge.from);
    }
  }
  高亮Ref.current = { selectedId, 连线起点, 焦点 };

  编辑中Ref.current = 编辑中;
  悬停中Ref.current = 悬停中;
  尺寸Ref.current = 舞台尺寸;

  // 首次渲染登记已有节点；此后出现的 id 视为新创建，播放出生弹跳动画。
  // 这里只读 ref、提交后再登记，避免 StrictMode 双次渲染把新节点标记提前消耗掉。
  if (!已知节点Ref.current) {
    已知节点Ref.current = new Set(nodes.map((n) => n.id));
  }
  const 已知 = 已知节点Ref.current;
  const 新生节点 = new Set<string>();
  for (const n of nodes) {
    if (!已知.has(n.id)) 新生节点.add(n.id);
  }
  if (新生节点.size) 出生时刻Ref.current = performance.now();

  useEffect(() => {
    for (const n of nodes) 已知节点Ref.current?.add(n.id);
  }, [nodes]);

  // 关闭 Konva 的自动重绘，由画布主循环统一控制绘制节奏（空闲 30fps / 交互 60fps）
  useEffect(() => {
    const 之前 = Konva.autoDrawEnabled;
    Konva.autoDrawEnabled = false;
    return () => {
      Konva.autoDrawEnabled = 之前;
    };
  }, []);

  /** 所有连线由一个自定义 Shape 统一绘制，位置每帧从实时位置读取，不触发 React 重渲染 */
  const 绘制连线 = useCallback((ctx: any, _shape: Konva.Shape) => {
    const c = ctx._context as CanvasRenderingContext2D;
    const 连线 = 连线列表Ref.current;
    if (!连线.length) return;
    const 映射 = 节点映射Ref.current;
    const 位置 = 位置Ref.current;
    const { 焦点 } = 高亮Ref.current;

    c.save();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    for (const edge of 连线) {
      const from = 映射[edge.from];
      const to = 映射[edge.to];
      if (!from || !to) continue;
      const pa = 位置[edge.from] ?? from;
      const pb = 位置[edge.to] ?? to;
      const geo = 生成连线几何(pa.x, pa.y, from.radius, pb.x, pb.y, to.radius);
      if (!geo) continue;
      const active = 焦点 === from.id || 焦点 === to.id;
      // 有焦点时，非直接相连的线大幅淡出，突出焦点球的一跳邻接关系
      c.globalAlpha = 焦点 && !active ? 0.14 : 1;

      // 浅色底用白色描边垫底；深色底改为冷灰描边，让线仍然清晰但不刺眼
      const 暗色 = 深色模式Ref.current;
      c.beginPath();
      c.moveTo(geo.ax, geo.ay);
      c.quadraticCurveTo(geo.mx, geo.my, geo.bx, geo.by);
      c.strokeStyle = 暗色 ? 'rgba(156,174,204,0.28)' : 'rgba(255,255,255,0.55)';
      c.lineWidth = active ? 4.8 : 3.2;
      c.stroke();

      // 两端颜色渐变的细曲线
      const 线透明度 = 暗色 ? (active ? 1 : 0.82) : active ? 0.95 : 0.62;
      const grad = c.createLinearGradient(geo.ax, geo.ay, geo.bx, geo.by);
      grad.addColorStop(0, 颜色透明(from.color, 线透明度));
      grad.addColorStop(1, 颜色透明(to.color, 线透明度));
      c.beginPath();
      c.moveTo(geo.ax, geo.ay);
      c.quadraticCurveTo(geo.mx, geo.my, geo.bx, geo.by);
      c.strokeStyle = grad;
      c.lineWidth = active ? 2.6 : 1.5;
      c.stroke();

      // 端点小圆点
      c.fillStyle = 颜色透明(from.color, 0.9);
      c.beginPath();
      c.arc(geo.ax, geo.ay, 2.4, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = 颜色透明(to.color, 0.9);
      c.beginPath();
      c.arc(geo.bx, geo.by, 2.4, 0, Math.PI * 2);
      c.fill();
    }
    c.restore();
  }, []);

  // 拖拽指针跟踪、空白处平移与松手惯性（基于窗口事件，拖出画布边界也能继续跟手）
  useEffect(() => {
    const 移动 = (ev: PointerEvent) => {
      const 平移 = 平移Ref.current;
      if (平移) {
        const dx = ev.clientX - 平移.startClientX;
        const dy = ev.clientY - 平移.startClientY;
        if (!平移.moved && Math.hypot(dx, dy) > 3) {
          平移.moved = true;
          set正在平移(true);
          空白单击Ref.current = null;
          空白双击Ref.current = false;
        }
        if (平移.moved) {
          const v = 视图Ref.current;
          应用视图({ x: 平移.startViewX + dx, y: 平移.startViewY + dy, scale: v.scale });
        }
        return;
      }
      const d = 拖拽Ref.current;
      const stage = 舞台引用.current;
      if (!d || !stage) return;
      const rect = stage.container().getBoundingClientRect();
      const v = 视图Ref.current;
      d.pointerX = (ev.clientX - rect.left - v.x) / v.scale;
      d.pointerY = (ev.clientY - rect.top - v.y) / v.scale;
      if (!d.移动过 && Math.hypot(d.pointerX - d.起始X, d.pointerY - d.起始Y) > 3) {
        d.移动过 = true;
        // Konva 在 pointerup 目标阶段就触发 click，早于 window 的 pointerup，因此这里立即标记
        刚拖拽过Ref.current = true;
        空白单击Ref.current = null;
        空白双击Ref.current = false;
      }
    };
    const 松开 = () => {
      const 平移 = 平移Ref.current;
      if (平移) {
        平移Ref.current = null;
        if (平移.moved) {
          set正在平移(false);
        } else {
          // 空白处单击：取消选中并退出连线起点（连线模式下也要清掉普通选中）
          selectNode(null);
          set连线起点(null);
          // 单次连线：没连成就点空白，也视为本次连线结束
          if (连线模式 === 'single') on结束连线();
        }
        if (平移.moved) return;
      }
      const d = 拖拽Ref.current;
      if (!d) return;
      刚拖拽过Ref.current = d.移动过;
      if (d.移动过) window.setTimeout(() => { 刚拖拽过Ref.current = false; }, 0);
      拖拽Ref.current = null;
      卡片悬停Ref.current = null;
      set拖拽中(null);
      const 速率 = Math.hypot(d.vx, d.vy);
      if (速率 > 30) {
        const 系数 = Math.min(1, 520 / 速率) * 0.8;
        惯性Ref.current = { id: d.id, vx: d.vx * 系数, vy: d.vy * 系数 };
      }
      // 是否打开卡片交给 click 处理：拖动过的按下不会产生 click，单击则由 处理球点击 打开
    };
    window.addEventListener('pointermove', 移动);
    window.addEventListener('pointerup', 松开);
    window.addEventListener('pointercancel', 松开);
    return () => {
      window.removeEventListener('pointermove', 移动);
      window.removeEventListener('pointerup', 松开);
      window.removeEventListener('pointercancel', 松开);
    };
  }, [应用视图, selectNode]);

  // 滚轮 / 触控板捏合：以指针所在位置为中心缩放视图
  useEffect(() => {
    const stage = 舞台引用.current;
    if (!stage) return;
    const container = stage.container();
    const 处理滚轮 = (ev: WheelEvent) => {
      ev.preventDefault();
      const rect = container.getBoundingClientRect();
      const px = ev.clientX - rect.left;
      const py = ev.clientY - rect.top;
      const v = 视图Ref.current;
      const 单位 = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 400 : 1;
      const delta = Math.max(-120, Math.min(120, ev.deltaY * 单位));
      const 目标缩放 = 夹取(v.scale * Math.exp(-delta * 0.0016), 最小缩放, 最大缩放);
      if (Math.abs(目标缩放 - v.scale) < 0.0001) return;
      const wx = (px - v.x) / v.scale;
      const wy = (py - v.y) / v.scale;
      set悬停中(null);
      应用视图({ x: px - wx * 目标缩放, y: py - wy * 目标缩放, scale: 目标缩放 });
    };
    container.addEventListener('wheel', 处理滚轮, { passive: false });
    return () => container.removeEventListener('wheel', 处理滚轮);
  }, [应用视图]);

  // 舞台尺寸变化时重新约束视图（例如窗口缩放后保持视图不露白）
  useEffect(() => {
    const v = 视图Ref.current;
    if (v.x !== 0 || v.y !== 0 || v.scale !== 1) 应用视图(v);
  }, [舞台尺寸, 应用视图]);

  // 天体漂移：静止时想法球缓慢公转、彼此柔和避让、碰壁轻弹
  // 每帧只更新 位置Ref + 命令式刷新 Konva 节点；React store 仅约 4Hz 同步一次
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let 上次同步 = performance.now();
    let 上次绘制 = 0;
    let 上次绘制耗时 = 0;
    let 上次命中绘制 = 0;
    let 最后拖拽时刻 = -Infinity;
    const 物理最小间隔 = 12;
    const 速度: Record<string, { vx: number; vy: number; phase: number }> = {};

    const tick = (now: number) => {
      // 物理与视觉更新限制在约 60fps 上限内，避免 120Hz/144Hz 屏幕重复计算
      if (now - last < 物理最小间隔) {
        raf = requestAnimationFrame(tick);
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const t = now / 1000;
      const 状态 = useMindStore.getState();
      const 当前节点 = 状态.nodes;
      const 位置 = 位置Ref.current;
      const 上次同步位置 = 上次同步位置Ref.current;

      // 与 store 对账：新增/导入/外部改位时采用 store 的位置；自己低频写入的不覆盖实时位置
      const 存在 = new Set<string>();
      for (const n of 当前节点) {
        存在.add(n.id);
        let p = 位置[n.id];
        const 已同步 = 上次同步位置[n.id];
        if (!p) {
          p = 位置[n.id] = { x: n.x, y: n.y };
          上次同步位置[n.id] = { x: n.x, y: n.y };
        } else if (
          !已同步 ||
          Math.abs(n.x - 已同步.x) > 0.01 ||
          Math.abs(n.y - 已同步.y) > 0.01
        ) {
          p.x = n.x;
          p.y = n.y;
          上次同步位置[n.id] = { x: n.x, y: n.y };
        }
      }
      for (const id of Object.keys(位置)) if (!存在.has(id)) delete 位置[id];
      for (const id of Object.keys(速度)) if (!存在.has(id)) delete 速度[id];
      for (const id of Object.keys(上次同步位置)) if (!存在.has(id)) delete 上次同步位置[id];

      // 消耗松手惯性
      const 惯性 = 惯性Ref.current;
      if (惯性) {
        惯性Ref.current = null;
        const sp = 速度[惯性.id];
        if (sp) {
          sp.vx = 惯性.vx;
          sp.vy = 惯性.vy;
        }
      }

      // 悬停球（含鼠标停在信息卡片上）冻结物理运动；
      // 拖拽期间不做悬停冻结：被拖的球可能短暂落后于指针，指针扫到其他球时不能让它们停住
      const 当前拖拽 = 拖拽Ref.current;
      const 冻结id = 当前拖拽 ? null : 悬停中Ref.current;

      const 新位置: Record<string, { x: number; y: number }> = {};

      for (const n of 当前节点) {
        const 原位 = 位置[n.id];
        if (!原位) continue;
        let sp = 速度[n.id];
        if (!sp) {
          const ang = Math.random() * Math.PI * 2;
          const spd0 = 5 + Math.random() * 5;
          sp = 速度[n.id] = {
            vx: Math.cos(ang) * spd0,
            vy: Math.sin(ang) * spd0,
            phase: Math.random() * Math.PI * 2,
          };
        }

        // —— 被拖拽：弹簧-阻尼跟随指针，有重量和滞后；拖拽目标被夹在画布纸面内，仍参与碰撞 ——
        const 拖拽 = 当前拖拽;
        if (拖拽 && 拖拽.id === n.id) {
          const 目标 = 约束到画布(
            拖拽.pointerX + 拖拽.offsetX,
            拖拽.pointerY + 拖拽.offsetY,
            n.radius
          );
          const tx = 目标.x;
          const ty = 目标.y;
          const 弹簧 = 220;
          const 阻尼 = 14;
          sp.vx += (弹簧 * (tx - 原位.x) - 阻尼 * sp.vx) * dt;
          sp.vy += (弹簧 * (ty - 原位.y) - 阻尼 * sp.vy) * dt;
          const 速率 = Math.hypot(sp.vx, sp.vy);
          if (速率 > 1600) {
            sp.vx *= 1600 / 速率;
            sp.vy *= 1600 / 速率;
          }
          拖拽.vx = sp.vx;
          拖拽.vy = sp.vy;
          const x = 原位.x + sp.vx * dt;
          const y = 原位.y + sp.vy * dt;
          新位置[n.id] = { x, y };
          continue;
        }

        if (编辑中Ref.current === n.id) continue;

        // 目标速度：围绕自身所在位置缓慢漂浮（无边界、不绕固定中心公转）
        const 目标x =
          6.5 * Math.sin(t * 0.19 + sp.phase) + 3.2 * Math.sin(t * 0.11 + sp.phase * 1.7);
        const 目标y =
          6.5 * Math.cos(t * 0.15 + sp.phase * 1.3) + 3.2 * Math.sin(t * 0.09 + sp.phase * 2.3);
        // 缓慢转向，呈现失重漂浮的柔和感
        const 转向 = 1 - Math.exp(-dt * 0.55);
        sp.vx += (目标x - sp.vx) * 转向;
        sp.vy += (目标y - sp.vy) * 转向;

        // 松手后的动量通过阻尼自然衰减，而不是瞬间截断
        const 当前速率 = Math.hypot(sp.vx, sp.vy);
        if (当前速率 > 70) {
          const 衰减 = Math.exp(-dt * 1.5);
          sp.vx *= 衰减;
          sp.vy *= 衰减;
        }
        if (当前速率 > 900) {
          sp.vx *= 900 / 当前速率;
          sp.vy *= 900 / 当前速率;
        }

        // 悬停中（或鼠标停在它的信息卡片上）：只冻结位移，漂移速度仍按自然节奏演化，
        // 移开鼠标后立刻以正常漂浮速度继续运动，而不是从零慢慢加速、看起来像被定住
        if (n.id === 冻结id) continue;

        const x = 原位.x + sp.vx * dt;
        const y = 原位.y + sp.vy * dt;

        新位置[n.id] = { x, y };
      }

      // 球体碰撞：真实软体接触——接触面在公共切平面上压平、按质量比分离、低弹性弹开
      const 挤压映射: Record<string, SquashInfo> = {};
      const 参与 = 当前节点.map((n) => {
        const 移动 = 新位置[n.id];
        const p0 = 位置[n.id];
        return {
          n,
          p: 移动 ?? { x: p0?.x ?? n.x, y: p0?.y ?? n.y },
          可动: !!移动 && n.id !== 冻结id,
        };
      });
      for (let i = 0; i < 参与.length; i++) {
        for (let j = i + 1; j < 参与.length; j++) {
          const a = 参与[i];
          const b = 参与[j];
          if (!a.可动 && !b.可动) continue;
          const ra = a.n.radius;
          const rb = b.n.radius;
          const 接触距离 = ra + rb;
          let dx = b.p.x - a.p.x;
          let dy = b.p.y - a.p.y;
          let d = Math.hypot(dx, dy) || 0.01;
          if (d >= 接触距离) continue;

          const nx = dx / d;
          const ny = dy / d;
          const 重叠量 = 接触距离 - d;

          // 质量与半径平方成正比，分离位移按质量反比分配（大球动得少）
          const ma = ra * ra;
          const mb = rb * rb;
          const invA = a.可动 ? 1 / ma : 0;
          const invB = b.可动 ? 1 / mb : 0;
          const invSum = invA + invB;
          if (invSum <= 0) continue;

          // 位置修正：重叠浅时柔和推开，重叠深时适度加强，避免硬压和突然弹开
          const 最小半径 = Math.min(ra, rb);
          const 修正比例 = Math.min(
            0.35,
            dt * 4 * (0.3 + 重叠量 / (0.3 * 最小半径 + 1))
          );
          const 修正 = 重叠量 * 修正比例 * 0.85;
          const wa = invA / invSum;
          const wb = invB / invSum;
          if (a.可动) { a.p.x -= nx * 修正 * wa; a.p.y -= ny * 修正 * wa; }
          if (b.可动) { b.p.x += nx * 修正 * wb; b.p.y += ny * 修正 * wb; }

          // 法向冲量：只有相互接近时才抵消相对速度（果冻几乎不反弹，能量被吸收）
          const spA = 速度[a.n.id];
          const spB = 速度[b.n.id];
          const vaN = a.可动 && spA ? spA.vx * nx + spA.vy * ny : 0;
          const vbN = b.可动 && spB ? spB.vx * nx + spB.vy * ny : 0;
          const 相对 = vbN - vaN; // <0 接近
          const 冲击速度 = Math.max(0, -相对);
          if (相对 < 0) {
            const 恢复系数 = 0.08;
            const 冲量 = (-(1 + 恢复系数) * 相对) / invSum;
            if (a.可动 && spA) {
              spA.vx -= 冲量 * invA * nx;
              spA.vy -= 冲量 * invA * ny;
            }
            if (b.可动 && spB) {
              spB.vx += 冲量 * invB * nx;
              spB.vy += 冲量 * invB * ny;
            }
          }

          // 确保两球沿法线慢慢分开（被拖拽的球推动对方）
          const 目标分离速度 = Math.min(22, 重叠量 * 2);
          if (a.可动 && spA) {
            const alongA = -(spA.vx * nx + spA.vy * ny);
            const 需补 = 目标分离速度 - alongA;
            if (需补 > 0) {
              const k = Math.min(1, dt * 6);
              spA.vx -= nx * 需补 * k;
              spA.vy -= ny * 需补 * k;
            }
          }
          if (b.可动 && spB) {
            const alongB = spB.vx * nx + spB.vy * ny;
            const 需补 = 目标分离速度 - alongB;
            if (需补 > 0) {
              const k = Math.min(1, dt * 6);
              spB.vx += nx * 需补 * k;
              spB.vy += ny * 需补 * k;
            }
          }
          for (const sp of [spA, spB]) {
            if (!sp) continue;
            const 速率 = Math.hypot(sp.vx, sp.vy);
            if (速率 > 900) {
              sp.vx *= 900 / 速率;
              sp.vy *= 900 / 速率;
            }
          }

          // 按修正后的实际中心距计算物理接触面（两球在公共切平面处压平）
          dx = b.p.x - a.p.x;
          dy = b.p.y - a.p.y;
          d = Math.hypot(dx, dy) || 0.01;
          if (d >= 接触距离) continue;
          const nx2 = dx / d;
          const ny2 = dy / d;
          // 公共弦（接触平面）到两个球心的距离
          const hA = (d * d + ra * ra - rb * rb) / (2 * d);
          const hB = (d * d + rb * rb - ra * ra) / (2 * d);
          const 几何压扁A = Math.max(0, ra - hA);
          const 几何压扁B = Math.max(0, rb - hB);
          // 基础接触形变 + 冲击速度带来的额外压扁；轻微碰撞有柔和挤压，用力拖过去也不过火
          const 冲击压扁 = Math.min(0.11 * 最小半径, 冲击速度 * 0.04);
          const targetA = Math.min(0.24 * ra, Math.max(几何压扁A, 0.06 * ra + 冲击压扁));
          const targetB = Math.min(0.24 * rb, Math.max(几何压扁B, 0.06 * rb + 冲击压扁));
          if (targetA > 0.2) {
            挤压映射[a.n.id] = { nx: nx2, ny: ny2, depth: targetA };
          }
          if (targetB > 0.2) {
            挤压映射[b.n.id] = { nx: -nx2, ny: -ny2, depth: targetB };
          }
        }
      }

      // 写回实时位置
      for (const id of Object.keys(新位置)) {
        const p = 位置[id];
        if (p) {
          p.x = 新位置[id].x;
          p.y = 新位置[id].y;
        }
      }

      // 有效边界 = 当前视野对应的世界范围：缩放/窗口变化时，视野外的球会被边缘夹回并轻弹；
      // 这样球始终留在可见画布内，而不会跑到用户看不见的世界角落
      const 当前视图 = 视图Ref.current;
      const 画布左 = -当前视图.x / 当前视图.scale;
      const 画布上 = -当前视图.y / 当前视图.scale;
      const 画布右 = 画布左 + 尺寸Ref.current.width / 当前视图.scale;
      const 画布下 = 画布上 + 尺寸Ref.current.height / 当前视图.scale;
      const 画布宽 = 画布右 - 画布左;
      const 画布高 = 画布下 - 画布上;
      const 拖拽球id = 当前拖拽?.id ?? null;
      for (const n of 当前节点) {
        const p = 位置[n.id];
        if (!p) continue;
        const 边 = n.radius + 画布边距;
        const 原x = p.x;
        const 原y = p.y;
        let 贴左 = false;
        let 贴右 = false;
        let 贴上 = false;
        let 贴下 = false;
        if (画布宽 <= 边 * 2) p.x = (画布左 + 画布右) / 2;
        else if (p.x < 画布左 + 边) { p.x = 画布左 + 边; 贴左 = true; }
        else if (p.x > 画布右 - 边) { p.x = 画布右 - 边; 贴右 = true; }
        if (画布高 <= 边 * 2) p.y = (画布上 + 画布下) / 2;
        else if (p.y < 画布上 + 边) { p.y = 画布上 + 边; 贴上 = true; }
        else if (p.y > 画布下 - 边) { p.y = 画布下 - 边; 贴下 = true; }
        const sp = 速度[n.id];

        // 撞墙也像撞球一样压扁：法线指向墙外，深度由穿入量和撞击速度共同决定
        const 穿入 = Math.max(
          贴左 ? 画布左 + 边 - 原x : 0,
          贴右 ? 原x - (画布右 - 边) : 0,
          贴上 ? 画布上 + 边 - 原y : 0,
          贴下 ? 原y - (画布下 - 边) : 0
        );
        const 撞速 = Math.max(
          贴左 ? -(sp?.vx ?? 0) : 0,
          贴右 ? (sp?.vx ?? 0) : 0,
          贴上 ? -(sp?.vy ?? 0) : 0,
          贴下 ? (sp?.vy ?? 0) : 0
        );
        if (贴左 || 贴右 || 贴上 || 贴下) {
          const 深度 = Math.min(
            0.26 * n.radius,
            Math.min(0.18 * n.radius, 穿入 * 0.6) + Math.min(0.1 * n.radius, 撞速 * 0.03)
          );
          if (深度 > 0.2) {
            const 已有 = 挤压映射[n.id];
            // 角落里两面墙同时接触时合成对角法线，避免法线在 x/y 之间来回跳导致形变方向突变
            const 墙法线x = (贴右 ? 1 : 0) - (贴左 ? 1 : 0);
            const 墙法线y = (贴下 ? 1 : 0) - (贴上 ? 1 : 0);
            const 法线长度 = Math.hypot(墙法线x, 墙法线y) || 1;
            const 边界法线 = { nx: 墙法线x / 法线长度, ny: 墙法线y / 法线长度 };
            if (!已有 || 已有.depth < 深度) 挤压映射[n.id] = { ...边界法线, depth: 深度 };
          }
        }

        if (sp && n.id !== 拖拽球id) {
          if (贴左 && sp.vx < 0) sp.vx = -sp.vx * 0.5;
          if (贴右 && sp.vx > 0) sp.vx = -sp.vx * 0.5;
          if (贴上 && sp.vy < 0) sp.vy = -sp.vy * 0.5;
          if (贴下 && sp.vy > 0) sp.vy = -sp.vy * 0.5;
        }
      }

      // 低频同步位置回 store（用于详情面板、悬停卡片与本地持久化）
      if (now - 上次同步 >= 220) {
        上次同步 = now;
        const updates: Record<string, { x: number; y: number }> = {};
        let 有更新 = false;
        for (const n of 当前节点) {
          const p = 位置[n.id];
          if (!p) continue;
          if (Math.abs(p.x - n.x) > 0.05 || Math.abs(p.y - n.y) > 0.05) {
            updates[n.id] = { x: p.x, y: p.y };
            有更新 = true;
          }
        }
        if (有更新) {
          for (const id of Object.keys(updates)) {
            上次同步位置[id] = { x: updates[id].x, y: updates[id].y };
          }
          状态.moveNodesBulk(updates);
        }
      }

      // 画布统一绘制：拖拽 / 高速运动 / 拖拽特效期间 60fps，空闲漂浮降到 30fps；
      // 若绘制本身较重，空闲帧间隔按实测耗时自适应拉长，给主线程留出响应余量
      const 拖拽中现在 = !!拖拽Ref.current;
      if (拖拽中现在) 最后拖拽时刻 = now;
      let 最大速度 = 0;
      for (const id of Object.keys(速度)) {
        const s = Math.hypot(速度[id].vx, 速度[id].vy);
        if (s > 最大速度) 最大速度 = s;
      }
      const 活跃 =
        拖拽中现在 ||
        now - 最后拖拽时刻 < 900 ||
        最大速度 > 80 ||
        now - 最后视图交互Ref.current < 900 ||
        now - 出生时刻Ref.current < 900;
      const 基础间隔 = 活跃 ? 1000 / 61 : 1000 / 31;
      const 绘制间隔 = 活跃 ? 基础间隔 : Math.max(基础间隔, 上次绘制耗时 * 2.2);
      if (now - 上次绘制 >= 绘制间隔) {
        上次绘制 = now;
        // 按绘制节奏更新每个球的视觉状态（位置、标签、弹簧、呼吸、拖拽特效），再统一画一帧
        const 把手 = 球把手Ref.current;
        for (const n of 当前节点) {
          const h = 把手[n.id];
          const p = 位置[n.id];
          if (h && p) h.update(p.x, p.y, now, 挤压映射[n.id]);
        }
        const layer = 层Ref.current;
        if (layer) {
          const 开始 = performance.now();
          layer.drawScene();
          // 命中层只在拾取时需要精度，低频重绘即可，避免每帧重复绘制所有热区
          if (now - 上次命中绘制 >= 100) {
            上次命中绘制 = now;
            layer.drawHit();
          }
          const 耗时 = performance.now() - 开始;
          上次绘制耗时 = 上次绘制耗时 * 0.7 + 耗时 * 0.3;
        }
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        set连线起点(null);
        set编辑中(null);
        if (连线中) on结束连线();
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        const target = e.target as HTMLElement;
        if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return;
        removeNode(selectedId);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [selectedId, removeNode, 连线中, on结束连线]);

  const 处理球点击 = useCallback((id: string) => {
    // 点球会打断“空白连击”序列：先点球再点空白不应被 Konva 的全局双击窗口算作新建
    空白单击Ref.current = null;
    空白双击Ref.current = false;
    // 刚拖动过：这次 pointerup 触发的 click 只算拖动尾巴，不选中也不弹卡片
    if (刚拖拽过Ref.current) {
      刚拖拽过Ref.current = false;
      return;
    }
    if (连线中) {
      // 连线模式不保留普通选中，避免结束后旧蓝环残留
      selectNode(null);
      if (!连线起点) {
        set连线起点(id);
      } else if (连线起点 === id) {
        set连线起点(null);
        // 单次连线：点同一个球取消，也结束本次连线
        if (连线模式 === 'single') on结束连线();
      } else {
        addEdge(连线起点, id);
        set连线起点(null);
        // 单次连线：连完一条就退出；连续连线保持模式，可继续连下一条
        if (连线模式 === 'single') on结束连线();
      }
    } else {
      selectNode(id);
      if (悬停离开计时Ref.current !== null) {
        window.clearTimeout(悬停离开计时Ref.current);
        悬停离开计时Ref.current = null;
      }
      卡片悬停Ref.current = null;
      set悬停中(id);
    }
  }, [连线模式, 连线中, 连线起点, addEdge, selectNode, on结束连线]);

  /** 空白处单击：只有连续两次都落在空白（且时间/位置接近）才给双击放行 */
  const 处理舞台单击 = (e: KonvaEventObject<MouseEvent>) => {
    const stage = e.target.getStage();
    if (!stage || e.target !== stage) return;
    const pos = stage.getPointerPosition();
    if (!pos) return;
    const now = performance.now();
    const 上次 = 空白单击Ref.current;
    const 连击 =
      !!上次 &&
      now - 上次.time <= 双击窗口 &&
      Math.hypot(pos.x - 上次.x, pos.y - 上次.y) <= 8;
    if (连击) {
      空白双击Ref.current = true;
      空白单击Ref.current = null;
    } else {
      空白单击Ref.current = { x: pos.x, y: pos.y, time: now };
      空白双击Ref.current = false;
    }
  };

  const 处理舞台双击 = (e: KonvaEventObject<MouseEvent>) => {
    // Konva 的双击窗口跨目标：先点球再点空白也会触发舞台 dblclick，这里必须拦掉
    if (!空白双击Ref.current) return;
    空白双击Ref.current = false;
    空白单击Ref.current = null;
    if (e.target === e.target.getStage()) {
      const pos = e.target.getStage()!.getPointerPosition();
      if (pos) {
        // 只有双击在画布范围内才新增想法
        const 世界 = 转世界坐标(pos.x, pos.y);
        if (
          世界.x < 画布世界.left ||
          世界.y < 画布世界.top ||
          世界.x > 画布世界.right ||
          世界.y > 画布世界.bottom
        ) {
          return;
        }
        addNode({ x: 世界.x, y: 世界.y });
      }
    }
  };

  /** 在空白处按下：准备平移画布（移动超过 3px 才真正平移，否则视为单击空白） */
  const 处理舞台按下 = (e: KonvaEventObject<MouseEvent>) => {
    if (e.target !== e.target.getStage()) return;
    const ev = e.evt;
    if (ev.button !== 0 && ev.button !== 1) return;
    const v = 视图Ref.current;
    平移Ref.current = {
      startClientX: ev.clientX,
      startClientY: ev.clientY,
      startViewX: v.x,
      startViewY: v.y,
      moved: false,
    };
    set悬停中(null);
  };

  const 处理舞台触摸 = (e: KonvaEventObject<TouchEvent>) => {
    if (e.target !== e.target.getStage()) return;
    const t = e.evt.touches[0];
    if (!t) return;
    const v = 视图Ref.current;
    平移Ref.current = {
      startClientX: t.clientX,
      startClientY: t.clientY,
      startViewX: v.x,
      startViewY: v.y,
      moved: false,
    };
    set悬停中(null);
  };

  const 按中心缩放 = (factor: number) => {
    const W = 尺寸Ref.current.width;
    const H = 尺寸Ref.current.height;
    const v = 视图Ref.current;
    const 目标 = 夹取(v.scale * factor, 最小缩放, 最大缩放);
    if (Math.abs(目标 - v.scale) < 0.0001) return;
    const px = W / 2;
    const py = H / 2;
    const wx = (px - v.x) / v.scale;
    const wy = (py - v.y) / v.scale;
    set悬停中(null);
    应用视图({ x: px - wx * 目标, y: py - wy * 目标, scale: 目标 });
  };

  const 重置视图 = () => {
    set悬停中(null);
    应用视图({ x: 0, y: 0, scale: 1 });
  };

  const 处理开始拖拽 = useCallback((id: string) => {
    // 连线模式也允许拖动球：只有“按下后几乎没移动”的点击才算连线。
    // 拖过之后 刚拖拽过Ref 会让随后的 click 直接返回，不会误设连线起点。
    if (编辑中 === id) return;
    const stage = 舞台引用.current;
    const pos = stage?.getPointerPosition();
    const node = useMindStore.getState().nodes.find((n) => n.id === id);
    if (!stage || !pos || !node) return;
    const 指针 = 转世界坐标(pos.x, pos.y);
    const 实时 = 位置Ref.current[id] ?? { x: node.x, y: node.y };
    // 开始拖拽即清除悬停状态并取消待执行的悬停离开计时，拖拽期间不冻结其他球
    if (悬停离开计时Ref.current !== null) {
      window.clearTimeout(悬停离开计时Ref.current);
      悬停离开计时Ref.current = null;
    }
    set悬停中(null);
    卡片悬停Ref.current = null;
    // 按下即视为可能的拖动：不选中、不弹卡片；单击时由 click 再打开
    刚拖拽过Ref.current = false;
    拖拽Ref.current = {
      id,
      offsetX: 实时.x - 指针.x,
      offsetY: 实时.y - 指针.y,
      pointerX: 指针.x,
      pointerY: 指针.y,
      vx: 0,
      vy: 0,
      起始X: 指针.x,
      起始Y: 指针.y,
      移动过: false,
    };
    set拖拽中(id);
  }, [编辑中, 转世界坐标]);

  const 提交编辑 = (id: string, value: string) => {
    updateNode(id, { text: value.trim() || '未命名想法' });
    set编辑中(null);
  };

  const 取消悬停离开 = useCallback(() => {
    if (悬停离开计时Ref.current !== null) {
      window.clearTimeout(悬停离开计时Ref.current);
      悬停离开计时Ref.current = null;
    }
  }, []);

  // 鼠标从球移到卡片需要一点时间，延迟关闭；进入卡片（含透明悬停桥）后由卡片自己取消关闭。
  // 计时到点时若指针实际停在卡片上（长文本卡片会盖住球，球离开与卡片进入可能同帧发生甚至顺序颠倒），
  // 以卡片悬停状态为准，不清除悬停。
  const 安排悬停离开 = useCallback(
    (id: string) => {
      取消悬停离开();
      悬停离开计时Ref.current = window.setTimeout(() => {
        悬停离开计时Ref.current = null;
        if (卡片悬停Ref.current === id) return;
        卡片悬停Ref.current = null;
        set悬停中((cur) => (cur === id ? null : cur));
      }, 260);
    },
    [取消悬停离开]
  );

  // 悬停只用于准备拖动：不弹卡片、不选中。卡片由单击打开，由右上角叉号或拖动物球关闭
  const 处理悬停进入 = useCallback(() => {}, []);
  const 处理悬停离开 = useCallback(() => {}, []);

  useEffect(
    () => () => {
      if (悬停离开计时Ref.current !== null) window.clearTimeout(悬停离开计时Ref.current);
    },
    []
  );

  const 编辑节点 = nodes.find((n) => n.id === 编辑中);
  const 悬停节点 = 悬停中 ? nodes.find((n) => n.id === 悬停中) : null;
  const 悬停关联: string[] = 悬停节点
    ? edges
        .filter((e) => e.from === 悬停节点.id || e.to === 悬停节点.id)
        .map((e) => {
          const otherId = e.from === 悬停节点.id ? e.to : e.from;
          return nodes.find((n) => n.id === otherId)?.text ?? '';
        })
        .filter(Boolean)
    : [];

  // 卡片内容可能很高，按实际尺寸选上方/下方并夹取在可视区域内（仅在悬停相关状态变化时测量）
  useLayoutEffect(() => {
    if (!悬停节点 || 悬停节点.id === 拖拽中) return;
    const v = 视图Ref.current;
    const 屏幕x = 悬停节点.x * v.scale + v.x;
    const 屏幕y = 悬停节点.y * v.scale + v.y;
    const 屏幕r = 悬停节点.radius * v.scale;
    const 卡片 = 卡片Ref.current;
    const 宽 = 卡片?.offsetWidth ?? 300;
    const 高 = 卡片?.offsetHeight ?? 180;
    const 上空间 = 屏幕y - 屏幕r - 16;
    const 下空间 = 舞台尺寸.height - (屏幕y + 屏幕r) - 16;
    const 上方 = 上空间 >= 高 || 上空间 >= 下空间;
    const 原始上 = 上方 ? 屏幕y - 屏幕r - 16 - 高 : 屏幕y + 屏幕r + 16;
    const 上 = 夹取(原始上, 12, Math.max(12, 舞台尺寸.height - 高 - 12));
    const 左 = 夹取(屏幕x, 宽 / 2 + 12, Math.max(宽 / 2 + 12, 舞台尺寸.width - 宽 / 2 - 12));
    set卡片布局({ left: 左, top: 上, 上方 });
  }, [
    悬停节点?.id,
    悬停节点?.text,
    悬停节点?.x,
    悬停节点?.y,
    悬停节点?.radius,
    舞台尺寸.width,
    舞台尺寸.height,
    拖拽中,
  ]);

  return (
    <div className={`canvas-wrap ${正在平移 ? 'panning' : ''}`}>
      <Stage
        ref={舞台引用}
        width={舞台尺寸.width}
        height={舞台尺寸.height}
        onMouseDown={处理舞台按下}
        onTouchStart={处理舞台触摸}
        onClick={处理舞台单击}
        onDblClick={处理舞台双击}
        onMouseMove={(e) => {
          if (连线起点) {
            const pos = e.target.getStage()?.getPointerPosition();
            if (pos) set鼠标位置(转世界坐标(pos.x, pos.y));
          }
        }}
      >
        <Layer ref={层Ref}>
          {/* 连线：所有连线由单个自定义 Shape 批量绘制，位置直接读实时位置 */}
          <Shape sceneFunc={绘制连线} listening={false} />

          {/* 正在拉的连线预览 */}
          {连线起点 && 鼠标位置 && (() => {
            const from = nodes.find((n) => n.id === 连线起点);
            if (!from) return null;
            return (
              <Line
                points={[from.x, from.y, 鼠标位置.x, 鼠标位置.y]}
                stroke="rgba(10,132,255,0.7)"
                strokeWidth={1.8}
                dash={[6, 6]}
                lineCap="round"
                listening={false}
              />
            );
          })()}

          {/* 想法球 */}
          {nodes.map((node) => (
            <BubbleNode
              key={node.id}
              node={node}
              selected={!连线中 && selectedId === node.id}
              isSource={连线起点 === node.id}
              connectMode={连线中}
              editing={编辑中 === node.id}
              hovered={悬停中 === node.id}
              星体编号文本={星体编号(node.id, nodes.map((n) => n.id))}
              关联={!连线中 && 关联节点.has(node.id)}
              弱化={!连线中 && !!焦点 && node.id !== 焦点 && !关联节点.has(node.id)}
              新创建={新生节点.has(node.id)}
              舞台尺寸={舞台尺寸}
              registerHandle={注册球把手}
              拖拽中={拖拽中 === node.id}
              onPointerDown={处理开始拖拽}
              onSelect={处理球点击}
              onStartEdit={set编辑中}
              onHoverEnter={处理悬停进入}
              onHoverLeave={处理悬停离开}
            />
          ))}
        </Layer>
      </Stage>

      {/* 双击节点时的 HTML 输入框覆盖层（按当前视图换算到屏幕坐标） */}
      {编辑节点 && (() => {
        const v = 视图Ref.current;
        return (
          <input
            className="node-edit-input"
            autoFocus
            defaultValue={编辑节点.text}
            style={{
              left: 编辑节点.x * v.scale + v.x - 90,
              top: 编辑节点.y * v.scale + v.y - 16,
            }}
            onBlur={(e) => 提交编辑(编辑节点.id, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') 提交编辑(编辑节点.id, (e.target as HTMLInputElement).value);
            }}
          />
        );
      })()}

      {/* 悬停时的详细信息卡片：完整显示想法原文，内容过长时卡片内可滚动 */}
      {悬停节点 && 悬停节点.id !== 拖拽中 && (
        <div
          ref={卡片Ref}
          className={`bubble-card ${卡片布局.上方 ? 'above' : 'below'}`}
          style={{ left: 卡片布局.left, top: 卡片布局.top }}
          onMouseEnter={() => {
            卡片悬停Ref.current = 悬停节点.id;
            取消悬停离开();
          }}
          onMouseLeave={() => {
            if (卡片悬停Ref.current === 悬停节点.id) 卡片悬停Ref.current = null;
          }}
        >
          <button
            type="button"
            className="bubble-card-close"
            title="关闭信息框"
            aria-label="关闭信息框"
            onClick={(e) => {
              e.stopPropagation();
              取消悬停离开();
              卡片悬停Ref.current = null;
              set悬停中(null);
            }}
          >
            ×
          </button>
          <div className="bubble-card-body">
            <div className="bubble-card-head">
              <span
                className="bubble-card-dot"
                style={{ background: 悬停节点.color }}
              />
              <span className="bubble-card-title">{悬停节点.text || '未命名想法'}</span>
            </div>
            <div className="bubble-card-sub">
              {悬停节点.kind === 'core' ? '主思想球' : 悬停节点.kind === 'ai' ? 'AI 生成的想法' : '我的想法'}
            </div>
          </div>
          <div className="bubble-card-divider" />
          <div className="bubble-card-row">
            <span>关联想法</span>
            <span>{悬停关联.length} 个</span>
          </div>
          {悬停关联.length > 0 && (
            <div className="bubble-card-rels">
              {悬停关联.slice(0, 3).map((t, i) => (
                <div key={i} className="bubble-card-rel">{t}</div>
              ))}
              {悬停关联.length > 3 && (
                <div className="bubble-card-more">还有 {悬停关联.length - 3} 个关联</div>
              )}
            </div>
          )}
          <div className="bubble-card-row">
            <span>球体大小</span>
            <span>{悬停节点.radius} px</span>
          </div>
        </div>
      )}

      {/* 缩放控制：玻璃胶囊，右上角悬浮 */}
      <div className="canvas-zoom" role="group" aria-label="画布缩放">
        <button
          type="button"
          className="zoom-btn"
          onClick={() => 按中心缩放(1 / 1.25)}
          title="缩小"
          aria-label="缩小"
        >
          −
        </button>
        <button
          type="button"
          className="zoom-btn zoom-value"
          onClick={重置视图}
          title="重置为 100%"
          aria-label={`当前缩放 ${缩放百分比}%，点击重置`}
        >
          {缩放百分比}%
        </button>
        <button
          type="button"
          className="zoom-btn"
          onClick={() => 按中心缩放(1.25)}
          title="放大"
          aria-label="放大"
        >
          +
        </button>
      </div>

      <div className="canvas-hint">
        {连线模式 === 'single'
          ? '单次连线：点两个球建立一条关系后自动退出 · Esc 取消'
          : 连线模式 === 'continuous'
            ? '连续连线：点两个球建立关系，可继续连下一条 · Esc 退出'
            : '滚轮缩放 · 拖空白平移 · 双击空白新增 · 双击球改名 · 拖球移动'}
      </div>
    </div>
  );
});

export default IdeaCanvas;
