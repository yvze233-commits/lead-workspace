import {createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, randomUUID, sign, verify} from 'node:crypto';
import {linkSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import path from 'node:path';

export function loadHubSigningKey(dir, {pairing = false} = {}) {
 const file = path.join(dir, pairing ? 'pairing-key.pem' : 'signing-key.pem');
 try {return createPrivateKey(readFileSync(file));} catch (error) {if(error.code !== 'ENOENT')throw error;}
 const {privateKey} = generateKeyPairSync(pairing ? 'x25519' : 'ed25519');
 try {
  writeFileSync(file, privateKey.export({type: 'pkcs8', format: 'pem'}), {flag: 'wx', mode: 0o600});
 } catch (error) {
  if (error.code !== 'EEXIST') throw error;
 }
 return createPrivateKey(readFileSync(file));
}

export function hubPublicKey(key) {
 return createPublicKey(key).export({type: 'spki', format: 'der'}).toString('base64');
}

export function hubKeyFingerprint(publicKey) {
 const der = Buffer.from(publicKey, 'base64');
 const key = createPublicKey({key: der, format: 'der', type: 'spki'});
 if (key.asymmetricKeyType !== 'ed25519') throw Error('主控机签名公钥格式无效');
 return createHash('sha256').update(der).digest('hex');
}

const signedBytes = (purpose, deviceId, nonce, data) => Buffer.from(JSON.stringify([purpose, deviceId, nonce, data]));

export function signHubPayload(key, purpose, deviceId, nonce, data) {
 return {...data, signature: sign(null, signedBytes(purpose, deviceId, nonce, data), key).toString('base64')};
}

export function verifyHubPayload(publicKey, purpose, deviceId, nonce, envelope) {
 try {
  if (!publicKey || !nonce || typeof envelope?.signature !== 'string') return false;
  const key = createPublicKey({key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki'});
  const {signature, ...data} = envelope;
  return key.asymmetricKeyType === 'ed25519' && verify(null, signedBytes(purpose, deviceId, nonce, data), key, Buffer.from(signature, 'base64'));
 } catch {return false;}
}

export const validHubNonce = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);

export function createPairingCipher(peerPublicKey, deviceId, nonce, privateKey = generateKeyPairSync('x25519').privateKey) {
 const peer = createPublicKey({key: Buffer.from(peerPublicKey, 'base64'), type: 'spki', format: 'der'});
 if (peer.asymmetricKeyType !== 'x25519') throw Error('配对加密公钥格式无效');
 const shared = diffieHellman({privateKey, publicKey: peer});
 const key = Buffer.from(hkdfSync('sha256', shared, nonce, 'lead-workspace/pairing/v1', 32));
 const context = direction => Buffer.from(JSON.stringify([deviceId, nonce, direction]));
 return {
  publicKey: hubPublicKey(privateKey),
  seal(data, direction) {
   const iv = randomBytes(12);
   const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(context(direction));
   const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
   return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
  },
  open(data, direction) {
   const packet = Buffer.from(data, 'base64');
   const cipher = createDecipheriv('aes-256-gcm', key, packet.subarray(0, 12)).setAAD(context(direction));
   cipher.setAuthTag(packet.subarray(12, 28));
   return JSON.parse(Buffer.concat([cipher.update(packet.subarray(28)), cipher.final()]).toString('utf8'));
  }
 };
}
