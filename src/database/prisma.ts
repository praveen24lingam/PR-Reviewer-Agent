import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import type { ReadinessProbe } from '../observability/health.js';

export interface DatabaseClient extends ReadinessProbe {
  prisma: PrismaClient;
  disconnect(): Promise<void>;
}

/**
 * Creates a PrismaClient backed by pg.Pool + @prisma/adapter-pg for PostgreSQL.
 */
export function createDatabaseClient(databaseUrl: string): DatabaseClient {
  const pool = new Pool({ connectionString: databaseUrl });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  return {
    prisma,
    async checkReady(): Promise<boolean> {
      try {
        await prisma.$queryRaw`SELECT 1`;
        return true;
      } catch {
        return false;
      }
    },
    async disconnect(): Promise<void> {
      await prisma.$disconnect();
      await pool.end();
    },
  };
}
