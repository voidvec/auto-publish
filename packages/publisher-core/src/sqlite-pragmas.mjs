export const REQUIRED_SQLITE_PRAGMAS = Object.freeze([
  'PRAGMA journal_mode = WAL;',
  'PRAGMA busy_timeout = 5000;'
]);

export function applyRequiredSqlitePragmas(db) {
  for (const stmt of REQUIRED_SQLITE_PRAGMAS) db.exec(stmt);
  return REQUIRED_SQLITE_PRAGMAS;
}
