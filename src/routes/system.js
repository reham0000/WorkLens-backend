// Storage usage for the dashboard, so the admin can see how much of the
// database quota is used and what is filling it.
import { Router } from 'express';
import { getDb } from '../db.js';
import { requireAdmin } from '../auth.js';

const router = Router();
router.use(requireAdmin);

// MongoDB Atlas' free tier (M0) is 512 MB. Override with DB_SIZE_LIMIT_MB for a paid cluster.
const LIMIT_BYTES = (Number(process.env.DB_SIZE_LIMIT_MB) || 512) * 1024 * 1024;

// GET /api/storage -> what is using the database, and how fast screenshots are growing
router.get('/storage', async (_req, res) => {
  const db = getDb();
  const retentionDays = Number(process.env.SCREENSHOT_RETENTION_DAYS) || 7;

  const [stats, names] = await Promise.all([db.stats(), db.listCollections().toArray()]);

  const collections = [];
  for (const { name } of names) {
    try {
      const s = await db.command({ collStats: name });
      collections.push({ name, docs: s.count || 0, bytes: (s.storageSize || 0) + (s.totalIndexSize || 0) });
    } catch {
      // a collection can disappear between listing and stats; skip it
    }
  }
  collections.sort((a, b) => b.bytes - a.bytes);

  const dayAgo = new Date(Date.now() - 86400_000);
  const [agg] = await db
    .collection('screenshots')
    .aggregate([{ $group: { _id: null, count: { $sum: 1 }, bytes: { $sum: '$size' }, avg: { $avg: '$size' }, oldest: { $min: '$takenAt' } } }])
    .toArray();
  const perDay = await db.collection('screenshots').countDocuments({ takenAt: { $gte: dayAgo } });

  const usedBytes = (stats.storageSize || 0) + (stats.indexSize || 0);
  const avg = Math.round(agg?.avg || 0);

  res.json({
    usedBytes,
    limitBytes: LIMIT_BYTES,
    pct: LIMIT_BYTES ? Math.min(100, Math.round((usedBytes / LIMIT_BYTES) * 1000) / 10) : 0,
    collections,
    screenshots: {
      count: agg?.count || 0,
      bytes: agg?.bytes || 0,
      avgBytes: avg,
      perDay,
      oldest: agg?.oldest || null,
      retentionDays,
      // at the current rate, screenshots settle at this size once the oldest ones start expiring
      projectedBytes: perDay * avg * retentionDays,
    },
  });
});

export default router;
