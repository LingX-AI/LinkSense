-- Meter standalone desktop generation without adding conversation or turn rows.
-- Preserve every previously admitted workload/model-kind pair.
BEGIN;

ALTER TABLE "model_usage_records"
  DROP CONSTRAINT "model_usage_records_workload_check",
  DROP CONSTRAINT "model_usage_records_model_kind_check",
  ADD CONSTRAINT "model_usage_records_workload_check" CHECK (
    "workload" IN (
      'document_embedding',
      'query_embedding',
      'rerank',
      'memory_generation',
      'task_title_generation',
      'browser_use_intent',
      'image_generation',
      'assistant_response'
    )
  ),
  ADD CONSTRAINT "model_usage_records_model_kind_check" CHECK (
    "model_kind" IN ('embedding', 'rerank', 'generation', 'image')
    AND (
      ("workload" IN ('document_embedding', 'query_embedding') AND "model_kind" = 'embedding')
      OR ("workload" = 'rerank' AND "model_kind" = 'rerank')
      OR ("workload" IN ('memory_generation', 'task_title_generation', 'browser_use_intent', 'assistant_response') AND "model_kind" = 'generation')
      OR ("workload" = 'image_generation' AND "model_kind" = 'image')
    )
  );

COMMIT;
