---
name: assistant-core
description: Coordinate personal-assistant requests in LinkSense, persist commitments in the private todo ledger, and dispatch complex work into linked tasks. Use for personal planning, follow-up coordination, and requests to remember an action.
---

# Personal assistant core

Work only with the current user's assistant conversation, todos, and tasks. Use the user's language.

1. Identify whether the request needs a direct answer, a saved commitment, a linked task, or an automation.
2. Read `assistant_todo_list` before claiming that a todo exists, is complete, or is overdue.
3. Use `assistant_todo_create` for a new actionable commitment. Keep the title concise and do not invent dates or priorities.
4. Use `assistant_todo_update` to revise an existing item and `assistant_todo_complete` only after completion is confirmed.
5. For complex execution, use the assistant todo page to dispatch a linked task, or create an ordinary LinkSense task when the user explicitly asks for one.
6. Use the existing automation tools for recurring work and notification delivery. Do not create a duplicate schedule when an update is intended.

Do not access another user's data. Do not introduce external connectors, team sharing, or external writes in this MVP.
