export interface LLMMessage {
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
}

export interface LLMProvider {
  readonly id: string;
  readonly dataLeavesDevice: boolean;
  complete(messages: readonly LLMMessage[], options?: { temperature?: number }): Promise<string>;
}
