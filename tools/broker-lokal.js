#!/usr/bin/env node
/**
 * Broker MQTT 3.1.1 ringan tanpa dependensi tambahan (untuk tes lokal / demo offline).
 * Mendukung: CONNECT (Last Will & Keep-Alive), PINGREQ, SUBSCRIBE (+ / #),
 * PUBLISH (QoS 0 & QoS 1 + PUBACK), Retained Messages, dan DISCONNECT.
 *
 * Pemakaian:
 *   node tools/broker-lokal.js [port]    (default port: 1883)
 */

const net = require('net');

function encodeRemainingLength(len) {
  const bytes = [];
  let x = len;
  do {
    let d = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) d |= 0x80;
    bytes.push(d);
  } while (x > 0);
  return Buffer.from(bytes);
}

function decodeRemainingLength(buf, offset) {
  let multiplier = 1;
  let value = 0;
  let pos = offset;
  while (pos < buf.length) {
    const encodedByte = buf[pos++];
    value += (encodedByte & 127) * multiplier;
    if ((encodedByte & 128) === 0) {
      return { value, bytesUsed: pos - offset };
    }
    multiplier *= 128;
    if (multiplier > 128 * 128 * 128) {
      throw new Error('Malformed Remaining Length');
    }
  }
  return null; // butuh lebih banyak byte
}

function encodeString(str) {
  const b = Buffer.from(str, 'utf8');
  const len = Buffer.alloc(2);
  len.writeUInt16BE(b.length, 0);
  return Buffer.concat([len, b]);
}

function readString(buf, offset) {
  if (offset + 2 > buf.length) return null;
  const len = buf.readUInt16BE(offset);
  if (offset + 2 + len > buf.length) return null;
  return {
    value: buf.toString('utf8', offset + 2, offset + 2 + len),
    next: offset + 2 + len,
  };
}

function matchTopic(filter, topic) {
  const f = filter.split('/');
  const t = topic.split('/');
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return true;
    if (i >= t.length) return false;
    if (f[i] !== '+' && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}

function buatPublishPacket({ topic, payload, qos = 0, retain = false, packetId = 1 }) {
  const topicBuf = encodeString(topic);
  const payloadBuf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const idBuf = qos > 0 ? Buffer.from([(packetId >> 8) & 0xff, packetId & 0xff]) : Buffer.alloc(0);
  const body = Buffer.concat([topicBuf, idBuf, payloadBuf]);
  const flags = (qos << 1) | (retain ? 1 : 0);
  const header = Buffer.concat([Buffer.from([0x30 | flags]), encodeRemainingLength(body.length)]);
  return Buffer.concat([header, body]);
}

function buatBrokerLokal({ port = 1883, host = '127.0.0.1' } = {}) {
  const clients = new Set();
  const retained = new Map(); // topic -> Buffer
  let nextPacketId = 1;

  function kirimKeKlien(client, topic, payloadBuf, retainFlag = false) {
    if (client.socket.destroyed) return;
    let maxQos = -1;
    for (const [filter, subQos] of client.subscriptions.entries()) {
      if (matchTopic(filter, topic)) {
        if (subQos > maxQos) maxQos = subQos;
      }
    }
    if (maxQos < 0) return;

    const qos = Math.min(maxQos, 1);
    const pid = qos > 0 ? ((nextPacketId++ % 65534) + 1) : 0;
    const pkt = buatPublishPacket({
      topic,
      payload: payloadBuf,
      qos,
      retain: retainFlag,
      packetId: pid,
    });
    client.socket.write(pkt);
  }

  function sebarkan(topic, payloadBuf, retain = false) {
    if (retain) {
      if (payloadBuf.length === 0) {
        retained.delete(topic);
      } else {
        retained.set(topic, Buffer.from(payloadBuf));
      }
    }
    for (const c of clients) {
      kirimKeKlien(c, topic, payloadBuf, false);
    }
  }

  const server = net.createServer((socket) => {
    const client = {
      socket,
      buffer: Buffer.alloc(0),
      subscriptions: new Map(),
      will: null,
      cleanDisconnect: false,
      clientId: '',
    };
    clients.add(client);

    function bersihkan() {
      if (!clients.has(client)) return;
      clients.delete(client);
      if (!client.cleanDisconnect && client.will) {
        const w = client.will;
        client.will = null;
        sebarkan(w.topic, w.payload, w.retain);
      }
    }

    socket.on('timeout', () => {
      socket.destroy();
    });

    socket.on('close', bersihkan);
    socket.on('error', () => {
      bersihkan();
    });

    socket.on('data', (chunk) => {
      client.buffer = Buffer.concat([client.buffer, chunk]);

      while (client.buffer.length >= 2) {
        const byte0 = client.buffer[0];
        const rem = decodeRemainingLength(client.buffer, 1);
        if (!rem) break;

        const totalLen = 1 + rem.bytesUsed + rem.value;
        if (client.buffer.length < totalLen) break;

        const packetType = byte0 >> 4;
        const flags = byte0 & 0x0f;
        const body = client.buffer.subarray(1 + rem.bytesUsed, totalLen);
        client.buffer = client.buffer.subarray(totalLen);

        if (packetType === 1) {
          // CONNECT
          let pos = 0;
          const proto = readString(body, pos);
          if (!proto) continue;
          pos = proto.next;
          pos += 1; // protocol level
          const connectFlags = body[pos++];
          const keepAlive = body.readUInt16BE(pos);
          pos += 2;

          const cid = readString(body, pos);
          if (!cid) continue;
          client.clientId = cid.value;
          pos = cid.next;

          const willFlag = Boolean(connectFlags & 0x04);
          const willRetain = Boolean(connectFlags & 0x20);
          if (willFlag) {
            const wt = readString(body, pos);
            pos = wt.next;
            const wpLen = body.readUInt16BE(pos);
            pos += 2;
            const wp = Buffer.from(body.subarray(pos, pos + wpLen));
            pos += wpLen;
            client.will = { topic: wt.value, payload: wp, retain: willRetain };
          }

          if (keepAlive > 0) {
            socket.setTimeout(Math.ceil(keepAlive * 1500));
          }

          // CONNACK: 0x20 0x02 0x00 0x00
          socket.write(Buffer.from([0x20, 0x02, 0x00, 0x00]));
        } else if (packetType === 3) {
          // PUBLISH
          const qos = (flags >> 1) & 0x03;
          const retain = Boolean(flags & 0x01);
          const t = readString(body, 0);
          if (!t) continue;
          let pos = t.next;
          let packetId = null;
          if (qos > 0) {
            packetId = body.readUInt16BE(pos);
            pos += 2;
          }
          const payload = Buffer.from(body.subarray(pos));
          if (qos === 1 && packetId !== null) {
            // PUBACK
            socket.write(Buffer.from([0x40, 0x02, (packetId >> 8) & 0xff, packetId & 0xff]));
          }
          sebarkan(t.value, payload, retain);
        } else if (packetType === 8) {
          // SUBSCRIBE
          const packetId = body.readUInt16BE(0);
          let pos = 2;
          const granted = [];
          const baru = [];
          while (pos < body.length) {
            const f = readString(body, pos);
            if (!f) break;
            pos = f.next;
            const reqQos = body[pos++] & 0x03;
            const effQos = Math.min(reqQos, 1);
            client.subscriptions.set(f.value, effQos);
            granted.push(effQos);
            baru.push(f.value);
          }
          const subackBody = Buffer.concat([
            Buffer.from([(packetId >> 8) & 0xff, packetId & 0xff]),
            Buffer.from(granted),
          ]);
          const suback = Buffer.concat([
            Buffer.from([0x90]),
            encodeRemainingLength(subackBody.length),
            subackBody,
          ]);
          socket.write(suback);

          // Kirim pesan retained yang cocok
          for (const [rTopic, rPayload] of retained.entries()) {
            if (baru.some((flt) => matchTopic(flt, rTopic))) {
              kirimKeKlien(client, rTopic, rPayload, true);
            }
          }
        } else if (packetType === 10) {
          // UNSUBSCRIBE
          const packetId = body.readUInt16BE(0);
          let pos = 2;
          while (pos < body.length) {
            const f = readString(body, pos);
            if (!f) break;
            pos = f.next;
            client.subscriptions.delete(f.value);
          }
          socket.write(Buffer.from([0xb0, 0x02, (packetId >> 8) & 0xff, packetId & 0xff]));
        } else if (packetType === 12) {
          // PINGREQ -> PINGRESP
          socket.write(Buffer.from([0xd0, 0x00]));
        } else if (packetType === 14) {
          // DISCONNECT bersih (tidak memicu Last Will)
          client.cleanDisconnect = true;
          socket.end();
        }
      }
    });
  });

  async function mulai() {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    const addr = server.address();
    return addr.port;
  }

  async function hentikan() {
    for (const c of clients) {
      c.cleanDisconnect = true;
      c.socket.destroy();
    }
    clients.clear();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return { server, mulai, hentikan, sebarkan, retained };
}

if (require.main === module) {
  const port = Number(process.argv[2] || 1883);
  const broker = buatBrokerLokal({ port, host: '0.0.0.0' });
  broker
    .mulai()
    .then((p) => {
      console.log(`[BROKER LOKAL] MQTT 3.1.1 berjalan di mqtt://localhost:${p}`);
    })
    .catch((err) => {
      console.error('[BROKER LOKAL] Gagal mulai:', err.message);
      process.exit(1);
    });
}

module.exports = { buatBrokerLokal };
