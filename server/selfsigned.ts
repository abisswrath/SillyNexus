// A minimal self-signed X.509 certificate for HTTPS on the home network, built with node:crypto only.
// Phones show a one-time warning for it (no public authority signed it); after that the page is a secure
// context, which story encryption needs. ECDSA P-256 + SHA-256, valid for 397 days.
import { X509Certificate, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { isIPv4 } from 'node:net';

const len = (n: number): Buffer => {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};
const tlv = (tag: number, ...content: Buffer[]): Buffer => {
  const body = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
};
const seq = (...c: Buffer[]) => tlv(0x30, ...c);
const oid = (dotted: string): Buffer => {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [a! * 40 + b!];
  for (const n of rest) {
    const chunk: number[] = [];
    let v = n;
    do { chunk.unshift(v & 0x7f); v = Math.floor(v / 128); } while (v > 0);
    for (let i = 0; i < chunk.length - 1; i++) chunk[i]! |= 0x80;
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
};
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));
const time = (d: Date): Buffer => {
  const iso = d.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  // RFC 5280: UTCTime until 2049, GeneralizedTime from 2050.
  return d.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(`${iso.slice(2)}Z`)) : tlv(0x18, Buffer.from(`${iso}Z`));
};
const extension = (id: string, value: Buffer, critical = false) =>
  seq(oid(id), ...(critical ? [tlv(0x01, Buffer.from([0xff]))] : []), tlv(0x04, value));

export interface SelfSigned { key: string; cert: string; fingerprint: string; notAfter: string }

/** Certificate for the given IPv4 addresses and DNS names (subjectAltName), valid from yesterday. */
export function createSelfSigned(names: readonly string[], now = new Date()): SelfSigned {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const serial = randomBytes(16);
  // Guarantee a positive, minimal DER INTEGER (0x01..0x7f in byte 0 avoids OpenSSL 3 illegal-padding errors).
  serial[0] = (serial[0]! & 0x7f) | 0x01;
  const algorithm = seq(oid('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256
  const name = seq(tlv(0x31, seq(oid('2.5.4.3'), utf8('SillyNexus on this computer'))));
  const from = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const to = new Date(now.getTime() + 397 * 24 * 60 * 60 * 1000);
  const alt = names.map((n) => (isIPv4(n) ? tlv(0x87, Buffer.from(n.split('.').map(Number))) : tlv(0x82, Buffer.from(n, 'ascii'))));
  const extensions = tlv(0xa3, seq(
    extension('2.5.29.19', seq(), true), // basicConstraints: not a CA
    extension('2.5.29.15', tlv(0x03, Buffer.from([0x07, 0x80])), true), // keyUsage: digitalSignature
    extension('2.5.29.37', seq(oid('1.3.6.1.5.5.7.3.1'))), // extKeyUsage: serverAuth
    extension('2.5.29.17', seq(...alt)), // subjectAltName
  ));
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), // v3
    tlv(0x02, serial),
    algorithm,
    name,
    seq(time(from), time(to)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions,
  );
  const signature = sign('sha256', tbs, privateKey);
  const der = seq(tbs, algorithm, tlv(0x03, Buffer.from([0]), signature));
  const cert = `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
  const x = new X509Certificate(cert);
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, cert, fingerprint: x.fingerprint256, notAfter: x.validTo };
}

/** The certificate still covers these exact SAN names, stays valid for at least 30 more days, and optionally matches `keyPem`. */
export function certCovers(certPem: string, names: readonly string[], now = new Date(), keyPem?: string): boolean {
  try {
    const x = new X509Certificate(certPem);
    if (new Date(x.validTo).getTime() - now.getTime() < 30 * 24 * 60 * 60 * 1000) return false;
    if (keyPem !== undefined && !x.checkPrivateKey(createPrivateKey(keyPem))) return false;
    const tokens = new Set((x.subjectAltName ?? '').split(/,\s*/).map((s) => s.trim()).filter(Boolean));
    return names.every((n) => tokens.has(isIPv4(n) ? `IP Address:${n}` : `DNS:${n}`));
  } catch {
    return false;
  }
}
