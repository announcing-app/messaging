const DATABASE = 'messaging'
const STORE = 'keys'
const MASTER = 'master'

export interface StoredMasterKey {
  key: CryptoKey
  keyVersion: number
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
}

export async function loadMasterKey(): Promise<StoredMasterKey | undefined> {
  const value: unknown = await run('readonly', store => store.get(MASTER))
  return isStoredMasterKey(value)
    ? value
    : undefined
}

export async function saveMasterKey(value: StoredMasterKey): Promise<void> {
  await run('readwrite', store => store.put(value, MASTER))
}

export async function clearMasterKey(): Promise<void> {
  await run('readwrite', store => store.delete(MASTER))
}
