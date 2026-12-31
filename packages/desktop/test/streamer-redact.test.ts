import { describe, expect, it } from "vitest";
import {
  redactForStreamerMode,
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

  it("splits relative backslash paths, tilde homes, and user@host into lightweight blur segments", () => {
    const line =
      "检查 03-示例文档\\demo-v2\\ 与 \\app-v2\\ 和 ~/notes，保留 nsis-3.0.4.1.7z";
    const segs = splitLocalBlurSegments(line, true);
    const blurred = segs.filter((s) => s.kind === "blur").map((s) => s.value);
    expect(blurred.some((b) => b.includes("03-示例文档\\demo-v2\\"))).toBe(true);
    expect(blurred.some((b) => b.includes("\\app-v2\\"))).toBe(true);
    expect(blurred).toContain("~/notes");
    expect(blurred.join(" ")).not.toContain("nsis-3.0.4.1.7z");
    expect(splitLocalBlurSegments("普通文本无本机信息", true)).toEqual([
      { kind: "text", value: "普通文本无本机信息" },
    ]);
  });
});
