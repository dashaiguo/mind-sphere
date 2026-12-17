import { useState, useRef, useEffect } from 'react';
import { useMindStore } from '../store/useMindStore';
import { askAI, stripProposalBlock } from '../services/ai';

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
  const [input, setInput] = useState('');
  const [showConfig, setShowConfig] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chat, aiThinking]);

  const 发送 = async (text?: string) => {
    const content = (text ?? input).trim();
    if (!content || aiThinking) return;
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
      const result = await askAI(content);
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
    const last = [...chat].reverse().find((m) => m.role === 'assistant');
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

      {chat.some((m) => m.role === 'assistant') && (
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
        <button className="send-btn" onClick={() => 发送()} disabled={aiThinking}>发送</button>
      </div>
    </div>
  );
}
