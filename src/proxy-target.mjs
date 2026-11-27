import {lookup} from 'node:dns/promises';
import {BlockList, isIP} from 'node:net';
import {domainToASCII} from 'node:url';

const blocked = new BlockList();
for (const [network, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]]) blocked.addSubnet(network,bits);
for (const [network, bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]]) blocked.addSubnet(network,bits,'ipv6');
const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::',3,'ipv6');

export function parseTunnelTarget(authority) {
 const match = /^(\[[a-f0-9:.]+\]|[a-z0-9._-]+)(?::([0-9]+))?$/i.exec(authority);
 const host = match?.[1].replace(/^\[|\]$/g, '');
 const port = Number(match?.[2] || 443);
 if (!host || (match[1].startsWith('[') && isIP(host) !== 6) || port < 1 || port > 65535) throw Error('代理目标地址或端口无效');
 return {host, port};
}

export function assertSafeProxyTarget(host) {
 const hostname = String(host || '').replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
 if (!hostname) throw Error('代理目标地址无效');
 const family = isIP(hostname);
 if (family === 4) {
  if (blocked.check(hostname, 'ipv4')) throw Error('代理仅允许公网目标');
  return hostname;
 }
 if (family === 6) {
  if (!globalIPv6.check(hostname, 'ipv6') || blocked.check(hostname, 'ipv6')) throw Error('代理仅允许公网目标');
  return hostname;
 }
 const domain = domainToASCII(hostname);
 if (!domain || !domain.includes('.') || isIP(domain) || /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/.test(domain)) {
  throw Error('代理仅允许公网目标');
 }
 return domain;
}

export async function resolvePublicProxyTarget(host, resolve = lookup) {
 const hostname = host.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
 const family = isIP(hostname);
 const domain = family ? '' : domainToASCII(hostname);
 if (!family && (!domain.includes('.') || isIP(domain) || /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/.test(domain))) throw Error('代理仅允许公网目标');
 const addresses = family ? [{address: hostname, family}] : await resolve(domain, {all: true});
 if (!addresses.length || addresses.some(({address, family}) => {
  if(family===4)return blocked.check(address,'ipv4');
  return family!==6||!globalIPv6.check(address,'ipv6')||blocked.check(address,'ipv6');
 })) throw Error('代理仅允许公网目标');
 // Dial the checked address so DNS cannot resolve it differently for the actual connection.
 return addresses[0].address;
}
