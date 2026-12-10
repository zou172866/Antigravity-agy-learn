# agy-learn — 独立可视化带学私教 & Antigravity 双栖插件

`agy-learn` 把你正在使用的真实代码库、改动待学清单与日常概念学习，变成一个安静、清晰、边讲边画的本地学习网页，同时作为 Antigravity 右侧辅助边栏插件原生嵌入工作流。

它与全局 `learn` 技能共享同一份学习存档（`learner-memory.md` 与 `changes/*.md`）：在 Antigravity 聊天里学到一半，打开网页立刻接上；在网页里学完待学卡片，聊天里的技能树和 `✅ 已学` 进度自动同步更新。

---

## 核心亮点

- **边讲边画 + 单图分步翻页**：流式实时渲染文字与 SVG 图解，同一张图按步骤逐页点亮（`data-step`）、当步新增处黄色高亮、旁白（`data-say`）紧挨着变化画且翻过自动变淡；支持右上角「展开底层细节 / 文件路径」开关。
- **划词侧栏追问 & 荧光笔标黄**：划选任意句子即可在右侧弹出窄卡片追问，随时展开成独立学习页，支持 18 种页签色与对话地图跳转。
- **无原文复述双图纠偏 + 思维模型图库**：不看原回答凭记忆复述，AI 画出「你讲的模型（错处标红 + 漏项虚线空框）」与「改过来的正确模型（沿用你的排版、修正处黄色高亮）」，好图可一键收藏到首页图库。
- **完整接入 `learn` 长期学习资产**：直接解析 `learner-memory.md` 与 `changes/*.md`，呈现 `Lv.0–Lv.5` 技能树、已解锁术语白名单、项目闯关断点、间隔复习池与待学改动卡片清单，并内置 10 秒小题 + 把握度自评 + `R0–R5` 渐进提示。
- **双栖无缝体验**：
  - **桌面全屏模式**：双击桌面「Agy Learn」快捷方式（零黑窗启动）在系统浏览器沉浸学习，走原生 SSE 流式传输。
  - **Antigravity 边栏模式**：通过 `[agy-learn](sidecar://agy-learn/panel/)` 在右侧辅助边栏打开，支持自动跟随工作区、点代码锚点直跳源码、一键「大屏网页打开」。
- **复用本机 `agy` 命令行，安全可控**：免配 API Key、不建自定义 Agent（规避 4× 扣费），底层 `agy` 严格只读（禁止执行命令与写业务文件）；存档写回由本地守护进程先备份至 `_backup/` 再原子落盘，删除统一软删至 `_deleted/`。

---

## 整体架构

```mermaid
flowchart LR
  Desktop["Windows 桌面图标<br/>(Agy Learn)"] --> Browser["系统浏览器全屏网页<br/>原生 SSE 实时边写边画"]
  SidecarUI["Antigravity 辅助边栏<br/>(sidecar://agy-learn/panel/)"] --> SidecarSrv["Sidecar 代理服务<br/>sidecars/panel/server.mjs"]
  SidecarSrv -- "大屏网页打开" --> Browser
  Browser -- "HTTP + SSE" --> Daemon["单实例本地守护进程<br/>src/daemon.mjs (127.0.0.1:4719)"]
  SidecarSrv -- "POST 转发 + \\uXXXX 安全转义" --> Daemon
  Daemon -- "stdin/stdout NDJSON 多轮复用" --> AgyCLI["本机 agy.exe<br/>只读权限隔离"]
  Daemon -- "原子读写 + _backup/" --> Archive["全局 learn 存档<br/>learner-memory.md & changes/*.md"]
  Daemon -- "本地读写 + _deleted/" --> Store["网页学习数据目录<br/>~/.agy-learn/"]
```

---

## 目录结构

```text
agy-learn/
├── package.json              # 零运行时依赖与脚本入口
├── plugin.json               # Antigravity 插件清单（无自定义 Agent）
├── AGENTS.md                 # 精简仓库开发规范
├── vendor/                   # 本地化 MIT 依赖（marked.min.js、purify.min.js）
├── src/                      # 单实例本地守护引擎、agy 会话池、存档读写、提示词构建
├── web/                      # 零 CDN 前端 SPA、SVG 分步引擎、复述纠偏与档案驾驶舱
├── sidecars/panel/           # Antigravity 辅助边栏代理、宿主存活守卫与安全浏览器拉起
├── skills/agy-learn/         # 插件内置快捷触发 Skill
├── scripts/                  # 本地安装同步脚本与 Windows 零黑窗桌面快捷方式脚本
└── test/                     # 自动化单测、集成测试与合规审计
```

---

## 快速上手与常用命令

### 1. 本地安装插件并生成 Windows 桌面快捷方式

```powershell
npm run install:local
```

该命令会自动完成三件事：
1. 将干净的运行文件同步安装至 `C:\Users\Administrator\.gemini\config\plugins\agy-learn`；
2. 执行 `agy plugin validate ... --strict --json` 严格校验；
3. 在桌面生成 **「Agy Learn」** 快捷方式（内部调用 `wscript.exe` + `scripts\launch-hidden.vbs`，零黑窗静默启动）。

如需跳过快捷方式生成（例如 CI 或无桌面环境测试）：

```powershell
node scripts/install-local.mjs --no-shortcut
```

### 2. 手动启停本地守护服务

```powershell
npm start                  # 若未运行则后台拉起 127.0.0.1:4719 并打开浏览器
npm run run                # 前台运行守护服务（便于调试查看日志）
node src/daemon.mjs status # 查看守护进程健康状态与模型清单
npm stop                   # 优雅停止守护服务
```

### 3. 运行测试与合规审计

```powershell
npm test                   # 运行全部单测与集成测试（隔离临时目录与随机端口）
npm run check              # 开源字体禁令全仓扫描 + 插件严格校验 + 页面巡检
```

---

## 安全与合规约定

- **开源免费商用字体**：全站 HTML / CSS / SVG 统一且仅使用 `Source Han Sans CN`（思源黑体 CN），配合 `font-variant-numeric: lining-nums tabular-nums`，零商业/系统专有字体依赖。
- **零外部 CDN**：Markdown 解析（`marked`）与 HTML/SVG 清洗（`DOMPurify`）全部随仓本地加载。
- **静音协同**：`agy-learn` 调用底层 `agy.exe` 时自动注入 `AGY_LEARN_SILENT=1` 与 `[agy-learn:silent]` 标记，避免在网页提问时误触发 `xiaozhi-task-notifier` 语音播报，同时保持 Antigravity 正常对话的语音提醒不受任何影响。
