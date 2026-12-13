import type { JobStatus } from "../models/preview";

export type { JobStatus };

export interface JobRecord {
  readonly id: string;
  readonly kind: string;
  readonly status: JobStatus;
  readonly payload?: unknown;
  readonly result?: unknown;
  readonly attempts: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface JobUpdate {
  readonly status?: JobStatus;
  readonly result?: unknown;
  readonly attempts?: number;
}

export interface JobQuery {
  readonly kind?: string;
  readonly status?: JobStatus;
  readonly limit?: number;
}

/**
 * 持久化任务端口。实现方负责落库；记录在进程重启后仍可查询，
 * 未完成的任务由实现方在启动时标记为中断。
 */
export interface JobStore {
  create(kind: string, payload?: unknown): Promise<JobRecord>;
  update(id: string, patch: JobUpdate): Promise<void>;
  get(id: string): Promise<JobRecord | undefined>;
  list(query?: JobQuery): Promise<readonly JobRecord[]>;
  /** 将所有非终态任务标记为失败（进程重启后调用），返回处理数量。 */
  failInterrupted(): Promise<number>;
}
