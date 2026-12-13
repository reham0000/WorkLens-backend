import { Router } from 'express';
import { requireAdmin } from '../auth.js';
import { getModelInfo, trainAndSave, getClassifier, getModel } from '../ml/classifier.js';
import { tokenize, normalizeApp } from '../ml/tokenizer.js';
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

// POST /api/model/predict  { app, title }  -> test the model.
// Also reports how much of the input the model actually recognises: with no known words
// its answer is only its prior (~50%), which looks like a wrong guess but means "no idea".
router.post('/model/predict', async (req, res) => {
  const { app, title } = req.body ?? {};
  const [classify, model] = await Promise.all([getClassifier(), getModel()]);
  const out = classify(app, title);

  if (model) {
    const vocab = new Set(model.vocab);
    const tokens = tokenize(app, title);
    const unknown = [...new Set(tokens.filter((t) => !vocab.has(t) && !t.includes('_')))];
    out.coverage = {
      known: tokens.filter((t) => vocab.has(t)).length,
      total: tokens.length,
      knownApp: vocab.has(`app:${normalizeApp(app)}`),
      unknown: unknown.map((t) => (t.startsWith('app:') ? t.slice(4) : t)).slice(0, 6),
    };
  }
  res.json(out);
});

// GET /api/model/apps  -> the apps the model actually knows, most-labelled first
router.get('/model/apps', async (_req, res) => {
  const model = await getModel();
  if (!model) return res.json({ apps: [] });

  const known = new Set(model.vocab.filter((t) => t.startsWith('app:')).map((t) => t.slice(4)));
  const counted = await getDb()
    .collection('labels')
    .aggregate([{ $group: { _id: '$app', n: { $sum: 1 } } }, { $sort: { n: -1 } }])
    .toArray();

  const apps = counted.map((c) => c._id).filter((a) => known.has(a));
  for (const a of known) if (!apps.includes(a)) apps.push(a);
  res.json({ apps: apps.slice(0, 30) });
});

// GET /api/model/example  -> a real app + window title, as the agent actually sends them
router.get('/model/example', async (_req, res) => {
  const [doc] = await getDb()
    .collection('activities')
    .aggregate([{ $match: { title: { $exists: true, $nin: [null, ''] } } }, { $sample: { size: 1 } }, { $project: { _id: 0, app: 1, title: 1 } }])
    .toArray();
  res.json(doc ?? { app: '', title: '' });
});

export default router;
