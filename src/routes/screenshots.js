import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDb } from '../db.js';
import { requireAdmin } from '../auth.js';
import { getClassifier } from '../ml/classifier.js';
import { dayRange } from '../time.js';
import { getAgentConfig, setAgentConfig } from '../agentConfig.js';
import { emitChange } from '../realtime.js';

const router = Router();
router.use(requireAdmin);

// GET/PUT screenshot capture settings (how often the agent takes a screenshot).
// Applies to every PC; installed agents pick it up on their next report.
router.get('/screenshot-config', async (_req, res) => {
  res.json(await getAgentConfig());
});

router.put('/screenshot-config', async (req, res) => {
  const next = await setAgentConfig(req.body || {});
  res.json(next);
  emitChange('settings', { screenshots: next }); // other open tabs follow along
});

// GET /api/screenshots?employeeId=..&date=YYYY-MM-DD  -> list (without image bytes)
router.get('/screenshots', async (req, res) => {
  const employeeId = String(req.query.employeeId || '');
  if (!employeeId) return res.status(400).json({ error: 'employeeId required' });
  const { start, end } = dayRange(req.query.date);
  const [list, classify] = await Promise.all([
    getDb()
      .collection('screenshots')
      .find({ employeeId, takenAt: { $gte: start, $lt: end } }, { projection: { image: 0, thumb: 0 } })
      .sort({ takenAt: 1 })
      .toArray(),
    getClassifier(),
  ]);
  res.json(list.map((s) => ({ ...s, label: classify(s.app, s.title).label })));
});

// GET /api/screenshots/stats -> storage used
router.get('/screenshots/stats', async (_req, res) => {
  const [r] = await getDb()
    .collection('screenshots')
    .aggregate([{ $group: { _id: null, count: { $sum: 1 }, bytes: { $sum: '$size' }, oldest: { $min: '$takenAt' } } }])
    .toArray();
  res.json({
    count: r?.count || 0,
    bytes: r?.bytes || 0,
    oldest: r?.oldest || null,
    retentionDays: Number(process.env.SCREENSHOT_RETENTION_DAYS) || 7,
  });
});

// GET /api/screenshots/:id/image?size=thumb|full -> JPEG bytes
router.get('/screenshots/:id/image', async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'bad id' });
  const field = req.query.size === 'thumb' ? 'thumb' : 'image';
  const doc = await getDb()
    .collection('screenshots')
    .findOne({ _id: new ObjectId(req.params.id) }, { projection: { [field]: 1 } });
  if (!doc?.[field]) return res.status(404).json({ error: 'not found' });
  res.set('Content-Type', 'image/jpeg');
  res.set('Cache-Control', 'private, max-age=86400');
  res.send(Buffer.from(doc[field].buffer));
});

// DELETE /api/screenshots/:id
router.delete('/screenshots/:id', async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'bad id' });
  const doc = await getDb().collection('screenshots').findOneAndDelete({ _id: new ObjectId(req.params.id) }, { projection: { employeeId: 1 } });
  res.json({ ok: true });
  emitChange('screenshots', { employeeId: doc?.employeeId ?? null });
});

export default router;
