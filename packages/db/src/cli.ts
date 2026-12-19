import { fileURLToPath } from 'node:url';

import { bootstrap } from './bootstrap.js';
import { readAdminConfig, roleUrl } from './config.js';
import { loadRootEnv } from './env-file.js';
import { migrate } from './migrate.js';
import { MIGRATOR_ROLE } from './roles.js';
import { seedDemo } from './seed-demo.js';
import { seedList } from './seed-list.js';

// Operator commands (never used by the application at runtime):
//   node dist/cli.js bootstrap   roles and database (superuser connection DB_ADMIN_URL)
//   node dist/cli.js migrate     pending migrations, as durchschlag_migrator
//   node dist/cli.js seed-demo   the demo tenant (dev, CI, demo deployment; never automatic in production)
// Settings: root .env or the environment. Output names databases and files, never credentials.

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

async function main(command: string | undefined): Promise<void> {
  loadRootEnv();
  const config = readAdminConfig();
  const database = process.env['DB_NAME'] ?? 'durchschlag';
  switch (command) {
    case 'bootstrap':
      await bootstrap({ ...config, database });
      console.log(`roles and database "${database}" are in place`);
      return;
    case 'migrate': {
      const { applied } = await migrate({
        connectionString: roleUrl(
          config.adminUrl,
          MIGRATOR_ROLE,
          config.migratorPassword,
          database,
        ),
        directory: MIGRATIONS,
      });
      console.log(applied.length > 0 ? `applied: ${applied.join(', ')}` : 'nothing to apply');
      return;
    }
    case 'seed-demo': {
      const { created } = await seedDemo(
        roleUrl(config.adminUrl, MIGRATOR_ROLE, config.migratorPassword, database),
      );
      console.log(created ? 'demo tenant created' : 'demo tenant already present');
      return;
    }
    case 'seed-list': {
      const result = await seedList(
        roleUrl(config.adminUrl, MIGRATOR_ROLE, config.migratorPassword, database),
      );
      console.log(`list seed: ${String(result.inserted)} invoices`);
      return;
    }
    default:
      console.error('usage: node dist/cli.js <bootstrap|migrate|seed-demo|seed-list>');
      process.exitCode = 2;
  }
}

main(process.argv[2]).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
