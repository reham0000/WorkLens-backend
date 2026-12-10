// Live agent settings the dashboard can change without reinstalling the agent.
// Only plain configuration values (how often to screenshot, on/off) — never code.
// The agent reads these from the reply to its regular /api/agent/activity POST.
import { getDb } from './db.js';

const ID = 'agent';

export const AGENT_DEFAULTS = {
  screenshots: true,
  screenshotIntervalSec: Number(process.env.AGENT_SHOT_INTERVAL_SEC) || 300,
};

let cache = null;

function clean(doc = {}) {
  const s = { ...AGENT_DEFAULTS, ...doc };
  return {
    screenshots: Boolean(s.screenshots),
    // 30 s … 1 h; keeps the agent from hammering the server or doing nothing
    screenshotIntervalSec: Math.min(3600, Math.max(30, Math.round(Number(s.screenshotIntervalSec) || AGENT_DEFAULTS.screenshotIntervalSec))),
  };
}

export async function getAgentConfig() {
  if (cache) return cache;
  const doc = await getDb().collection('settings').findOne({ _id: ID });
  cache = clean(doc || {});
  return cache;
}

export async function setAgentConfig(patch) {
  const next = clean({ ...(await getAgentConfig()), ...patch });
  await getDb().collection('settings').updateOne({ _id: ID }, { $set: next }, { upsert: true });
  cache = next;
  return next;
}
