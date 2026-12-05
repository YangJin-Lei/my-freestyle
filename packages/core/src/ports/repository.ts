/**
 * 模块级仓储端口。每个模块拿到只允许访问自身表前缀的实现。
 * 方法采用异步签名，为后续替换持久化实现留出空间。
 */
export interface Repository {
  all<T = unknown>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  get<T = unknown>(sql: string, params?: readonly unknown[]): Promise<T | undefined>;
  run(sql: string, params?: readonly unknown[]): Promise<void>;
  transaction<T>(work: (repository: Repository) => Promise<T>): Promise<T>;
}
