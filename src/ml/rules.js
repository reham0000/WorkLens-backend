// Simple keyword rules used before a model has been trained.
import { normalizeApp } from "./tokenizer.js";

const PRODUCTIVE_APPS = [
  "code",
  "devenv",
  "idea64",
  "pycharm64",
  "webstorm64",
  "sublime_text",
  "notepad++",
  "excel",
  "winword",
  "powerpnt",
  "outlook",
  "onenote",
  "teams",
  "ms-teams",
  "zoom",
  "photoshop",
  "illustrator",
  "figma",
  "tally",
  "tallyprime",
  "postman",
  "windowsterminal",
  "cmd",
  "powershell",
  "mongodbcompass",
  "ssms",
  "acrobat",
  "acrord32",
];
const UNPRODUCTIVE_APPS = [
  "steam",
  "epicgameslauncher",
  "vlc",
  "spotify",
  "netflix",
  "whatsapp",
  "telegram",
  "messenger",
];

const UNPRODUCTIVE_WORDS = [
  "youtube",
  "facebook",
  "instagram",
  "tiktok",
  "netflix",
  "twitter",
  " x.com",
  "reddit",
  "cricbuzz",
  "prothomalo",
  "game",
  "movie",
  "natok",
  "whatsapp",
  "messenger",
  "shorts",
];
const PRODUCTIVE_WORDS = [
  "gmail",
  "docs.google",
  "google docs",
  "google sheets",
  "sheets",
  "jira",
  "github",
  "gitlab",
  "stack overflow",
  "stackoverflow",
  "notion",
  "trello",
  "slack",
  "confluence",
  "meet.google",
  "google meet",
  "chatgpt",
  "claude",
  "localhost",
  "invoice",
  "report",
  "mongodb",
  "aws",
  "azure",
];

export function ruleClassify(app, title) {
  const a = normalizeApp(app);
  const t = ` ${String(title || "").toLowerCase()}`;
  if (UNPRODUCTIVE_WORDS.some((w) => t.includes(w))) return "unproductive";
  if (PRODUCTIVE_WORDS.some((w) => t.includes(w))) return "productive";
  if (UNPRODUCTIVE_APPS.includes(a)) return "unproductive";
  if (PRODUCTIVE_APPS.includes(a)) return "productive";
  return "neutral";
}
