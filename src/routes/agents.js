// Agent health: which PCs are reporting, what version of agent.ps1 they run, and whether
// their auto-updater is still doing its job - so none of this needs a trip to the PC.
import { Router } from 'express';
import { getDb } from '../db.js';
import { requireAdmin } from '../auth.js';
import { agentHealth } from '../reports/facts.js';

const router = Router();
router.use(requireAdmin);

// Where publish-agent.ps1 puts the current version. Same bucket as prohori-updater.ps1 uses.
const UPDATE_BASE =
  process.env.AGENT_UPDATE_URL || 'https://prohori-agent.s3.ap-southeast-2.amazonaws.com/agent';

// An agent that has not been replaced this long after a release is a stuck updater.
// The updater runs hourly, so two hours is one missed round plus room for a slow PC.
const UPDATE_GRACE_MS = 2 * 60 * 60 * 1000;
// The updater touches updater.last every hour; the agent reports it within 15 minutes.
const CHECK_STALE_MS = 3 * 60 * 60 * 1000;

let cached = { at: 0, value: null };

/** The version published to S3, cached for 10 minutes (and never fatal when unreachable). */
async function publishedVersion() {
  if (Date.now() - cached.at < 10 * 60 * 1000) return cached.value;
  let value = null;
  try {
    const res = await fetch(`${UPDATE_BASE}/version.txt?t=${Date.now()}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const text = (await res.text()).trim().toLowerCase();
      if (/^[0-9a-f]{64}$/.test(text)) value = text;
    }
  } catch {
    // offline, bucket moved, no S3 at all - the page still works, it just cannot compare
  }
  cached = { at: Date.now(), value };
  return value;
}

/**
 * How the auto-update is doing on one PC.
 * `unknown` is used wherever an older agent or an older updater simply does not report it,
 * so a missing answer is never shown as a failure.
 */
function updateState(emp, published) {
  if (emp.agentVersion == null) return { state: 'unknown', reason: 'This agent is too old to report its version.' };
  if (!emp.updaterInstalled) return { state: 'missing', reason: 'Auto-updater is not installed on this PC.' };
  if (!published) return { state: 'unknown', reason: 'Could not read the published version from S3.' };
  if (emp.agentVersion === published) return { state: 'current', reason: 'Running the published version.' };

  const since = emp.updaterLastUpdate ? Date.now() - new Date(emp.updaterLastUpdate).getTime() : null;
  if (since !== null && since < UPDATE_GRACE_MS) {
    return { state: 'updating', reason: 'A new version was published; this PC should pick it up within the hour.' };
  }
  return { state: 'behind', reason: 'Running an old version and the updater has not replaced it.' };
}

// GET /api/agents -> one row per PC, with version and updater health
router.get('/agents', async (_req, res) => {
  const [employees, published] = await Promise.all([
    getDb().collection('employees').find({}).toArray(),
    publishedVersion(),
  ]);

  const now = Date.now();
  const agents = employees
    .map((e) => {
      const health = agentHealth(e);
      const update = updateState(e, published);
      const checkMs = e.updaterLastCheck ? now - new Date(e.updaterLastCheck).getTime() : null;
      return {
        employeeId: e._id,
        name: e.name || e._id,
        hostname: e.hostname || null,
        username: e.username || null,
        status: health.status,
        lastSeen: health.lastSeen,
        sinceMs: health.sinceMs,
        installedAt: e.createdAt ?? null,
        version: e.agentVersion ?? null,
        versionName: e.agentVersionName ?? null,
        startedAt: e.agentStartedAt ?? null,
        uptimeMs: e.agentStartedAt ? now - new Date(e.agentStartedAt).getTime() : null,
        updater: {
          installed: e.updaterInstalled ?? null,
          lastCheck: e.updaterLastCheck ?? null,
          lastUpdate: e.updaterLastUpdate ?? null,
          // older updaters never write the heartbeat file, so null means "cannot tell"
          checkStale: checkMs === null ? null : checkMs > CHECK_STALE_MS,
        },
        update,
      };
    })
    .sort((a, b) => (b.lastSeen ? new Date(b.lastSeen).getTime() : 0) - (a.lastSeen ? new Date(a.lastSeen).getTime() : 0));

  res.json({
    publishedVersion: published,
    updateBase: UPDATE_BASE,
    agents,
  });
});

export default router;
