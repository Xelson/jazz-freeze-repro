import { definePermissions } from 'jazz-tools'

import { app } from './schema.ts'

// Fully open — this repro is not exercising the auth layer.
export const permissions = definePermissions(app, ({ policy }) => {
	policy.users.allowRead.always()
	policy.users.allowInsert.always()
	policy.users.allowUpdate.always()
	policy.users.allowDelete.always()
})
