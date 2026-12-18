BEGIN;

-- Native Codex rows keep their non-null IDs. Vercel Harness rows use the
-- LinkSense projection turn and leave both native columns null.
ALTER TABLE "conversation_turn_start_intents"
    DROP CONSTRAINT "conversation_turn_start_intents_runner_result_check",
    ADD CONSTRAINT "conversation_turn_start_intents_runner_result_check" CHECK (
        (
            "ai_harness" = 'codex'
            AND (
                (
                    "runner_status" = 'runner_succeeded'
                    AND (
                        ("codex_thread_id" IS NULL AND "codex_turn_id" IS NULL)
                        OR ("codex_thread_id" IS NOT NULL AND "codex_turn_id" IS NOT NULL)
                    )
                )
                OR (
                    "runner_status" <> 'runner_succeeded'
                    AND "codex_thread_id" IS NULL
                    AND "codex_turn_id" IS NULL
                )
            )
        )
        OR (
            "ai_harness" IN ('pi', 'dsh', 'claude', 'ai-sdk')
            AND "codex_thread_id" IS NULL
            AND "codex_turn_id" IS NULL
        )
    );

COMMIT;
