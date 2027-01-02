import type { ModelEndpointConfig } from "../../shared/contracts.js";
import { providerGroupKey } from "../../shared/routing-membership.js";

export interface OrderedProviderGroup<T extends ModelEndpointConfig = ModelEndpointConfig> {
  readonly key: string;
  readonly label: string;
  readonly endpoints: readonly T[];
}

export interface FormattedEndpointDisplay {
  readonly provider: string;
  readonly model: string;
  readonly combined: string;
}

const KNOWN_PROVIDER_PRESETS: readonly {
  readonly label: string;
  readonly baseUrl: string;
}[] = [
  { label: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  { label: "Anthropic", baseUrl: "https://api.anthropic.com" },
  { label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com" },
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
  { label: "xAI Grok", baseUrl: "https://api.x.ai/v1" },
  { label: "Moonshot Kimi", baseUrl: "https://api.moonshot.cn/v1" },
  { label: "Zhipu GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4" },
  { label: "MiniMax (CN)", baseUrl: "https://api.minimaxi.com/anthropic" },
  { label: "MiniMax (Global)", baseUrl: "https://api.minimax.io/anthropic" },
  { label: "Alibaba Qwen (CN)", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
  { label: "Alibaba Qwen (Intl)", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" },
  { label: "StepFun", baseUrl: "https://api.stepfun.ai/step_plan/v1" },
  { label: "Xiaomi MiMo", baseUrl: "https://api.xiaomimimo.com/v1" },
  { label: "Mistral AI", baseUrl: "https://api.mistral.ai/v1" },
  { label: "Nous Portal", baseUrl: "https://inference-api.nousresearch.com/v1" },
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  { label: "NVIDIA NIM", baseUrl: "https://integrate.api.nvidia.com/v1" },
  { label: "SiliconFlow", baseUrl: "https://api.siliconflow.cn/v1" },
  { label: "Tencent Cloud", baseUrl: "https://api.lkeap.cloud.tencent.com/v1" },
  { label: "Fireworks AI", baseUrl: "https://api.fireworks.ai/inference/v1" },
  { label: "Together AI", baseUrl: "https://api.together.xyz/v1" },
  { label: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  { label: "Vercel AI Gateway", baseUrl: "https://ai-gateway.vercel.sh/v1" },
  { label: "Hugging Face", baseUrl: "https://router.huggingface.co/v1" },
  { label: "Nebius", baseUrl: "https://api.tokenfactory.nebius.com/v1" },
  { label: "Ollama", baseUrl: "http://127.0.0.1:11434/v1" },
  { label: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1" },
];

export function normalizeProviderUrl(url: string): string {
  return url.trim().replace(/\/+$/, "").toLowerCase();
}

export function normalizeProviderBrandBase(url: string): string {
  return normalizeProviderUrl(url).replace(/\/(?:v1beta(?:\/openai)?|v1)$/, "");
}

export function resolveProviderKey(
  ep: Pick<ModelEndpointConfig, "dialect" | "baseUrl">,
): string {
  return providerGroupKey(ep.dialect, ep.baseUrl);
}

export function resolveProviderName(
  ep: Pick<ModelEndpointConfig, "providerLabel" | "label" | "model" | "baseUrl" | "dialect">,
): string {
  const normUrl = normalizeProviderUrl(ep.baseUrl);
  const normBrandBase = normalizeProviderBrandBase(ep.baseUrl);
  const matchedPreset = KNOWN_PROVIDER_PRESETS.find(
    (p) =>
      normalizeProviderUrl(p.baseUrl) === normUrl ||
      normalizeProviderBrandBase(p.baseUrl) === normBrandBase,
  );
  if (matchedPreset) {
    return matchedPreset.label;
  }

  const explicit = ep.providerLabel?.trim() ?? "";
  if (explicit) {
    return explicit;
  }

  const label = ep.label?.trim() ?? "";
  const model = ep.model?.trim() ?? "";
  if (label && label !== model) {
    return label;
  }

  try {
    const parsed = new URL(ep.baseUrl);
    if (parsed.host) return parsed.host;
  } catch {
    // Fall through to raw URL stripping.
  }

  const fallbackHost = ep.baseUrl.replace(/^https?:\/\//i, "").split("/")[0]?.trim();
  return fallbackHost || "Custom Provider";
}

export function buildOrderedProviderGroups<T extends ModelEndpointConfig>(
  endpoints: readonly T[],
  providerOrder?: readonly string[],
): readonly OrderedProviderGroup<T>[] {
  const buckets = new Map<string, T[]>();
  const labels = new Map<string, string>();

  for (const ep of endpoints) {
    const key = resolveProviderKey(ep);
    const list = buckets.get(key);
    if (list) {
      list.push(ep);
    } else {
      buckets.set(key, [ep]);
    }
    if (!labels.has(key)) {
      labels.set(key, resolveProviderName(ep));
    } else {
      // Upgrade label if a later endpoint carries an explicit providerLabel and
      // the first one only fell back to host/model.
      const existing = ep.providerLabel?.trim();
      const matchedPreset = KNOWN_PROVIDER_PRESETS.find(
        (p) =>
          normalizeProviderUrl(p.baseUrl) === normalizeProviderUrl(ep.baseUrl) ||
          normalizeProviderBrandBase(p.baseUrl) === normalizeProviderBrandBase(ep.baseUrl),
      );
      if (!matchedPreset && existing) {
        labels.set(key, existing);
      }
    }
  }

  const allGroups: OrderedProviderGroup<T>[] = [];
  for (const [key, list] of buckets.entries()) {
    allGroups.push({
      key,
      label: labels.get(key) ?? "Custom Provider",
      endpoints: list,
    });
  }

  if (!providerOrder || providerOrder.length === 0) {
    return allGroups;
  }

  const ordered: OrderedProviderGroup<T>[] = [];
  const placed = new Set<string>();

  for (const token of providerOrder) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    const match = allGroups.find(
      (grp) =>
        !placed.has(grp.key) &&
        (grp.key === trimmed || grp.label.toLowerCase() === lower),
    );
    if (match) {
      placed.add(match.key);
      ordered.push(match);
    }
  }

  for (const grp of allGroups) {
    if (!placed.has(grp.key)) {
      ordered.push(grp);
    }
  }

  return ordered;
}

/** Keep the group's resolved name and position even if its first model is filtered out. */
export function filterProviderGroups<T extends ModelEndpointConfig>(
  groups: readonly OrderedProviderGroup<T>[],
  query: string,
): readonly OrderedProviderGroup<T>[] {
  const q = query.trim().toLowerCase();
  if (!q) return groups;
  return groups.flatMap((group) => {
    if (group.label.toLowerCase().includes(q)) return [group];
    const endpoints = group.endpoints.filter((ep) =>
      `${ep.label} ${ep.model} ${ep.providerLabel ?? ""} ${ep.baseUrl}`.toLowerCase().includes(q),
    );
    return endpoints.length ? [{ ...group, endpoints }] : [];
  });
}

export function formatEndpointWithProvider(
  ep: Pick<ModelEndpointConfig, "providerLabel" | "label" | "model" | "baseUrl" | "dialect">,
): FormattedEndpointDisplay {
  const provider = resolveProviderName(ep);
  const model = ep.model?.trim() || ep.label?.trim() || provider;
  const provLower = provider.toLowerCase();
  const modelLower = model.toLowerCase();
  const isDistinct =
    Boolean(provider) &&
    Boolean(model) &&
    provLower !== modelLower &&
    !modelLower.startsWith(`${provLower} · `);
  return {
    provider,
    model,
    combined: isDistinct ? `${provider} · ${model}` : model,
  };
}

export function reorderIds(
  list: readonly string[],
  fromIndex: number,
  toIndex: number,
): string[] {
  const next = [...list];
  if (
    fromIndex < 0 ||
    fromIndex >= next.length ||
    toIndex < 0 ||
    toIndex >= next.length ||
    fromIndex === toIndex
  ) {
    return next;
  }
  const [item] = next.splice(fromIndex, 1);
  if (item === undefined) return next;
  next.splice(toIndex, 0, item);
  return next;
}
