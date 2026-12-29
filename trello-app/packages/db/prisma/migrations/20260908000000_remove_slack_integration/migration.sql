-- Remove obsolete Slack connections and their encrypted webhook credentials.
DELETE FROM "BoardIntegration" WHERE "provider" = 'SLACK';

ALTER TABLE "BoardIntegration" DROP COLUMN "config";

ALTER TYPE "IntegrationProvider" RENAME TO "IntegrationProvider_old";
CREATE TYPE "IntegrationProvider" AS ENUM ('GITHUB');

ALTER TABLE "BoardIntegration"
  ALTER COLUMN "provider" TYPE "IntegrationProvider"
  USING ("provider"::TEXT::"IntegrationProvider");

DROP TYPE "IntegrationProvider_old";
