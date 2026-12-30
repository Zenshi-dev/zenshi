import { MODEL_BRAND_SVG } from "./model-brand-svg.js";

export type ModelBrandId = keyof typeof MODEL_BRAND_SVG;

interface BrandRule {
  readonly brand: string;
  readonly pattern: RegExp;
}

/** Ordered: the first matching rule wins (model id first, then label, then host). */
const MODEL_RULES: readonly BrandRule[] = [
  { brand: "claude", pattern: /claude|anthropic|\b(opus|sonnet|haiku|fable)[-\d. ]/i },
  { brand: "openai", pattern: /\bgpt[-\d.]|chatgpt|\bo[1-9](-|\b)|openai|davinci|\bgpt\b/i },
  { brand: "gemma", pattern: /gemma/i },
  { brand: "gemini", pattern: /gemini|\bgoogle\/|bard/i },
  { brand: "deepseek", pattern: /deepseek|\bds-?(v\d|flash|chat|r1)/i },
  { brand: "qwen", pattern: /qwen|qwq|tongyi|dashscope/i },
  { brand: "kimi", pattern: /kimi/i },
  { brand: "moonshot", pattern: /moonshot/i },
  { brand: "zhipu", pattern: /\bglm|chatglm|zhipu|bigmodel|\bz\.?ai\b|cogview/i },
  { brand: "minimax", pattern: /minimax|abab|hailuo/i },
  { brand: "grok", pattern: /grok|\bxai\b/i },
  { brand: "meta", pattern: /llama|meta-llama|\bmeta\//i },
  { brand: "mistral", pattern: /mistral|mixtral|codestral|ministral|pixtral|magistral/i },
  { brand: "doubao", pattern: /doubao|seed[-\d]|skylark|volc/i },
  { brand: "yi", pattern: /\byi-|01-ai|lingyi/i },
  { brand: "baichuan", pattern: /baichuan/i },
  { brand: "hunyuan", pattern: /hunyuan/i },
  { brand: "wenxin", pattern: /ernie|wenxin|qianfan/i },
  { brand: "spark", pattern: /spark|xinghuo/i },
  { brand: "stepfun", pattern: /\bstep-|stepfun/i },
  { brand: "cohere", pattern: /cohere|command-r|\bcommand\b/i },
  { brand: "perplexity", pattern: /perplexity|sonar/i },
  { brand: "nvidia", pattern: /nvidia|nemotron/i },
  { brand: "microsoft", pattern: /\bphi-?\d|microsoft/i },
  { brand: "internlm", pattern: /internlm|intern-/i },
  { brand: "sensenova", pattern: /sensenova|sensechat/i },
  { brand: "longcat", pattern: /longcat/i },
  { brand: "mimo", pattern: /\bmimo\b|xiaomi/i },
  { brand: "ai21", pattern: /jamba|ai21/i },
  { brand: "copilot", pattern: /copilot/i },
];

const HOST_RULES: readonly BrandRule[] = [
  { brand: "openrouter", pattern: /openrouter\.ai/i },
  { brand: "ollama", pattern: /ollama|:11434/i },
  { brand: "lmstudio", pattern: /lmstudio|:1234/i },
  { brand: "groq", pattern: /groq\.com/i },
  { brand: "together", pattern: /together\.(ai|xyz)/i },
  { brand: "fireworks", pattern: /fireworks\.ai/i },
  { brand: "siliconflow", pattern: /siliconflow/i },
  { brand: "huggingface", pattern: /huggingface\.co|hf\.space/i },
  { brand: "cerebras", pattern: /cerebras/i },
  { brand: "sambanova", pattern: /sambanova/i },
  { brand: "azure", pattern: /azure\.com/i },
  { brand: "aws", pattern: /amazonaws\.com/i },
  { brand: "openai", pattern: /api\.openai\.com/i },
  { brand: "claude", pattern: /api\.anthropic\.com/i },
  { brand: "gemini", pattern: /generativelanguage\.googleapis\.com/i },
  { brand: "deepseek", pattern: /api\.deepseek\.com/i },
  { brand: "kimi", pattern: /moonshot\.cn|kimi\.com/i },
  { brand: "zhipu", pattern: /bigmodel\.cn|z\.ai/i },
  { brand: "minimax", pattern: /minimax/i },
  { brand: "qwen", pattern: /dashscope|aliyuncs\.com/i },
  { brand: "doubao", pattern: /volces\.com|volcengine/i },
  { brand: "grok", pattern: /api\.x\.ai/i },
  { brand: "mistral", pattern: /mistral\.ai/i },
];

function firstMatch(rules: readonly BrandRule[], text: string): string | null {
  if (!text) return null;
  for (const rule of rules) {
    if (rule.pattern.test(text)) return rule.brand;
  }
  return null;
}

/**
 * Resolve the most specific brand for a configured model endpoint. The model id is the
 * strongest signal; a relay host only identifies the brand when the model id is unknown.
 */
export function resolveModelBrand(input: {
  readonly model?: string | undefined;
  readonly label?: string | undefined;
  readonly baseUrl?: string | undefined;
}): ModelBrandId | null {
  const byModel = firstMatch(MODEL_RULES, input.model ?? "");
  if (byModel && byModel in MODEL_BRAND_SVG) return byModel;
  const byLabel = firstMatch(MODEL_RULES, input.label ?? "");
  if (byLabel && byLabel in MODEL_BRAND_SVG) return byLabel;
  const byHost = firstMatch(HOST_RULES, input.baseUrl ?? "");
  if (byHost && byHost in MODEL_BRAND_SVG) return byHost;
  return null;
}

export function getModelBrandSvg(brand: ModelBrandId): string {
  return MODEL_BRAND_SVG[brand] ?? "";
}
