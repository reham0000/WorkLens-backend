// Demo data: today's activity for 3 fake employees (to try out the dashboard).
// npm run seed          -> add demo data
// npm run seed -- clear -> remove demo data
import { connectDb, closeDb } from './db.js';
import { dayRange } from './time.js';

const db = await connectDb();
const DEMO = ['demo-rahim', 'demo-karim', 'demo-nusrat'];

await db.collection('activities').deleteMany({ employeeId: { $in: DEMO } });
await db.collection('employees').deleteMany({ _id: { $in: DEMO } });

if (process.argv[2] === 'clear') {
  console.log('Demo data removed.');
} else {
  const { start } = dayRange();
  const profiles = {
    'demo-rahim': [['code', 'api.js - backend - Visual Studio Code', 0.5], ['chrome', 'Pull requests · GitHub - Google Chrome', 0.15], ['chrome', 'Funny Videos - YouTube - Google Chrome', 0.1], ['teams', 'Daily Standup | Microsoft Teams', 0.1], ['explorer', 'Downloads - File Explorer', 0.05]],
    'demo-karim': [['excel', 'Sales Report December.xlsx - Excel', 0.3], ['chrome', '(12) Facebook - Google Chrome', 0.3], ['whatsapp', 'WhatsApp', 0.1], ['outlook', 'Inbox - Outlook', 0.1]],
    'demo-nusrat': [['winword', 'Client Proposal.docx - Word', 0.35], ['chrome', 'Inbox - Gmail - Google Chrome', 0.2], ['figma', 'Landing Page – Figma', 0.25], ['chrome', 'New Tab - Google Chrome', 0.05]],
  };
  const names = { 'demo-rahim': 'Rahim (demo)', 'demo-karim': 'Karim (demo)', 'demo-nusrat': 'Nusrat (demo)' };

  const docs = [];
  for (const [id, apps] of Object.entries(profiles)) {
    // 9:00 to 18:00 local, 5-minute segments
    for (let m = 9 * 60; m < 18 * 60; m += 5) {
      const s = new Date(start.getTime() + m * 60000);
      if (s > new Date()) break;
      let r = Math.random();
      let pick = null;
      for (const a of apps) if ((r -= a[2]) < 0) { pick = a; break; }
      const idle = !pick || (m >= 13 * 60 && m < 14 * 60); // lunch = idle
      const [app, title] = pick || apps[0];
      docs.push({ employeeId: id, app, title, idle, start: s, end: new Date(s.getTime() + 300000), duration: 300 });
    }
    await db.collection('employees').insertOne({ _id: id, name: names[id], hostname: `PC-${id.slice(5).toUpperCase()}`, username: id.slice(5), lastSeen: new Date(), createdAt: new Date() });
  }
  if (docs.length) await db.collection('activities').insertMany(docs);
  console.log(`Inserted ${docs.length} demo activity segments for ${DEMO.length} employees.`);
}
await closeDb();
