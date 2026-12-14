import { fileURLToPath } from 'node:url';

import { bootstrap } from './bootstrap.js';
import { readAdminConfig, roleUrl } from './config.js';
import { loadRootEnv } from './env-file.js';
import { migrate } from './migrate.js';
import { MIGRATOR_ROLE } from './roles.js';

// Operator commands (never used by the application at runtime):
//   node dist/cli.js bootstrap   roles and database (superuser connection DB_ADMIN_URL)
//   node dist/cli.js migrate     pending migrations, as durchschlag_migrator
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
    default:
      console.error('usage: node dist/cli.js <bootstrap|migrate>');
      process.exitCode = 2;
  }
}

main(process.argv[2]).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
