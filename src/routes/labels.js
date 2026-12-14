// Training data: activities you label in the dashboard
import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDb } from '../db.js';
import { requireAdmin } from '../auth.js';
import { CLASSES, labelKey, normalizeApp } from '../ml/tokenizer.js';
import { getClassifier, invalidateLabels } from '../ml/classifier.js';
import { emitChange } from '../realtime.js';

const router = Router();
router.use(requireAdmin);

// GET /api/labels/unlabeled?days=14&limit=50
// Most used windows that you have not labeled yet, with the model's guess.
router.get('/labels/unlabeled', async (req, res) => {
  const days = Math.min(Number(req.query.days) || 14, 90);
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const db = getDb();
  const since = new Date(Date.now() - days * 86400000);

  const [labeled, groups] = await Promise.all([
    db.collection('labels').distinct('key'),
    db
      .collection('activities')
      .aggregate([
        { $match: { start: { $gte: since }, idle: false } },
        { $group: { _id: { a: '$app', t: '$title' }, seconds: { $sum: '$duration' }, people: { $addToSet: '$employeeId' } } },
        { $sort: { seconds: -1 } },
        { $limit: 2000 },
      ])
      .toArray(),
  ]);
  const labeledSet = new Set(labeled);
  const classify = await getClassifier();

  const items = groups
    .filter((g) => !labeledSet.has(labelKey(g._id.a, g._id.t)))
    .slice(0, limit)
    .map((g) => {
      const c = classify(g._id.a, g._id.t);
      return { app: g._id.a, title: g._id.t, seconds: g.seconds, people: g.people.length, suggestion: c.label, confidence: c.confidence, source: c.source };
    });
  res.json(items);
});

// The page sizes the dashboard may offer. The server owns this list, so the browser cannot
// ask for 100000 rows at once, and the UI's choices always match what the server will serve.
const PAGE_SIZES = [25, 50, 100, 200];
const DEFAULT_PAGE_SIZE = 25;

/**
 * Work out the page to serve from whatever the request asked for.
 * Anything missing, out of range or not a number falls back to something sensible instead
 * of failing, and the answer always reports what was actually used, so the page can follow.
 */
function pageFor(query, total) {
  const asked = Number(query.pageSize);
  const pageSize = PAGE_SIZES.includes(asked) ? asked : DEFAULT_PAGE_SIZE;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const wanted = Math.floor(Number(query.page));
  // past the end (say, after deleting the last rows) lands on the last page, not on nothing
  const page = Number.isFinite(wanted) ? Math.min(Math.max(1, wanted), pages) : 1;
  return { page, pageSize, pages };
}

// GET /api/labels?page=1&pageSize=25 -> one page of labels, newest first.
router.get('/labels', async (req, res) => {
  const labels = getDb().collection('labels');
  const total = await labels.countDocuments();
  const { page, pageSize, pages } = pageFor(req.query, total);

  const items = await labels
    .find()
    .sort({ updatedAt: -1, _id: -1 }) // _id breaks ties, so rows never jump between pages
    .skip((page - 1) * pageSize)
    .limit(pageSize)
    .toArray();

  res.json({ items, total, page, pageSize, pages, pageSizes: PAGE_SIZES });
});

// POST /api/labels  { app, title, label }  or  { items: [...] }
router.post('/labels', async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [req.body];
  const ops = [];
  for (const it of items) {
    if (!it || !CLASSES.includes(it.label)) continue;
    const app = normalizeApp(it.app);
    const title = String(it.title || '').slice(0, 300);
    ops.push({
      updateOne: {
        filter: { key: labelKey(app, title) },
        update: { $set: { app, title, label: it.label, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } },
        upsert: true,
      },
    });
  }
  if (!ops.length) return res.status(400).json({ error: `label must be one of ${CLASSES.join(', ')}` });
  await getDb().collection('labels').bulkWrite(ops);
  invalidateLabels();
  res.json({ ok: true, saved: ops.length });
  // a label changes how past activity is classified, so every report changes too
  emitChange('labels', { saved: ops.length });
});

// DELETE /api/labels/:id
router.delete('/labels/:id', async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'bad id' });
  await getDb().collection('labels').deleteOne({ _id: new ObjectId(req.params.id) });
  invalidateLabels();
  res.json({ ok: true });
  emitChange('labels', { deleted: 1 });
});

export default router;
