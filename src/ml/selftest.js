// Test the model without a database: npm run test:model
import { trainModel, predict, evaluate } from './model.js';
import { SEED_SAMPLES } from './seed-data.js';

const metrics = evaluate(SEED_SAMPLES);
console.log(`Held-out accuracy: ${(metrics.accuracy * 100).toFixed(1)}% on ${metrics.testSize} examples`);

const model = trainModel(SEED_SAMPLES);
const cases = [
  ['chrome', 'Bangla Natok - YouTube - Google Chrome'],
  ['code', 'app.tsx - dashboard - Visual Studio Code'],
  ['excel', 'Attendance December.xlsx - Excel'],
  ['msedge', 'Facebook - Microsoft Edge'],
  ['explorer', 'Documents - File Explorer'],
  ['chrome', 'Customer List - Google Sheets - Google Chrome'],
];
for (const [app, title] of cases) {
  const p = predict(model, app, title);
  console.log(`${p.label.padEnd(13)} ${(p.confidence * 100).toFixed(0).padStart(3)}%  ${app} | ${title}`);
}
