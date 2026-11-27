import {randomUUID} from 'node:crypto';
import {createPairingCipher, hubKeyFingerprint, verifyHubPayload} from './hub-signing.mjs';

export async function pairWithHub({base, deviceId, deviceName, code, fingerprint, previousToken, fetcher = fetch}) {
 const nonce = randomUUID();
 const headers = {'X-Device-Id': deviceId, 'X-Hub-Nonce': nonce};
 const options = {redirect: 'error', signal: AbortSignal.timeout(8000)};
 const identityResponse = await fetcher(`${base}/api/pair/key`, {...options, headers});
 if (!identityResponse.ok) throw Error(`无法验证主控机（HTTP ${identityResponse.status}）`);
 const identity = await identityResponse.json();
 if ((fingerprint && hubKeyFingerprint(identity.publicKey) !== fingerprint) || !verifyHubPayload(identity.publicKey, 'pair-key', deviceId, nonce, identity)) {
  throw Error('主控机指纹或签名不匹配，请向管理员核对地址和指纹');
 }
 const cipher = createPairingCipher(identity.pairingKey, deviceId, nonce);
 const response = await fetcher(`${base}/api/pair`, {
  ...options, method: 'POST', headers: {...headers, 'Content-Type': 'application/json'},
  body: JSON.stringify({publicKey: cipher.publicKey, sealed: cipher.seal({code, deviceName, previousToken}, 'request')})
 });
 const payload = await response.json().catch(() => ({}));
 if (!response.ok) throw Object.assign(Error(payload.error || `主控机拒绝配对（HTTP ${response.status}）`), {statusCode: response.status});
 const result = cipher.open(payload.sealed, 'response');
 if (typeof result.token !== 'string' || !result.token) throw Error('主控机未签发有效设备凭证');
 return {...result, publicKey: identity.publicKey};
}
