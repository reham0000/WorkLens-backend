// Activity -> category. Priority:
//   1. A label you set manually (labels collection)
//   2. The trained AI model
//   3. Simple keyword rules (when no model exists yet)
import { getDb } from '../db.js';
import { labelKey } from './tokenizer.js';
import { predict, trainModel, evaluate } from './model.js';
import { ruleClassify } from './rules.js';
import { SEED_SAMPLES } from './seed-data.js';

let cachedModel = null;
let modelLoaded = false;
let labelCache = null; // Map key -> label

export async function loadModel() {
  const doc = await getDb().collection('models').find().sort({ createdAt: -1 }).limit(1).next();
  cachedModel = doc ? doc.model : null;
  modelLoaded = true;
  return cachedModel;
}

/** The trained model itself (null when none has been trained yet). */
export async function getModel() {
  if (!modelLoaded) await loadModel();
  return cachedModel;
}

async function getLabels() {
  if (!labelCache) {
    const docs = await getDb().collection('labels').find({}, { projection: { key: 1, label: 1 } }).toArray();
    labelCache = new Map(docs.map((d) => [d.key, d.label]));
  }
  return labelCache;
}

export function invalidateLabels() {
  labelCache = null;
}

/** Returns a sync classify(app, title) function with labels + model preloaded. */
export async function getClassifier() {
  if (!modelLoaded) await loadModel();
  const labels = await getLabels();
  const model = cachedModel;
  return (app, title) => {
    const manual = labels.get(labelKey(app, title));
    if (manual) return { label: manual, source: 'manual', confidence: 1 };
    if (model) {
      const p = predict(model, app, title);
      return { label: p.label, source: 'model', confidence: p.confidence };
    }
    return { label: ruleClassify(app, title), source: 'rule', confidence: null };
  };
}

/** Train a new model from seed examples + your labels, store it in MongoDB. */
export async function trainAndSave({ includeSeed = true } = {}) {
  const db = getDb();
  const userLabels = await db.collection('labels').find().toArray();
  const userSamples = userLabels.map((l) => ({ app: l.app, title: l.title, label: l.label, weight: 3 }));
  const seed = includeSeed ? SEED_SAMPLES.map((s) => ({ ...s, weight: 1 })) : [];
  const samples = [...seed, ...userSamples];

  const started = Date.now();
  const metrics = evaluate(samples);
  const model = trainModel(samples);
  const doc = {
    createdAt: new Date(),
    trainMs: Date.now() - started,
    metrics: {
      ...metrics,
      totalSamples: samples.length,
      userLabels: userSamples.length,
      seedSamples: seed.length,
      vocabSize: model.vocab.length,
      finalLoss: model.finalLoss,
    },
    model,
  };
  await db.collection('models').insertOne(doc);
  // keep only the 5 latest models
  const old = await db.collection('models').find({}, { projection: { _id: 1 } }).sort({ createdAt: -1 }).skip(5).toArray();
  if (old.length) await db.collection('models').deleteMany({ _id: { $in: old.map((o) => o._id) } });

  cachedModel = model;
  modelLoaded = true;
  return doc.metrics;
}

export async function getModelInfo() {
  const doc = await getDb()
    .collection('models')
    .find({}, { projection: { model: 0 } })
    .sort({ createdAt: -1 })
    .limit(1)
    .next();
  return doc;
}
