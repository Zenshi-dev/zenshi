import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReconnectingStatusLine } from "../src/renderer/components/chat/ChatCanvas.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";

describe("#146 first-response retry notice", () => {
  it.each(["en-US", "zh-CN"] as const)("keeps the normal retry count and explains the timeout in %s", (mode) => {
    const html = renderToStaticMarkup(
      <I18nProvider mode={mode}>
        <ReconnectingStatusLine notice={{ attempt: 2, maxAttempts: 0, reason: "transient_retry_2:TTFT_TIMEOUT" }} />
      </I18nProvider>,
    );
    expect(html).toContain(mode === "en-US" ? "First response timed out" : "等待首个响应超时");
    expect(html).toContain("TTFT_TIMEOUT");
    expect(html).toContain("∞");
    expect(html).not.toMatch(/Service busy|服务繁忙/);
  });
});
