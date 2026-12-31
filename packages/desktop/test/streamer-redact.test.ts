import { describe, expect, it } from "vitest";
import {
  redactForStreamerMode,
  shouldBlurInlineCode,
  splitLocalBlurSegments,
} from "../src/renderer/lib/streamer-redact.js";

describe("streamer-redact privacy masking", () => {
  it("masks secrets, emails, IPs, phones, user homes, desktop alias folders, and drive root folders while keeping loopback and filenames readable", () => {
    const sample = [
      "key=sk-proj-1234567890abcdef",
      "email=alice@example.com",
      "ip=192.168.1.42 local=127.0.0.1",
      "phone=13812345678",
      "C:\\Users\\demoUser\\Documents\\secret.env",
      "DESKTOP\\04-开发项目\\node_modules\\electron.exe.bak",
      "D:\\04-开发项目\\Zenshi\\README.md",
      "token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij",
    ].join("\n");

    const masked = redactForStreamerMode(sample, true);
    expect(masked).not.toContain("1234567890abcdef");
    expect(masked).not.toContain("alice@example.com");
    expect(masked).not.toContain("192.168.1.42");
    expect(masked).toContain("127.0.0.1");
    expect(masked).not.toContain("13812345678");
    expect(masked).not.toContain("Users\\demoUser\\");
    expect(masked).not.toContain("DESKTOP\\04-开发项目\\");
    expect(masked).not.toContain("D:\\04-开发项目\\");
    expect(masked).toContain("README.md");
    expect(masked).toContain("electron.exe.bak");
    expect(masked).not.toContain("eyJzdWIiOiIxMjM0NTY3ODkwIn0");
  });

  it("leaves text untouched when disabled and does not mask version numbers as IPv4", () => {
    const input = "C:\\Users\\demoUser\\file.txt alice@example.com";
    expect(redactForStreamerMode(input, false)).toBe(input);
    expect(redactForStreamerMode("nsis-3.0.4.1.7z v1.2.3.4", true)).toBe("nsis-3.0.4.1.7z v1.2.3.4");
  });

  it("blurs relative/trailing backslash dirs, bare filenames, tilde homes, and dynamic usernames while skipping escapes, versions, and bare extensions", () => {
    const line =
      "检查 03-示例文档\\demo-v2\\、示例目录\\、通用模板\\、\\notes\\、\\app-v2\\、~/notes、示例报表_测试数据_01.xlsx、示例清单(2)(1).xlsx、installer_x64_1.2.3.4.exe，保留 v1.2.3.4、.rar、.exe 与 \\n 转义，以及 Alex 内存工具和 Agent x alex";
    const segs = splitLocalBlurSegments(line, true, ["alex", "user", "admin"]);
    const blurred = segs.filter((s) => s.kind === "blur").map((s) => s.value);
    expect(blurred).toContain("03-示例文档\\demo-v2\\");
    expect(blurred).toContain("示例目录\\");
    expect(blurred).toContain("通用模板\\");
    expect(blurred).toContain("\\notes\\");
    expect(blurred).toContain("\\app-v2\\");
    expect(blurred).toContain("~/notes");
    expect(blurred).toContain("示例报表_测试数据_01.xlsx");
    expect(blurred).toContain("示例清单(2)(1).xlsx");
    expect(blurred).toContain("installer_x64_1.2.3.4.exe");
    expect(blurred).toContain("Alex");
    expect(blurred).toContain("alex");
    expect(blurred).not.toContain("v1.2.3.4");
    expect(blurred).not.toContain(".rar");
    expect(blurred).not.toContain(".exe");
    expect(blurred).not.toContain("\\n");
    expect(splitLocalBlurSegments("普通文本无本机信息", true, ["alex"])).toEqual([
      { kind: "text", value: "普通文本无本机信息" },
    ]);
  });

  it("detects spaced filenames, multi-extension names, and trailing-slash dirs in inline code while leaving bare extensions readable", () => {
    expect(shouldBlurInlineCode("DemoApp 配置笔记.txt")).toBe(true);
    expect(shouldBlurInlineCode("Portal Demo 入口说明.txt")).toBe(true);
    expect(shouldBlurInlineCode("示例模板.pdf/.xls/.xlsx")).toBe(true);
    expect(shouldBlurInlineCode("Demo-编号 模板.pdf/.xls/.xlsx")).toBe(true);
    expect(shouldBlurInlineCode("示例报表_测试数据_01.xlsx")).toBe(true);
    expect(shouldBlurInlineCode("示例清单(2)(1).xlsx")).toBe(true);
    expect(shouldBlurInlineCode("installer_x64_1.2.3.4.exe")).toBe(true);
    expect(shouldBlurInlineCode("示例目录\\")).toBe(true);
    expect(shouldBlurInlineCode("通用模板\\")).toBe(true);
    expect(shouldBlurInlineCode("alex_notes", ["alex"])).toBe(true);
    expect(shouldBlurInlineCode("alexander", ["alex"])).toBe(false);
    expect(shouldBlurInlineCode("alex", ["alex"])).toBe(true);
    expect(shouldBlurInlineCode(".rar")).toBe(false);
    expect(shouldBlurInlineCode(".exe")).toBe(false);
    expect(shouldBlurInlineCode(".doc/.xlsx")).toBe(false);
    expect(shouldBlurInlineCode("(1)")).toBe(false);
  });

  it("redacts Chinese credential labels, account/password pairs, and backtick secrets while keeping status labels readable", () => {
    const sample = [
      "**明文密码** ×2 (acct_a / acct_b + 管理员操作说明)",
      "**明文密码** demoacct / `DemoPass987654`，文件里自己写着“请勿公开分享”",
      "登录密码：MySecret#2026",
      "口令=xyz98765",
      "管理员密码是 `TopSecret42`",
      "密码：已设置",
      "密码为空",
    ].join("\n");

    const masked = redactForStreamerMode(sample, true);
    expect(masked).not.toContain("acct_a");
    expect(masked).not.toContain("acct_b");
    expect(masked).not.toContain("demoacct");
    expect(masked).not.toContain("DemoPass987654");
    expect(masked).not.toContain("MySecret#2026");
    expect(masked).not.toContain("xyz98765");
    expect(masked).not.toContain("TopSecret42");
    expect(masked).toContain("×2");
    expect(masked).toContain("密码：已设置");
    expect(masked).toContain("密码为空");
  });
});
