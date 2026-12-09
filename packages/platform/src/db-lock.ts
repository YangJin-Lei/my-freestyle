import { AsyncLocalStorage } from "node:async_hooks";
import type { SqliteDatabase } from "./db";

interface DbLockState {
  tail: Promise<void>;
  inTransaction: boolean;
}

const locks = new WeakMap<SqliteDatabase, DbLockState>();
const storage = new AsyncLocalStorage<DbLockState>();

function stateFor(db: SqliteDatabase): DbLockState {
  let state = locks.get(db);
  if (!state) {
    state = { tail: Promise.resolve(), inTransaction: false };
    locks.set(db, state);
  }
  return state;
}

/**
 * 串行化对同一数据库连接的所有访问。better-sqlite3 是同步驱动，但 Repository
 * 的方法是异步签名，事务可能跨越 await；没有这把锁，其他请求的语句会交错进
 * 打开的事务，导致误回滚或嵌套 BEGIN 报错。已持锁的异步上下文内再次调用会
 * 直接放行（可重入），保证事务内的仓储调用不自锁。
 */
export async function withDbLock<T>(db: SqliteDatabase, work: () => T | Promise<T>): Promise<T> {
  const state = stateFor(db);
  if (storage.getStore() === state) {
    return work();
  }
  const previous = state.tail;
  let release!: () => void;
  state.tail = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await storage.run(state, work);
  } finally {
    release();
  }
}

export function assertNoOpenTransaction(db: SqliteDatabase): void {
  if (stateFor(db).inTransaction) {
    throw new Error("repository_nested_transaction");
  }
}

export function markTransactionOpen(db: SqliteDatabase): void {
  stateFor(db).inTransaction = true;
}

export function markTransactionClosed(db: SqliteDatabase): void {
  stateFor(db).inTransaction = false;
}
