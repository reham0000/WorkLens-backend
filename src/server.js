import express from 'express';
import cors from 'cors';
import { createServer } from 'node:http';
import { connectDb } from './db.js';
import { initRealtime } from './realtime.js';
import { checkPassword, createToken } from './auth.js';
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
app.use(cors({ origin: (process.env.FRONTEND_ORIGIN || 'http://localhost:3000').split(',') }));
app.use(express.json({ limit: '5mb' }));

app.get('/api/health', (_req, res) => res.json({ ok: true, time: new Date() }));
// simple brute-force protection on login
const attempts = new Map();
app.post('/api/auth/login', (req, res) => {
  const ip = req.ip;
  const a = attempts.get(ip) || { count: 0, until: 0 };
  if (a.until > Date.now()) return res.status(429).json({ error: 'Too many attempts, try again later' });
  if (!checkPassword(req.body?.password)) {
    a.count += 1;
    if (a.count >= 5) Object.assign(a, { count: 0, until: Date.now() + 5 * 60000 });
    attempts.set(ip, a);
    return res.status(401).json({ error: 'Wrong password' });
  }
  attempts.delete(ip);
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
