<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/zenshi-banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/zenshi-banner-light.svg">
  <img alt="Zenshi" src="./docs/assets/zenshi-banner-light.svg" width="100%">
</picture>

<br/>

[English](./README.md) · **简体中文**

<p>
  本地优先的 AI 编码工作台、多协议模型智能路由器与多智能体蜂群协作空间。<br/>
  提供 <strong>Windows / macOS / Linux</strong> 原生桌面安装包与 6 模式 CLI / SDK，内置不足 1K Token 的极简内核与预编译 <strong>Rust 2024</strong> 操作系统级沙箱检索加速引擎。
</p>

<p>
  <a href="https://github.com/koko2376/zenshi/releases/latest"><strong>下载 Zenshi 桌面端</strong></a>
  ·
  <a href="#实机界面预览">界面预览</a>
  ·
  <a href="#快速开始">快速开始</a>
  ·
  <a href="https://github.com/koko2376/zenshi-plugins">插件市场仓库</a>
</p>

<p>
  <a href="https://github.com/koko2376/zenshi/releases/latest"><img src="https://img.shields.io/github/v/release/koko2376/zenshi?style=flat-square&color=2563C9" alt="最新版本"/></a>
  <a href="https://github.com/koko2376/zenshi/stargazers"><img src="https://img.shields.io/github/stars/koko2376/zenshi?style=flat-square&color=111215" alt="GitHub Stars"/></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-2563C9?style=flat-square" alt="Apache-2.0"/></a>
  <a href="./crates/zenshi-native/Cargo.toml"><img src="https://img.shields.io/badge/Rust-2024_Edition-3F424B?style=flat-square" alt="Rust 2024"/></a>
  <a href="./packages/desktop/src/renderer/lib/locales-30.ts"><img src="https://img.shields.io/badge/Locales-30_%E8%AF%AD%E8%A8%80-3F424B?style=flat-square" alt="30 种语言"/></a>
</p>

<img src="./docs/assets/shot-hero-workbench.png" alt="Zenshi 桌面工作台主界面 — 字符波场、底部流光光晕与智能路由" width="960"/>

</div>

**开箱即用：** 前往 [GitHub Releases](https://github.com/koko2376/zenshi/releases/latest) 直接下载 **Windows**（安装版 / 便携版）、**macOS**（Apple Silicon `.dmg` / `.zip`）或 **Linux**（`.AppImage` / `.deb`）安装包——全部预打包 Rust `zenshi-native` 原生引擎并支持应用内流式自动更新，无需本地编译。

---

## 实机界面预览

以下均为 **v0.1.6** 桌面端真实运行截图（使用示例工作区，不含任何个人隐私数据）。

| 紧凑模型控制台与持续推理 | 多智能体蜂群拓扑看板 |
| --- | --- |
| [![模型选择器、思考滑块与持续推理开关](./docs/assets/shot-model-picker-sakura.png)](./docs/assets/shot-model-picker-sakura.png) | [![深色模式工作台与 Swarm 蜂群拓扑图](./docs/assets/shot-swarm-board.png)](./docs/assets/shot-swarm-board.png) |
| 紧凑模型控制台、双模 `Orchestrator`、阻尼思考滑块与协议自适应持续推理（`∞`）。 | 多智能体蜂群协作看板、贝塞尔曲线实时拓扑图、共享消息板与 Git Worktree 隔离。 |

<details>
<summary>展开更多界面：智能路由 5+1 与节点编排、插件市场</summary>

<br/>

| 智能路由与节点容灾编排 | 插件市场与本地扩展 |
| --- | --- |
| [![智能路由 5+1 策略与实时拓扑](./docs/assets/shot-route-graph.png)](./docs/assets/shot-route-graph.png) | [![插件市场与审核状态、榜单筛选](./docs/assets/shot-plugins-market.png)](./docs/assets/shot-plugins-market.png) |
| 5 大核心路由策略（智能分级 / 协同双模 / 主备顺序 / 公平轮询 / 平滑加权）+ 扩展策略折叠菜单、实时路由拓扑、可拖拽悬浮路由 HUD 与自由节点容灾排序。 | 官方与社区插件市场，支持最热榜 / 点赞最多 / 使用人数最多、已审核/未审核筛选、本地目录加载与 Git 仓库一键安装。 |

</details>

---

## 实测轻量化指标

| 指标 | 实测数据 |
| --- | --- |
| 基础系统提示词预算 | **&lt; 1,000 Tokens**（CI 门禁 `check:budget` 强制卡控，KV Cache 前缀字节级稳定） |
| CLI 冷启动额外开销 | 相对裸 Node.js **~0 ms**（`--version` 总计 ~215 ms，SDK 初始化 ~10 ms） |
| 桌面端空闲总内存（4 进程合计） | **~237 MB** Working Set（30 门语言包全按需懒加载） |
| 安装包 / Sidecar 差量热更新 | Windows 安装包 **~94 MB** · Sidecar 热更新包仅 **~210 KB** |
| 4K 屏与多显卡渲染优化 | 字符波场离屏精灵缓存 + Windows D3D11 硬件加速 + 运行时动态分辨率缩放（DRS） |

---

## 核心能力

| 模块 | 能力说明 |
| --- | --- |
| **极简 4 原语内核** | `@zenshi/core` 仅保留 `read` / `write` / `edit` / `bash` 四大原语，确定性工具输出预算、Steering / Follow-up 队列、主动持久化记忆（`USER.md` / `MEMORY.md`）与可插拔 `ToolGuard`。 |
| **4 协议多 Key 智能路由** | 统一流式中间表示，双向适配 `openai-chat`、`openai-responses`、`anthropic-messages` 与 `gemini`；单供应商多 Key 池化轮换、429/5xx 冷却自动故障转移、悬浮路由追踪 HUD 与流式密钥脱敏。 |
| **工作区差异预览撤销** | 任意用户消息一键**撤销到此处**，弹出「确认撤销」预览框展示受影响文件（`创建` / `删除` / `+N -M` 及展开只读 Diff），支持勾选是否还原工作区文件，并自动将原消息与附件填回输入框。 |
| **Rust 2024 原生引擎** | 随三端安装包预编译发布 `crates/zenshi-native`，提供操作系统内核级写隔离沙箱与常驻零冷启动 `glob` / `grep` / 代码符号大纲检索。 |
| **蜂群与子智能体协作** | 并行隔离的子智能体执行、逐个指定子智能体模型与思考档位、Swarm 共享协作看板、实时拓扑图与 Git Worktree 隔离。 |
| **本地优先与主播隐私模式** | 密钥/邮箱/IP/凭证自动脱敏 + 轻量悬停可见毛玻璃模糊（自动打码本机路径、文件名与用户名）；全部运行态数据严格隔离在系统应用数据目录（如 `%APPDATA%\Zenshi\zenshi-state\`）。 |
| **冻结插件 ABI 与技能生态** | 冻结 `apiVersion: "1.0"` 插件 SDK、支持免上传本地 `.zenshi/extensions/*.ts` 热 `/reload`、签名校验 `.lpkg` 分发、16 个渐进式技能与完整生命周期钩子。 |
| **一体化桌面工具链** | 沙箱隔离内置浏览器、多标签代码编辑器、持久化终端、定时自动化、PCM WAV 波形语音输入、30 语言、浅色/樱花粉/深色主题与继承系统代理的流式自动更新。 |

---

## 快速开始

### 1. 直接安装桌面端（推荐）

前往 [GitHub Releases](https://github.com/koko2376/zenshi/releases/latest) 下载对应平台安装包，打开后配置任意模型服务商密钥（OpenAI / Anthropic / Gemini / DeepSeek / OpenRouter / Ollama 或自定义兼容接口）即可直接使用。

### 2. 从源码构建

环境要求：**Node.js `>= 22.0`**、**pnpm `>= 9.0`**（如需自行重编译 `crates/zenshi-native`，需 **Rust `1.85+`**）。

```bash
pnpm install
pnpm build

# 启动桌面端开发模式
pnpm --filter @zenshi/desktop dev

# 构建生产 Electron 产物
pnpm --filter @zenshi/desktop build:electron

# 全仓质量门禁（品牌卫生 + Token 预算 + 类型检查 + 全部单测）
pnpm check:all
```

Windows PowerShell 5.1 下请将 `pnpm` 替换为 `pnpm.cmd`。CLI 支持 6 种运行模式（交互 TUI、无头 print、NDJSON 流、JSON-RPC 2.0、ACP stdio、嵌入式 SDK），完整说明见 [英文 README](./README.md#3-cli-6-runtime-modes)。

---

## 仓库结构

| 目录 | 说明 |
| --- | --- |
| `packages/ai/` | 流式中间表示、4 协议转换、多 Key 智能路由器、故障转移与 `SecretMasker` |
| `packages/session/` | 崩溃安全追加写 JSONL 会话树、分支回溯（`forkAt`）与工具边界安全压缩 |
| `packages/core/` | 4 原语 `<1K` Token 内核、前缀稳定提示词构造与队列调度 |
| `packages/cli/` | 6 模式 CLI、JSON-RPC / ACP 服务端、文件检查点时间机器与嵌入式 SDK |
| `packages/desktop/` | Electron + React 19 + Tailwind v4 工作台、蜂群看板、路由拓扑、浏览器、编辑器与更新器 |
| `packages/plugin-sdk/` & `plugin-host/` | 冻结 `apiVersion: "1.0"` 插件 ABI、本地/市场加载器、签名校验与隔离回滚 |
| `packages/skills/` | 4 层渐进式技能加载器、规则 Token 预算与生命周期钩子 |
| `bundles/` | 模块化能力包：`mcp-client`、`sandbox`、`scheduler`、`search`、`swarm`、`ui-slop-linter`、`ui-playwright-audit` |
| `crates/zenshi-native/` | Rust 2024 操作系统内核沙箱与零冷启动检索/符号 Worker |
| `docs/` | 架构设计、插件开发、技能与钩子、智能路由、界面审计与发布文档 |

---

## 开源协议

基于 [Apache License, Version 2.0](./LICENSE) 开源。

Copyright 2026 `koko <kokozenshii0308@gmail.com>`。
