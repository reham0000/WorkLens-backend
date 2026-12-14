import { MongoClient } from 'mongodb';

let client;
let db;

export async function connectDb() {
  if (db) return db;
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set in .env');
  client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  db = client.db(process.env.MONGODB_DB || 'office_monitor');

  await Promise.all([
    db.collection('activities').createIndex({ employeeId: 1, start: 1 }),
    db.collection('activities').createIndex({ start: 1 }),
    db.collection('labels').createIndex({ key: 1 }, { unique: true }),
    db.collection('models').createIndex({ createdAt: -1 }),
    db.collection('screenshots').createIndex({ employeeId: 1, takenAt: 1 }),
    db.collection('invites').createIndex({ agentToken: 1 }, { unique: true }),
    db.collection('invites').createIndex({ createdAt: -1 }),
    db.collection('alerts').createIndex({ dedupeKey: 1 }, { unique: true }),
    db.collection('alerts').createIndex({ acknowledged: 1, createdAt: -1 }),
    db.collection('alerts').createIndex({ createdAt: 1 }, { name: 'ttl_alerts', expireAfterSeconds: 30 * 86400 }),
    // Sign-in attempts. Kept 90 days: long enough to look back after something odd,
    // short enough that the addresses are not stored forever.
    db.collection('authLog').createIndex({ at: -1 }),
    db.collection('authLog').createIndex({ at: 1 }, { name: 'ttl_authlog', expireAfterSeconds: 90 * 86400 }),
    ensureScreenshotTtl(db),
  ]);
  return db;
}

/** Keep screenshots for SCREENSHOT_RETENTION_DAYS days; MongoDB's TTL index deletes them afterwards. */
async function ensureScreenshotTtl(db) {
  const days = Number(process.env.SCREENSHOT_RETENTION_DAYS) || 7;
  const seconds = Math.round(days * 86400);
  try {
    await db.collection('screenshots').createIndex({ createdAt: 1 }, { name: 'ttl_createdAt', expireAfterSeconds: seconds });
  } catch (err) {
    // index already exists with another retention -> update it
    if (err.code !== 85 && err.code !== 86) throw err;
    await db.command({ collMod: 'screenshots', index: { name: 'ttl_createdAt', expireAfterSeconds: seconds } });
  }
}

export function getDb() {
  if (!db) throw new Error('Database not connected yet');
  return db;
}

export async function closeDb() {
  if (client) await client.close();
  client = undefined;
  db = undefined;
}
