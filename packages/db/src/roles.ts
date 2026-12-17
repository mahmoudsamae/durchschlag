/** Owns the schema and runs migrations. Never used by the application at runtime. */
export const MIGRATOR_ROLE = 'durchschlag_migrator';

/** Runtime role of the application: not the owner, no BYPASSRLS, only the privileges it needs (ADR-0008). */
export const APP_ROLE = 'durchschlag_app';

/** Role of the job worker: claims jobs through SECURITY DEFINER functions, reads tenant data only while it holds a job lease (ADR-0012). */
export const WORKER_ROLE = 'durchschlag_worker';
