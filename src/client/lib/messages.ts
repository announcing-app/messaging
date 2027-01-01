import type { DeleteMessagesRequest } from '../../shared/api.ts'
import { DELETE_LIMIT } from '../../shared/api.ts'
import { post } from './api.ts'

export async function deleteMessages(ids: string[]): Promise<void> {
  for (let start = 0; start < ids.length; start += DELETE_LIMIT) {
    const body: DeleteMessagesRequest = {
      ids: ids.slice(start, start + DELETE_LIMIT),
    }
    await post('/api/room/messages/delete', body)
  }
}
