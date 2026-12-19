import { useState, useRef, useEffect } from 'react';
import { useMindStore } from '../store/useMindStore';
import { askAI, stripProposalBlock } from '../services/ai';
import { 星体编号, type AIMode, type AIScope, type IdeaNode } from '../types';

/** 下拉框优先显示有效关键词，没有关键词时退回球名 */
function 球显示名(node: IdeaNode): string {
  const 有关键词 = !!node.keywords?.length && node.keywordsFor === node.text;
  return 有关键词 ? node.keywords!.join(' · ') : node.text;
}

const 方式列表: { key: AIMode; label: string; hint: string }[] = [
  { key: 'diverge', label: '思维发散', hint: '打开思路，生成多个新方向' },
  { key: 'expand', label: '拓展思考', hint: '围绕当前范围深入分析、补充关联' },
  { key: 'qa', label: '向 AI 提问', hint: '直接回答你的问题，不生成画布建议' },
];

export default function AIPanel() {
  const chat = useMindStore((s) => s.chat);
  const aiThinking = useMindStore((s) => s.aiThinking);
  const config = useMindStore((s) => s.config);
  const setConfig = useMindStore((s) => s.setConfig);
  const addChat = useMindStore((s) => s.addChat);
  const clearChat = useMindStore((s) => s.clearChat);
  const setAIThinking = useMindStore((s) => s.setAIThinking);
  const addNode = useMindStore((s) => s.addNode);
  const addEdge = useMindStore((s) => s.addEdge);
  const selectedId = useMindStore((s) => s.selectedId);
  const nodes = useMindStore((s) => s.nodes);
  const [input, setInput] = useState('');
  const [方式, set方式] = useState<AIMode>('diverge');
  const [范围, set范围] = useState<AIScope>('canvas');
  const [目标节点Id, set目标节点Id] = useState<string | null>(null);
  const [节点下拉展开, set节点下拉展开] = useState(false);
  const 节点下拉Ref = useRef<HTMLDivElement>(null);
  const [showConfig, setShowConfig] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chat, aiThinking]);

  useEffect(() => {
    if (!节点下拉展开) return;
    const 关闭 = (e: MouseEvent) => {
      if (节点下拉Ref.current && !节点下拉Ref.current.contains(e.target as Node)) {
        set节点下拉展开(false);
      }
    };
    const 按键 = (e: KeyboardEvent) => {
      if (e.key === 'Escape') set节点下拉展开(false);
    };
    window.addEventListener('mousedown', 关闭);
    window.addEventListener('keydown', 按键);
    return () => {
      window.removeEventListener('mousedown', 关闭);
      window.removeEventListener('keydown', 按键);
    };
  }, [节点下拉展开]);

  // 单球范围：下拉框选中的球；未选过时优先用画布当前选中球，再退回第一个球
  const 当前目标 = 范围 === 'node'
    ? nodes.find((n) => n.id === 目标节点Id) ?? nodes.find((n) => n.id === selectedId) ?? nodes[0]
    : undefined;
  const 所有id = nodes.map((n) => n.id);
  const 选项标签 = (n: IdeaNode) => `${星体编号(n.id, 所有id)} · ${球显示名(n)}`;

  const 发送 = async (text?: string) => {
    const content = (text ?? input).trim();
    if (!content || aiThinking) return;
    if (范围 === 'node' && !当前目标) {
      setError('画布上没有可选的球体，请先新建想法或切换为整张画布');
      return;
    }
    if (!config.apiKey) {
      setError('请先在设置中填入 API Key');
      setShowConfig(true);
      return;
    }
    setError('');
    addChat({ role: 'user', content });
    setInput('');
    setAIThinking(true);
    try {
      const result = await askAI(content, { mode: 方式, scope: 范围, nodeId: 当前目标?.id });
      addChat({ role: 'assistant', content: result.text });
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      const hint = /failed to fetch|networkerror|load failed/i.test(msg)
        ? '（可能是网络问题或接口不允许跨域，请检查 Base URL 和网络）'
        : '';
      setError(`AI 请求失败：${msg}${hint}`);
    } finally {
      setAIThinking(false);
    }
  };

  const 应用最新建议 = () => {
    const last = [...chat].reverse().find(
      (m) => m.role === 'assistant' && /```json/i.test(m.content)
    );
    if (!last) return;
    const jsonMatch = last.content.match(/```json\s*([\s\S]*?)```/i);
    if (!jsonMatch) { setError('最新回复中没有可应用的建议'); return; }
    try {
      const proposal = JSON.parse(jsonMatch[1]);
      const 现有节点 = useMindStore.getState().nodes;
      const idMap: Record<string, string> = {};
      for (const idea of proposal.newIdeas ?? []) {
        const newId = addNode({ text: idea.text, kind: 'ai' });
        idMap[idea.text] = newId;
        for (const target of idea.connectTo ?? []) {
          if (现有节点.some((n) => n.id === target)) addEdge(target, newId);
        }
      }
      setError(`已添加 ${(proposal.newIdeas ?? []).length} 个新想法到画布`);
      setTimeout(() => setError(''), 3000);
    } catch {
      setError('建议格式解析失败');
    }
  };

  const 有建议 = chat.some((m) => m.role === 'assistant' && /```json/i.test(m.content));

  return (
    <div className="panel ai-panel">
      <div className="panel-title ai-title">
        <span>AI 助手</span>
        <div className="title-actions">
          <button className="icon-btn" onClick={() => setShowConfig((v) => !v)}>设置</button>
          <button className="icon-btn" onClick={clearChat}>清空对话</button>
        </div>
      </div>

      {showConfig && (
        <div className="config-box">
          <label className="field-label">接口地址 Base URL</label>
          <input className="field-input small" value={config.baseUrl}
            onChange={(e) => setConfig({ ...config, baseUrl: e.target.value })} />
          <label className="field-label">API Key</label>
          <input className="field-input small" type="password" value={config.apiKey}
            placeholder="sk-..."
            onChange={(e) => setConfig({ ...config, apiKey: e.target.value })} />
          <label className="field-label">模型名称</label>
          <input className="field-input small" value={config.model}
            onChange={(e) => setConfig({ ...config, model: e.target.value })} />
          <p className="config-tip">
            默认使用 OpenRouter 的免费 DeepSeek 模型；也支持 DeepSeek 官方等 OpenAI 兼容接口
          </p>
          <button className="btn btn-ghost" onClick={() => setShowConfig(false)}>完成</button>
        </div>
      )}

      <div className="ai-controls">
        <div className="ai-control-label">提问方式</div>
        <div className="ai-choice-row">
          {方式列表.map((m) => (
            <button
              key={m.key}
              className={`ai-choice ${方式 === m.key ? 'active' : ''}`}
              title={m.hint}
              onClick={() => set方式(m.key)}
            >
              {m.label}
            </button>
          ))}
        </div>
        <div className="ai-control-label">作用范围</div>
        <div className="ai-choice-row">
          <button
            className={`ai-choice ${范围 === 'node' ? 'active' : ''}`}
            title="只让 AI 看当前选中的球及其直接关联"
            onClick={() => set范围('node')}
          >
            单个球体
          </button>
          <button
            className={`ai-choice ${范围 === 'canvas' ? 'active' : ''}`}
            title="让 AI 阅读整张画布的所有想法和连线"
            onClick={() => set范围('canvas')}
          >
            整张画布
          </button>
        </div>
        {范围 === 'node' && (
          <div className="ai-node-picker" ref={节点下拉Ref}>
            <button
              type="button"
              className={`ai-node-select-btn ${节点下拉展开 ? 'open' : ''}`}
              aria-haspopup="listbox"
              aria-expanded={节点下拉展开}
              onClick={() => set节点下拉展开((v) => !v)}
            >
              <span
                className="ai-node-dot"
                style={{ background: 当前目标?.color ?? 'transparent' }}
                aria-hidden="true"
              />
              <span className="ai-node-select-text">
                {当前目标 ? 选项标签(当前目标) : '选择要提问的球体'}
              </span>
              <span className="ai-node-chevron" aria-hidden="true">⌄</span>
            </button>
            {节点下拉展开 && (
              <div className="ai-node-menu" role="listbox" aria-label="选择要提问的球体">
                {nodes.length === 0 && <div className="ai-node-empty">暂无球体</div>}
                {nodes.map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    role="option"
                    aria-selected={当前目标?.id === n.id}
                    className={`ai-node-option ${当前目标?.id === n.id ? 'active' : ''}`}
                    onClick={() => {
                      set目标节点Id(n.id);
                      set节点下拉展开(false);
                    }}
                  >
                    <span className="ai-node-dot" style={{ background: n.color }} aria-hidden="true" />
                    <span className="ai-node-option-text">{选项标签(n)}</span>
                    <span className="ai-node-option-original">{n.text}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="ai-scope-tip">
              {当前目标
                ? `当前球体：${当前目标.text} · ${星体编号(当前目标.id, 所有id)}`
                : '画布上暂无球体'}
            </div>
          </div>
        )}
      </div>

      <div className="chat-list">
        {chat.length === 0 && (
          <div className="chat-welcome">
            <h3>让 AI 看看这张画布</h3>
            <p>它会读取全部想法和连线，给出分析与补充。</p>
            <button className="suggest-chip" onClick={() => 发送('分析一下这张画布，指出不完善的地方')}>分析画布的问题</button>
            <button className="suggest-chip" onClick={() => 发送('提出几个能拓展思路的新想法')}>拓展几个新方向</button>
            <button className="suggest-chip" onClick={() => 发送('这些想法之间有没有矛盾或遗漏？')}>找矛盾与遗漏</button>
          </div>
        )}
        {chat.map((m, i) => (
          <div key={i} className={`chat-msg ${m.role}`}>
            <div className="msg-role">{m.role === 'user' ? '我' : 'AI'}</div>
            <div className="msg-body">{stripProposalBlock(m.content)}</div>
          </div>
        ))}
        {aiThinking && (
          <div className="chat-msg assistant">
            <div className="msg-role">AI</div>
            <div className="msg-body thinking">正在阅读画布<span className="dots">...</span></div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {有建议 && (
        <button className="apply-btn" onClick={应用最新建议}>将建议添加到画布</button>
      )}

      {error && <div className="error-tip">{error}</div>}

      <div className="chat-input-row">
        <textarea
          className="chat-input"
          placeholder="和 AI 聊聊你的想法..."
          value={input}
          rows={2}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); 发送(); }
          }}
        />
        <button
          className="send-btn"
          onClick={() => 发送()}
          disabled={aiThinking || (范围 === 'node' && !当前目标)}
        >
          发送
        </button>
      </div>
    </div>
  );
}
