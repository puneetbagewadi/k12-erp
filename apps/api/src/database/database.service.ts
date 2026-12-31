import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';

function normalizeConnectionString(raw: string): string {
  // pg accepts sslmode=require; strip Prisma-only ?pgbouncer=true if present.
  return raw
    .replace('pgbouncer=true&', '')
    .replace('&pgbouncer=true', '')
    .replace('?pgbouncer=true', '');
}

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly pool: Pool;

  constructor() {
    const conn = process.env.DATABASE_URL || process.env.DIRECT_DATABASE_URL;
    if (!conn) {
      throw new Error('DATABASE_URL or DIRECT_DATABASE_URL must be configured');
    }
    this.pool = new Pool({
      connectionString: normalizeConnectionString(conn),
      max: Number(process.env.DB_POOL_MAX ?? 10),
      // Unnamed queries only — safe with Supavisor transaction mode (port 6543).
      allowExitOnIdle: true,
    });
  }

  async query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: T[]; rowCount: number | null }> {
    const res = await this.pool.query<T>(text, params);
    return { rows: res.rows, rowCount: res.rowCount };
  }

  async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
