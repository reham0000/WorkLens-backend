import { Router } from 'express';
import { requireAdmin } from '../auth.js';
import { getModelInfo, trainAndSave, getClassifier, getModel } from '../ml/classifier.js';
import { tokenize, canonicalApp, conceptNames } from '../ml/tokenizer.js';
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
    // cn: tokens are the meaning layer, reported separately as `concepts`.
    const plain = tokens.filter((t) => !t.includes('_') && !t.startsWith('cn:'));
    const unknown = [...new Set(plain.filter((t) => !vocab.has(t)))];
    out.coverage = {
      known: plain.filter((t) => vocab.has(t)).length,
      total: plain.length,
      knownApp: vocab.has(`app:${canonicalApp(app)}`),
      unknown: unknown.map((t) => (t.startsWith('app:') ? t.slice(4) : t)).slice(0, 6),
      concepts: conceptNames(app, title).slice(0, 6),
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

  // The model stores canonical app names ("vs code" was learned as "code"), so the label
  // counts have to be folded the same way or an aliased app loses its place in the order.
  const byApp = new Map();
  for (const c of counted) {
    const name = canonicalApp(c._id);
    byApp.set(name, (byApp.get(name) ?? 0) + c.n);
  }
  const apps = [...byApp.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name)
    .filter((a) => known.has(a));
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
