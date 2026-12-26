// Сервер KabyakCraft без установки пакетов: node server.js
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), os = require('os');
const PORT = +process.env.PORT || 3000, GAME = path.join(__dirname, 'KabyakCraft_v2.html');
const clients = new Set(), lobbies = new Map(); let nextId = 1, nextLobby = 1;

const server = http.createServer((q, r) => {
  fs.readFile(GAME, (e, data) => {
    r.writeHead(e ? 404 : 200, { 'Content-Type': 'text/html; charset=utf-8' });
    r.end(e ? 'Положите KabyakCraft_v2.html рядом с server.js' : data);
  });
});

function frame(str, op = 1) {
  const d = Buffer.from(str), n = d.length; let h;
  if (n < 126) h = Buffer.from([128 | op, n]);
  else if (n < 65536) { h = Buffer.alloc(4); h[0] = 128 | op; h[1] = 126; h.writeUInt16BE(n, 2); }
  else { h = Buffer.alloc(10); h[0] = 128 | op; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([h, d]);
}
const send = (c, o) => { if (!c.sock.destroyed) c.sock.write(frame(JSON.stringify(o))); };
const room = (L, o, except) => L.players.forEach(c => { if (c !== except) send(c, o); });
const info = L => ({ id: L.id, name: L.name, map: L.map, max: L.max, locked: !!L.pw, owner: L.owner, status: 'идёт набор', n: L.players.size,
  t: L.teams.map((c, i) => ({ c, n: [...L.players].filter(p => p.team === i).length })) });
const pub = c => ({ id: c.id, name: c.name, country: c.country, team: c.team });
const list = () => clients.forEach(c => { if (c.sub) send(c, { t: 'list', l: [...lobbies.values()].map(info) }); });

function leave(c) {
  const L = c.lobby; if (!L) return;
  L.players.delete(c); c.lobby = null; c.team = -1; c.pos = null; room(L, { t: 'pl', id: c.id });
  if (!L.players.size) lobbies.delete(L.id);
  list();
}
const num = v => Number.isFinite(v);

function handle(c, m) {
  const L = c.lobby;
  if (m.t === 'hello') { c.name = String(m.name || 'Солдат').slice(0, 20); c.country = m.country; send(c, { t: 'hi', id: c.id }); }
  else if (m.t === 'sub') { c.sub = !!m.on; list(); }
  else if (m.t === 'create' && m.lobby && Array.isArray(m.lobby.teams) && m.lobby.teams.length === 2) {
    const o = m.lobby, id = nextLobby++;
    lobbies.set(id, { id, name: String(o.name || 'Лобби').slice(0, 32), map: o.map, max: Math.min(50, +o.max || 16), pw: String(o.pw || ''), balance: !!o.balance,
      teams: o.teams, owner: c.name, players: new Set(), seed: 1 + (Math.random() * 1e6 | 0), edits: new Map() });
    send(c, { t: 'created', id }); list();
  } else if (m.t === 'join') {
    const J = lobbies.get(m.id);
    if (!J) return send(c, { t: 'err', m: 'Лобби не найдено' });
    if (J.pw && J.pw !== m.pw) return send(c, { t: 'err', m: 'Неверный пароль' });
    if (J.players.size >= J.max) return send(c, { t: 'err', m: 'Лобби заполнено' });
    leave(c); c.lobby = J; c.team = -1; J.players.add(c);
    send(c, { t: 'joined', lobby: info(J), players: [...J.players].map(pub) }); room(J, { t: 'pj', p: pub(c) }, c); list();
  } else if (m.t === 'leave') leave(c);
  else if (!L) return;
  else if (m.t === 'team') {
    const n = [0, 1].map(i => [...L.players].filter(p => p !== c && p.team === i).length);
    let t = m.team === 0 || m.team === 1 ? m.team : (n[0] <= n[1] ? 0 : 1);
    if (L.balance && n[t] > n[1 - t] + 1) return send(c, { t: 'err', m: 'В этой команде слишком много игроков' });
    c.team = t; room(L, { t: 'pt', id: c.id, team: t });
    send(c, { t: 'start', seed: L.seed, team: t, teams: L.teams, edits: [...L.edits.values()] });
  } else if (m.t === 'blk' && [m.x, m.y, m.z, m.id].every(num)) {
    L.edits.set(m.x + ',' + m.y + ',' + m.z, [m.x, m.y, m.z, m.id]); room(L, { t: 'blk', x: m.x, y: m.y, z: m.z, id: m.id }, c);
  } else if (m.t === 'pos' && [m.x, m.y, m.z, m.yaw].every(num)) c.pos = [c.id, m.x, m.y, m.z, m.yaw];
  else if (m.t === 'chat') room(L, { t: 'chat', n: c.name, m: String(m.m).slice(0, 200), team: c.team });
  else if (m.t === 'boom' && [m.x, m.y, m.z, m.cr].every(num)) room(L, { t: 'boom', x: m.x, y: m.y, z: m.z, cr: m.cr }, c);
  else if (m.t === 'hurt') { const v = [...L.players].find(p => p.id === m.id); if (v && v.team !== c.team) send(v, { t: 'hurt', d: Math.min(20, +m.d || 0), by: c.name }); }
}

server.on('upgrade', (q, sock) => {
  const key = q.headers['sec-websocket-key']; if (!key) return sock.destroy();
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  const c = { id: nextId++, sock, team: -1, lobby: null }; clients.add(c);
  let buf = Buffer.alloc(0), parts = [];
  const bye = () => { if (!clients.delete(c)) return; leave(c); sock.destroy(); };
  sock.on('data', d => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2) {
      const fin = buf[0] & 128, op = buf[0] & 15; let n = buf[1] & 127, o = 2;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); o = 4; }
      else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); o = 10; }
      if (!(buf[1] & 128) || n > 1e6) return bye();
      if (buf.length < o + 4 + n) return;
      const mask = buf.subarray(o, o + 4), data = Buffer.from(buf.subarray(o + 4, o + 4 + n));
      for (let i = 0; i < n; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(o + 4 + n);
      if (op === 8) return bye();
      if (op === 9) { sock.write(frame(data, 10)); continue; }
      if (op > 2) continue;
      parts.push(data);
      if (!fin) continue;
      const text = Buffer.concat(parts).toString(); parts = [];
      try { handle(c, JSON.parse(text)); } catch (e) { console.error('Ошибка сообщения:', e.message); }
    }
  });
  sock.on('close', bye); sock.on('error', bye);
});
setInterval(() => lobbies.forEach(L => { const p = [...L.players].map(c => c.pos).filter(Boolean); if (p.length) room(L, { t: 'ps', p }); }), 100);
server.listen(PORT, '0.0.0.0', () => {
  console.log('Открой в браузере: http://localhost:' + PORT);
  for (const a of Object.values(os.networkInterfaces()).flat()) if (a.family === 'IPv4' && !a.internal) console.log('Друзьям в той же сети: http://' + a.address + ':' + PORT);
});
