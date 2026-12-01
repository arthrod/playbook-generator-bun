declare module "npm:hono" {
  export * from "hono";
}

declare module "https://esm.town/v/std/sqlite/main.ts" {
  export interface SqliteExecuteResult {
    rows: unknown[][];
    columns: string[];
    rowsAffected: number;
    lastInsertRowid?: number | bigint;
  }

  export type SqliteQueryInput = string | { sql: string; args?: unknown[] };

  export const sqlite: {
    execute(sql: string, args?: unknown[]): Promise<SqliteExecuteResult>;
    execute(query: { sql: string; args?: unknown[] }): Promise<SqliteExecuteResult>;
    execute(sqlOrQuery: SqliteQueryInput, args?: unknown[]): Promise<SqliteExecuteResult>;
  };
}

declare module "https://esm.town/v/std/utils/index.ts" {
  export function readFile(reqPath: string, baseUrl?: string): Promise<string>;
  export function serveFile(reqPath: string, baseUrl?: string): Promise<Response>;
}

declare module "https://esm.town/v/std/openai" {
  export { OpenAI } from "openai";
}

declare namespace Deno {
  const env: {
    get(key: string): string | undefined;
    set(key: string, value: string): void;
    delete(key: string): void;
    toObject(): Record<string, string>;
  };
}
