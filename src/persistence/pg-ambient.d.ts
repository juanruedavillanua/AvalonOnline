declare module 'pg' {
  import { PgClientLike, PgPoolLike } from './postgres-game-command-adapter';

  export interface PoolConfig {
    connectionString?: string;
    max?: number;
    idleTimeoutMillis?: number;
    connectionTimeoutMillis?: number;
    ssl?: boolean | { rejectUnauthorized?: boolean; ca?: string | string[] };
  }

  export class Pool implements PgPoolLike {
    constructor(config?: PoolConfig);
    connect(): Promise<PgClientLike>;
    end(): Promise<void>;
  }
}
