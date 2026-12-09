// App + window title -> tokens (features) for the model.
// Example: ("chrome", "Facebook - Google Chrome")
//   -> ["app:chrome", "facebook", "google", "chrome", "facebook_google", "google_chrome"]

export const CLASSES = ['productive', 'neutral', 'unproductive'];

export function normalizeApp(app) {
  return String(app || 'unknown').toLowerCase().replace(/\.exe$/, '').trim();
}

export function labelKey(app, title) {
  return `${normalizeApp(app)}|${String(title || '').toLowerCase().trim()}`;
}

export function tokenize(app, title) {
  const words = String(title || '')
    .toLowerCase()
    .replace(/\d+/g, ' ') // numbers (dates, counts) carry little meaning
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2);

  const tokens = [`app:${normalizeApp(app)}`, ...words];
  for (let i = 0; i < words.length - 1; i++) tokens.push(`${words[i]}_${words[i + 1]}`);
  return tokens;
}
