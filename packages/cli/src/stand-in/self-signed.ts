/**
 * A certificate for `localhost`, made here: an app that insists on a secure connection to its database (`ssl: "require"`,
 * as hosted Postgres wants) gets one from the stand-in too. Node can't write certificates, so its few fields are put
 * together by hand.
 */
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";

const tlv = (tag: number, ...parts: Uint8Array[]): Buffer => {
  const body = Buffer.concat(parts);
  const size = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
};
const seq = (...parts: Uint8Array[]) => tlv(0x30, ...parts);
const oid = (...bytes: number[]) => tlv(6, Buffer.from(bytes));
const time = (d: Date) => tlv(0x17, Buffer.from(`${d.toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`));
const YES = Buffer.from([1, 1, 255]);

export function selfSigned(now = new Date()): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ecdsa = seq(oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2));
  const name = seq(tlv(0x31, seq(oid(0x55, 4, 3), tlv(12, Buffer.from("Inspa stand-in database")))));
  const until = new Date(now);
  until.setFullYear(now.getFullYear() + 10);
  const extension = (id: number, value: Uint8Array, critical = false) => seq(oid(0x55, 0x1d, id), ...(critical ? [YES] : []), tlv(4, value));
  const hosts = seq(tlv(0x82, Buffer.from("localhost")), tlv(0x87, Buffer.from([127, 0, 0, 1])));
  const body = seq(
    tlv(0xa0, tlv(2, Buffer.from([2]))),
    tlv(2, Buffer.concat([Buffer.from([1]), randomBytes(8)])),
    ecdsa,
    name,
    seq(time(new Date(now.getTime() - 86_400_000)), time(until)),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    tlv(0xa3, seq(extension(0x13, seq(YES), true), extension(0x11, hosts))),
  );
  const whole = seq(body, ecdsa, tlv(3, Buffer.from([0]), sign("sha256", body, privateKey)));
  const cert = `-----BEGIN CERTIFICATE-----\n${whole.toString("base64").replace(/.{64}/g, "$&\n")}\n-----END CERTIFICATE-----\n`;
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), cert };
}
