import { useMindStore } from '../store/useMindStore';
import { MAX_RADIUS, PALETTE, 星体编号 } from '../types';
import { 提取单个节点关键词 } from '../services/keywords';

export default function DetailPanel() {
  const nodes = useMindStore((s) => s.nodes);
  const edges = useMindStore((s) => s.edges);
  const selectedId = useMindStore((s) => s.selectedId);
  const hasApiKey = useMindStore((s) => !!s.config.apiKey.trim());
  const updateNode = useMindStore((s) => s.updateNode);
  const removeNode = useMindStore((s) => s.removeNode);
  const addNode = useMindStore((s) => s.addNode);
  const node = nodes.find((n) => n.id === selectedId);

  if (!node) {
    return (
      <div className="panel detail-panel">
        <div className="panel-title">想法详情</div>
        <div className="empty-state">
          <p>选中一个想法球<br />查看和编辑它的内容</p>
          <button className="btn btn-ghost" onClick={() => addNode()}>新增想法</button>
        </div>
      </div>
    );
  }

  const 关联数 = edges.filter((e) => e.from === node.id || e.to === node.id).length;
  const 关系列表 = edges
    .filter((e) => e.from === node.id || e.to === node.id)
    .map((e) => {
      const otherId = e.from === node.id ? e.to : e.from;
      const other = nodes.find((n) => n.id === otherId);
      return { id: e.id, text: other?.text ?? '未知', label: e.label };
    });
  const 当前关键词 =
    node.keywords?.length && node.keywordsFor === node.text ? node.keywords : [];

  return (
    <div className="panel detail-panel">
      <div className="panel-title">
        想法详情
        <span className="badge">
          {node.kind === 'core' ? '主思想球' : node.kind === 'ai' ? 'AI 生成' : '我的想法'}
        </span>
      </div>

      <label className="field-label">内容</label>
      <textarea
        className="field-input"
        value={node.text}
        rows={4}
        onChange={(e) => updateNode(node.id, { text: e.target.value })}
      />

      <label className="field-label">球内关键词</label>
      <div className="keyword-row">
        {当前关键词.length > 0 ? (
          <div className="keyword-list">
            {当前关键词.map((k, i) => (
              <span key={`${k}-${i}`} className="keyword-chip">{k}</span>
            ))}
          </div>
        ) : (
          <span className="keyword-empty">
            {node.text.trim() ? '尚未提取，球内暂显示原文' : '输入内容后自动提取'}
          </span>
        )}
        <button
          className="btn btn-ghost keyword-refresh"
          disabled={!hasApiKey || !node.text.trim()}
          title={
            hasApiKey
              ? '调用 AI 重新提取球内关键词'
              : '请先在下方 AI 助手的「设置」中填写 OpenRouter API Key（免费）'
          }
          onClick={() => 提取单个节点关键词(node.id)}
        >
          重新提取
        </button>
      </div>

      <label className="field-label">颜色</label>
      <div className="color-row">
        {!PALETTE.includes(node.color.toLowerCase()) && (
          <button
            key="当前颜色"
            className="color-dot active"
            style={{ background: node.color }}
            title="当前颜色（旧配色）"
            aria-label="当前颜色"
            onClick={() => updateNode(node.id, { color: node.color })}
          />
        )}
        {PALETTE.map((c) => (
          <button
            key={c}
            className={`color-dot ${node.color.toLowerCase() === c ? 'active' : ''}`}
            style={{ background: c }}
            title={c}
            aria-label={`颜色 ${c}`}
            onClick={() => updateNode(node.id, { color: c })}
          />
        ))}
      </div>

      <label className="field-label">球体大小 · {node.radius}px</label>
      <input
        type="range"
        min={28}
        max={MAX_RADIUS}
        value={node.radius}
        onChange={(e) => updateNode(node.id, { radius: Number(e.target.value) })}
        className="slider"
      />

      <div className="divider" />
      <div className="meta-row"><span>星体编号</span><span>{星体编号(node.id, nodes.map((n) => n.id))}</span></div>
      <div className="meta-row"><span>连线关系</span><span>{关联数} 个</span></div>
      <div className="relation-list">
        {关系列表.length === 0 && <p className="muted">暂无关联</p>}
        {关系列表.map((r) => (
          <div key={r.id} className="relation-item">{r.text}</div>
        ))}
      </div>

      {node.kind === 'core' ? (
        <button className="btn btn-danger" disabled title="主思想球会一直存在，无法删除">
          主思想球不可删除
        </button>
      ) : (
        <button className="btn btn-danger" onClick={() => removeNode(node.id)}>
          删除这个想法
        </button>
      )}
    </div>
  );
}
