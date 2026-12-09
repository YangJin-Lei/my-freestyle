import { randomUUID } from "node:crypto";

export interface ConfirmationToken {
  readonly token: string;
  readonly expiresAt: string;
}

export interface ConfirmationIssuer {
  issue(): ConfirmationToken;
  /** 单次使用：消费成功返回 true，令牌不存在/过期/已使用返回 false。 */
  consume(token: string): boolean;
}

/**
 * 人工确认令牌签发器。令牌只在内存中保存、单次使用、短 TTL，
 * 只能由确认接口签发，Agent 无法自行构造。
 */
export function createConfirmationIssuer(ttlMs = 120_000): ConfirmationIssuer {
  const tokens = new Map<string, number>();

  const sweep = (): void => {
    const now = Date.now();
    for (const [token, expiresAt] of tokens) {
      if (expiresAt <= now) {
        tokens.delete(token);
      }
    }
  };

  return {
    issue() {
      sweep();
      const token = randomUUID();
      const expiresAt = Date.now() + ttlMs;
      tokens.set(token, expiresAt);
      return { token, expiresAt: new Date(expiresAt).toISOString() };
    },

    consume(token) {
      const expiresAt = tokens.get(token);
      if (expiresAt === undefined) {
        return false;
      }
      tokens.delete(token);
      return expiresAt > Date.now();
    },
  };
}
