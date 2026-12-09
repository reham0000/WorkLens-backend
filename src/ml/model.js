// Custom AI model: TF-IDF features + multinomial logistic regression (softmax),
// trained with gradient descent. No ML library needed.

import { CLASSES, tokenize } from './tokenizer.js';

const MAX_VOCAB = 20000;

/** Build vocabulary + IDF from training docs (arrays of tokens). */
function buildVocab(docs) {
  const df = new Map();
  for (const tokens of docs) {
    for (const t of new Set(tokens)) df.set(t, (df.get(t) || 0) + 1);
  }
  const vocab = [...df.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_VOCAB)
    .map(([t]) => t);
  const n = docs.length;
  const idf = vocab.map((t) => Math.log((1 + n) / (1 + df.get(t))) + 1);
  return { vocab, idf };
}

/** Sparse TF-IDF vector, L2-normalised: [[index, value], ...] */
function vectorize(tokens, index, idf) {
  const tf = new Map();
  for (const t of tokens) {
    const i = index.get(t);
    if (i !== undefined) tf.set(i, (tf.get(i) || 0) + 1);
  }
  const vec = [...tf.entries()].map(([i, c]) => [i, c * idf[i]]);
  const norm = Math.sqrt(vec.reduce((s, [, v]) => s + v * v, 0)) || 1;
  return vec.map(([i, v]) => [i, v / norm]);
}

function softmax(z) {
  const m = Math.max(...z);
  const e = z.map((v) => Math.exp(v - m));
  const s = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / s);
}

function scores(vec, W, b) {
  return b.map((bias, k) => {
    let s = bias;
    for (const [i, v] of vec) s += W[k][i] * v;
    return s;
  });
}

/**
 * Train the model.
 * @param {{app:string,title:string,label:string,weight?:number}[]} samples
 */
export function trainModel(samples, { epochs = 300, lr = 1.0, l2 = 1e-4 } = {}) {
  const usable = samples.filter((s) => CLASSES.includes(s.label));
  if (usable.length < 3) throw new Error('At least 3 labeled examples are needed to train');

  const docs = usable.map((s) => tokenize(s.app, s.title));
  const { vocab, idf } = buildVocab(docs);
  const index = new Map(vocab.map((t, i) => [t, i]));
  const X = docs.map((d) => vectorize(d, index, idf));
  const y = usable.map((s) => CLASSES.indexOf(s.label));
  const w = usable.map((s) => s.weight ?? 1);
  const wSum = w.reduce((a, c) => a + c, 0);

  const K = CLASSES.length;
  const V = vocab.length;
  const W = Array.from({ length: K }, () => new Float64Array(V));
  const b = new Array(K).fill(0);

  let loss = 0;
  for (let epoch = 0; epoch < epochs; epoch++) {
    const gW = Array.from({ length: K }, () => new Float64Array(V));
    const gb = new Array(K).fill(0);
    loss = 0;

    for (let n = 0; n < X.length; n++) {
      const p = softmax(scores(X[n], W, b));
      loss -= w[n] * Math.log(p[y[n]] + 1e-12);
      for (let k = 0; k < K; k++) {
        const err = w[n] * (p[k] - (k === y[n] ? 1 : 0));
        gb[k] += err;
        for (const [i, v] of X[n]) gW[k][i] += err * v;
      }
    }

    const step = lr / wSum;
    for (let k = 0; k < K; k++) {
      b[k] -= step * gb[k];
      const Wk = W[k];
      const gk = gW[k];
      for (let i = 0; i < V; i++) Wk[i] -= step * gk[i] + lr * l2 * Wk[i];
    }
    loss /= wSum;
  }

  return {
    type: 'tfidf-softmax-regression',
    classes: CLASSES,
    vocab,
    idf,
    W: W.map((row) => Array.from(row, (v) => Math.round(v * 1e5) / 1e5)),
    b,
    finalLoss: loss,
    samples: usable.length,
  };
}

/** Predict a single activity -> { label, confidence, probs } */
export function predict(model, app, title) {
  if (!model._index) model._index = new Map(model.vocab.map((t, i) => [t, i]));
  const vec = vectorize(tokenize(app, title), model._index, model.idf);
  const probs = softmax(scores(vec, model.W, model.b));
  let best = 0;
  for (let k = 1; k < probs.length; k++) if (probs[k] > probs[best]) best = k;
  return { label: model.classes[best], confidence: probs[best], probs };
}

/** Shuffle + split, train on 80%, measure on 20%. */
export function evaluate(samples, opts) {
  const data = [...samples];
  // deterministic shuffle so results are repeatable
  let seed = 42;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = data.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [data[i], data[j]] = [data[j], data[i]];
  }
  const cut = Math.max(1, Math.floor(data.length * 0.8));
  const train = data.slice(0, cut);
  const test = data.slice(cut);
  if (test.length === 0) return { accuracy: null, testSize: 0, confusion: null };

  const model = trainModel(train, opts);
  const confusion = CLASSES.map(() => CLASSES.map(() => 0));
  let correct = 0;
  for (const s of test) {
    const { label } = predict(model, s.app, s.title);
    confusion[CLASSES.indexOf(s.label)][CLASSES.indexOf(label)]++;
    if (label === s.label) correct++;
  }
  return { accuracy: correct / test.length, testSize: test.length, confusion };
}
