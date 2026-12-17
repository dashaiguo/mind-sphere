import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type Konva from 'konva';
import { Group, Circle, Line, Text, Shape } from 'react-konva';
import type { KonvaEventObject } from 'konva/lib/Node';
import type { IdeaNode } from '../types';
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
const WIND_COUNT = 6;
const 轮廓采样数 = 32;

/* ---------- 形变强度：与球体大小相关 ---------- */

/** 基准半径（默认核心球大小），此尺寸保持原有的果冻手感 */
const 形变基准半径 = 58;
/** 大球更"硬"：形变幅度随半径增大而衰减，但保留下限，500px 的大球仍看得出弹性 */
const 形变下限 = 0.25;

function 形变系数(r: number): number {
  if (!Number.isFinite(r) || r <= 0) return 1;
  return Math.max(形变下限, Math.min(1, 形变基准半径 / r));
}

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

/** 球内文字配色：深色球用柔白字；浅色球用与球色同色系的深墨色，避免生硬纯黑 */
function 球内文字色(hex: string): { fill: string; 浅色: boolean } {
  if (相对亮度(hex) <= 0.17) {
    return { fill: 'rgba(255,255,255,0.95)', 浅色: true };
  }
  return { fill: mixRgba(hex, [24, 22, 20], 0.72, 0.92), 浅色: false };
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
  motion?: MotionInfo
): [number, number][] {
  const pts: [number, number][] = [];
  const hasSquash = !!squash && Math.abs(squash.depth) >= 0.05;
  const hasMotion = !!motion && Math.abs(motion.amp) >= 0.0015;

  if (!hasSquash && !hasMotion) {
    for (let i = 0; i < 轮廓采样数; i++) {
      const θ = (i / 轮廓采样数) * Math.PI * 2;
      pts.push([Math.cos(θ) * r, Math.sin(θ) * r]);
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
    depth = Math.max(-0.08 * r, Math.min(0.22 * r, squash.depth));
    h = r - depth;
    压扁 = depth >= 0;
  }

  const m = motion;
  for (let i = 0; i < 轮廓采样数; i++) {
    const θ = (i / 轮廓采样数) * Math.PI * 2;
    const cosT = Math.cos(θ);
    const sinT = Math.sin(θ);
    let x: number;
    let y: number;

    if (hasSquash) {
      let along = r * cosT;
      let perp = r * sinT;
      if (压扁) {
        if (cosT > 0 && along > h) along = h;
        perp *= 1 + 0.48 * (depth / r);
      } else {
        along *= 1 - 0.5 * (depth / r);
        perp *= 1 + 0.25 * (depth / r);
      }
      x = ux * along + px * perp;
      y = uy * along + py * perp;
    } else {
      x = r * cosT;
      y = r * sinT;
    }

    if (hasMotion && m) {
      const along = x * m.nx + y * m.ny;
      const perp = -x * m.ny + y * m.nx;
      const a = Math.max(-0.16, Math.min(0.26, m.amp));
      const a2 = along * (1 + a);
      const p2 = perp * (1 - 0.5 * a);
      x = m.nx * a2 - m.ny * p2;
      y = m.ny * a2 + m.nx * p2;
    }

    pts.push([x, y]);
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
  color: string;
  dpr: number;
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

function 生成球精灵(r: number, color: string, dpr: number): 球精灵 {
  /* ---------- 本体：体积渐变 + 内阴影 + 底部透光焦散 + 弧形窗光 + 分段边缘光 ---------- */
  const body = 创建离屏画布(r * 2, dpr);
  const bc = body.c;
  bc.translate(r, r);
  bc.save();
  bc.beginPath();
  bc.arc(0, 0, r, 0, Math.PI * 2);
  bc.clip();

  // 1) 实体凝胶基底：完全不透明，中间偏亮、边缘凝聚颜色与厚度
  const g = bc.createRadialGradient(-r * 0.22, -r * 0.28, r * 0.05, 0, 0, r * 1.32);
  g.addColorStop(0, mixRgba(color, [255, 255, 255], 0.3, 1));
  g.addColorStop(0.38, mixRgba(color, [255, 255, 255], 0.09, 1));
  g.addColorStop(0.7, rgba(color, 1));
  g.addColorStop(0.9, mixRgba(color, [20, 28, 50], 0.2, 1));
  g.addColorStop(1, mixRgba(color, [12, 18, 38], 0.4, 1));
  bc.fillStyle = g;
  bc.fillRect(-r, -r, r * 2, r * 2);

  // 2) 凝胶内部柔光：底部偏下的柔和色团，有果冻的通透与柔润
  bc.save();
  bc.translate(0, r * 0.45);
  bc.scale(1, 0.46);
  const gel = bc.createRadialGradient(0, 0, 0, 0, 0, r * 0.68);
  gel.addColorStop(0, mixRgba(color, [255, 255, 255], 0.28, 0.3));
  gel.addColorStop(0.55, mixRgba(color, [255, 255, 255], 0.16, 0.16));
  gel.addColorStop(1, mixRgba(color, [255, 255, 255], 0.18, 0));
  bc.fillStyle = gel;
  bc.beginPath();
  bc.arc(0, 0, r * 0.68, 0, Math.PI * 2);
  bc.fill();
  bc.restore();

  // 3) 右下内缘厚度阴影
  const inner = bc.createRadialGradient(-r * 0.3, -r * 0.34, r * 0.3, 0, 0, r * 1.08);
  inner.addColorStop(0, 'rgba(12,18,36,0)');
  inner.addColorStop(0.72, 'rgba(12,18,36,0)');
  inner.addColorStop(0.92, mixRgba(color, [8, 12, 30], 0.6, 0.26));
  inner.addColorStop(1, mixRgba(color, [8, 12, 30], 0.68, 0.46));
  bc.fillStyle = inner;
  bc.fillRect(-r, -r, r * 2, r * 2);

  // 4) 左上柔光
  const glow = bc.createRadialGradient(-r * 0.3, -r * 0.36, 0, -r * 0.3, -r * 0.36, r * 0.66);
  glow.addColorStop(0, 'rgba(255,255,255,0.28)');
  glow.addColorStop(0.55, 'rgba(255,255,255,0.07)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  bc.fillStyle = glow;
  bc.beginPath();
  bc.arc(-r * 0.3, -r * 0.36, r * 0.66, 0, Math.PI * 2);
  bc.fill();

  // 5) 左上弧形窗光：多层叠加做出柔边，像光从曲面玻璃上滑过
  bc.lineCap = 'round';
  const 弧光渐变 = bc.createLinearGradient(-r * 0.95, -r * 0.95, -r * 0.02, -r * 0.05);
  弧光渐变.addColorStop(0, 'rgba(255,255,255,0.78)');
  弧光渐变.addColorStop(0.5, 'rgba(255,255,255,0.34)');
  弧光渐变.addColorStop(1, 'rgba(255,255,255,0)');
  const 画弧光 = (半径: number, 线宽: number, 起: number, 止: number, 透明度: number) => {
    bc.save();
    bc.globalAlpha = 透明度;
    bc.strokeStyle = 弧光渐变;
    bc.lineWidth = 线宽;
    bc.beginPath();
    bc.arc(0, 0, 半径, 起, 止);
    bc.stroke();
    bc.restore();
  };
  画弧光(r * 0.75, r * 0.14, -Math.PI * 0.98, -Math.PI * 0.5, 0.18);
  画弧光(r * 0.76, r * 0.058, -Math.PI * 0.95, -Math.PI * 0.56, 0.62);
  画弧光(r * 0.71, r * 0.02, -Math.PI * 0.9, -Math.PI * 0.62, 0.55);

  // 6) 底部透光与折射亮弧：多层柔弧，像光穿过凝胶汇聚到底部
  const 底弧渐变 = bc.createLinearGradient(-r * 0.7, r * 0.25, r * 0.7, r * 0.25);
  底弧渐变.addColorStop(0, 'rgba(255,255,255,0)');
  底弧渐变.addColorStop(0.5, mixRgba(color, [255, 255, 255], 0.72, 0.58));
  底弧渐变.addColorStop(1, 'rgba(255,255,255,0)');
  const 画底弧 = (半径: number, 线宽: number, 起: number, 止: number, 透明度: number) => {
    bc.save();
    bc.globalAlpha = 透明度;
    bc.strokeStyle = 底弧渐变;
    bc.lineWidth = 线宽;
    bc.beginPath();
    bc.arc(0, 0, 半径, 起, 止);
    bc.stroke();
    bc.restore();
  };
  画底弧(r * 0.8, r * 0.08, Math.PI * 0.24, Math.PI * 0.76, 0.28);
  画底弧(r * 0.81, r * 0.026, Math.PI * 0.28, Math.PI * 0.72, 0.5);
  画底弧(r * 0.93, r * 0.015, Math.PI * 0.36, Math.PI * 0.64, 0.26);

  // 7) 右上锐点高光 + 左下淡淡的环境反光点
  bc.save();
  bc.translate(r * 0.3, -r * 0.45);
  bc.rotate((24 * Math.PI) / 180);
  bc.scale(r * 0.13, r * 0.095);
  const glint = bc.createRadialGradient(0, 0, 0, 0, 0, 1);
  glint.addColorStop(0, 'rgba(255,255,255,0.78)');
  glint.addColorStop(0.5, 'rgba(255,255,255,0.28)');
  glint.addColorStop(1, 'rgba(255,255,255,0)');
  bc.fillStyle = glint;
  bc.beginPath();
  bc.arc(0, 0, 1, 0, Math.PI * 2);
  bc.fill();
  bc.restore();

  const 反光 = bc.createRadialGradient(-r * 0.36, r * 0.42, 0, -r * 0.36, r * 0.42, r * 0.2);
  反光.addColorStop(0, 'rgba(255,255,255,0.22)');
  反光.addColorStop(1, 'rgba(255,255,255,0)');
  bc.fillStyle = 反光;
  bc.beginPath();
  bc.arc(-r * 0.36, r * 0.42, r * 0.2, 0, Math.PI * 2);
  bc.fill();

  // 8) 分段边缘光：全周极细柔边 + 左上亮边 + 右下冷暗边
  const 边宽 = Math.max(1.1, r * 0.028);
  const 全周 = bc.createLinearGradient(-r, -r, r * 0.8, r * 0.8);
  全周.addColorStop(0, 'rgba(255,255,255,0.58)');
  全周.addColorStop(0.5, 'rgba(255,255,255,0.2)');
  全周.addColorStop(1, 'rgba(255,255,255,0.07)');
  bc.strokeStyle = 全周;
  bc.lineWidth = Math.max(1, 边宽 * 0.85);
  bc.beginPath();
  bc.arc(0, 0, r - 边宽 * 0.4, 0, Math.PI * 2);
  bc.stroke();

  const 顶边 = bc.createLinearGradient(-r, -r, r * 0.4, r * 0.25);
  顶边.addColorStop(0, 'rgba(255,255,255,0.95)');
  顶边.addColorStop(0.45, 'rgba(255,255,255,0.34)');
  顶边.addColorStop(1, 'rgba(255,255,255,0)');
  bc.strokeStyle = 顶边;
  bc.lineWidth = 边宽;
  bc.beginPath();
  bc.arc(0, 0, r - 边宽 * 0.5, -Math.PI * 0.98, -Math.PI * 0.08);
  bc.stroke();

  const 底边 = bc.createLinearGradient(r * 0.6, 0, -r * 0.7, r * 0.7);
  底边.addColorStop(0, mixRgba(color, [8, 12, 30], 0.62, 0.26));
  底边.addColorStop(0.55, mixRgba(color, [10, 14, 34], 0.5, 0.1));
  底边.addColorStop(1, 'rgba(255,255,255,0.12)');
  bc.strokeStyle = 底边;
  bc.lineWidth = 边宽;
  bc.beginPath();
  bc.arc(0, 0, r - 边宽 * 0.5, -Math.PI * 0.02, Math.PI * 0.98);
  bc.stroke();
  bc.restore();

  /* ---------- 呼吸高光层：液态玻璃的流动亮边，透明度与微位移由动画驱动 ---------- */
  const sheen = 创建离屏画布(r * 2, dpr);
  const sc = sheen.c;
  sc.translate(r, r);
  sc.save();
  sc.beginPath();
  sc.arc(0, 0, r * 0.97, 0, Math.PI * 2);
  sc.clip();
  const sg = sc.createLinearGradient(-r * 0.95, -r * 0.95, -r * 0.05, -r * 0.05);
  sg.addColorStop(0, 'rgba(255,255,255,0.78)');
  sg.addColorStop(0.5, 'rgba(255,255,255,0.28)');
  sg.addColorStop(1, 'rgba(255,255,255,0)');
  sc.strokeStyle = sg;
  sc.lineCap = 'round';
  sc.lineWidth = Math.max(1.5, r * 0.05);
  sc.beginPath();
  sc.arc(0, 0, r * 0.78, -Math.PI * 0.92, -Math.PI * 0.6);
  sc.stroke();
  sc.save();
  sc.translate(r * 0.3, -r * 0.45);
  sc.rotate((24 * Math.PI) / 180);
  sc.scale(r * 0.115, r * 0.08);
  const sgl = sc.createRadialGradient(0, 0, 0, 0, 0, 1);
  sgl.addColorStop(0, 'rgba(255,255,255,0.8)');
  sgl.addColorStop(0.6, 'rgba(255,255,255,0.24)');
  sgl.addColorStop(1, 'rgba(255,255,255,0)');
  sc.fillStyle = sgl;
  sc.beginPath();
  sc.arc(0, 0, 1, 0, Math.PI * 2);
  sc.fill();
  sc.restore();
  sc.restore();

  /* ---------- 投影：玻璃更清透，影子更柔更淡，仍保留贴地感 ---------- */
  const shadowSize = r * 2.5;
  const shadow = 创建离屏画布(shadowSize, dpr);
  const hc = shadow.c;
  hc.translate(shadowSize / 2, shadowSize / 2);
  const shFar = hc.createRadialGradient(0, r * 0.1, r * 0.2, 0, r * 0.1, r * 1.12);
  shFar.addColorStop(0, 'rgba(44,58,90,0.16)');
  shFar.addColorStop(0.55, 'rgba(44,58,90,0.07)');
  shFar.addColorStop(1, 'rgba(44,58,90,0)');
  hc.fillStyle = shFar;
  hc.beginPath();
  hc.arc(0, r * 0.1, r * 1.12, 0, Math.PI * 2);
  hc.fill();

  hc.save();
  hc.translate(0, r * 0.22);
  hc.scale(1, 0.4);
  const shNear = hc.createRadialGradient(0, 0, r * 0.15, 0, 0, r * 0.95);
  shNear.addColorStop(0, mixRgba(color, [20, 26, 48], 0.66, 0.25));
  shNear.addColorStop(0.55, mixRgba(color, [20, 26, 48], 0.66, 0.11));
  shNear.addColorStop(1, mixRgba(color, [20, 26, 48], 0.66, 0));
  hc.fillStyle = shNear;
  hc.beginPath();
  hc.arc(0, 0, r * 0.95, 0, Math.PI * 2);
  hc.fill();
  hc.restore();

  return {
    r,
    color,
    dpr,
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
  const 初始位置Ref = useRef({ x: node.x, y: node.y });
  const particleRefs = useRef<(Konva.Circle | null)[]>([]);
  const rippleRef = useRef<Konva.Circle>(null);
  const particlesRef = useRef<Particle[]>([]);
  const spawnAccRef = useRef(0);
  const rippleStateRef = useRef<RippleState | null>(null);
  const windRefs = useRef<(Konva.Line | null)[]>([]);
  const windStrengthRef = useRef(0);
  const windSeedsRef = useRef<{ side: number; lat: number; phase: number; len: number }[] | null>(null);
  if (windSeedsRef.current === null) {
    windSeedsRef.current = Array.from({ length: WIND_COUNT }, (_, i) => ({
      side: i % 2 === 0 ? 1 : -1,
      lat: 0.95 + Math.random() * 0.35,
      phase: Math.random(),
      len: 0.3 + Math.random() * 0.25,
    }));
  }

  // 每个球随机相位，避免所有球同步呼吸
  const phaseRef = useRef<number | null>(null);
  if (phaseRef.current === null) phaseRef.current = Math.random() * Math.PI * 2;

  const hoveredRef = useRef(hovered);
  hoveredRef.current = hovered;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const sourceRef = useRef(isSource);
  sourceRef.current = isSource;
  const radiusRef = useRef(node.radius);
  radiusRef.current = node.radius;
  const colorRef = useRef(node.color);
  colorRef.current = node.color;
  const 挤压Ref = useRef<SquashInfo | undefined>(undefined);
  const 精灵Ref = useRef<球精灵 | null>(null);
  const 拖拽中Ref = useRef(!!拖拽中);
  拖拽中Ref.current = !!拖拽中;
  const sheenOpacityRef = useRef(0.4);
  const sheenShiftRef = useRef({ x: 0, y: 0 });
  const 上次拖拽Ref = useRef(!!拖拽中);
  const 上次帧时Ref = useRef(performance.now());
  const 标签缓存键Ref = useRef<string | null>(null);
  const 特效可见Ref = useRef(false);
  const 出生时刻Ref = useRef<number | null>(null);

  // 粒子 / 风线 / 波纹只在拖拽及松手后短暂挂载，平时不创建这 39 个 Konva 节点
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
    if (Math.abs(j.amp) < Math.max(0.4, 0.012 * radiusRef.current)) return undefined;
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
  const 取精灵 = (r: number, color: string): 球精灵 => {
    // 球体是柔和渐变，1.5x 已足够清晰；接近 500px 的大球再降到 1x，避免离屏贴图过大
    const 设备dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const dpr = Math.min(1.5, 设备dpr, Math.max(1, 320 / r));
    const cur = 精灵Ref.current;
    if (cur && cur.r === r && cur.color === color && cur.dpr === dpr) return cur;
    const next = 生成球精灵(r, color, dpr);
    精灵Ref.current = next;
    return next;
  };

  /** 自定义绘制：静止/漂移用离屏精灵贴图 + 仿射拉伸；接触压扁时走矢量轮廓，保持果冻形变 */
  const 绘制果冻球 = (ctx: any, _shape: Konva.Shape) => {
    const c = ctx._context as CanvasRenderingContext2D;
    const r = radiusRef.current;
    const color = colorRef.current;
    const 变形 = 取当前形变();
    const 运动 = 取运动状态();
    const active = selectedRef.current || sourceRef.current;

    if (!变形) {
      const 精灵 = 取精灵(r, color);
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
      const 光移 = sheenShiftRef.current;
      c.save();
      c.globalAlpha = sheenOpacityRef.current;
      c.drawImage(精灵.sheen, -r + 光移.x * r, -r + 光移.y * r, r * 2, r * 2);
      c.restore();

      // 选中 / 连线起点：细环高亮
      if (active) {
        c.save();
        c.beginPath();
        c.arc(0, 0, r + 7, 0, Math.PI * 2);
        c.strokeStyle = sourceRef.current ? '#0a84ff' : 'rgba(10,132,255,0.9)';
        c.lineWidth = 2;
        c.shadowColor = 'rgba(10,132,255,0.45)';
        c.shadowBlur = 12;
        c.stroke();
        c.restore();
      }
      c.restore();
      c.restore();
      return;
    }

    // 以下为接触压扁 / 回弹时的绘制：裁剪到变形轮廓 + 贴球体精灵，保持果冻形变质感
    const pts = 生成轮廓点(r, 变形, 运动);
    const 轮廓路径 = 构建轮廓路径(pts);
    let 最大半径 = r;
    for (let i = 0; i < pts.length; i++) {
      const rad = Math.hypot(pts[i][0], pts[i][1]);
      if (rad > 最大半径) 最大半径 = rad;
    }
    const 贴图边长 = 最大半径 * 2;
    const 精灵 = 取精灵(r, color);

    c.save();

    // 投影：柔和偏冷灰的椭圆影
    c.drawImage(精灵.shadow, -r * 1.25, -r * 1.25, r * 2.5, r * 2.5);

    // 果冻本体（裁剪到变形轮廓内）
    c.save();
    c.clip(轮廓路径);
    c.drawImage(精灵.body, -贴图边长 / 2, -贴图边长 / 2, 贴图边长, 贴图边长);
    const 光移 = sheenShiftRef.current;
    c.save();
    c.globalAlpha = sheenOpacityRef.current;
    c.drawImage(
      精灵.sheen,
      -贴图边长 / 2 + 光移.x * r,
      -贴图边长 / 2 + 光移.y * r,
      贴图边长,
      贴图边长
    );
    c.restore();
    c.restore(); // 结束裁剪

    // 沿变形轮廓的分段边缘光（左上亮、右下压深），替代整圈均匀白描边
    const 轮廓边光 = c.createLinearGradient(-最大半径, -最大半径, 最大半径, 最大半径);
    轮廓边光.addColorStop(0, 'rgba(255,255,255,0.62)');
    轮廓边光.addColorStop(0.45, 'rgba(255,255,255,0.16)');
    轮廓边光.addColorStop(1, mixRgba(color, [8, 12, 30], 0.58, 0.34));
    c.strokeStyle = 轮廓边光;
    c.lineWidth = Math.max(1.2, r * 0.03);
    c.stroke(轮廓路径);

    // 选中 / 连线起点：沿变形轮廓的细环高亮
    if (active) {
      c.save();
      const 高亮路径 = 构建轮廓路径(生成轮廓点(r + 7, 变形, 运动));
      c.strokeStyle = sourceRef.current ? '#0a84ff' : 'rgba(10,132,255,0.9)';
      c.lineWidth = 2;
      c.shadowColor = 'rgba(10,132,255,0.45)';
      c.shadowBlur = 12;
      c.stroke(高亮路径);
      c.restore();
    }

    c.restore();
  };

  /** 命中区域：随轮廓适当放宽一点，保证拖拽好抓 */
  const 命中区域 = (ctx: Konva.Context, shape: Konva.Shape) => {
    ctx.beginPath();
    ctx.arc(0, 0, radiusRef.current + 3, 0, Math.PI * 2, false);
    ctx.closePath();
    ctx.fillStrokeShape(shape);
  };

  /** 球体自身的视觉动画：由画布主循环按绘制节奏调用（空闲 30fps / 交互 60fps） */
  function 运行动画(gx: number, gy: number, now: number) {
    const group = groupRef.current;
    if (!group) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - 上次帧时Ref.current) / 1000));
    上次帧时Ref.current = now;
    const t = now / 1000;
    const phase = phaseRef.current ?? 0;
    const rNow = radiusRef.current;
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
        ? Math.min(0.22 * rNow, 挤压.depth * 形变)
        : 0;
      if (挤压 && drive > 0.2) {
        果冻.nx = 挤压.nx;
        果冻.ny = 挤压.ny;
      }
      const 弹簧刚度 = 150 + (1 - 形变) * 160;
      const 弹簧阻尼 = 12 + (1 - 形变) * 8;
      果冻.vel += ((drive - 果冻.amp) * 弹簧刚度 - 果冻.vel * 弹簧阻尼) * dt;
      果冻.amp += 果冻.vel * dt;
      果冻.amp = Math.max(-0.08 * rNow, Math.min(0.22 * rNow, 果冻.amp));
      if (drive === 0 && Math.abs(果冻.amp) < 0.03 && Math.abs(果冻.vel) < 0.2) {
        果冻.amp = 0;
        果冻.vel = 0;
      }

      // —— 静止时的呼吸漂浮：轻微非等比缩放 + 小幅摇摆 ——
      const idleFactor = hoveredRef.current || 拖拽 ? 0 : 1;
      const idleX = 0.025 * Math.sin(t * 1.1 + phase) * idleFactor;
      const idleY = -0.02 * Math.sin(t * 1.1 + phase + 0.55) * idleFactor;
      const rot = 1.4 * Math.sin(t * 0.8 + phase) * idleFactor;
      const 出生 = 取出生成缩放(now);
      group.scaleX((1 + idleX) * 出生.x);
      group.scaleY((1 + idleY) * 出生.y);
      group.rotation(rot);

      // 高光呼吸：透明度与位置都轻微浮动，避免高光像固定贴图
      const breath = 0.5 + 0.5 * Math.sin(t * 1.1 + phase);
      sheenOpacityRef.current = 0.3 + 0.16 * breath;
      const 光移 = sheenShiftRef.current;
      光移.x = -0.022 * Math.sin(t * 1.1 + phase + 0.5) * idleFactor;
      光移.y = -0.016 * Math.cos(t * 1.1 + phase) * idleFactor;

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

      // ===== 运动方向前方的“风”：几缕很淡的短气流线 =====
      const windTarget = 拖拽 ? Math.min(1, Math.max(0, (speed - 120) / 600)) : 0;
      windStrengthRef.current += (windTarget - windStrengthRef.current) * (1 - Math.exp(-dt * 9));
      const wind = windStrengthRef.current;
      const windSeeds = windSeedsRef.current!;
      for (let i = 0; i < WIND_COUNT; i++) {
        const line = windRefs.current[i];
        if (!line) continue;
        if (wind < 0.02) {
          line.opacity(0);
          continue;
        }
        const seed = windSeeds[i];
        const flow = (t * 1.7 + seed.phase) % 1;
        const dist = rNow * (0.85 - 1.7 * flow);
        const latPx = seed.side * seed.lat * rNow;
        const px = gx + m.nx * dist - m.ny * latPx;
        const py = gy + m.ny * dist + m.nx * latPx;
        const len = rNow * seed.len * (0.6 + 0.6 * flow);
        line.points([px, py, px + m.nx * len, py + m.ny * len]);
        line.opacity(wind * 0.42 * Math.sin(Math.PI * flow));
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
    if (connectMode || editing) return;
    e.cancelBubble = true;
    groupRef.current?.moveToTop();
    onSelect(node.id);
    onPointerDown(node.id);
  };

  const handleTouchStart = (e: KonvaEventObject<TouchEvent>) => {
    if (connectMode || editing) return;
    e.cancelBubble = true;
    groupRef.current?.moveToTop();
    onSelect(node.id);
    onPointerDown(node.id);
  };

  const r = node.radius;

  // —— 球内文字：优先显示 AI 提取的关键词，未提取或原文已变时降级显示原文；关键词按整词折行 ——
  // 字号、行高、字距、换行宽度全部按球体半径等比缩放：小球字小、大球字大，排版比例保持一致
  const 有关键词 = !!node.keywords?.length && node.keywordsFor === node.text;
  const 标签宽 = Math.max(8, Math.round(r * 1.68));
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
  const { fill: 标签色, 浅色: 浅色字 } = 球内文字色(node.color);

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
          {/* 移动方向前方的风（很淡的短气流线） */}
          {Array.from({ length: WIND_COUNT }).map((_, i) => (
            <Line
              key={`wind-${i}`}
              ref={(el) => {
                windRefs.current[i] = el;
              }}
              points={[0, 0, 0, 0]}
              stroke={mixRgba(node.color, [255, 255, 255], 0.55, 1)}
              strokeWidth={1.4}
              lineCap="round"
              opacity={0}
              listening={false}
            />
          ))}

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
          if (connectMode) onSelect(node.id);
        }}
        onTap={(e) => {
          e.cancelBubble = true;
          if (connectMode) onSelect(node.id);
        }}
        onDblClick={(e) => {
          e.cancelBubble = true;
          if (!connectMode) onStartEdit(node.id);
        }}
      >
        {/* 可形变的果冻球体 */}
        <Shape sceneFunc={绘制果冻球} hitFunc={命中区域} />

        {/* 球内文字：AI 关键词（未提取时降级为原文），居中最多两行 */}
        <Text
          ref={labelRef}
          x={-标签宽 / 2}
          y={-标签高 / 2}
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
          shadowOffsetY={浅色字 ? Math.max(0.6, 标签字号 * 0.07) : 0}
          opacity={editing ? 0 : 1}
          listening={false}
          wrap="word"
          ellipsis
        />
      </Group>
    </>
  );
}

/** 位置通过命令式接口更新，比较时忽略 node.x / node.y，避免低频位置同步触发所有球重渲染 */
function 属性相同(prev: Props, next: Props) {
  return (
    prev.node.id === next.node.id &&
    prev.node.text === next.node.text &&
    prev.node.color === next.node.color &&
    prev.node.radius === next.node.radius &&
    prev.node.keywords === next.node.keywords &&
    prev.node.keywordsFor === next.node.keywordsFor &&
    prev.selected === next.selected &&
    prev.isSource === next.isSource &&
    prev.connectMode === next.connectMode &&
    prev.editing === next.editing &&
    prev.hovered === next.hovered &&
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
