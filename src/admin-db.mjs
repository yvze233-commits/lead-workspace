import {backup, DatabaseSync} from 'node:sqlite';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.resolve(process.env.DATA_DIR || path.join(root, 'data'));
const database = path.join(dir, 'leads.db');
const folder = path.join(dir, 'backups');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');

function snapshot(db, file) {
 db.exec('PRAGMA busy_timeout=5000');
 db.exec("VACUUM INTO '" + file.replaceAll("'", "''") + "'");
}

function snapshotCurrent(file) {
 const db = new DatabaseSync(database);
 try { snapshot(db, file); }
 finally { db.close(); }
}

async function restore(file) {
 if (!file || !existsSync(file) || !statSync(file).isFile() ||
     (existsSync(database) && realpathSync(file) === realpathSync(database))) {
  throw Error('请选择独立备份文件');
 }
 const health = await fetch('http://127.0.0.1:' + (process.env.PORT || 8770) + '/api/health', {
  signal: AbortSignal.timeout(1500)
 }).then(response => response.ok ? response.json() : null).catch(() => null);
 if (health?.app === 'tikhub-leads') throw Error('请先运行 stop.cmd 停止工作台');
 let alive = false;
 try {
  const {pid} = JSON.parse(readFileSync(path.join(dir, 'supervisor.json'), 'utf8'));
  if (Number.isInteger(pid) && pid > 0) {
   process.kill(pid, 0);
   alive = true;
  }
 } catch {}
 if (alive) throw Error('启动器仍在运行，请先停止');

 mkdirSync(folder, {recursive: true});
 const stage = mkdtempSync(path.join(folder, '.restore-'));
 const stagedFile = path.join(stage, 'leads.db');
 const currentBackup = existsSync(database) ? path.join(folder, 'before-restore-' + stamp + '.db') : null;
 try {
  const source = new DatabaseSync(file, {readOnly: true});
  try {
   if (source.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('备份数据库校验失败');
   snapshot(source, stagedFile);
  } finally { source.close(); }

  const restored = new DatabaseSync(stagedFile);
  try {
   const outbox = {
    id: 'reporting-outbox', status: '恢复校验暂停', recoveryBlocked: true,
    error: '数据库已恢复，已暂停总部同步以保护总部较新数据。请管理员联调版本后再恢复同步。'
   };
   restored.prepare('INSERT INTO records VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
    .run(outbox.id, 'report-outbox', JSON.stringify(outbox));
   if (currentBackup) snapshotCurrent(currentBackup);
   // Let SQLite replace the database transactionally and handle any WAL left by a stopped process.
   await backup(restored, database);
  } finally { restored.close(); }
 } finally {
  rmSync(stage, {recursive: true, force: true});
 }
 console.log('备份已恢复；总部同步保持暂停。');
 if (currentBackup) console.log('原库备份：' + currentBackup);
}

try {
 const [mode, file] = process.argv.slice(2);
 if (mode === 'restore') {
  await restore(file);
 } else if (mode === 'backup') {
  if (!existsSync(database)) throw Error('本机尚无数据库');
  mkdirSync(folder, {recursive: true});
  const target = path.join(folder, 'manual-' + stamp + '.db');
  snapshotCurrent(target);
  console.log('在线备份已保存：' + target);
 } else {
  throw Error('用法：admin-db.mjs backup 或 restore 备份路径');
 }
} catch (error) {
 console.error(error.message);
 process.exitCode = 1;
}
