import 'dotenv/config';
import { loadConfig } from './config.js';
import { ensureDefaultSettings } from './context.js';
import { openDatabase } from './db.js';
import { seedDatabase } from './seed.js';
import { istDate } from './utils.js';

const config = loadConfig({ seedDemoData: true, schedulerEnabled: false });
const db = openDatabase(config.databasePath);
ensureDefaultSettings(db, config.now().toISOString());

const result = seedDatabase(db, config, { today: istDate(config.now()) });
if (!result.seeded) {
  console.log(`Seed skipped: ${result.reason}`);
} else {
  console.log('Demo data seeded successfully.');
  console.log(JSON.stringify(result.counts, null, 2));
  console.log(`As of: ${result.as_of}`);
  console.log('Demo accounts: admin / Admin@123 · maker / Maker@123 · checker / Checker@123');
}
db.close();
