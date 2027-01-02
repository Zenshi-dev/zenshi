/**
 * Public exports for `@zenshi/ai` routing, account pool, and failover engine.
 */

export { DispatchScheduler } from "./dispatch.js";
export type {
  ApiKeyActivity,
  ApiKeyEntry,
  BillingMode,
  ComplexityLevel,
  EndpointHealthSnapshot,
  EndpointHealthStatus,
  EndpointTier,
  ModelEndpoint,
  RequestComplexityAssessment,
  RetryPolicyConfig,
  RetryPolicyMode,
  RetryableErrorCategory,
  RoutingConditionRule,
  RoutingGroup,
  RoutingRuleConditionKind,
  RoutingStrategy,
  StrategySelection,
} from "./types.js";
export {
  AccountPool,
  parseRetryAfterMs,
  type AccountPoolOptions,
  type FailureRecordInput,
  type SuccessRecordMetrics,
} from "./pool.js";
export { classifyRequestComplexity, StrategyPlanner } from "./strategies.js";
export {
  buildAppAttributionHeaders,
  classifyHttpFailure,
  classifyThrownFailure,
  executeWithFailover,
  RequestTimeoutError,
  sanitizeRequestForDialect,
  TtftTimeoutError,
  ZENSHI_CLIENT_REFERER,
  ZENSHI_CLIENT_TITLE,
  ZENSHI_CLIENT_USER_AGENT,
  type AfterRequestErrorContext,
  type AfterRequestErrorHook,
  type AfterRequestErrorResult,
  type AppAttributionIdentity,
  type BeforeSendRequestContext,
  type BeforeSendRequestHook,
  type BeforeSendRequestResult,
  type FailoverExecutionOptions,
} from "./failover.js";
export {
  SmartRouter,
  UnrecognizedModelError,
  type PeekRouteOptions,
  type RouterStreamOptions,
  type SmartRouterOptions,
  type ValidModelReferences,
} from "./client.js";
export {
  createLocalAwareFetch,
  directNodeFetch,
  hasActiveEnvProxy,
  isSpecialLocalOrVirtualHost,
} from "./transport.js";
export {
  clearCopilotSessionCache,
  extractQuotaWindowHeaders,
  isAnthropicOAuthToken,
  isGeminiOAuthToken,
  parseResetDurationMs,
  resolveEndpointRuntimeAuth,
  type QuotaWindowTelemetry,
} from "./subscription-auth.js";
