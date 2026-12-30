<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/zenshi-banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/zenshi-banner-light.svg">
  <img alt="Zenshi" src="./docs/assets/zenshi-banner-light.svg" width="100%">
</picture>

<br/>

[English](./README.md) · **简体中文**

[![License](https://img.shields.io/badge/License-Apache_2.0-2563C9?style=flat-square)](./LICENSE)
[![Node](https://img.shields.io/badge/Node-%3E%3D22.0-111215?style=flat-square)](https://nodejs.org/)
[![Routing](https://img.shields.io/badge/Router-15_%E7%AD%96%E7%95%A5-2563C9?style=flat-square)](./docs/SMART-ROUTING.md)
[![Skills](https://img.shields.io/badge/Skills-16_%E5%86%85%E7%BD%AE-3F424B?style=flat-square)](./docs/SKILLS-GUIDE.md)
[![Locales](https://img.shields.io/badge/Locales-30_%E8%AF%AD%E8%A8%80-3F424B?style=flat-square)](./packages/desktop/src/renderer/lib/locales-30.ts)

</div>

Zenshi 是一个开源的本地优先（Local-First）编码智能体、多协议模型路由器与模块化桌面工作台，专注于低延迟、不足 1K Token 的极简内核开销、操作系统级沙箱隔离与克制的界面工艺。

---

## 实机界面预览

<table>
  <tr>
    <td width="50%">
      <img src="./docs/assets/shot-onboarding.png" alt="首次启动与本地账号门禁" />
      <p align="center"><sub>极简启动落位动画与本地加盐账号门禁</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/assets/shot-model-picker-sakura.png" alt="模型选择器与双模 Orchestrator" />
      <p align="center"><sub>模型选择器、<code>Orchestrator</code> 角色双模与主题联动思考滑条</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/assets/shot-route-graph.png" alt="实时多模型路由拓扑" />
      <p align="center"><sub>实时路由拓扑与下一跳干跑预演</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/assets/shot-context-popover.png" alt="环形上下文指示器" />
      <p align="center"><sub>极简环形上下文指示器与分段占用明细</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/assets/shot-usage-heatmap-dark.png" alt="深色暖炭六阶用量热力图" />
      <p align="center"><sub>六阶主题联动 Token 热力图 — 深色暖炭</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/assets/shot-usage-heatmap-sakura.png" alt="樱花粉六阶用量热力图" />
      <p align="center"><sub>六阶主题联动 Token 热力图 — 樱花粉日间</sub></p>
    </td>
  </tr>
</table>

---

## 核心架构特性

- **极简 4 原语内核（`@zenshi/core`）**：仅保留 4 个内置原语（`read`、`write`、`edit`、`bash`），CI 强制基础提示词小于 1,000 Tokens（`check:budget`），前缀字节级稳定以最大化 KV Cache 命中率；支持 `requestMetadata` 全链路透传（`workspace`、`isSubagent`、`isCompaction`）、Steering / Follow-up 队列与可插拔 `ToolGuard`。
- **4 协议方言、15 策略智能路由（`@zenshi/ai`）**：统一流式中间表示，双向转换 `openai-chat`、`openai-responses`、`anthropic-messages` 与 `gemini`；支持多账号/多 Key 轮询与 **15 种路由策略**（`smart`、`orchestrator`、`fastest`、`cheapest`、`context-fit`、`drain`、`pace`、`pace-drain`、`free-cheap`、`manual`、`sequential`、`round-robin`、`least-used`、`free-first`、`weighted`）、冷却故障转移、实时路由遥测以及流式本地密钥脱敏（`SecretMasker`）。
- **可分叉会话树（`@zenshi/session`）**：崩溃安全的追加写 JSONL 会话日志，支持 `forkAt` 分支回溯、缓存友好的上下文重建与工具边界安全压缩。
- **Rust 原生沙箱与检索 Worker（`crates/zenshi-native`）**：支持操作系统内核级写入隔离，并提供常驻零冷启动的 glob、grep 与代码符号大纲检索。
- **冻结插件 ABI 与双分发体系（`@zenshi/plugin-sdk`、`@zenshi/plugin-host`）**：冻结 `apiVersion: "1.0"` 公共 ABI，支持本地扩展免上传热重载（`.zenshi/extensions/*.ts`）与签名校验的 `.lpkg` 插件包分发、自动隔离与回滚。
- **16 个渐进式技能与生命周期钩子（`@zenshi/skills`）**：4 层按需披露、5 级发现优先级、规则 Token 预算与完整命令钩子（`SessionStart`、`PreToolUse`、`PostToolUse`、`PreInvocation`、`PostInvocation`、`Stop`）。
- **桌面工作台（`@zenshi/desktop`）**：Electron + React 19 + Tailwind v4，内置 30 种语言、双模多配色主题引擎（浅色 / 深色 / 冰晶 / 暖白 / 樱花 / 黑曜 / 暖炭）、内置实时预览浏览器、多标签代码编辑器、真实 PCM WAV 波形语音输入、子智能体与后台任务监控、多智能体协作看板、自动化、插件市场与六阶热力图用量分析。

---

## 隐私与本地数据隔离

您的全部运行数据——会话历史、本地加盐账号、加密 API Key、路由追踪与用量账本——均独立存放在系统应用数据目录（例如 Windows 下的 `%APPDATA%\Zenshi\zenshi-state\`），**与源代码仓库完全隔离**。除您主动配置的模型接口外，不会向任何外部服务上报数据。

---

## 5 分钟快速开始

环境要求：Node.js `>= 22.0.0`、pnpm `>= 9.0.0`。

```bash
# 安装并构建全部工作区包
pnpm install
pnpm build

# 启动桌面端开发模式
pnpm --filter @zenshi/desktop dev

# 构建生产 Electron 产物
pnpm --filter @zenshi/desktop build:electron

# 全仓质量门禁（品牌卫生 + Token 预算 + 类型检查 + 全部单测）
pnpm check:all
```

Windows PowerShell 5.1 下请将 `pnpm` 替换为 `pnpm.cmd`。

CLI 支持 6 种模式（交互 TUI、无头 print、NDJSON 流、JSON-RPC 2.0、ACP stdio、嵌入式 SDK），完整说明见 [英文 README](./README.md#2-run-the-cli-6-modes)。

---

## 开源协议

基于 [Apache License, Version 2.0](./LICENSE) 开源。

Copyright 2026 `koko <kokozenshii0308@gmail.com>`。
