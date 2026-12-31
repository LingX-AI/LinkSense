-- The next published migration does not admit browser intent usage.
-- Preserve exactly the rows to restore, even when a real assistant response has the same operation.
BEGIN;

CREATE TABLE "_legacy_browser_intent_usage" ("id" UUID PRIMARY KEY);

WITH staged AS (
  UPDATE "model_usage_records"
     SET "workload" = 'assistant_response'
   WHERE "workload" = 'browser_use_intent'
   RETURNING "id"
)
INSERT INTO "_legacy_browser_intent_usage" ("id")
SELECT "id" FROM staged;

COMMIT;
