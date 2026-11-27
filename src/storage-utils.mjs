export function safeJsonParse(raw, fallback = {}) {
 try {return JSON.parse(raw) ?? fallback;} catch {return fallback;}
}

export function boundedJson(value, limit) {
 const json = JSON.stringify(value);
 if (Buffer.byteLength(json) <= limit) return json;
 // Each UTF-16 code unit can require up to six bytes when JSON-escaped.
 return JSON.stringify({truncated: true, preview: json.slice(0, Math.floor((limit - 40) / 6))});
}

export function configureSqlite(db) {
 db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
}

export function immediateTransaction(db, fn) {
 db.exec('BEGIN IMMEDIATE');
 try {
  const result = fn();
  db.exec('COMMIT');
  return result;
 } catch (error) {
  if (db.isTransaction) db.exec('ROLLBACK');
  throw error;
 }
}
