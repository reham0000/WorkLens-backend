// App + window title -> tokens (features) for the model.
// Example: ("vs code", "page.tsx - debugging the API")
//   -> ["app:code", "page", "tsx", "debugging", "the", "api", "page_tsx", ...,
//       "cn:dev"]            <- the meaning layer, see concepts.js
//
// Word tokens say *what was written*; cn: tokens say *what it was about*. The second kind
// is what keeps the model from being blank when it meets words it has never seen before.

import { APP_ALIAS, conceptsFor } from './concepts.js';

export const CLASSES = ['productive', 'neutral', 'unproductive'];

export function normalizeApp(app) {
  return String(app || 'unknown').toLowerCase().replace(/\.exe$/, '').trim();
}

/** normalizeApp + alias table: "vs code", "vscode" and "code" all become "code". */
export function canonicalApp(app) {
  const name = normalizeApp(app);
  return APP_ALIAS[name] ?? name;
}

// Not canonicalApp: this key identifies the rows already stored in the labels collection,
// so changing it would orphan every label you have set by hand.
export function labelKey(app, title) {
  return `${normalizeApp(app)}|${String(title || '').toLowerCase().trim()}`;
}

/** The words of a window title, lowercased, numbers dropped. */
export function titleWords(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/\d+/g, ' ') // numbers (dates, counts) carry little meaning
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2);
}

/** Which concepts an activity is about, without the "cn:" prefix - for showing in the UI. */
export function conceptNames(app, title) {
  return conceptsFor([...titleWords(title), canonicalApp(app)]).map((t) => t.slice(3));
}

export function tokenize(app, title) {
  const words = titleWords(title);
  const app_ = canonicalApp(app);

  const tokens = [`app:${app_}`, ...words];
  for (let i = 0; i < words.length - 1; i++) tokens.push(`${words[i]}_${words[i + 1]}`);
  tokens.push(...conceptsFor([...words, app_]));
  return tokens;
}
