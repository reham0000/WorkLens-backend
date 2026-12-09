// Train the model from the terminal: npm run train
import { connectDb, closeDb } from '../db.js';
import { trainAndSave } from './classifier.js';

await connectDb();
console.log('Training model...');
const m = await trainAndSave();
console.log(`Done. samples=${m.totalSamples} (your labels=${m.userLabels}, built-in=${m.seedSamples})`);
console.log(`Vocabulary: ${m.vocabSize} | Loss: ${m.finalLoss.toFixed(4)}`);
console.log(m.accuracy == null ? 'Accuracy: (not enough test data)' : `Test accuracy: ${(m.accuracy * 100).toFixed(1)}% on ${m.testSize} examples`);
await closeDb();
