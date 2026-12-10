---
name: agy-learn
description: >-
  打开独立可视化带学网页「agy-learn」或 Antigravity 右侧辅助边栏面板，与全局 learn 学习存档双向同步。当用户说「打开 agy-learn」「打开独立学习网页」「用学习网页学 X」「打开可视化带学面板」时激活。
---

# agy-learn：独立可视化带学私教入口

`agy-learn` 是与全局 `learn` 技能共用同一套学习存档的双栖可视化学习工具：既可以在 Antigravity 右侧辅助边栏直接打开，也可以在系统浏览器全屏沉浸学习，支持边讲边画、单图分步翻页、划词追问、复述双图纠偏、思维模型图库与待学改动卡片一键过关写回。

## 一、快速打开方式

1. **在 Antigravity 右侧辅助边栏打开（优先展示一键面板胶囊）**：
   - 只要本插件已启用，回复中直接附上边栏直达链接：
     `[agy-learn](sidecar://agy-learn/panel/)`
   - 打开侧栏后，右上角可一键点击**「大屏网页打开」**切换至完整浏览器视图。

2. **在系统浏览器全屏打开（独立网页模式）**：
   - 如用户明确要求在浏览器打开，或当前不在 Antigravity App 中运行，从插件根目录运行下列命令。由本 `SKILL.md` 所在目录向上两级即可定位插件根目录，源码检出与自定义安装目录也适用。
     ```powershell
     node src/daemon.mjs
     ```
     守护进程默认监听 `127.0.0.1:4719`，启动命令会复用已运行的同版本实例并打开浏览器。
   - Windows 用户也可随时双击桌面快捷方式 **「Agy Learn」**（无黑窗静默启动守护进程并打开 `http://127.0.0.1:4719/`）。

3. **在插件根目录运行的常用运维命令**：
   - 启动并打开浏览器：`node src/daemon.mjs`（或 `node src/daemon.mjs start`）
   - 仅前台运行守护服务：`node src/daemon.mjs run`
   - 查看运行状态：`node src/daemon.mjs status`
   - 停止守护服务：`node src/daemon.mjs stop`

## 二、与全局 `learn` 技能的存档互通

- 网页守护进程默认从当前用户的 `~/.gemini/config/skills/learn/` 读写全局 `learn` 存档，绝不改动业务项目源码。设置 `AGY_LEARN_ARCHIVE_DIR` 时，以下路径均相对于该目录：
  - 学习者总存档：`learner-memory.md`
  - 待学改动卡片：`changes/*.md`
- 网页内所有存档写回均由本地守护进程先备份到 `_backup/` 再原子落盘；底层的 `agy` 进程严格以只读策略运行（拒绝命令执行与写文件）。
- 如果用户说「用学习网页学 X」，先引导打开 `[agy-learn](sidecar://agy-learn/panel/)` 或拉起 `http://127.0.0.1:4719/`，告诉用户直接把主题 `X` 输入首页输入框即可边讲边画。
