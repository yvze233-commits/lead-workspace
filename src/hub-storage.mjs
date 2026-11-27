import {immediateTransaction} from './storage-utils.mjs';

export const DEFAULT_COMMAND_TIMEOUT = 28000;

export function prepareHubStorage(db) {
 db.exec(`CREATE INDEX IF NOT EXISTS logs_received_at ON logs(receivedAt);
 CREATE INDEX IF NOT EXISTS customer_owners_device_updated ON customer_owners(deviceId,updatedAt);
 CREATE INDEX IF NOT EXISTS remote_commands_device_status_created ON remote_commands(deviceId,status,createdAt)`);
 immediateTransaction(db,()=>{
  if(!db.prepare('PRAGMA table_info(remote_commands)').all().some(column=>column.name==='expiresAt')){
   db.exec('ALTER TABLE remote_commands ADD COLUMN expiresAt TEXT');
  }
 });
}

export function takePendingCommands(db,deviceId,now = Date.now()) {
 const at=new Date(now).toISOString();
 const legacyCutoff=new Date(now-DEFAULT_COMMAND_TIMEOUT).toISOString();
 return immediateTransaction(db,()=>{
  db.prepare(`UPDATE remote_commands SET status='timeout',updatedAt=? WHERE deviceId=? AND status='pending'
   AND (expiresAt<=? OR (expiresAt IS NULL AND createdAt<=?))`).run(at,deviceId,at,legacyCutoff);
  const rows=db.prepare("SELECT * FROM remote_commands WHERE deviceId=? AND status='pending' ORDER BY createdAt ASC LIMIT 5").all(deviceId);
  const mark=db.prepare("UPDATE remote_commands SET status='running',updatedAt=? WHERE id=?");
  for(const row of rows)mark.run(at,row.id);
  return rows;
 });
}
