# Atoms Demo

一个可运行的 [Atoms](https://atoms.dev) 风格 Demo：用自然语言描述想法，由 **AI 智能体团队**（Mike · Emma · Bob · Alex）规划、设计、编写并校验代码，生成的应用在右侧**实时可视化预览**，可以持续对话迭代、回滚版本、并行竞速，并一键发布为公开链接。

> 在线体验：`<部署后填写 Render 链接>`　·　无需注册，打开即用（匿名身份保存在浏览器 Cookie 中）

---

## 功能一览

| 能力 | 说明 | 对应 Atoms 文档 |
|---|---|---|
| **多智能体协作（Team 模式）** | Mike 写任务简报 → @Emma 产出 PRD → @Bob 产出技术设计 → @Alex 编码实现；每位成员带身份标签发言，并显示交接关系 | Meet and use agents / Project chat |
| **Engineer 模式** | 只由工程师 Alex 直接动手，更快、更省额度 | Understand Engineer and Team modes |
| **过程透明** | Alex 的每次回复都带“已处理 N 个步骤”卡片：过程旁白、创建/编辑/读取/删除文件、自动校验；点文件名可以跳到代码 | Project chat（Processed N steps） |
| **实时代码流** | 写文件时代码逐字流入「代码」标签页，自动跟随正在写入的文件 | Code and files |
| **可视化预览** | 沙箱 iframe 实时运行生成的应用，可切换桌面/手机视图、刷新、在新标签页打开 | Preview |
| **持续迭代** | 继续对话描述差异，Alex 用 `edit_file` 精准增量修改，每次生成新的 Version 卡片 | Project chat（follow-ups） |
| **版本历史** | 预览任意历史版本、一键恢复；恢复会生成新版本，不丢失任何历史 | View and restore previous versions |
| **自动校验** | Alex 调用 `finish` 时，服务端先做静态检查（入口文件、本地引用、JS/内联脚本语法），再在无头 Chrome 里真实加载应用，捕获未捕获异常、控制台错误和缺失文件；有问题就把错误交回 Alex 修复 | Check that your website works |
| **Agent 自测**（亮点） | Alex 可以调用 `test_app`，在服务端的无头 Chrome 里打开应用并执行点击、输入、按键等操作，拿回运行错误、页面可见文字、可交互元素、localStorage 和手机端横向溢出情况，用来验证核心流程真的能用 | — |
| **问题报告 + Resolve**（延展） | 预览里的运行时错误会被探针捕获，左下角弹出问题报告，点 Resolve 由 Alex 定位并修复 | Report an issue |
| **Race Mode**（延展） | 同一需求由 2～3 位工程师并行开发，可以「比设计方向」（极简 / 活力 / 深色），也可以「比模型」（如 Opus / Sonnet / Haiku 各做一版）；并排实时预览，选 “I'm loving this one” 作为 Version 1 | Compare approaches with Race Mode |
| **Plan 模式** | 打开 Plan 开关后，Mike 只规划、不写代码：信息不足时先提 1～3 个关键问题，然后给出结构化方案卡片（标题、概述、步骤）。用户可以批准、拒绝或继续回复修改方案，旧方案会标记为「已被替代」；批准后才按方案开始构建 | Plan mode |
| **选择元素** | 在预览中点「选择元素」，悬停时高亮，点击后元素会作为上下文附在消息上，Alex 只针对该元素修改 | Select elements in preview |
| **版本对比** | 版本卡片上的「改动」按钮可以查看该版本相对上一版本的逐行 diff，包括文件状态列表和增删行数 | Code and files（diff） |
| **消息排队** | 团队工作时，新消息会进入队列，可以编辑、删除、上移或「立即发送」（会停止当前任务）。队列保存在浏览器中，刷新后仍在，空闲时自动依次发送；发送失败会暂停队列 | Queue messages |
| **发布**（延展） | 生成稳定的公开链接 `/p/:slug`；当前版本更新后可以一键同步发布 | Publish your project |
| **应用数据云端持久化**（亮点） | 生成的应用照常使用 `localStorage`，平台在运行时自动把数据同步到服务端，所以刷新、换设备后数据都还在；预览数据和线上发布数据相互隔离 | Atoms Cloud（简化版） |
| **使用自己的 Key**（亮点） | 访客可以在「模型设置」里填自己的 Key（Anthropic、DeepSeek、通义千问、OpenAI 或任意兼容接口），先测试连接再保存。Key 只保存在浏览器里、随请求使用，服务端不存储；使用自带 Key 时不受每日额度限制。官方 Atoms 是由平台承担模型费用并按额度计费的，不支持自带 Key | — |
| **停止任务** | 随时停止，已完成的部分保留为版本 | Project chat（stop） |
| **额度与限流** | 每位访客每日有额度（Race 按候选数计），全局限制并发任务数，控制在线 Demo 的成本 | Plans and credits（简化版） |

## 架构

```
┌──────────────────────── Browser (React SPA) ────────────────────────┐
│  Home ── 输入想法 / 模式 / Race / 模板 / 我的项目                     │
│  Workspace ── Chat(消息·步骤·版本卡) │ Preview(iframe) │ Code │ Race  │
│        ▲ SSE: snapshot + 增量事件               ▲ postMessage(错误探针) │
└────────┼───────────────────────────────────────┼───────────────────────┘
         │ /api/*                                │ /preview/v/:id/*  /p/:slug/*
┌────────┴───────────────────── Node (Hono) ─────┴───────────────────────┐
│  Orchestrator ── Team: Mike → Emma → Bob → Alex │ Engineer: Alex       │
│                  Race: N × Alex 并行（不同设计方向/模型）                    │
│  Engineer loop ── tool use: write_file / edit_file / read_file /       │
│                   delete_file / finish(→ validate)                     │
│  LLM provider ── Anthropic (Claude) │ OpenAI 兼容 │ Mock（离线）         │
│  Event bus ── 内存发布订阅 + 节流持久化 → SSE                           │
│  App host ── 注入 localStorage 同步脚本 + 错误探针，CSP sandbox 隔离     │
│  SQLite (node:sqlite) ── projects / messages / versions / races /      │
│                          app_storage / usage                           │
└────────────────────────────────────────────────────────────────────────┘
```

### 关键设计与取舍

- **结构化工具调用，不解析文本**：Alex 通过 `write_file` / `edit_file`（search-replace）等工具改文件，不靠在文本里输出代码块再解析，稳定性和增量修改的精度都高得多。所有工具输入都先经过 zod 校验和路径规范化（禁止 `..`、隐藏文件），再执行。
- **任务在服务端运行，前端只订阅**：智能体任务在服务端后台运行，事件发布到内存总线并节流写入 SQLite。SSE 连接先订阅、再在同一事件循环里拍快照，所以刷新页面或断线重连都不会丢事件，也不会中断任务。
- **版本 = 文件快照**：每个版本完整保存所有文件的 JSON。生成的应用通常只有几十 KB，用快照换来零成本的预览和恢复，而且恢复从不改写历史。
- **生成的应用不需要构建步骤**：约束为静态 HTML/CSS/JS（允许 CDN 和 ES Module），生成完马上能预览和发布，不依赖沙箱编译服务。这是本 Demo 刻意控制的复杂度。
- **安全隔离**：预览和发布页都带 `Content-Security-Policy: sandbox`，运行在不透明源（opaque origin）上，生成的代码读不到本站 Cookie，也不能以访客身份调用 API。代价是沙箱里没有原生 `localStorage`，因此注入一个由服务端持久化的兼容实现（这也顺便实现了“数据云端持久化”）。
- **持久化：本地 SQLite 为主，Turso 做持久副本**：Render 免费实例没有持久磁盘，休眠或重新部署后本地文件会清空。配置 `TURSO_DATABASE_URL` 后，每条写语句先在本地执行，再按顺序批量异步同步到 Turso（同一行的连续整行更新会合并，比如流式消息、应用数据同步，以节省免费额度）。启动时如果本地库是空的，先从 Turso 恢复全部数据再开始服务。这样上层代码完全不用改，读写仍然是同步的本地 SQLite，速度不受网络影响。代价是进程崩溃时可能丢失最后约 1 秒的写入（正常停止会先写完），并且只能单实例运行。之所以能逐条重放，是因为所有 SQL 都是确定性的：ID 和时间戳都由 JS 生成后作为参数传入。
- **单进程 + SQLite**：使用 Node 24 内置的 `node:sqlite` 和原生 TypeScript 类型剥离，服务端不需要构建，也没有原生依赖，一个进程就能部署。横向扩展时需要换成 Postgres + Redis 发布订阅，这一层已经集中在 `db.ts` / `bus.ts`，替换成本可控。
- **模型可配置**：同一套智能体代码可以跑在 Claude、任意 OpenAI 兼容接口（DeepSeek、通义千问等）或离线 Mock 上。Claude 路径启用了 eager input streaming（代码逐字流出）、进度更新形式的 thinking、自动缓存和服务端拒答回退。如果网关不支持这些增强参数，会自动降级为基础参数重试。
- **平台 Key 可选**：服务端不配置任何 Key 也能上线，此时进入演示模式（Mock），访客填入自己的 Key 就能真实生成。自带 Key 按请求创建模型客户端，用完即丢，不写数据库也不进日志。为防止 SSRF，自定义 Base URL 只允许公网 https 地址。
- **Agent 自测与按需上下文**：自测在服务端的无头 Chrome 中进行。应用文件通过请求拦截直接提供，不需要额外起服务；其他请求只放行公网地址（会解析 DNS 后再检查），防止生成的代码借服务器访问内网。浏览器按需启动、空闲 60 秒后关闭，并发数可配置。上下文方面，小项目把全部文件放进提示词，一轮就能开工；超过预算（默认 6 万字符）时只放入口文件和小文件，其余只列出文件名和行数，由 Alex 用 `search_files` 和分段 `read_file` 按需读取，避免项目变大后撑爆上下文。
- **规划用快模型，编码用强模型**：Mike/Emma/Bob 默认用 `claude-haiku-5-5`，Alex 默认用 `claude-opus-5-5`，兼顾速度、成本和代码质量。

## 本地运行

要求 Node.js ≥ 22.18（推荐 24）。

```bash
npm install
cp .env.example .env        # 填入 ANTHROPIC_API_KEY，或 OPENAI_* ；都不填则自动使用离线 Mock
npm run dev                 # API :8787 + Vite :5173 → 打开 http://localhost:5173
```

生产模式：

```bash
npm run build && npm start  # http://localhost:8787
```

> 在中国大陆直连 Anthropic API 会返回 `403 Request not allowed`。如果本机有代理，在 `.env` 里加上 `NODE_USE_ENV_PROXY=1` 和 `HTTPS_PROXY=...`；也可以改用国内的 OpenAI 兼容模型（见 `.env.example`）。

## 部署（Render）

1. 把仓库推送到 GitHub。
2. Render → **New → Blueprint** → 选择仓库，Render 会读取 `render.yaml`，用 `Dockerfile` 构建镜像（内置 Chromium，用于 Agent 自测）。
3. 在环境变量里填 `ANTHROPIC_API_KEY`（或 `LLM_PROVIDER=openai` 加上 `OPENAI_*`）。
   - 数据持久化（免费方案强烈建议）：在 [Turso](https://turso.tech) 免费建一个数据库，把 `TURSO_DATABASE_URL`（`libsql://…`）和 `TURSO_AUTH_TOKEN` 填进环境变量。
4. 部署完成后访问 `https://<service>.onrender.com`。

`ANTHROPIC_API_KEY` 可以不填：不填时网站以演示模式运行，访客通过右上角的「模型设置」填入自己的 Key 即可真实生成，平台不产生任何模型费用。

没有 Chrome 的环境（比如不用 Docker、直接跑 Node）也能正常运行，只是会自动关闭自测，退回静态校验。

`render.yaml` 默认使用新加坡机房的 Free 实例：自测并发设为 1，以控制在 512 MB 内存内；空闲 15 分钟后会休眠，再次访问需要约 1 分钟冷启动。休眠或重新部署会清空本地磁盘：配置了 Turso 时数据会在启动时自动恢复；没有配置时数据会丢失（也可以改用 `plan: starter` 并挂载磁盘，配置写在文件注释里）。可以访问 `/healthz` 查看还有多少写入未同步到 Turso。

## 测试

```bash
npm test             # 单元测试：校验器、路径安全、SSRF 防护、工程师循环（Mock）、版本与额度、上下文预算、浏览器自测（本机有 Chrome 时）、Turso 副本同步与重启恢复（用本地文件模拟）
npm run typecheck
# 端到端（需要本机安装 Chrome）
npm run test:e2e:mock   # 构建前端，起一个临时的 Mock 服务，跑完整浏览器流程后自动关闭
# 用真实模型走一遍界面（会消耗额度；先用真实 Key 启动服务）
BASE_URL=http://localhost:8787 npm run test:e2e:live
npm run live-check   # 用真实模型跑一次工程师循环
```

Mock 端到端脚本在真实浏览器里走完 18 个步骤：首页 → Team 模式生成 → 步骤卡片中出现 Agent 自测与运行检查 → 在预览中操作应用并验证数据持久化 → 代码视图 → 迭代出 V2 → 历史版本恢复 → 发布并在公开链接中写入数据 → 注入运行时错误 → Resolve 修复 → Race ×3 并选择候选 → 手机视图 → Plan 模式（提问 → 方案 → 批准构建）→ 选择元素定向修改 → 版本 diff → 消息排队自动发送 → 按模型 Race → 项目列表。真实模型端到端（`test/e2e-live.mjs`）覆盖：Team 生成 → 操作生成的应用 → Engineer 迭代 → 选择元素改标题 → 版本 diff → 发布并打开公开链接；因为每次生成结果不同，断言都写得比较通用。

## 目录结构

```
server/
  index.ts             HTTP 路由、匿名身份、额度、SSE、应用托管
  db.ts                SQLite 数据层
  bus.ts               事件总线 + 运行中任务状态
  preview.ts           生成应用的托管：注入 localStorage 同步与错误探针
  agents/
    orchestrator.ts    Team / Engineer / Race 编排
    engineer.ts        Alex 的工具调用循环
    prompts.ts         各角色提示词与工具定义
    validate.ts        生成代码的静态校验
  llm/                 anthropic.ts / openai.ts / mock.ts（统一的会话接口）
shared/types.ts        前后端共享类型
web/                   React + Tailwind 前端（Home、Workspace 及各面板组件）
test/                  单元测试与端到端脚本
```

## 已知限制与下一步

- 生成的应用限于纯前端，没有真正的后端或数据库表。下一步可以给生成的应用提供 `atoms.db` 集合 API，并接入鉴权。
- 预览要等生成完成才刷新，可以改为每写完一个文件就热更新。
- 匿名身份绑定浏览器，换浏览器会看不到原来的项目；可以加“导出/认领项目”。
- Harness 还缺评测集（固定需求 + 自动打分）和调用级的可观测性（token、耗时、费用、可回放轨迹）；中断的任务也还不能从断点续跑。
- Docker 镜像中的 Chromium 以 `--no-sandbox` 方式运行（容器里通常没有 Chrome 沙箱需要的用户命名空间），由非 root 用户运行和内网请求拦截来弥补。
