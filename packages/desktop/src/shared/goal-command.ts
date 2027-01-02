/** Match the goal manager's local commands. Unknown arguments are objectives. */
export function goalCommandKind(text: string): "control" | "prompt" | undefined {
  const command = text.trim();
  if (!/^\/goal(?:\s|$)/i.test(command)) return undefined;
  const args = command.slice(5).trim();
  if (!args || /^(status|show|pause|clear|stop)$/.test(args) || /^(edit|max|draft) /.test(args)) {
    return "control";
  }
  if (args.startsWith("gate ")) {
    const gate = args.slice(5).trim();
    if (gate === "clear" || gate === "list" || gate.startsWith("add ")) return "control";
  }
  return "prompt";
}

export function goalBusyMessage(isZh: boolean): string {
  return isZh ? "请先停止当前任务或等待它完成，再启动目标。" : "Wait for the current turn to finish or stop it before starting a goal.";
}
