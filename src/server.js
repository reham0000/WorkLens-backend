import express from 'express';
import cors from 'cors';
import { createServer } from 'node:http';
import { connectDb } from './db.js';
import { initRealtime } from './realtime.js';
import { checkPassword, createToken } from './auth.js';
import { alertLockout, assertSecrets, clientIp, logAuth, loginAllowed, loginFailed, loginOk } from './security.js';
import agentRoutes from './routes/agent.js';
import reportRoutes from './routes/reports.js';
import labelRoutes from './routes/labels.js';
import modelRoutes from './routes/model.js';
import screenshotRoutes from './routes/screenshots.js';
import inviteRoutes from './routes/invites.js';
import alertRoutes from './routes/alerts.js';
import systemRoutes from './routes/system.js';
import agentHealthRoutes from './routes/agents.js';
import { startAlertsEngine } from './alerts/engine.js';

const app = express();
// Set TRUST_PROXY=1 in .env only after putting a reverse proxy (Caddy, nginx) in
// front. Without it every request would look like it came from the proxy, so one
// person guessing passwords would lock out the whole office; with it set when
// there is NO proxy, a caller could fake their address with a header.
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);
app.use(cors({ origin: (process.env.FRONTEND_ORIGIN || 'http://localhost:3000').split(',') }));
app.use(express.json({ limit: '5mb' }));

app.get('/api/health', (_req, res) => res.json({ ok: true, time: new Date() }));

// Five wrong passwords inside fifteen minutes block an address for fifteen minutes,
// and every attempt - right or wrong - is written to the terminal and to authLog.
app.post('/api/auth/login', async (req, res) => {
  const ip = clientIp(req);
  const agent = req.headers['user-agent'] || '';

  const gate = loginAllowed(ip);
  if (!gate.allowed) {
    await logAuth('login-blocked', { ip, detail: `still blocked for ${gate.retryAfterSec}s`, agent });
    res.set('Retry-After', String(gate.retryAfterSec));
    return res.status(429).json({ error: `Too many wrong passwords. Try again in ${Math.ceil(gate.retryAfterSec / 60)} minutes.` });
  }

  if (!checkPassword(req.body?.password)) {
    const f = loginFailed(ip);
    await logAuth('login-failed', { ip, detail: f.locked ? `blocked for ${f.lockMinutes} minutes` : `${f.left} tries left`, agent });
    if (f.locked) {
      await alertLockout(ip, 5);
      res.set('Retry-After', String(f.lockMinutes * 60));
      return res.status(429).json({ error: `Too many wrong passwords. Try again in ${f.lockMinutes} minutes.` });
    }
    // The count is only spelled out on the last two tries. Warning the real admin
    // before a 15-minute wait is worth more than the little it tells a guesser,
    // who learns nothing useful until the lockout is already close.
    const warn = f.left <= 2 ? ` ${f.left} ${f.left === 1 ? 'try' : 'tries'} left before a 15-minute block.` : '';
    return res.status(401).json({ error: `Wrong password.${warn}`, triesLeft: f.left });
  }

  loginOk(ip);
  await logAuth('login-ok', { ip, agent });
  res.json({ token: createToken() });
});

app.use('/api/agent', agentRoutes);
app.use('/api', inviteRoutes); // before the others: /join and /install are public
app.use('/api', reportRoutes);
app.use('/api', labelRoutes);
app.use('/api', modelRoutes);
app.use('/api', screenshotRoutes);
app.use('/api', alertRoutes);
app.use('/api', systemRoutes);
app.use('/api', agentHealthRoutes);

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'Server error' });
});

assertSecrets(); // stops here, loudly, if AUTH_SECRET or ADMIN_PASSWORD is missing

const port = Number(process.env.PORT) || 4000;
const httpServer = createServer(app);
initRealtime(httpServer); // live updates over Socket.IO
connectDb()
  .then(() => {
    startAlertsEngine(); // background rule engine for idle / distraction / offline alerts
    httpServer.listen(port, '0.0.0.0', () => console.log(`API running on http://localhost:${port}`));
  })
  .catch((err) => {
    console.error('MongoDB connection failed:', err.message);
    process.exit(1);
  });
