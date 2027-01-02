import {
  notesForVersion,
  releaseVersion,
  type ReleaseKind,
  type ReleaseNotes,
} from "../src/renderer/lib/release-notes.js";

// Translate only entries present in the selected release. Untranslated changes retain their source text.
const summaries: Record<string, Record<string, string>> = {
  "0.1.46": {
    "Computer Use": "电脑控制时只显示一行状态和停止按钮。悬停可查看具体操作和可用的停止快捷键。",
    146: "长对话生成摘要遇到超时时，可继续完成压缩。普通对话的重试设置保持不变。",
    147: "插件可以在侧栏导航、底部、项目菜单和会话菜单添加入口。",
    148: "实时路由按实际请求显示来源，会话改名后同步更新。",
    149: "向另一个窗口发消息时，能识别更多常用说法。空的回复编号不再阻止新消息发送。",
    150: "拖动供应商或模型时，卡片跟随指针移动，列表实时让出位置。",
    151: "文件列表与对话等宽，文件名改为单行。智能路由中枢跟随吉祥物设置。",
    152: "同一 MCP 工具反复报错时会提示调整调用。错误持续时暂停任务并保留进度。",
    153: "缩小窗口后，设置面板不再遮住顶部栏和窗口按钮。",
    154: "新建对话会复用当前工作区未使用的空会话。归档会话支持多选，确认后批量删除。",
    155: "在本地插件的来源路径旁可以直接打开所在文件夹。",
  },
  "0.1.45": {
    "Computer Use": "电脑控制的边缘流光随屏幕大小调整。查看、等待确认、思考和操作各有对应图标，随时可停止。",
    "Desktop layout": "桌面卡片和控件采用连续曲率圆角。压缩进度只在会话中显示，不再占用输入框上方的空间。",
    130: "启用或停用插件后，各会话会同步更新插件状态。",
    131: "选中文字后用浮动工具栏复制，超过 1200 个字符的内容也会完整保留。",
    132: "插件设置页可以显示自定义的模型供应商名称。",
    133: "从目录安装插件时，可以识别 zenshi-plugin.json。",
    134: "可以拖动供应商和模型调整顺序，也可以继续使用箭头。",
    135: "工蜂完成任务后，主控能更及时地安排下一批任务。",
    136: "技能列表会列出 ~/.agents/skills 中的全局技能。",
    137: "内置插件开发技能，可查阅 Zenshi 插件的开发方法。",
    138: "在“关于 Zenshi”中可以离线查看当前版本和近期版本的更新日志。",
    139: "新会话中的目标现在可以正常启动。",
    140: "智能路由窗口可以调整大小。",
    141: "子代理和蜂群可以单独选择路由组。",
    142: "智能路由按供应商展示各密钥的使用、错误和冷却状态。",
    143: "蜂群主控选择“跟随主对话”后会使用主对话的当前模型。",
    144: "每个密钥可以单独设置请求头、代理、请求频率和并发上限。",
    145: "可以为每个模型设置并发上限，新模型沿用供应商的高级连接设置。",
  },
  "0.1.44": {
    93: "同一台电脑上的会话可以互发消息和任务。在侧栏的“会话协作”中管理请求与信任名单。任务和跨项目消息仍需确认，接收任务不会授予执行命令或编辑文件的权限。",
    124: "电脑控制时，屏幕边框会提示观察、等待或操作状态。“立即停止”可取消本轮剩余的受管输入，外部自动化可能继续运行。",
    123: "刷新供应商后保留各会话选中的模型。详情会显示实际响应的端点，固定端点不可用时需重新选择。",
    125: "自动推理模式遇到明确的兼容性错误时，可在同一端点以标准推理重试，保留推理强度。开始输出后不会重试。",
    126: "输入文字前会检查焦点，按原文输入，不改动剪贴板，也不依赖键盘布局。",
    121: "子代理面板显示会话名称，并标明共享视图。",
    114: "固定的插件操作会沿用自定义设置页和菜单可见性，用户设置仍优先。",
    127: "插件设置保存成功后才会提示，保存失败时会保留修改以便重试。",
    128: "插件操作与草稿读取使用相同的最新已接受版本。",
    129: "会话查询会拒绝无关的会话 ID。",
  },
  "0.1.43": {
    119: "输入框上方和侧栏会显示各会话的压缩进度。回复、审批或压缩期间无法重复发起压缩。",
    "Added:117": "新增工作区修复命令，清理旧版沙箱遗留的权限标记。",
    "Fixed:117": "沙箱命令结束、超时或取消后，会恢复工作区原有的权限和完整性标签。",
    118: "子代理指定的模型无效时会提示可选项，详情会区分请求的模型和实际使用的端点。",
    120: "小屏幕上的蜂群目标默认显示一行，展开后可滚动查看全文。",
  },
  "0.1.42": {
    "Plugin Marketplace System Proxy & Mirror Fallback": "插件市场支持系统代理和备用镜像，同步失败时会显示错误原因。",
    116: "切换会话或刷新蜂群时，右侧面板不再被过期或空白数据覆盖。",
  },
};

function translateItem(version: string, kind: ReleaseKind, en: string): string | undefined {
  const entries = summaries[version];
  if (!entries) return undefined;
  const ids = Array.from(en.matchAll(/#(\d+)/g), (match) => match[1]!);
  if (!ids.length) return entries[en.split(":")[0]!];
  const lines = ids.map((id) => entries[`${kind}:${id}`] ?? entries[id]);
  return lines.every(Boolean) ? [...new Set(lines)].join("") : undefined;
}

export function buildReleaseNotes(markdown: string, current: string): ReleaseNotes[] {
  const releases: ReleaseNotes[] = [];
  for (const block of markdown.replace(/\r\n/g, "\n").split(/^## /m).slice(1)) {
    const header = /^\[([^\]]+)\] - (\d{4}-\d{2}-\d{2})\s*$/m.exec(block);
    const version = header && releaseVersion(header[1]!);
    if (!version || !header) continue;
    const groups = [];
    for (const section of block.split(/^### /m).slice(1)) {
      const kind = section.split("\n", 1)[0]?.trim();
      if (kind !== "Added" && kind !== "Changed" && kind !== "Fixed") continue;
      const items = section.split(/^- /m).slice(1).map((item) => {
        const en = item.replace(/\*\*|`/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
          .replace(/\s+/g, " ").trim();
        return { en, zh: translateItem(version, kind, en) };
      }).filter((item) => item.en);
      if (items.length) groups.push({ kind, items } as const);
    }
    if (groups.length) releases.push({ version, date: header[2]!, groups });
  }
  return notesForVersion(releases, current);
}
