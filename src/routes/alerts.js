// Dashboard endpoints for the alerts system (notifications).
import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDb } from '../db.js';
import { requireAdmin } from '../auth.js';
import { emitChange } from '../realtime.js';
import { getAlertSettings, setAlertSettings, evaluateNow } from '../alerts/engine.js';

const router = Router();
router.use(requireAdmin);

// GET /api/alerts?status=active|all&limit=100  -> list + active count (for the bell badge)
router.get('/alerts', async (req, res) => {
  const db = getDb();
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const filter = req.query.status === 'all' ? {} : { acknowledged: false };
  const [alerts, active] = await Promise.all([
    db.collection('alerts').find(filter).sort({ createdAt: -1 }).limit(limit).toArray(),
    db.collection('alerts').countDocuments({ acknowledged: false }),
  ]);
  res.json({ alerts, active });
});

// POST /api/alerts/evaluate -> run the rules right now (used by "Check now")
router.post('/alerts/evaluate', async (_req, res) => {
  const created = await evaluateNow();
  res.json({ ok: true, created: created || 0 });
});

// POST /api/alerts/ack-all -> mark every active alert as read
router.post('/alerts/ack-all', async (_req, res) => {
  const r = await getDb()
    .collection('alerts')
    .updateMany({ acknowledged: false }, { $set: { acknowledged: true, acknowledgedAt: new Date() } });
  res.json({ ok: true, acknowledged: r.modifiedCount });
  emitChange('alerts');
});

// POST /api/alerts/:id/ack -> mark one as read
router.post('/alerts/:id/ack', async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'bad id' });
  await getDb()
    .collection('alerts')
    .updateOne({ _id: new ObjectId(req.params.id) }, { $set: { acknowledged: true, acknowledgedAt: new Date() } });
  res.json({ ok: true });
  emitChange('alerts');
});

// DELETE /api/alerts/:id
router.delete('/alerts/:id', async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'bad id' });
  await getDb().collection('alerts').deleteOne({ _id: new ObjectId(req.params.id) });
  res.json({ ok: true });
  emitChange('alerts');
});

// GET /api/alerts/settings  &  PUT (thresholds)
router.get('/alert-settings', async (_req, res) => {
  res.json(await getAlertSettings());
});

router.put('/alert-settings', async (req, res) => {
  const next = await setAlertSettings(req.body || {});
  res.json(next);
  emitChange('settings', { alerts: next }); // other open tabs follow along
  // re-check immediately so the dashboard reflects the new thresholds without waiting a minute
  evaluateNow().catch(() => {});
});

export default router;
