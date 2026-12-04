-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "webhook_deliveries" (
    "id" UUID NOT NULL,
    "delivery_id" TEXT NOT NULL,
    "event_name" TEXT NOT NULL,
    "action" TEXT,
    "repository_id" BIGINT,
    "pull_number" INTEGER,
    "head_sha" TEXT,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" TEXT NOT NULL,

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_runs" (
    "id" UUID NOT NULL,
    "repository_id" BIGINT NOT NULL,
    "repository_full_name" TEXT NOT NULL,
    "pull_number" INTEGER NOT NULL,
    "head_sha" TEXT NOT NULL,
    "base_ref" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "github_check_run_id" BIGINT,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "ci_deadline_at" TIMESTAMPTZ NOT NULL,
    "result_json" JSONB,
    "coverage_complete" BOOLEAN,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "review_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_jobs" (
    "id" UUID NOT NULL,
    "review_run_id" UUID NOT NULL,
    "delivery_id" TEXT,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "run_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "locked_by" TEXT,
    "lease_until" TIMESTAMPTZ,
    "last_error_code" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "review_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "webhook_deliveries_delivery_id_key" ON "webhook_deliveries"("delivery_id");

-- CreateIndex
CREATE UNIQUE INDEX "review_runs_repository_id_pull_number_head_sha_key" ON "review_runs"("repository_id", "pull_number", "head_sha");

-- CreateIndex
CREATE UNIQUE INDEX "review_jobs_delivery_id_key" ON "review_jobs"("delivery_id");

-- CreateIndex
CREATE INDEX "review_jobs_status_run_at_idx" ON "review_jobs"("status", "run_at");

-- CreateIndex
CREATE INDEX "review_jobs_review_run_id_idx" ON "review_jobs"("review_run_id");

-- CreateIndex
CREATE INDEX "review_jobs_lease_until_idx" ON "review_jobs"("lease_until");

-- AddForeignKey
ALTER TABLE "review_jobs" ADD CONSTRAINT "review_jobs_review_run_id_fkey" FOREIGN KEY ("review_run_id") REFERENCES "review_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_jobs" ADD CONSTRAINT "review_jobs_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "webhook_deliveries"("delivery_id") ON DELETE SET NULL ON UPDATE CASCADE;

