// Loads local DB credentials. Tests run against the seeded dev database (npm run db:seed).
try { process.loadEnvFile('.env.test'); } catch { process.loadEnvFile('.env.local'); }
