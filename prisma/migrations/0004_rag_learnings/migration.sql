-- CreateTable
CREATE TABLE "review_learnings" (
    "id" UUID NOT NULL,
    "repository_id" BIGINT NOT NULL,
    "repository_full_name" TEXT NOT NULL,
    "pull_number" INTEGER NOT NULL,
    "file_path" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "lesson" TEXT NOT NULL,
    "code_context" TEXT,
    "source_comment_id" BIGINT,
    "author" TEXT,
    "score" INTEGER NOT NULL DEFAULT 1,
    "embedding" DOUBLE PRECISION[] DEFAULT ARRAY[]::DOUBLE PRECISION[],
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "review_learnings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "review_learnings_source_comment_id_key" ON "review_learnings"("source_comment_id");

-- CreateIndex
CREATE INDEX "review_learnings_repository_full_name_created_at_idx" ON "review_learnings"("repository_full_name", "created_at");

-- CreateIndex
CREATE INDEX "review_learnings_repository_id_pull_number_idx" ON "review_learnings"("repository_id", "pull_number");
