// Meaning, not just spelling.
//
// The model matches words exactly, so "coding" and "programming" were two unrelated
// strangers to it, and a window title full of words it had never seen left it with no
// signal at all (that is where the famous ~50% "no idea" answer came from).
//
// Two small dictionaries fix most of that without any library, model download or API:
//
//   APP_ALIAS  - the same program under different names ("vs code" -> "code"), so a
//                variant spelling reuses everything already learned about that app.
//   CONCEPTS   - words that mean roughly the same thing in an office, grouped under one
//                concept token ("coding", "debug", "github" -> cn:dev).
//
// IMPORTANT: a concept does NOT say productive or unproductive. It only says "these words
// are about the same thing". Whether cn:dev means productive is learned from the labels,
// so an imperfect grouping cannot force a wrong verdict - and if you label differently,
// the model follows you, not this file.
//
// Safe to edit: add a word to a list and retrain. Nothing else needs to change.

/** The same program under different names -> one canonical name. */
export const APP_ALIAS = {
  'vs code': 'code',
  vscode: 'code',
  'code - insiders': 'code',
  'visual studio code': 'code',
  devenv: 'visualstudio',
  'visual studio': 'visualstudio',
  'google chrome': 'chrome',
  'microsoft edge': 'msedge',
  edge: 'msedge',
  msedgewebview2: 'msedge',
  'mozilla firefox': 'firefox',
  winword: 'word',
  'microsoft word': 'word',
  'microsoft excel': 'excel',
  powerpnt: 'powerpoint',
  'microsoft powerpoint': 'powerpoint',
  'ms-teams': 'teams',
  'microsoft teams': 'teams',
  olk: 'outlook',
  'microsoft outlook': 'outlook',
  'windows explorer': 'explorer',
  'file explorer': 'explorer',
  pwsh: 'powershell',
  'windows powershell': 'powershell',
  'windows terminal': 'windowsterminal',
  'sublime text': 'sublime_text',
  'notepad plus plus': 'notepad++',
  idea: 'idea64',
  pycharm: 'pycharm64',
  webstorm: 'webstorm64',
  'adobe photoshop': 'photoshop',
  'adobe illustrator': 'illustrator',
  tally: 'tallyprime',
  'whatsapp desktop': 'whatsapp',
};

/** Words that mean about the same thing, grouped under one concept. */
export const CONCEPTS = {
  dev: ['code', 'coding', 'coder', 'program', 'programming', 'programmer', 'develop', 'developer', 'development', 'debug', 'debugging', 'compile', 'build', 'git', 'github', 'gitlab', 'bitbucket', 'commit', 'merge', 'branch', 'pull', 'repo', 'repository', 'npm', 'node', 'python', 'java', 'javascript', 'typescript', 'react', 'nextjs', 'vue', 'angular', 'php', 'laravel', 'django', 'api', 'rest', 'localhost', 'terminal', 'bash', 'shell', 'docker', 'kubernetes', 'sql', 'query', 'database', 'mongodb', 'mysql', 'postgres', 'redis', 'stackoverflow', 'npmjs', 'jsx', 'tsx', 'json', 'yaml', 'css', 'scss', 'html', 'script', 'function', 'class', 'variable', 'error', 'exception', 'stacktrace', 'traceback', 'refactor', 'deploy', 'server', 'backend', 'frontend', 'devtools', 'console', 'compiler', 'syntax', 'framework', 'library', 'package', 'module', 'endpoint', 'migration', 'unit', 'pytest', 'jest'],
  design: ['figma', 'photoshop', 'illustrator', 'canva', 'design', 'designer', 'mockup', 'wireframe', 'prototype', 'psd', 'logo', 'banner', 'poster', 'layout', 'typography', 'font', 'vector', 'artboard', 'thumbnail', 'palette', 'render'],
  office: ['excel', 'spreadsheet', 'worksheet', 'workbook', 'word', 'docx', 'xlsx', 'pdf', 'invoice', 'report', 'ledger', 'accounts', 'accounting', 'salary', 'payroll', 'budget', 'sheet', 'presentation', 'powerpoint', 'slide', 'tally', 'voucher', 'receipt', 'balance', 'audit', 'form', 'template', 'contract', 'proposal', 'quotation', 'stock', 'inventory', 'attendance', 'timesheet'],
  comm: ['gmail', 'mail', 'email', 'inbox', 'outlook', 'teams', 'slack', 'zoom', 'meet', 'meeting', 'call', 'conference', 'message', 'chat', 'reply', 'forward', 'compose', 'draft', 'client', 'support', 'ticket', 'helpdesk', 'calendar', 'schedule', 'appointment'],
  social: ['facebook', 'instagram', 'tiktok', 'twitter', 'reddit', 'snapchat', 'messenger', 'whatsapp', 'imo', 'likes', 'comments', 'followers', 'reels', 'stories', 'newsfeed', 'timeline', 'tinder', 'dating', 'meme', 'memes', 'viral', 'trending', 'threads', 'quora'],
  video: ['youtube', 'netflix', 'hotstar', 'prime', 'movie', 'movies', 'episode', 'season', 'trailer', 'stream', 'streaming', 'watch', 'song', 'songs', 'music', 'spotify', 'gaana', 'drama', 'serial', 'webseries', 'anime', 'cinema', 'clip', 'vlog', 'funny', 'comedy', 'playlist', 'subtitle', 'dubbed', 'natok'],
  game: ['game', 'games', 'gaming', 'steam', 'valorant', 'pubg', 'freefire', 'dota', 'minecraft', 'roblox', 'csgo', 'fifa', 'clash', 'ludo', 'player', 'gameplay', 'respawn', 'lobby'],
  shopping: ['daraz', 'amazon', 'aliexpress', 'shopping', 'cart', 'checkout', 'price', 'buy', 'order', 'flipkart', 'bikroy', 'offer', 'discount', 'deal', 'delivery', 'coupon', 'wishlist'],
  news: ['news', 'prothomalo', 'bbc', 'cnn', 'bdnews', 'cricket', 'livescore', 'espn', 'score', 'sports', 'football', 'politics', 'headline', 'breaking', 'weather', 'horoscope'],
  system: ['explorer', 'settings', 'control', 'panel', 'manager', 'downloads', 'folder', 'desktop', 'recycle', 'properties', 'update', 'install', 'setup', 'uninstall', 'drive', 'device', 'bluetooth', 'wifi', 'printer', 'defender', 'antivirus', 'startup', 'registry'],
  ai: ['chatgpt', 'claude', 'gemini', 'copilot', 'perplexity', 'prompt', 'openai', 'anthropic', 'deepseek', 'midjourney'],
  browse: ['google', 'search', 'chrome', 'firefox', 'msedge', 'browser', 'tab', 'bing', 'wikipedia', 'bookmark', 'history', 'incognito'],
  learn: ['tutorial', 'course', 'lesson', 'documentation', 'docs', 'guide', 'manual', 'reference', 'example', 'udemy', 'coursera', 'freecodecamp', 'w3schools', 'geeksforgeeks', 'blog', 'article', 'learning'],
};

/**
 * Crude English suffix stripper, so an inflected word can still reach its concept:
 * "refactoring" -> "refactor" -> cn:dev. It is not meant to produce real words.
 */
const SUFFIXES = ['ingly', 'ings', 'ing', 'edly', 'ed', 'ers', 'er', 'ment', 'tions', 'tion', 'ies', 'es', 's'];
export function stemWord(word) {
  if (word.length < 5) return word;
  for (const suffix of SUFFIXES) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
      let stem = word.slice(0, word.length - suffix.length);
      // "stopping" -> "stopp" -> "stop"
      if (stem.length > 3 && stem[stem.length - 1] === stem[stem.length - 2]) stem = stem.slice(0, -1);
      return stem;
    }
  }
  return word;
}

/** word -> ['cn:dev', ...] */
const CONCEPT_OF = new Map();
for (const [concept, list] of Object.entries(CONCEPTS)) {
  for (const word of list) {
    if (!CONCEPT_OF.has(word)) CONCEPT_OF.set(word, new Set());
    CONCEPT_OF.get(word).add(`cn:${concept}`);
  }
}

/** The same table keyed by stem, so inflected forms match too. */
const CONCEPT_OF_STEM = new Map();
for (const [word, concepts] of CONCEPT_OF) {
  const stem = stemWord(word);
  if (!CONCEPT_OF_STEM.has(stem)) CONCEPT_OF_STEM.set(stem, new Set());
  for (const c of concepts) CONCEPT_OF_STEM.get(stem).add(c);
}

/** Every concept token these words belong to, no duplicates. */
export function conceptsFor(words) {
  const found = new Set();
  for (const word of words) {
    for (const c of CONCEPT_OF.get(word) ?? []) found.add(c);
    for (const c of CONCEPT_OF_STEM.get(stemWord(word)) ?? []) found.add(c);
  }
  return [...found];
}
