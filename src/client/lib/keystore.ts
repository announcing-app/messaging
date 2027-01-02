const DATABASE = 'messaging'
const STORE = 'keys'
const MASTER = 'master'
const ROOM_NAME = 'room-name'

export interface StoredMasterKey {
  key: CryptoKey
  keyVersion: number
  roomId: string
  userId: string
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('The key store is blocked by another tab'))
  })
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode)
      const request = action(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  }
  finally {
    database.close()
  }
}

function isStoredMasterKey(value: unknown): value is StoredMasterKey {
  return typeof value === 'object'
    && value !== null
    && 'key' in value
    && value.key instanceof CryptoKey
    && 'keyVersion' in value
    && typeof value.keyVersion === 'number'
    && 'roomId' in value
    && 'userId' in value
}

export async function loadMasterKey(roomId: string, userId?: string): Promise<CryptoKey | undefined> {
  const value: unknown = await run('readonly', store => store.get(MASTER))
  return isStoredMasterKey(value) && value.roomId === roomId && (userId === undefined || value.userId === userId)
    ? value.key
    : undefined
}

export async function saveRoomName(name: string): Promise<void> {
  await run('readwrite', store => store.put(name, ROOM_NAME))
}

export async function loadRoomName(): Promise<string | undefined> {
  const name: unknown = await run('readonly', store => store.get(ROOM_NAME))
  return typeof name === 'string'
    ? name
    : undefined
}

export async function saveMasterKey(value: StoredMasterKey): Promise<void> {
  await run('readwrite', store => store.put(value, MASTER))
}

export async function clearMasterKey(): Promise<void> {
  await run('readwrite', store => store.clear())
}
