# MindSphere · 思维宇宙

基于 AI 的思维辅助网站（毕设）。以「想法球 + 关系连线」的画布为主要交互，AI 会读取整张画布，指出问题、提出新想法，也可以自由聊天。

## 技术栈

- Vite + React 18 + TypeScript
- Konva / react-konva（画布渲染与拖拽）
- Zustand（状态管理）
- OpenAI 兼容 Chat API（AI 接入，浏览器直连）

## 快速开始

### 1. 安装 Node.js

下载并安装 Node.js LTS：https://nodejs.org/
安装后打开 PowerShell 确认：

```powershell
node -v     # 例如 v26.15.0
npm -v      # 例如 11.21.3
```

### 2. 安装依赖

```powershell
cd D:\mind-sphere
npm install
```

> 国内网络慢的话，可先设置镜像：
> `npm config set registry https://registry.npmmirror.com`

### 3. 启动网站

```powershell
npm run dev
```

终端会显示本地地址（默认 http://localhost:5173），浏览器会自动打开。

### 4. 生产构建（可选）

```powershell
npm run build
```

构建产物在 `dist/` 目录，是纯静态文件，可以直接部署到任意静态托管（如 GitHub Pages、Vercel、Netlify 或自己的服务器）。

## 配置 AI

1. 打开页面右侧 AI 面板，点击右上角的 **⚙ 设置**
2. 填入三项信息（以 DeepSeek 为例）：
   - **Base URL**：`https://api.deepseek.com/v1`
   - **API Key**：你在平台申请的密钥
   - **模型名称**：`deepseek-chat`
3. 点击「完成」即可开始对话

常见服务商配置：

| 服务商 | Base URL | 模型 |
|--------|----------|------|
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `glm-4-flash` |
| 通义千问 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |

配置保存在浏览器 localStorage 中，刷新后仍然有效。

### 如果提示跨域（CORS）错误

本项目已内置本地代理（`vite.config.ts`）。开发时若某个接口不允许浏览器直连，可在 AI 设置里把 Base URL 改为 `/proxy/<名称>/v1`：

- OpenAI：`/proxy/openai/v1`
- DeepSeek：`/proxy/deepseek/v1`
- 通义千问：`/proxy/dashscope/compatible-mode/v1`
- 智谱：`/proxy/zhipu/api/paas/v4`

> 注意：本地代理只在 `npm run dev` 时生效；部署到线上后需要自行配置反向代理，或使用允许跨域的接口。

## 使用说明

- **新增想法**：点顶部「＋ 新想法」，或双击画布空白处
- **改名**：双击想法球
- **移动**：直接拖动想法球
- **删除**：选中球后按 `Delete`，或在右侧详情面板点删除
- **连线**：点「⤳ 连线」，依次点击两个球建立关系；`Esc` 退出
- **编辑详情**：选中球后在右侧面板改内容、颜色、大小
- **AI 分析**：在右侧 AI 面板输入问题，或点快捷提示；回复中的新想法可一键「添加到画布」
- **自动保存**：画布会自动保存到浏览器本地，刷新或重开页面后依然保留
- **导出 / 导入**：顶部「↓ 导出」把当前画布存成 JSON 备份；「↑ 导入」从 JSON 文件恢复画布（会先确认是否覆盖）

## 项目结构

```
mind-sphere/
├── index.html
├── vite.config.ts
├── src/
│   ├── components/
│   │   ├── IdeaCanvas.tsx   # 画布：球、连线、拖拽
│   │   ├── DetailPanel.tsx  # 想法详情编辑
│   │   └── AIPanel.tsx      # AI 对话与建议应用
│   ├── services/ai.ts       # AI 调用与画布序列化
│   ├── store/useMindStore.ts# 全局状态
│   ├── App.tsx
│   ├── main.tsx
│   ├── index.css
│   └── types.ts
└── README.md
```
