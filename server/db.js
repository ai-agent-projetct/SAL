import { MongoClient } from 'mongodb'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

try { process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url))) } catch { /* no .env yet */ }

let client, embedded
export let db

// Uses MONGO_URL when set (Atlas or your own server); otherwise runs a private MongoDB that stores data in ./data.
export async function connect({ url = process.env.MONGO_URL, name = process.env.MONGO_DB || 'portlane', memory = false } = {}) {
  if (!url) {
    const { MongoMemoryServer } = await import('mongodb-memory-server-core')
    const instance = { ip: '127.0.0.1' }
    if (!memory) {
      instance.dbPath = fileURLToPath(new URL('../data', import.meta.url))
      instance.storageEngine = 'wiredTiger'
      mkdirSync(instance.dbPath, { recursive: true })
    }
    embedded = await MongoMemoryServer.create({ instance })
    url = embedded.getUri()
  }
  client = await MongoClient.connect(url)
  db = client.db(name)
  return db
}
export async function close() {
  await client?.close()
  await embedded?.stop({ doCleanup: true, force: false }) // removes only a temporary test folder, never ./data
}
export const col = k => db.collection('m_' + k)
export async function nextId(key) {
  const r = await db.collection('counters').findOneAndUpdate({ _id: key }, { $inc: { n: 1 } }, { upsert: true, returnDocument: 'after' })
  return r.n
}
