// The tools an author can switch on in the chat's "+" menu. A new tool (a canvas, charts) is added
// here, in the capabilities check, and in the agent service. Nothing else in the chat changes.
export const CHAT_TOOL_IDS = ['web_search'] as const;
export type ChatToolId = (typeof CHAT_TOOL_IDS)[number];
