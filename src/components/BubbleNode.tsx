import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type Konva from 'konva';
import { Group, Circle, Ellipse, Text, Shape } from 'react-konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import type { IdeaNode } from '../types';
import { useMindStore } from '../store/useMindStore';
import type { SquashInfo } from './IdeaCanvas';

/** 供画布主循环命令式更新球体位置/挤压状态，并驱动球体自身的视觉弹簧与呼吸动画 */
export interface BubbleHandle {
  update: (x: number, y: number, now: number, squash?: SquashInfo) => void;
}

interface Props {
  node: IdeaNode;
  selected: boolean;
  isSource: boolean;
  connectMode: boolean;
  editing: boolean;
  hovered: boolean;
  /** 由画布统一生成的“星体XXXX”编号，显示在主文字下方 */
  星体编号文本: string;
  /** 与当前选中球直接相连：显示强调环 */
  关联?: boolean;
  /** 有选中球但与它无关：平滑降低存在感 */
  弱化?: boolean;
  新创建?: boolean;
  拖拽中?: boolean;
  舞台尺寸?: { width: number; height: number };
  registerHandle?: (id: string, handle: BubbleHandle | null) => void;
  onPointerDown: (id: string) => void;
  onSelect: (id: string) => void;
  onStartEdit: (id: string) => void;
  onHoverEnter?: (id: string) => void;
  onHoverLeave?: (id: string) => void;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  born: number;
  life: number;
  r: number;
  a: number;
}

interface RippleState {
  start: number;
  x: number;
  y: number;
  r: number;
}

/** 运动拉伸信息：沿运动方向拉长、垂直方向收窄（果冻被带着走时的形变） */
interface MotionInfo {
  nx: number;
  ny: number;
  amp: number;
}

const PARTICLE_MAX = 32;
const PARTICLE_INTERVAL = 0.018; // s，粒子生成间隔
const RIPPLE_DURATION = 0.65; // s
const 轮廓采样数 = 32;

/**
 * 主思想球的柔和陨石轮廓：用低频谐波叠加出不规则的块面，
 * 曲线连续、没有尖角，碰撞形变时不会出现突兀的角被削掉或冒尖。
 */
function 陨石半径系数(θ: number): number {
  const 波动 =
    0.05 * Math.sin(3 * θ + 0.7) +
    0.036 * Math.sin(2 * θ - 1.1) +
    0.022 * Math.sin(5 * θ + 2.3);
  return 0.9 + 波动;
}

/* ---------- 形变强度：与球体大小相关 ---------- */

/** 基准半径（默认核心球大小），此尺寸保持原有的果冻手感 */
const 形变基准半径 = 58;
/** 大球更"硬"：形变幅度随半径增大而衰减，但保留下限，500px 的大球仍看得出弹性 */
const 形变下限 = 0.25;

function 形变系数(r: number): number {
  if (!Number.isFinite(r) || r <= 0) return 1;
  return Math.max(形变下限, Math.min(1, 形变基准半径 / r));
}

/** 绘制半径档位：精灵与文字缓存按档复用，实际尺寸由缩放弹簧精确跟随 */
const 绘制档位 = 6;
function 量化半径(r: number): number {
  return Math.max(16, Math.min(500, Math.round(r / 绘制档位) * 绘制档位));
}

/* ---------- 星体环绕轨道 ---------- */
/** 轨道倾角（度）：轻微倾斜让“从球后绕到球前”更有行星感 */
const 星轨倾角度 = -12;
const 星轨倾角 = (星轨倾角度 * Math.PI) / 180;
/** 椭圆长/短轴相对球半径的比例：长轴在球外，短轴穿过球体形成遮挡 */
const 星轨长轴比例 = 1.46;
const 星轨短轴比例 = 0.62;

/* ---------- 颜色工具 ---------- */

function parseHex(hex: string): [number, number, number] {
  const c = hex.replace('#', '');
  return [parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16)];
}

/** 混色并附带透明度，用于渐变 stop（输出 rgba，避免 Konva 解析失败） */
function mixRgba(hex: string, target: [number, number, number], t: number, alpha: number): string {
  const [r, g, b] = parseHex(hex);
  const nr = Math.round(r + (target[0] - r) * t);
  const ng = Math.round(g + (target[1] - g) * t);
  const nb = Math.round(b + (target[2] - b) * t);
  return `rgba(${nr},${ng},${nb},${alpha})`;
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** 球体颜色相对亮度（WCAG），用于自动选择球内文字深色或浅色 */
function 相对亮度(hex: string): number {
  const [r, g, b] = parseHex(hex);
  const 线性 = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * 线性(r) + 0.7152 * 线性(g) + 0.0722 * 线性(b);
}

/** 球内文字配色：深色模式统一用白字；浅色模式按球体明度自动选深墨或柔白 */
function 球内文字色(hex: string, 深色模式: boolean): { fill: string; 浅色: boolean } {
  if (深色模式) return { fill: 'rgba(255,255,255,0.96)', 浅色: true };
  const 基色 = 磨砂色(hex);
  if (相对亮度(基色) <= 0.2) {
    return { fill: 'rgba(255,255,255,0.95)', 浅色: true };
  }
  return { fill: mixRgba(基色, [38, 42, 50], 0.68, 0.9), 浅色: false };
}

/** 粗略估算一段文字在球内的显示宽度（中文按字号、英文数字按窄一档） */
function 估算文字宽(s: string, fontSize: number): number {
  let w = 0;
  for (const ch of Array.from(s)) {
    if (ch === ' ') w += fontSize * 0.32;
    else if (ch === '·') w += fontSize * 0.7;
    else if (ch.charCodeAt(0) < 256) w += fontSize * 0.6;
    else w += fontSize + 0.6;
  }
  return w;
}

/** 把关键词按整词折行：优先「词 · 词」同一行，放不下就一个词一行，分隔点不落在行尾 */
function 排版关键词(关键词: string[], fontSize: number, 最大宽: number): string {
  const 行: string[] = [];
  let 当前行 = '';
  for (const 词 of 关键词) {
    const 候选 = 当前行 ? `${当前行} · ${词}` : 词;
    if (!当前行 || 估算文字宽(候选, fontSize) <= 最大宽) {
      当前行 = 候选;
    } else {
      行.push(当前行);
      当前行 = 词;
    }
  }
  if (当前行) 行.push(当前行);
  return 行.join('\n');
}

/* ---------- 轮廓变形 ---------- */

/**
 * 生成球体轮廓（支持接触压平 + 运动拉伸叠加）：
 * 1. 接触：超过公共切平面 (r - depth) 的部分被压平，垂直方向按面积守恒鼓出；
 * 2. 运动：沿速度方向拉长、垂直方向收窄，回弹时轻微压缩。
 */
function 生成轮廓点(
  r: number,
  squash?: SquashInfo,
  motion?: MotionInfo,
  是核心 = false
): [number, number][] {
  const pts: [number, number][] = [];
  const hasSquash = !!squash && Math.abs(squash.depth) >= 0.05;
  const hasMotion = !!motion && Math.abs(motion.amp) >= 0.0015;
  const 基准 = (i: number) =>
    是核心 ? r * 陨石半径系数((i / 轮廓采样数) * Math.PI * 2) : r;

  if (!hasSquash && !hasMotion) {
    for (let i = 0; i < 轮廓采样数; i++) {
      const θ = (i / 轮廓采样数) * Math.PI * 2;
      const 半径 = 基准(i);
      pts.push([Math.cos(θ) * 半径, Math.sin(θ) * 半径]);
    }
    return pts;
  }

  let ux = 0, uy = 0, px = 0, py = 0, h = r;
  let 压扁 = false;
  let depth = 0;
  if (hasSquash && squash) {
    ux = squash.nx;
    uy = squash.ny;
    px = -uy;
    py = ux;
    depth = 是核心
      ? Math.max(-0.08 * r, Math.min(0.2 * r, squash.depth))
      : Math.max(-0.1 * r, Math.min(0.3 * r, squash.depth));
    h = r - depth;
    压扁 = depth >= 0;
  }

  const m = motion;
  for (let i = 0; i < 轮廓采样数; i++) {
    const θ = (i / 轮廓采样数) * Math.PI * 2;
    const cosT = Math.cos(θ);
    const sinT = Math.sin(θ);
    const 半径 = 基准(i);
    let x: number;
    let y: number;

    if (hasSquash) {
      let along = 半径 * cosT;
      let perp = 半径 * sinT;
      if (是核心) {
        // 果冻塌陷：只做单调平滑的接触侧凹陷 + 极缓的宽鼓出，无窄峰、无尖脚
        const k = depth / r;
        const 前向 = Math.max(0, Math.min(1, (cosT + 1) / 2));
        const 凹 = Math.pow(前向, 1.6);
        const 鼓 = 前向 * (1 - 前向);
        if (压扁) {
          const 塌陷半径 = 半径 * (1 - k * 0.7 * 凹 + k * 0.1 * 鼓);
          along = 塌陷半径 * cosT;
          perp = 塌陷半径 * sinT;
        } else {
          along = 半径 * cosT;
          perp = 半径 * sinT;
        }
      } else if (压扁) {
        if (cosT > 0 && along > h) along = h;
        perp *= 1 + 0.58 * (depth / r);
      } else {
        along *= 1 - 0.5 * (depth / r);
        perp *= 1 + 0.25 * (depth / r);
      }
      x = ux * along + px * perp;
      y = uy * along + py * perp;
    } else {
      x = 半径 * cosT;
      y = 半径 * sinT;
    }

    if (hasMotion && m) {
      const along = x * m.nx + y * m.ny;
      const perp = -x * m.ny + y * m.nx;
      const a原始 = Math.max(-0.16, Math.min(0.26, m.amp));
      const a = 是核心 ? a原始 * 0.35 : a原始;
      const a2 = along * (1 + a);
      const p2 = perp * (1 - 0.5 * a);
      x = m.nx * a2 - m.ny * p2;
      y = m.ny * a2 + m.nx * p2;
    }

    pts.push([x, y]);
  }

  // 角落双墙挤压时，回弹拉长会与运动拉伸叠加，使轮廓在极短瞬间超出原始半径，
  // 视觉上像“突然变大一下”。统一限制最大半径，保留形变方向但不放大体积。
  let 最大半径 = 0;
  for (const [px, py] of pts) 最大半径 = Math.max(最大半径, Math.hypot(px, py));
  const 半径上限 = r * (是核心 ? 1.1 : 1.02);
  if (最大半径 > 半径上限) {
    const 比例 = 半径上限 / 最大半径;
    for (let i = 0; i < pts.length; i++) {
      pts[i] = [pts[i][0] * 比例, pts[i][1] * 比例];
    }
  }
  return pts;
}

/** 用中点二次曲线构建路径（同一路径可复用于裁剪与描边，避免重复逐点构建） */
function 构建轮廓路径(pts: [number, number][]): Path2D {
  const n = pts.length;
  const last = pts[n - 1];
  const first = pts[0];
  const path = new Path2D();
  path.moveTo((last[0] + first[0]) / 2, (last[1] + first[1]) / 2);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const next = pts[(i + 1) % n];
    path.quadraticCurveTo(p[0], p[1], (p[0] + next[0]) / 2, (p[1] + next[1]) / 2);
  }
  path.closePath();
  return path;
}

/* ---------- 离屏球体精灵：静止/漂移时直接贴图，避免每帧重复绘制渐变与裁剪 ---------- */

interface 球精灵 {
  r: number;
  贴图半径: number;
  color: string;
  dpr: number;
  核心: boolean;
  深色: boolean;
  body: HTMLCanvasElement;
  sheen: HTMLCanvasElement;
  shadow: HTMLCanvasElement;
}

function 创建离屏画布(逻辑边长: number, dpr: number) {
  const canvas = document.createElement('canvas');
  const px = Math.max(1, Math.ceil(逻辑边长 * dpr));
  canvas.width = px;
  canvas.height = px;
  const c = canvas.getContext('2d')!;
  c.scale(px / 逻辑边长, px / 逻辑边长);
  return { canvas, c };
}

/** 磨砂基底：把调色板颜色向冷白混合，降低饱和度、提高明度 */
function 磨砂色(hex: string): string {
  const [r, g, b] = parseHex(hex);
  const target = [247, 248, 250];
  const t = 0.42;
  const mix = (v: number, i: number) => Math.round(v + (target[i] - v) * t);
  return `#${[mix(r, 0), mix(g, 1), mix(b, 2)]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')}`;
}

/** 通用 hex 混色，用于深色模式下压低球体饱和度 */
function 混色(hex: string, target: [number, number, number], t: number): string {
  const [r, g, b] = parseHex(hex);
  return `#${[r, g, b]
    .map((v, i) => Math.round(v + (target[i] - v) * t).toString(16).padStart(2, '0'))
    .join('')}`;
}

/** 深色背景下的球体色：向冷灰压暗并降饱和，但保留色相辨识度 */
function 暗场球色(hex: string): string {
  return 混色(hex, [42, 48, 60], 0.46);
}

/** 主思想球的陨石基底：向暖褐压低明度，不采用普通球的冷白磨砂 */
function 陨石磨砂色(hex: string): string {
  return 混色(hex, [68, 46, 36], 0.22);
}

let 噪点纹理: HTMLCanvasElement | null = null;
/** 固定种子的细噪点：叠加在磨砂表面避免渐变色带，只生成一次 */
function 取噪点纹理(): HTMLCanvasElement {
  if (噪点纹理) return 噪点纹理;
  const { canvas, c } = 创建离屏画布(64, 1);
  const img = c.createImageData(64, 64);
  let seed = 20261218;
  for (let i = 0; i < img.data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = 118 + (seed & 31);
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  c.putImageData(img, 0, 0);
  噪点纹理 = canvas;
  return canvas;
}

function 生成球精灵(r: number, color: string, dpr: number, 是核心 = false, 深色 = false): 球精灵 {
  const 原色 = color;
  color = 是核心 ? 陨石磨砂色(color) : 磨砂色(color);
  /* ---------- 本体：体积渐变 + 内阴影 + 底部透光焦散 + 弧形窗光 + 分段边缘光 ---------- */
  // 核心球的贴图向外多留一圈，运行时再按当前轮廓裁剪，避免边缘压扁时被静态遮罩切掉
  const 贴图半径 = 是核心 ? r * 1.12 : r;
  const body = 创建离屏画布(贴图半径 * 2, dpr);
  const bc = body.c;
  bc.translate(贴图半径, 贴图半径);
  bc.save();
  if (!是核心) {
    bc.beginPath();
    bc.arc(0, 0, r, 0, Math.PI * 2);
    bc.clip();
  }

  // 1) 磨砂基底：近乎平涂，只用极弱明暗维持层次，不做任何高光或反射
  const g = bc.createLinearGradient(-r * 0.7, -r * 0.7, r * 0.7, r * 0.7);
  g.addColorStop(0, mixRgba(color, 是核心 ? [214, 180, 150] : [255, 255, 255], 是核心 ? 0.2 : 0.34, 1));
  g.addColorStop(0.55, rgba(color, 1));
  g.addColorStop(1, mixRgba(color, 是核心 ? [46, 34, 28] : [104, 112, 126], 是核心 ? 0.26 : 0.1, 1));
  bc.fillStyle = g;
  bc.fillRect(-贴图半径, -贴图半径, 贴图半径 * 2, 贴图半径 * 2);

  // 2) 主思想球：几处极淡陨石坑，只有近看才察觉，不破坏磨砂主题
  if (是核心) {
    const 坑位: [number, number, number][] = [
      [-0.42, -0.3, 0.12],
      [0.36, -0.16, 0.085],
      [0.12, 0.4, 0.1],
      [-0.26, 0.32, 0.06],
      [0.48, 0.32, 0.05],
    ];
    for (const [ux, uy, ur] of 坑位) {
      const cx = ux * r;
      const cy = uy * r;
      const cr = ur * r;
      const cg = bc.createRadialGradient(cx - cr * 0.25, cy - cr * 0.25, cr * 0.1, cx, cy, cr);
      cg.addColorStop(0, 'rgba(58,38,30,0.16)');
      cg.addColorStop(1, 'rgba(58,38,30,0)');
      bc.fillStyle = cg;
      bc.beginPath();
      bc.arc(cx, cy, cr, 0, Math.PI * 2);
      bc.fill();
      bc.strokeStyle = 'rgba(255,232,205,0.1)';
      bc.lineWidth = Math.max(0.6, r * 0.006);
      bc.beginPath();
      bc.arc(cx, cy, cr * 0.86, Math.PI * 0.15, Math.PI * 1.25);
      bc.stroke();
    }
  }

  // 3) 普通球的细白边只在浅色模式保留；深色模式去掉白边，避免深色背景上一圈刺眼的亮轮廓
  if (!是核心 && !深色) {
    const 边宽 = Math.max(1, r * 0.012);
    bc.strokeStyle = 'rgba(255,255,255,0.72)';
    bc.lineWidth = 边宽;
    bc.beginPath();
    bc.arc(0, 0, r - 边宽 / 2, 0, Math.PI * 2);
    bc.stroke();
  }

  // 7) 细噪点：避免大面积渐变出现色带，让磨砂表面更真实
  bc.save();
  bc.globalAlpha = 0.05;
  bc.globalCompositeOperation = 'soft-light';
  const 纹理 = bc.createPattern(取噪点纹理(), 'repeat');
  if (纹理) {
    bc.fillStyle = 纹理;
    bc.fillRect(-贴图半径, -贴图半径, 贴图半径 * 2, 贴图半径 * 2);
  }
  bc.restore();
  bc.restore();

  /* ---------- 高光层留空：极简磨砂不要任何反光 ---------- */
  const sheen = 创建离屏画布(r * 2, dpr);

  /* ---------- 投影：玻璃更清透，影子更柔更淡，仍保留贴地感 ---------- */
  const shadowSize = r * 2.5;
  const shadow = 创建离屏画布(shadowSize, dpr);
  const hc = shadow.c;
  hc.translate(shadowSize / 2, shadowSize / 2);
  const shFar = hc.createRadialGradient(0, r * 0.1, r * 0.2, 0, r * 0.1, r * 1.12);
  shFar.addColorStop(0, 'rgba(56,62,74,0.1)');
  shFar.addColorStop(0.55, 'rgba(56,62,74,0.04)');
  shFar.addColorStop(1, 'rgba(56,62,74,0)');
  hc.fillStyle = shFar;
  hc.beginPath();
  hc.arc(0, r * 0.1, r * 1.12, 0, Math.PI * 2);
  hc.fill();

  hc.save();
  hc.translate(0, r * 0.22);
  hc.scale(1, 0.4);
  const shNear = hc.createRadialGradient(0, 0, r * 0.15, 0, 0, r * 0.95);
  shNear.addColorStop(0, 'rgba(56,62,74,0.12)');
  shNear.addColorStop(0.55, 'rgba(56,62,74,0.05)');
  shNear.addColorStop(1, 'rgba(56,62,74,0)');
  hc.fillStyle = shNear;
  hc.beginPath();
  hc.arc(0, 0, r * 0.95, 0, Math.PI * 2);
  hc.fill();
  hc.restore();

  return {
    r,
    贴图半径,
    color: 原色,
    dpr,
    核心: 是核心,
    深色,
    body: body.canvas,
    sheen: sheen.canvas,
    shadow: shadow.canvas,
  };
}

/** 果冻球：轮廓随接触压平与运动拉伸形变，带弹性回弹与拖拽特效 */
function BubbleNode({
  node,
  selected,
  isSource,
  connectMode,
  editing,
  hovered,
  星体编号文本,
  关联,
  弱化,
  新创建,
  拖拽中,
  registerHandle,
  onPointerDown,
  onSelect,
  onStartEdit,
  onHoverEnter,
  onHoverLeave,
}: Props) {
  const groupRef = useRef<Konva.Group>(null);
  const labelRef = useRef<Konva.Text>(null);
  const 深色模式 = useMindStore((s) => s.theme === 'dark');
  const 深色模式Ref = useRef(深色模式);
  深色模式Ref.current = 深色模式;
  // 球体颜色随主题渐变，0 = 浅色配色，1 = 深色压暗配色
  const 暗色混合Ref = useRef(深色模式 ? 1 : 0);
  const 初始位置Ref = useRef({ x: node.x, y: node.y });
  const particleRefs = useRef<(Konva.Circle | null)[]>([]);
  const rippleRef = useRef<Konva.Circle>(null);
  const particlesRef = useRef<Particle[]>([]);
  const spawnAccRef = useRef(0);
  const rippleStateRef = useRef<RippleState | null>(null);

  // 每个球随机相位，避免所有球同步呼吸
  const phaseRef = useRef<number | null>(null);
  if (phaseRef.current === null) phaseRef.current = Math.random() * Math.PI * 2;

  const hoveredRef = useRef(hovered);
  hoveredRef.current = hovered;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const sourceRef = useRef(isSource);
  sourceRef.current = isSource;
  const 关联Ref = useRef(!!关联);
  关联Ref.current = !!关联;
  // 邻接高亮 / 无关弱化都走平滑过渡，避免点击瞬间整片球突然明暗跳变
  const 目标透明度Ref = useRef(弱化 ? 0.3 : 1);
  const 当前透明度Ref = useRef(目标透明度Ref.current);
  目标透明度Ref.current = 弱化 ? 0.3 : 1;
  const radiusRef = useRef(node.radius);
  // 绘制/排版半径按档位量化：滑块连续变化时复用同一张精灵和文字缓存，
  // 实际视觉尺寸由弹簧比例精确跟随真实半径，不会先缩后跳。
  const 绘制半径 = 量化半径(node.radius);
  const 绘制半径Ref = useRef(绘制半径);
  // scale = 当前视觉尺寸 / 绘制半径，目标 = 真实半径 / 绘制半径
  const 缩放弹Ref = useRef({ scale: 1, vel: 0 });
  if (radiusRef.current !== node.radius) {
    if (绘制半径Ref.current !== 绘制半径) {
      const 当前视觉 = 绘制半径Ref.current * 缩放弹Ref.current.scale;
      绘制半径Ref.current = 绘制半径;
      缩放弹Ref.current.scale = Math.max(0.3, Math.min(3, 当前视觉 / 绘制半径));
    }
    radiusRef.current = node.radius;
  }
  const colorRef = useRef(node.color);
  colorRef.current = node.color;
  const 挤压Ref = useRef<SquashInfo | undefined>(undefined);
  const 精灵Ref = useRef<球精灵 | null>(null);
  // 轨道星体：同一颗星分上下两层，上半圈藏在球后、下半圈绕到球前，形成行星掠过感
  const 星体一后Ref = useRef<Konva.Circle>(null);
  const 星体一前Ref = useRef<Konva.Circle>(null);
  const 星体二后Ref = useRef<Konva.Circle>(null);
  const 星体二前Ref = useRef<Konva.Circle>(null);
  const 拖拽中Ref = useRef(!!拖拽中);
  拖拽中Ref.current = !!拖拽中;
  const 上次拖拽Ref = useRef(!!拖拽中);
  const 上次帧时Ref = useRef(performance.now());
  const 标签缓存键Ref = useRef<string | null>(null);
  const 特效可见Ref = useRef(false);
  const 出生时刻Ref = useRef<number | null>(null);

  // 粒子 / 波纹只在拖拽及松手后短暂挂载，平时不创建额外的 Konva 节点
  const [特效可见, set特效可见] = useState(false);
  useEffect(() => {
    if (拖拽中) {
      particlesRef.current = [];
      spawnAccRef.current = 0;
      set特效可见(true);
      return;
    }
    if (!特效可见) return;
    const timer = window.setTimeout(() => set特效可见(false), 750);
    return () => window.clearTimeout(timer);
  }, [拖拽中]);
  特效可见Ref.current = 特效可见;

  // 果冻回弹：软弹簧 + 低阻尼，碰撞后明显晃动几次并逐渐恢复圆形
  const 果冻Ref = useRef({ nx: 1, ny: 0, amp: 0, vel: 0 });

  // 运动状态：从实际位移估算速度，再驱动拉伸弹簧
  const 运动Ref = useRef({
    nx: 1,
    ny: 0,
    amp: 0,
    vel: 0,
    vx: 0,
    vy: 0,
    lastX: node.x,
    lastY: node.y,
  });

  /** 当前果冻形变（由弹簧状态决定，正值为压扁，负值为回弹拉长；极小形变直接走精灵贴图） */
  const 取当前形变 = (): SquashInfo | undefined => {
    const j = 果冻Ref.current;
    if (Math.abs(j.amp) < Math.max(0.4, 0.012 * 绘制半径Ref.current)) return undefined;
    return { nx: j.nx, ny: j.ny, depth: j.amp };
  };

  /** 当前运动拉伸状态 */
  const 取运动状态 = (): MotionInfo => {
    const m = 运动Ref.current;
    return { nx: m.nx, ny: m.ny, amp: m.amp };
  };

  // 向画布主循环注册命令式更新接口
  const 接口Ref = useRef<BubbleHandle | null>(null);
  if (!接口Ref.current) {
    接口Ref.current = {
      update: (x, y, now, squash) => {
        const g = groupRef.current;
        if (!g) return;
        if (g.x() !== x || g.y() !== y) {
          g.x(x);
          g.y(y);
        }
        挤压Ref.current = squash;
        运行动画(x, y, now);
      },
    };
  }
  useEffect(() => {
    if (!registerHandle) return;
    const handle = 接口Ref.current!;
    registerHandle(node.id, handle);
    return () => registerHandle(node.id, null);
  }, [node.id, registerHandle]);

  // 初始位置只在挂载时落一次；此后位置由画布主循环命令式更新。
  // 不要把 node.x / node.y 绑到 Group 的 props 上，否则任何重渲染（选中、悬停、开始拖拽）
  // 都会把球瞬间重置回 store 里最多滞后 220ms 的旧坐标，下一帧再被实时位置拉回，表现为拖拽时抽风闪跳
  useLayoutEffect(() => {
    const g = groupRef.current;
    if (g) g.position(初始位置Ref.current);
  }, []);

  // 新球出生：先缩小，再由主循环驱动阻尼弹簧弹到原尺寸（只影响视觉缩放，不改物理半径）
  useLayoutEffect(() => {
    if (!新创建 || 出生时刻Ref.current !== null) return;
    出生时刻Ref.current = performance.now();
    const g = groupRef.current;
    if (g) g.scale({ x: 0.28, y: 0.28 });
  }, [新创建]);

  /** 出生动画缩放：0.28 起弹到 1，带轻微超冲与横向/纵向交替挤压 */
  const 取出生成缩放 = (now: number): { x: number; y: number } => {
    const 起点 = 出生时刻Ref.current;
    if (起点 === null) return { x: 1, y: 1 };
    const 时长 = 780;
    const p = (now - 起点) / 时长;
    if (p >= 1) {
      出生时刻Ref.current = null;
      return { x: 1, y: 1 };
    }
    const 进度 = Math.max(0, p);
    const 衰减 = Math.exp(-6.2 * 进度);
    const 弹性 = 1 - 衰减 * Math.cos(11 * 进度);
    const 基准 = 0.28 + 0.72 * 弹性;
    const 晃动 = 0.09 * 衰减 * Math.sin(11 * 进度);
    return { x: 基准 * (1 + 晃动), y: 基准 * (1 - 晃动 * 0.75) };
  };

  /** 取当前尺寸/颜色的离屏精灵（尺寸、颜色或屏幕像素比变化时重建） */
  const 取精灵 = (r: number, color: string, 是核心: boolean, 深色: boolean): 球精灵 => {
    // 球体是柔和渐变，1.5x 已足够清晰；接近 500px 的大球再降到 1x，避免离屏贴图过大
    const 设备dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const dpr = Math.min(1.5, 设备dpr, Math.max(1, 320 / r));
    const cur = 精灵Ref.current;
    if (
      cur &&
      cur.r === r &&
      cur.color === color &&
      cur.dpr === dpr &&
      cur.核心 === 是核心 &&
      cur.深色 === 深色
    ) {
      return cur;
    }
    const next = 生成球精灵(r, color, dpr, 是核心, 深色);
    精灵Ref.current = next;
    return next;
  };

  /** 自定义绘制：静止/漂移用离屏精灵贴图 + 仿射拉伸；接触压扁时走矢量轮廓，保持果冻形变 */
  const 绘制果冻球 = (ctx: any, _shape: Konva.Shape) => {
    const c = ctx._context as CanvasRenderingContext2D;
    const r = 绘制半径Ref.current;
    const color = colorRef.current;
    // 混合值量化到 0.05 一档，避免每帧重建离屏精灵
    const 混合档 = Math.round(暗色混合Ref.current * 20) / 20;
    const 球色 = 混合档 > 0.001 ? 混色(color, parseHex(暗场球色(color)), 混合档) : color;
    const 变形 = 取当前形变();
    const 运动 = 取运动状态();
    const 深色 = 暗色混合Ref.current > 0.5;
    const active = selectedRef.current || sourceRef.current;
    const 强调 = active || 关联Ref.current;
    // 选中球与直接邻接球用冷蓝强调环；连线起点保留原来的中性灰环
    const 强调环色 =
      关联Ref.current || selectedRef.current
        ? 深色
          ? 'rgba(150,205,255,0.82)'
          : 'rgba(10,132,255,0.62)'
        : sourceRef.current
          ? 'rgba(92,108,132,0.7)'
          : 'rgba(90,98,112,0.5)';
    const 强调环宽 = selectedRef.current || 关联Ref.current ? 1.9 : 1.25;
    const 是核心 = node.kind === 'core';

    if (是核心) {
      // 核心球始终用同一套矢量轮廓绘制：接触与否只是同一路径上的平滑凹陷，
      // 不会出现两套渲染路径来回切换导致的轮廓突变（冒角 / 削角）
      const 精灵 = 取精灵(r, 球色, true, 深色);
      const pts = 生成轮廓点(r, 变形, 运动, true);
      const 轮廓路径 = 构建轮廓路径(pts);

      c.save();
      // 投影（固定的椭圆柔和影）
      c.drawImage(精灵.shadow, -r * 1.25, -r * 1.25, r * 2.5, r * 2.5);

      c.save();
      c.clip(轮廓路径);
      c.drawImage(
        精灵.body,
        -精灵.贴图半径,
        -精灵.贴图半径,
        精灵.贴图半径 * 2,
        精灵.贴图半径 * 2
      );
      c.restore();

      if (!深色) {
        c.strokeStyle = 'rgba(255,255,255,0.72)';
        c.lineWidth = Math.max(1, r * 0.012);
        c.stroke(轮廓路径);
      }

      if (强调) {
        c.save();
        c.strokeStyle = 强调环色;
        c.lineWidth = 强调环宽;
        c.stroke(构建轮廓路径(生成轮廓点(r + 6, 变形, 运动, true)));
        c.restore();
      }
      c.restore();
      return;
    }

    if (!变形) {
      const 精灵 = 取精灵(r, 球色, false, 深色);
      const a = Math.max(-0.16, Math.min(0.26, 运动.amp));
      const 有运动 = Math.abs(a) >= 0.0015;

      c.save();
      // 投影（固定的椭圆柔和影）
      c.drawImage(精灵.shadow, -r * 1.25, -r * 1.25, r * 2.5, r * 2.5);

      c.save();
      if (有运动) {
        // 沿运动方向拉长、垂直方向收窄的仿射变换
        const nx = 运动.nx;
        const ny = 运动.ny;
        const sx = 1 + a;
        const sy = 1 - 0.5 * a;
        const cross = nx * ny * (sx - sy);
        c.transform(
          nx * nx * sx + ny * ny * sy,
          cross,
          cross,
          ny * ny * sx + nx * nx * sy,
          0,
          0
        );
      }
      c.drawImage(精灵.body, -r, -r, r * 2, r * 2);

      // 选中 / 邻接球：冷蓝强调环；连线起点：中性灰环
      if (强调) {
        c.save();
        c.strokeStyle = 强调环色;
        c.lineWidth = 强调环宽;
        c.beginPath();
        c.arc(0, 0, r + 6, 0, Math.PI * 2);
        c.stroke();
        c.restore();
      }
      c.restore();
      c.restore();
      return;
    }

    // 以下为接触压扁 / 回弹时的绘制：裁剪到变形轮廓 + 贴球体精灵，保持果冻形变质感
    const pts = 生成轮廓点(r, 变形, 运动, false);
    const 轮廓路径 = 构建轮廓路径(pts);
    let 最大半径 = r;
    for (let i = 0; i < pts.length; i++) {
      const rad = Math.hypot(pts[i][0], pts[i][1]);
      if (rad > 最大半径) 最大半径 = rad;
    }
    const 精灵 = 取精灵(r, 球色, false, 深色);

    c.save();

    // 投影：柔和偏冷灰的椭圆影
    c.drawImage(精灵.shadow, -r * 1.25, -r * 1.25, r * 2.5, r * 2.5);

    // 果冻本体（裁剪到变形轮廓内）
    c.save();
    c.clip(轮廓路径);
    c.drawImage(
      精灵.body,
      -精灵.贴图半径,
      -精灵.贴图半径,
      精灵.贴图半径 * 2,
      精灵.贴图半径 * 2
    );
    c.restore(); // 结束裁剪

    // 沿变形轮廓的分段边缘光只在浅色模式保留；深色模式完全去掉白描边
    if (!深色) {
      const 轮廓边光 = c.createLinearGradient(-最大半径, -最大半径, 最大半径, 最大半径);
      轮廓边光.addColorStop(0, 'rgba(255,255,255,0.62)');
      轮廓边光.addColorStop(0.45, 'rgba(255,255,255,0.16)');
      轮廓边光.addColorStop(1, mixRgba(球色, [8, 12, 30], 0.58, 0.34));
      c.strokeStyle = 轮廓边光;
      c.lineWidth = Math.max(1.2, r * 0.03);
      c.stroke(轮廓路径);
    }

    // 选中 / 邻接球：沿变形轮廓画强调环；连线起点：中性灰环
    if (强调) {
      c.save();
      const 高亮路径 = 构建轮廓路径(生成轮廓点(r + 6, 变形, 运动, false));
      c.strokeStyle = 强调环色;
      c.lineWidth = 强调环宽;
      c.stroke(高亮路径);
      c.restore();
    }

    c.restore();
  };

  /** 命中区域：随轮廓适当放宽一点，保证拖拽好抓；核心球跟随陨石轮廓 */
  const 命中区域 = (ctx: Konva.Context, shape: Konva.Shape) => {
    const 半径 = 绘制半径Ref.current + 3;
    if (node.kind === 'core') {
      const pts = 生成轮廓点(半径, undefined, undefined, true);
      const n = pts.length;
      const 末 = pts[n - 1];
      const 首 = pts[0];
      const hc = ctx as any;
      hc.beginPath();
      hc.moveTo((末[0] + 首[0]) / 2, (末[1] + 首[1]) / 2);
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        const next = pts[(i + 1) % n];
        hc.quadraticCurveTo(p[0], p[1], (p[0] + next[0]) / 2, (p[1] + next[1]) / 2);
      }
      hc.closePath();
    } else {
      ctx.beginPath();
      ctx.arc(0, 0, 半径, 0, Math.PI * 2, false);
      ctx.closePath();
    }
    ctx.fillStrokeShape(shape);
  };

  /** 球体自身的视觉动画：由画布主循环按绘制节奏调用（空闲 30fps / 交互 60fps） */
  function 运行动画(gx: number, gy: number, now: number) {
    const group = groupRef.current;
    if (!group) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - 上次帧时Ref.current) / 1000));
    上次帧时Ref.current = now;

    // 邻接高亮 / 无关弱化：用指数缓动平滑过渡，点击或取消选中时不会整片突然跳变
    const 当前透明度 = 当前透明度Ref.current;
    const 目标透明度 = 目标透明度Ref.current;
    if (Math.abs(当前透明度 - 目标透明度) > 0.002) {
      const 跟随 = 1 - Math.exp(-dt * 9);
      const 下一步 = 当前透明度 + (目标透明度 - 当前透明度) * 跟随;
      当前透明度Ref.current = Math.abs(目标透明度 - 下一步) < 0.002 ? 目标透明度 : 下一步;
      group.opacity(当前透明度Ref.current);
    }

    // 主题色渐变：避免切换瞬间球体颜色跳变
    const 目标混合 = 深色模式Ref.current ? 1 : 0;
    const 当前混合 = 暗色混合Ref.current;
    if (当前混合 !== 目标混合) {
      const 下一步 = 当前混合 + (目标混合 - 当前混合) * Math.min(1, dt * 7);
      暗色混合Ref.current = Math.abs(目标混合 - 下一步) < 0.002 ? 目标混合 : 下一步;
    }

    const t = now / 1000;
    const phase = phaseRef.current ?? 0;
    const rNow = 绘制半径Ref.current;
    const 拖拽 = 拖拽中Ref.current;
    const m = 运动Ref.current;
      let instVx = (gx - m.lastX) / dt;
      let instVy = (gy - m.lastY) / dt;
      m.lastX = gx;
      m.lastY = gy;
      instVx = Math.max(-2200, Math.min(2200, instVx));
      instVy = Math.max(-2200, Math.min(2200, instVy));
      m.vx = m.vx * 0.62 + instVx * 0.38;
      m.vy = m.vy * 0.62 + instVy * 0.38;
      const speed = Math.hypot(m.vx, m.vy);
      if (speed > 25) {
        const nx = m.vx / speed;
        const ny = m.vy / speed;
        m.nx += (nx - m.nx) * 0.25;
        m.ny += (ny - m.ny) * 0.25;
        const len = Math.hypot(m.nx, m.ny) || 1;
        m.nx /= len;
        m.ny /= len;
      }
      // 拉伸弹簧：速度越大拉得越长，急停/急转时软弹簧明显回弹晃动
      // 形变强度与球体大小相关：大球惯量大、形变更小（但仍保留可见的弹性）
      const 形变 = 形变系数(rNow);
      const 目标拉伸 = Math.min(0.24, Math.max(0, speed * 0.00034)) * 形变;
      const 拉伸刚度 = 130 * (1 + (1 - 形变) * 1.2);
      const 拉伸阻尼 = 5.5 + (1 - 形变) * 4;
      m.vel += ((目标拉伸 - m.amp) * 拉伸刚度 - m.vel * 拉伸阻尼) * dt;
      m.amp += m.vel * dt;
      m.amp = Math.max(-0.16, Math.min(0.26, m.amp));
      if (Math.abs(m.amp) < 0.001 && Math.abs(m.vel) < 0.01) {
        m.amp = 0;
        m.vel = 0;
      }

      // —— 果冻回弹：弹簧跟踪接触压平目标值，不再重复注入能量，避免越晃越夸张 ——
      const 挤压 = 挤压Ref.current;
      const 果冻 = 果冻Ref.current;
      const drive = 挤压 && 挤压.depth > 0.2
        ? Math.min(0.28 * rNow, 挤压.depth * 形变)
        : 0;
      // 核心球驱动力打折，避免接触瞬间目标值骤变导致的突跳
      const 核心驱动 = node.kind === 'core' ? drive * 0.7 : drive;
      if (挤压 && drive > 0.2) {
        if (node.kind === 'core') {
          // 陨石不瞬间切换挤压方向，否则接触瞬间会像被“拧”一下
          const 跟随 = Math.min(1, dt * 12);
          果冻.nx += (挤压.nx - 果冻.nx) * 跟随;
          果冻.ny += (挤压.ny - 果冻.ny) * 跟随;
          const 长度 = Math.hypot(果冻.nx, 果冻.ny) || 1;
          果冻.nx /= 长度;
          果冻.ny /= 长度;
        } else {
          果冻.nx = 挤压.nx;
          果冻.ny = 挤压.ny;
        }
      }
      if (node.kind === 'core') {
        // 一阶缓动：接触与回弹都平滑逼近目标，无超调，避免突然变形和“冒脚”
        const 跟随 = 1 - Math.exp(-dt * 8);
        果冻.amp += (核心驱动 - 果冻.amp) * 跟随;
        果冻.vel = 0;
        果冻.amp = Math.max(-0.1 * rNow, Math.min(0.28 * rNow, 果冻.amp));
      } else {
        const 弹簧刚度 = 150 + (1 - 形变) * 160;
        const 弹簧阻尼 = 12 + (1 - 形变) * 8;
        果冻.vel += ((核心驱动 - 果冻.amp) * 弹簧刚度 - 果冻.vel * 弹簧阻尼) * dt;
        果冻.amp += 果冻.vel * dt;
        果冻.amp = Math.max(-0.1 * rNow, Math.min(0.28 * rNow, 果冻.amp));
      }
      if (核心驱动 === 0 && Math.abs(果冻.amp) < 0.03 && Math.abs(果冻.vel) < 0.2) {
        果冻.amp = 0;
        果冻.vel = 0;
      }

      // —— 静止时的呼吸漂浮：轻微非等比缩放 + 小幅摇摆 ——
      const idleFactor = hoveredRef.current || 拖拽 ? 0 : 1;
      const idleX = 0.025 * Math.sin(t * 1.1 + phase) * idleFactor;
      const idleY = -0.02 * Math.sin(t * 1.1 + phase + 0.55) * idleFactor;
      const rot = 1.4 * Math.sin(t * 0.8 + phase) * idleFactor;
      const 出生 = 取出生成缩放(now);

      // 半径变化：弹簧精确跟随真实半径与绘制档位的比例，保留速度，连续拖动滑杆也不会重启
      const 缩放弹 = 缩放弹Ref.current;
      const 目标比例 = radiusRef.current / 绘制半径Ref.current;
      缩放弹.vel += ((目标比例 - 缩放弹.scale) * 150 - 缩放弹.vel * 9) * dt;
      缩放弹.scale += 缩放弹.vel * dt;
      缩放弹.scale = Math.max(0.3, Math.min(3, 缩放弹.scale));
      if (Math.abs(缩放弹.scale - 目标比例) < 0.001 && Math.abs(缩放弹.vel) < 0.01) {
        缩放弹.scale = 目标比例;
        缩放弹.vel = 0;
      }
      // 与出生动画一样的交替挤压：弹大时横向略鼓，回弹时纵向略鼓
      const 缩放晃动 = Math.max(-0.075, Math.min(0.075, 缩放弹.vel * 0.03));
      group.scaleX((1 + idleX) * 出生.x * 缩放弹.scale * (1 + 缩放晃动));
      group.scaleY((1 + idleY) * 出生.y * 缩放弹.scale * (1 - 缩放晃动 * 0.72));
      group.rotation(rot);

      // 星体：沿微倾椭圆绕球公转，上半圈被球挡住、下半圈绕到球前
      const 长轴 = 绘制半径Ref.current * 星轨长轴比例;
      const 短轴 = 绘制半径Ref.current * 星轨短轴比例;
      const cosTilt = Math.cos(星轨倾角);
      const sinTilt = Math.sin(星轨倾角);
      const 更新星体 = (
        后层: Konva.Circle | null,
        前层: Konva.Circle | null,
        进度: number
      ) => {
        if (!后层 && !前层) return;
        const θ = ((((进度 % 1) + 1) % 1) * Math.PI * 2);
        const ox = Math.cos(θ) * 长轴;
        const oy = Math.sin(θ) * 短轴;
        const x = ox * cosTilt - oy * sinTilt;
        const y = ox * sinTilt + oy * cosTilt;
        后层?.position({ x, y });
        前层?.position({ x, y });
        // 在轨道最左/右两端切换前后层，此时星体远离球体，不会看到遮挡关系突变
        const 在前方 = Math.sin(θ) > 0;
        后层?.opacity(在前方 ? 0 : 1);
        前层?.opacity(在前方 ? 1 : 0);
      };
      更新星体(星体一后Ref.current, 星体一前Ref.current, t * 0.16 + phase / (Math.PI * 2));
      更新星体(星体二后Ref.current, 星体二前Ref.current, t * 0.11 + (phase * 1.7) / (Math.PI * 2));

      // ===== 拖拽粒子尾迹：拖动时从球体后缘洒出细小光点 =====
      const particles = particlesRef.current;
      if (拖拽 && speed > 100) {
        spawnAccRef.current += dt;
        while (spawnAccRef.current > PARTICLE_INTERVAL) {
          spawnAccRef.current -= PARTICLE_INTERVAL;
          if (particles.length >= PARTICLE_MAX) break;
          const nx = m.nx;
          const ny = m.ny;
          const back = rNow * (0.55 + Math.random() * 0.45);
          const perp = (Math.random() - 0.5) * 2 * rNow * 0.75;
          const ppx = gx - nx * back - ny * perp;
          const ppy = gy - ny * back + nx * perp;
          const along = 15 + Math.random() * 45;
          const side = (Math.random() - 0.5) * 30;
          particles.push({
            x: ppx,
            y: ppy,
            vx: -nx * along - ny * side,
            vy: -ny * along + nx * side,
            born: now,
            life: 320 + Math.random() * 280,
            r: Math.max(1.1, rNow * (0.035 + Math.random() * 0.04)),
            a: 0.55 + Math.random() * 0.45,
          });
        }
      } else {
        spawnAccRef.current = 0;
      }

      while (particles.length && now - particles[0].born > particles[0].life) {
        particles.shift();
      }
      for (let i = 0; i < PARTICLE_MAX; i++) {
        const dot = particleRefs.current[i];
        if (!dot) continue;
        const p = particles[i];
        if (!p) {
          dot.opacity(0);
          continue;
        }
        const elapsed = (now - p.born) / 1000;
        const age = (now - p.born) / p.life;
        if (age >= 1) {
          dot.opacity(0);
          continue;
        }
        dot.position({ x: p.x + p.vx * elapsed, y: p.y + p.vy * elapsed });
        dot.radius(Math.max(0.4, p.r * (1 - 0.6 * age)));
        dot.opacity(0.55 * p.a * Math.pow(1 - age, 1.7));
      }

      // ===== 松开时的一圈扩散波纹 =====
      if (上次拖拽Ref.current && !拖拽) {
        rippleStateRef.current = {
          start: now,
          x: gx,
          y: gy,
          r: rNow,
        };
      }
      上次拖拽Ref.current = 拖拽;

      const ripple = rippleRef.current;
      const rip = rippleStateRef.current;
      if (ripple) {
        if (!rip) {
          ripple.opacity(0);
        } else {
          const el = (now - rip.start) / 1000;
          if (el >= RIPPLE_DURATION) {
            rippleStateRef.current = null;
            ripple.opacity(0);
          } else {
            const p = el / RIPPLE_DURATION;
            const ease = 1 - Math.pow(1 - p, 3);
            ripple.position({ x: rip.x, y: rip.y });
            ripple.radius(rip.r * (1 + 0.85 * ease));
            ripple.strokeWidth(Math.max(1, 2 * (1 - p)));
            ripple.opacity(0.32 * Math.pow(1 - p, 1.5));
          }
        }
      }
    }

  const handleMouseDown = (e: KonvaEventObject<MouseEvent>) => {
    // 连线模式也允许按下/拖动：拖动由 刚拖拽过Ref 抑制后续 click，不会误设连线起点
    if (editing) return;
    e.cancelBubble = true;
    groupRef.current?.moveToTop();
    onPointerDown(node.id);
  };

  const handleTouchStart = (e: KonvaEventObject<TouchEvent>) => {
    if (editing) return;
    e.cancelBubble = true;
    groupRef.current?.moveToTop();
    onPointerDown(node.id);
  };

  const r = 绘制半径;

  // —— 球内文字：优先显示 AI 提取的关键词，未提取或原文已变时降级显示原文；关键词按整词折行 ——
  // 字号、行高、字距、换行宽度全部按球体半径等比缩放：小球字小、大球字大，排版比例保持一致
  const 有关键词 = !!node.keywords?.length && node.keywordsFor === node.text;
  const 标签宽 = Math.max(8, Math.round(r * (node.kind === 'core' ? 1.5 : 1.68)));
  const 标签字号 = r * 0.26;
  const 标签行高 = 标签字号 * 1.38;
  const 标签字距 = 标签字号 * (有关键词 ? 0.05 : 0.02);
  const 标签文案 = 有关键词
    ? 排版关键词(node.keywords!, 标签字号, 标签宽)
    : node.text || '未命名想法';
  const 标签行数 = 有关键词
    ? Math.min(3, Math.max(1, 标签文案.split('\n').length))
    : 2;
  const 标签高 = 标签行高 * 标签行数;
  const { fill: 标签色, 浅色: 浅色字 } = node.kind === 'core'
    ? { fill: 'rgba(255,255,255,0.96)', 浅色: true }
    : 球内文字色(node.color, 深色模式);

  // 文案 / 尺寸 / 颜色变化时重建缓存位图；位置由 Group 跟随主循环移动，无需每帧校正
  useLayoutEffect(() => {
    const label = labelRef.current;
    if (!label) return;
    const 键 = `${标签文案}|${标签宽}|${标签字号}|${标签色}`;
    if (标签缓存键Ref.current !== 键) {
      标签缓存键Ref.current = 键;
      const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
      label.clearCache();
      label.cache({ pixelRatio: dpr, offset: Math.ceil(Math.max(4, 标签字号 * 0.3)) });
    }
  });

  return (
    <>
      {特效可见 && (
        <>
          {/* 拖拽粒子尾迹（位于球体下层） */}
          {Array.from({ length: PARTICLE_MAX }).map((_, i) => (
            <Circle
              key={`particle-${i}`}
              ref={(el) => {
                particleRefs.current[i] = el;
              }}
              radius={2}
              fill={mixRgba(node.color, [255, 255, 255], 0.3, 1)}
              opacity={0}
              listening={false}
            />
          ))}

          {/* 松手时的扩散波纹 */}
          <Circle
            ref={rippleRef}
            radius={r}
            stroke={rgba(node.color, 0.7)}
            strokeWidth={2}
            opacity={0}
            listening={false}
          />
        </>
      )}

      <Group
        ref={groupRef}
        onMouseEnter={() => onHoverEnter?.(node.id)}
        onMouseLeave={() => onHoverLeave?.(node.id)}
        onMouseDown={handleMouseDown}
        onTouchStart={handleTouchStart}
        onClick={(e) => {
          e.cancelBubble = true;
          onSelect(node.id);
        }}
        onTap={(e) => {
          e.cancelBubble = true;
          onSelect(node.id);
        }}
        onDblClick={(e) => {
          e.cancelBubble = true;
          if (!connectMode) onStartEdit(node.id);
        }}
      >
        {/* 极淡椭圆轨道：星体绕球公转，上半圈在球后、下半圈在球前 */}
        <Ellipse
          x={0}
          y={0}
          radiusX={绘制半径 * 星轨长轴比例}
          radiusY={绘制半径 * 星轨短轴比例}
          rotation={星轨倾角度}
          stroke="rgba(96,104,118,0.09)"
          strokeWidth={1}
          dash={[1.5, 8]}
          listening={false}
        />
        {/* 球体后层：上半圈可见，进入球体轮廓时被遮住 */}
        <Circle
          ref={星体一后Ref}
          radius={Math.max(2.4, 绘制半径 * 0.032)}
          fill={mixRgba(node.color, [104, 114, 128], 0.42, 0.58)}
          opacity={0}
          listening={false}
        />
        <Circle
          ref={星体二后Ref}
          radius={Math.max(2, 绘制半径 * 0.026)}
          fill="rgba(110,120,134,0.5)"
          opacity={0}
          listening={false}
        />

        {/* 可形变的果冻球体 */}
        <Shape sceneFunc={绘制果冻球} hitFunc={命中区域} />

        {/* 球体前层：下半圈绕到球前，掠过球面 */}
        <Circle
          ref={星体一前Ref}
          radius={Math.max(2.4, 绘制半径 * 0.032)}
          fill={mixRgba(node.color, [104, 114, 128], 0.42, 0.58)}
          opacity={0}
          listening={false}
        />
        <Circle
          ref={星体二前Ref}
          radius={Math.max(2, 绘制半径 * 0.026)}
          fill="rgba(110,120,134,0.5)"
          opacity={0}
          listening={false}
        />

        {/* 球内文字：AI 关键词（未提取时降级为原文），居中最多两行 */}
        <Text
          ref={labelRef}
          x={-标签宽 / 2}
          y={-标签高 / 2 - 标签字号 * 0.07}
          width={标签宽}
          height={标签高}
          text={标签文案}
          align="center"
          verticalAlign="middle"
          fontSize={标签字号}
          fontFamily='-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif'
          fontStyle="normal"
          letterSpacing={标签字距}
          lineHeight={标签行高 / 标签字号}
          fill={标签色}
          shadowColor={浅色字 ? 'rgba(0,0,0,0.24)' : 'transparent'}
          shadowBlur={浅色字 ? Math.max(1, 标签字号 * 0.13) : 0}
          shadowOffsetY={浅色字 ? Math.max(0.5, 标签字号 * 0.04) : 0}
          opacity={editing ? 0 : 1}
          listening={false}
          wrap="word"
          ellipsis
        />

        {/* 星体编号：主文字下方的小字，同名球也能直接区分 */}
        {r >= 28 && (
          <Text
            x={-标签宽 / 2}
            y={标签高 / 2 + 标签字号 * 0.12}
            width={标签宽}
            text={星体编号文本}
            align="center"
            fontSize={Math.max(6, 标签字号 * 0.42)}
            fontFamily='-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif'
            letterSpacing={1}
            fill={标签色}
            opacity={editing ? 0 : 浅色字 ? 0.72 : 0.58}
            listening={false}
          />
        )}
      </Group>
    </>
  );
}

/** 位置通过命令式接口更新，比较时忽略 node.x / node.y，避免低频位置同步触发所有球重渲染 */
function 属性相同(prev: Props, next: Props) {
  return (
    prev.node.id === next.node.id &&
    prev.node.text === next.node.text &&
    prev.node.kind === next.node.kind &&
    prev.node.color === next.node.color &&
    prev.node.radius === next.node.radius &&
    prev.node.keywords === next.node.keywords &&
    prev.node.keywordsFor === next.node.keywordsFor &&
    prev.selected === next.selected &&
    prev.isSource === next.isSource &&
    prev.connectMode === next.connectMode &&
    prev.editing === next.editing &&
    prev.hovered === next.hovered &&
    prev.星体编号文本 === next.星体编号文本 &&
    prev.关联 === next.关联 &&
    prev.弱化 === next.弱化 &&
    prev.新创建 === next.新创建 &&
    prev.拖拽中 === next.拖拽中 &&
    prev.舞台尺寸 === next.舞台尺寸 &&
    prev.registerHandle === next.registerHandle &&
    prev.onPointerDown === next.onPointerDown &&
    prev.onSelect === next.onSelect &&
    prev.onStartEdit === next.onStartEdit &&
    prev.onHoverEnter === next.onHoverEnter &&
    prev.onHoverLeave === next.onHoverLeave
  );
}

export default memo(BubbleNode, 属性相同);
