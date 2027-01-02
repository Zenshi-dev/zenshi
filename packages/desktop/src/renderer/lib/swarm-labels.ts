export function swarmLabels(locale: string) {
  const zh = locale.startsWith("zh");
  return {
    paused: zh ? "蜂群已暂停" : "Swarm paused",
    frozen: zh ? "已冻结" : "Frozen",
    frozenSwarm: zh ? "蜂群快照已冻结" : "Swarm snapshot frozen",
    startFrozen: zh ? "在此会话启动" : "Start in this chat",
    queued: (count: number) => zh ? `${count} 项排队中` : `${count} queued`,
    stopPause: zh ? "停止并暂停蜂群" : "Stop and pause swarm",
    stopDiscard: zh ? "停止并丢弃排队任务" : "Stop and discard queued work",
    resume: zh ? "恢复蜂群" : "Resume swarm",
    controlError: zh ? "无法更新此蜂群，请刷新后重试。" : "Couldn’t update this swarm. Refresh and try again.",
    boardWindow: (count: number, total: number) => zh ? `显示 ${count} 条 · 共 ${total} 条` : `${count} shown · ${total} total`,
    older: zh ? "更早消息" : "Older posts",
    newer: zh ? "更新消息" : "Newer posts",
    latest: zh ? "最新消息" : "Latest",
    loading: zh ? "正在加载消息…" : "Loading posts…",
    historyError: zh ? "消息加载失败，重试" : "Couldn’t load posts. Retry",
  };
}
