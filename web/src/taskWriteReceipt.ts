import { readJSON, request, writeReplyUncertain } from './api.ts'
import type { Change } from './model.ts'

export async function confirmedWrite(requestId: string, write: () => Promise<Change>) {
  try {
    return await write()
  } catch (error) {
    if (writeReplyUncertain(error)) {
      const receipt = await request('task-writes/' + requestId).then(response =>
        response.status === 204 ? undefined : readJSON<Change>(response),
      ).catch(() => undefined)
      if (receipt) return receipt
    }
    throw error
  }
}
