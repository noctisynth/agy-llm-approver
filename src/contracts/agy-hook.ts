export interface PreToolUseToolCall {
  id?: string;
  name: string;
  args?: Record<string, unknown>;
}

export interface PreToolUseInput {
  artifactDirectoryPath?: string;
  conversationId?: string;
  rootConversationId?: string;
  cwd?: string;
  hookEventName?: string;
  lastUserInput?: string;
  modelName?: string;
  stepIdx?: number;
  toolCall: PreToolUseToolCall;
  transcriptPath?: string;
  workspacePaths?: string[];
}

export type PreToolUseDecision = 'allow' | 'deny' | 'ask' | 'force_ask';

export interface PreToolUseOutput {
  decision: PreToolUseDecision;
  reason?: string;
  permissionOverrides?: string[];
  overwrite?: Record<string, unknown>;
}
