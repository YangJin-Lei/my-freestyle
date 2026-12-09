import { randomUUID } from "node:crypto";

export interface ConfirmationToken {
  readonly token: string;
  readonly capabilityId: string;
  readonly expiresAt: string;
}

export interface ConfirmationIssuer {
  /** 为指定 side_effect 能力签发单次令牌。 */
  issue(capabilityId: string): ConfirmationToken;
  /** 单次使用：令牌必须匹配 capabilityId，且未过期。 */
  consume(token: string, capabilityId: string): boolean;
}

interface StoredConfirmation {
  readonly capabilityId: string;
  readonly expiresAt: number;
}

/**
 * 人工确认令牌签发器。令牌只在内存中保存、绑定能力 id、单次使用、短 TTL。
 * 签发接口应仅接受浏览器同源请求，避免 Agent 自签自用。
 */
export function createConfirmationIssuer(ttlMs = 120_000): ConfirmationIssuer {
  const tokens = new Map<string, StoredConfirmation>();

  const sweep = (): void => {
    const now = Date.now();
    for (const [token, stored] of tokens) {
      if (stored.expiresAt <= now) {
        tokens.delete(token);
      }
    }
  };

  return {
    issue(capabilityId) {
      if (!capabilityId) {
        throw new Error("confirmation_capability_required");
      }
      sweep();
      const token = randomUUID();
      const expiresAt = Date.now() + ttlMs;
      tokens.set(token, { capabilityId, expiresAt });
      return { token, capabilityId, expiresAt: new Date(expiresAt).toISOString() };
    },

    consume(token, capabilityId) {
      const stored = tokens.get(token);
      if (stored === undefined) {
        return false;
      }
      tokens.delete(token);
      return stored.capabilityId === capabilityId && stored.expiresAt > Date.now();
    },
  };
}
