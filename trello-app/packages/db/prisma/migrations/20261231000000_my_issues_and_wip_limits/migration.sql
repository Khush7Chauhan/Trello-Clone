-- Phase 8: optional soft WIP limits per column and issue creation time for the
-- cross-board My Issues view.

ALTER TABLE "Section" ADD COLUMN "wipLimit" INTEGER;

ALTER TABLE "Issue" ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
