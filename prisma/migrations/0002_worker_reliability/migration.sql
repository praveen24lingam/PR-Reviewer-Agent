-- GitHub App installation that delivered the PR event; the background worker
-- authenticates with it. Nullable so rows created before this migration remain valid.
ALTER TABLE "review_runs" ADD COLUMN "installation_id" BIGINT;

-- At most one running job per review run. This is the database-level guarantee that
-- two workers (or a manual rerun racing a CI wake-up) never process the same review
-- concurrently. Prisma schema cannot express partial indexes, so it lives only here;
-- do not drop it if `prisma migrate dev` proposes to.
CREATE UNIQUE INDEX "review_jobs_one_running_per_run"
  ON "review_jobs"("review_run_id")
  WHERE "status" = 'running';
