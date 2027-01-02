# Connect an MCP server

Open **Settings → MCP Servers → Add Server**. Zenshi connects as an MCP client. This does not start a public MCP endpoint or share your local tools with other apps.

- **Streamable HTTP** requires the full URL issued for this client and its authorization scope. Keep the assigned path, port and query. A hub’s root URL or another app’s route may return an error or a different tool list. If the provider requires authentication, enter the supplied HTTP headers, one `Key: Value` per line or as a JSON object. Use HTTPS for remote endpoints.
- **Stdio** runs a local program. Use the provider’s command, arguments and environment. Use a JSON array for arguments containing spaces. A relative `cwd` resolves from the active workspace.
- **Paste JSON** accepts a single server entry or a `mcpServers` object. Add one server at a time. Choose Global or Project, review the destination or command, and confirm trust before testing or saving. Test performs `initialize` and `tools/list` without invoking any tool. Local programs can run code as soon as they start. Review workspace configurations before opening an unfamiliar project.

Example project configuration in `.zenshi/mcp.json` (replace the URL with your own):

```json
{
  "mcpServers": {
    "catalog": {
      "url": "https://mcp.example.org/assigned-route",
      "headers": { "Authorization": "Bearer ${MCP_TOKEN}" },
      "startupTimeoutMs": 60000,
      "toolTimeoutMs": 30000
    },
    "local": {
      "command": "node",
      "args": ["./tools/server.mjs"],
      "env": { "SERVICE_KEY": "${SERVICE_KEY}" }
    }
  }
}
```

Literal values are stored in the configuration file. Use `${VARIABLE}` references for credentials and set them in the environment that starts Zenshi. Keep secrets out of URLs, source control and screenshots. Unset variables expand to empty strings.

`startupTimeoutMs` defaults to 60,000 ms per initialization or list request. `toolTimeoutMs` defaults to 30,000 ms per tool call or resource read. A legacy `timeoutMs` sets both defaults. A phase-specific value takes precedence. Use positive whole milliseconds. A list timeout after initialization means the connection succeeded but discovery did not finish. Increase the startup timeout for slow hubs. Check the assigned endpoint and headers for HTTP 401, 403 or 404.

A successful list may contain zero tools. Test again to refresh the preview. Live sessions rediscover tools on `notifications/tools/list_changed`. Use `/mcp refresh` to list tools again on connected servers and `/mcp` to inspect status. Tool approvals still apply.

## 连接 MCP 服务器

打开**设置 → MCP 服务器 → 添加服务器**。Zenshi 作为 MCP 客户端连接服务，不会开放远程端口，也不会向其他应用共享本地工具。

- **Streamable HTTP** 使用服务端为当前客户端和授权范围分配的完整 URL，保留端口、路径和查询参数。网关根地址或其他客户端的专用地址可能报错或返回不同的工具。按服务端要求填写请求头，每行一个 `Key: Value` 或填写 JSON 对象。远程连接请使用 HTTPS。
- **Stdio** 按服务端说明填写本地命令、参数和环境变量。含空格的参数请用 JSON 字符串数组。相对 `cwd` 以当前项目目录为基准。
- **粘贴 JSON** 支持单个服务器配置或 `mcpServers` 对象。每次添加一个服务器，选择全局或项目范围，核对地址或命令，确认信任后再测试或保存。测试只执行初始化和列出工具。启动本地程序本身就能执行代码，打开陌生项目前请先检查项目配置。

上方示例可用于项目的 `.zenshi/mcp.json`，请替换为实际分配的地址。直接填写的值会保存在配置文件中。建议用 `${VARIABLE}` 引用启动 Zenshi 时的环境变量，未设置的变量会展开为空字符串。不要把凭据写进 URL、提交到仓库或放进截图。

`startupTimeoutMs` 控制每次初始化和获取列表的超时，默认 60,000 毫秒。`toolTimeoutMs` 控制工具调用和资源读取的超时，默认 30,000 毫秒。原有 `timeoutMs` 同时适用于两者，单独设置的值优先。请填写正整数毫秒。若初始化成功但获取工具列表超时，可调高启动超时。HTTP 401、403 或 404 请核对授权范围、完整地址和请求头。

成功连接也可能返回零个工具。再次测试可刷新预览。会话收到 `notifications/tools/list_changed` 后会重新获取工具列表。使用 `/mcp refresh` 刷新已连接服务器的工具，使用 `/mcp` 查看状态。工具调用仍需遵守原有审批规则。
