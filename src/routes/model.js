import { Router } from 'express';
import { requireAdmin } from '../auth.js';
import { getModelInfo, trainAndSave, getClassifier } from '../ml/classifier.js';
import { getDb } from '../db.js';
import { emitChange } from '../realtime.js';

const router = Router();
router.use(requireAdmin);

// GET /api/model  -> latest model metrics
router.get('/model', async (_req, res) => {
  const [info, labelCount] = await Promise.all([getModelInfo(), getDb().collection('labels').countDocuments()]);
  res.json({ model: info, labelCount });
});

// POST /api/model/train
let training = false;
router.post('/model/train', async (_req, res) => {
  if (training) return res.status(409).json({ error: 'Training already running' });
  training = true;
  try {
    const metrics = await trainAndSave();
    res.json({ ok: true, metrics });
    // a new model re-classifies everything, so reports and the model page both change
    emitChange('model', { accuracy: metrics.accuracy ?? null });
  } finally {
    training = false;
  }
});

// POST /api/model/predict  { app, title }  -> test the model
router.post('/model/predict', async (req, res) => {
  const classify = await getClassifier();
  res.json(classify(req.body?.app, req.body?.title));
});

export default router;
