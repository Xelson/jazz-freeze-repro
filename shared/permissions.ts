import { definePermissions } from 'jazz-tools'

import { app } from './schema.ts'

// Mirrors the messenger's real policy. The `users.allowRead` rule is the point:
// it's NOT `.always()` — it's a PER-ROW conditional with a subquery into
// chat_members (read your own row, or any user reachable via a readable
// chat_members row = co-membership grant). During a query settle this fires
// `provenance_row_matches_current_select_policy` / `PolicyContextEvaluator` for
// every candidate row — a significant slice of the production freeze profile that
// a `.always()` policy skips entirely. chats / chat_members stay open so the
// co-membership grant resolves and the seeder can write.
export const permissions = definePermissions(app, ({ policy, session, anyOf, allowedTo }) => {
	policy.users.allowRead.where(anyOf([
		{ id: session.user_id },
		allowedTo.readReferencing(policy.chat_members, 'userId'),
	]))
	policy.users.allowInsert.always()
	policy.users.allowUpdate.always()
	policy.users.allowDelete.always()

	policy.chats.allowRead.always()
	policy.chats.allowInsert.always()
	policy.chats.allowUpdate.always()
	policy.chats.allowDelete.always()

	policy.chat_members.allowRead.always()
	policy.chat_members.allowInsert.always()
	policy.chat_members.allowUpdate.always()
	policy.chat_members.allowDelete.always()
})
