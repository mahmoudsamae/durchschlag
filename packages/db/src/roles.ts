/** Owns the schema and runs migrations. Never used by the application at runtime. */
export const MIGRATOR_ROLE = 'durchschlag_migrator';

/** Runtime role of the application: not the owner, no BYPASSRLS, only the privileges it needs (ADR-0008). */
export const APP_ROLE = 'durchschlag_app';
