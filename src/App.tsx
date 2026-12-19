import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import IdeaCanvas, { type IdeaCanvasHandle, type 连线方式 } from './components/IdeaCanvas';
import DetailPanel from './components/DetailPanel';
import AIPanel from './components/AIPanel';
import { useMindStore } from './store/useMindStore';
import { 构建导出文件, 解析画布数据 } from './services/storage';
import { 初始化关键词提取 } from './services/keywords';

export default function App() {
  const 想法数量 = useMindStore((s) => s.nodes.length);
  const 连线数量 = useMindStore((s) => s.edges.length);
  const theme = useMindStore((s) => s.theme);
  const toggleTheme = useMindStore((s) => s.toggleTheme);
  const addNode = useMindStore((s) => s.addNode);
  const importCanvas = useMindStore((s) => s.importCanvas);
  const clearCanvas = useMindStore((s) => s.clearCanvas);
  const [连线模式, set连线模式] = useState<连线方式>('off');
  const 结束连线 = useCallback(() => set连线模式('off'), []);
  const [尺寸, set尺寸] = useState({ width: 900, height: 700 });
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const 画布Ref = useRef<IdeaCanvasHandle>(null);
  const 导入输入Ref = useRef<HTMLInputElement>(null);

  const 导出画布 = () => {
    const { nodes, edges } = useMindStore.getState();
    const data = 构建导出文件(nodes, edges);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    a.href = url;
    a.download = `mindsphere-${ts}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const 选择导入文件 = () => 导入输入Ref.current?.click();

  // 顶部「新想法」始终落在当前视野正中央；双击空白仍按指针位置创建
  const 居中新建想法 = () => {
    const 中心 = 画布Ref.current?.取中心世界坐标();
    addNode(中心 ? { x: 中心.x, y: 中心.y } : undefined);
  };

  const 处理导入文件 = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // 允许重复选择同一个文件
    if (!file) return;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      const 画布 = 解析画布数据(data);
      if (!画布) throw new Error('文件不是有效的画布数据');
      if (useMindStore.getState().nodes.length > 0 && !window.confirm(`导入将覆盖当前画布（当前 ${useMindStore.getState().nodes.length} 个想法），是否继续？`)) {
        return;
      }
      importCanvas(画布.nodes, 画布.edges);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      window.alert(`导入失败：${msg}`);
    }
  };

  const 清空画布 = () => {
    const { nodes, edges } = useMindStore.getState();
    const 普通想法数 = nodes.filter((n) => n.kind !== 'core').length;
    if (普通想法数 === 0 && edges.length === 0) return;
    if (!window.confirm(
      `确定清空画布吗？将删除 ${普通想法数} 个想法和 ${edges.length} 条连线，仅保留主思想球，且无法撤销。`
    )) return;
    clearCanvas();
    set连线模式('off');
  };

  useEffect(() => 初始化关键词提取(), []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    const el = canvasHostRef.current;
    if (!el) return;
    const update = () => set尺寸({ width: el.clientWidth, height: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <>
      <div className="theme-backdrop" aria-hidden="true" />
      <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" />
          <span className="brand-name">MindSphere</span>
          <span className="brand-sub">思维宇宙</span>
        </div>
        <div className="topbar-stats">
          <span>{想法数量} 个想法</span>
          <span className="dot-sep">·</span>
          <span>{连线数量} 条连线</span>
        </div>
        <div className="toolbar">
          <button
            className="btn btn-ghost"
            onClick={toggleTheme}
            title={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
            aria-label={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
          >
            {theme === 'dark' ? '浅色' : '深色'}
          </button>
          <button className="btn btn-primary" onClick={居中新建想法}>新想法</button>
          <button
            className={`btn ${连线模式 === 'single' ? 'btn-active' : 'btn-ghost'}`}
            onClick={() => set连线模式((v) => (v === 'single' ? 'off' : 'single'))}
            title="点击两个球建立一条连线后自动退出"
          >
            {连线模式 === 'single' ? '退出单次' : '单次连线'}
          </button>
          <button
            className={`btn ${连线模式 === 'continuous' ? 'btn-active' : 'btn-ghost'}`}
            onClick={() => set连线模式((v) => (v === 'continuous' ? 'off' : 'continuous'))}
            title="可连续建立多条连线，Esc 退出"
          >
            {连线模式 === 'continuous' ? '退出连续' : '连续连线'}
          </button>
          <button className="btn btn-ghost" onClick={导出画布} title="把当前画布导出为 JSON 文件">
            导出
          </button>
          <button className="btn btn-ghost" onClick={选择导入文件} title="从 JSON 文件导入画布">
            导入
          </button>
          <button
            className="btn btn-ghost btn-clear"
            onClick={清空画布}
            title="删除所有想法和连线（不可撤销）"
          >
            清空画布
          </button>
          <input
            ref={导入输入Ref}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={处理导入文件}
          />
        </div>
      </header>

      <div className="workspace">
        <main className="canvas-host" ref={canvasHostRef}>
          <IdeaCanvas
            ref={画布Ref}
            舞台尺寸={尺寸}
            连线模式={连线模式}
            on结束连线={结束连线}
          />
        </main>
        <aside className="side-panel">
          <DetailPanel />
          <AIPanel />
        </aside>
      </div>
      </div>
    </>
  );
}
