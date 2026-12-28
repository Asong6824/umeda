/**
 * Agent Client Protocol (ACP) JSON-RPC 2.0 wire types for Antigravity CLI (`agy acp`).
 *
 * Designed to stay resilient across minor ACP schema additions (e.g. `models` vs
 * `configOptions` with `category: 'model' | 'mode' | 'thought_level'`).
 */

export interface AcpJsonRpcRequest {
  jsonrpc: '2.0';
  id: number | string;
  method: string;
  params?: Record<string, unknown>;
}

export interface AcpJsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
}

export interface AcpJsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface AcpJsonRpcResponse {
  jsonrpc: '2.0';
  id: number | string | null;
  result?: unknown;
  error?: AcpJsonRpcError;
}

export interface AcpImplementationInfo {
  name: string;
  title?: string;
  version: string;
}

export interface AcpInitializeParams {
  protocolVersion: number;
  clientCapabilities?: {
    fs?: {
      readTextFile?: boolean;
      writeTextFile?: boolean;
    };
    terminal?: boolean;
  };
  clientInfo?: AcpImplementationInfo;
}

export interface AcpAuthMethod {
  id: string;
  name: string;
  description?: string | null;
}

export interface AcpAgentCapabilities {
  loadSession?: boolean;
  promptCapabilities?: {
    image?: boolean;
    audio?: boolean;
    embeddedContext?: boolean;
  };
  mcpCapabilities?: {
    http?: boolean;
    sse?: boolean;
  };
  sessionCapabilities?: {
    resume?: Record<string, unknown> | null;
    close?: Record<string, unknown> | null;
    load?: Record<string, unknown> | null;
    fork?: Record<string, unknown> | null;
    list?: Record<string, unknown> | null;
    additionalDirectories?: Record<string, unknown> | null;
  };
  auth?: {
    logout?: Record<string, unknown> | null;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface AcpInitializeResult {
  protocolVersion: number;
  agentCapabilities?: AcpAgentCapabilities;
  agentInfo?: AcpImplementationInfo;
  authMethods?: AcpAuthMethod[];
  [key: string]: unknown;
}

export interface AcpEnvVariable {
  name: string;
  value: string;
}

export interface AcpHttpHeader {
  name: string;
  value: string;
}

export type AcpMcpServer =
  | {
      type?: 'stdio';
      name: string;
      command: string;
      args: string[];
      env?: AcpEnvVariable[];
    }
  | {
      type: 'http' | 'sse';
      name: string;
      url: string;
      headers?: AcpHttpHeader[];
    };

export interface AcpSessionMode {
  id: string;
  name: string;
  description?: string | null;
}

export interface AcpSessionModeState {
  currentModeId: string;
  availableModes: AcpSessionMode[];
}

export interface AcpModelInfo {
  modelId: string;
  name: string;
  description?: string | null;
  [key: string]: unknown;
}

export interface AcpSessionModelState {
  currentModelId: string;
  availableModels: AcpModelInfo[];
}

export interface AcpConfigOptionValue {
  value: string;
  name: string;
  description?: string | null;
}

export interface AcpConfigOptionGroup {
  group: string;
  name: string;
  options: AcpConfigOptionValue[];
}

export interface AcpSessionConfigOption {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
  type: 'select' | string;
  currentValue: string;
  options?: Array<AcpConfigOptionValue | AcpConfigOptionGroup>;
}

export interface AcpAntigravityTierMeta {
  name?: string;
  id?: string;
  upgradeUri?: string;
}

export interface AcpAntigravitySessionMeta {
  antigravity?: {
    tier?: AcpAntigravityTierMeta;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface AcpSessionNewParams {
  cwd: string;
  mcpServers: AcpMcpServer[];
  additionalDirectories?: string[];
}

export interface AcpSessionNewResult {
  sessionId: string;
  modes?: AcpSessionModeState | null;
  models?: AcpSessionModelState | null;
  configOptions?: AcpSessionConfigOption[] | null;
  _meta?: AcpAntigravitySessionMeta | null;
  [key: string]: unknown;
}

export interface AcpSessionLoadParams {
  sessionId: string;
  cwd: string;
  mcpServers: AcpMcpServer[];
  additionalDirectories?: string[];
}

export interface AcpSessionLoadResult {
  modes?: AcpSessionModeState | null;
  models?: AcpSessionModelState | null;
  configOptions?: AcpSessionConfigOption[] | null;
  _meta?: AcpAntigravitySessionMeta | null;
  [key: string]: unknown;
}

export interface AcpSessionForkParams {
  sessionId: string;
  cwd: string;
  mcpServers: AcpMcpServer[];
  additionalDirectories?: string[];
  _meta?: Record<string, unknown>;
}

export type AcpSessionForkResult = AcpSessionNewResult;

export type AcpContentBlock =
  | {
      type: 'text';
      text: string;
    }
  | {
      type: 'image';
      data: string;
      mimeType: string;
      uri?: string;
    }
  | {
      type: 'resource_link';
      uri: string;
      name: string;
      mimeType?: string;
      description?: string;
    }
  | {
      type: 'resource';
      resource: {
        uri: string;
        mimeType?: string;
        text?: string;
        blob?: string;
      };
    };

export interface AcpUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  // snake_case variants seen in some ACP servers
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  cached_read_tokens?: number;
  cached_write_tokens?: number;
  thought_tokens?: number;
}

export interface AcpSessionPromptParams {
  sessionId: string;
  prompt: AcpContentBlock[];
}

export interface AcpSessionPromptResult {
  stopReason: 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled' | string;
  usage?: AcpUsage | null;
  [key: string]: unknown;
}

export interface AcpToolCallContentItem {
  type: 'content' | 'diff' | 'terminal' | string;
  content?: AcpContentBlock;
  path?: string;
  oldText?: string | null;
  newText?: string;
  terminalId?: string;
  [key: string]: unknown;
}

export interface AcpToolCallLocation {
  path: string;
  line?: number | null;
}

export interface AcpToolCallUpdatePayload {
  toolCallId: string;
  title?: string | null;
  kind?: string | null;
  status?: 'pending' | 'in_progress' | 'completed' | 'failed' | string | null;
  content?: AcpToolCallContentItem[] | null;
  locations?: AcpToolCallLocation[] | null;
  rawInput?: unknown;
  rawOutput?: unknown;
  [key: string]: unknown;
}

export interface AcpSessionUpdate {
  sessionUpdate: string;
  messageId?: string | null;
  content?: AcpContentBlock | AcpToolCallContentItem[];
  toolCallId?: string;
  title?: string | null;
  kind?: string | null;
  status?: string | null;
  locations?: AcpToolCallLocation[] | null;
  rawInput?: unknown;
  rawOutput?: unknown;
  currentModeId?: string;
  configOptions?: AcpSessionConfigOption[];
  used?: number;
  size?: number;
  cost?: {
    amount?: number;
    currency?: string;
  } | null;
  usage?: AcpUsage;
  _meta?: {
    antigravity?: {
      turnUsage?: AcpUsage;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  } | null;
  entries?: Array<{
    content: string;
    priority?: string;
    status?: string;
  }>;
  availableCommands?: Array<{
    name: string;
    description?: string;
  }>;
  [key: string]: unknown;
}

export interface AcpSessionUpdateNotificationParams {
  sessionId: string;
  update: AcpSessionUpdate;
}

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' | string;
}

export interface AcpRequestPermissionParams {
  sessionId: string;
  toolCall: AcpToolCallUpdatePayload;
  options: AcpPermissionOption[];
}

export interface AcpRequestPermissionResult {
  outcome:
    | { outcome: 'selected'; optionId: string }
    | { outcome: 'cancelled' };
}
