const http = require('http');
const crypto = require('crypto');
const { BELIO_CLIENT_ID: ID, BELIO_CLIENT_SECRET: SECRET, BELIO_SERVICE_ID: SERVICE, PORT = 3000 } = process.env;

let tok = { v: '', exp: 0 };
async function token() {
  if (Date.now() < tok.exp) return tok.v;
  const r = await fetch('https://account.belio.co.ke/realms/api/protocol/openid-connect/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: ID, client_secret: SECRET, grant_type: 'client_credentials' })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('Belio token ' + r.status + ' ' + JSON.stringify(j));
  tok = { v: j.access_token, exp: Date.now() + (j.expires_in - 30) * 1000 };
  return tok.v;
}

async function sms(phone, text) {
  const r = await fetch('https://api.belio.co.ke/message/' + SERVICE, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + (await token()), 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'SendToEach', messages: [{ text, phone }] })
  });
  const body = await r.text();
  console.log('Belio SMS', r.status, body);
  if (!r.ok) throw new Error('SMS failed ' + r.status);
}

// Kumbukumbu ya muda (inafutika server ikijizima)
const codes = new Map();
const hits = new Map();
function limit(key, max, ms) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter(t => now - t < ms);
  if (list.length >= max) return false;
  list.push(now);
  hits.set(key, list);
  return true;
}

http.createServer((req, res) => {
  const send = (status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' });
    res.end(JSON.stringify(data));
  };
  if (req.method === 'OPTIONS') return send(204, {});
  if (req.url === '/health') return send(200, { ok: true });
  if (req.method !== 'POST') return send(404, { error: 'Not found' });

  let raw = '';
  req.on('data', d => { raw += d; if (raw.length > 1000) req.destroy(); });
  req.on('end', async () => {
    try {
      const { phone, code } = JSON.parse(raw);
      if (!/^\d{9,15}$/.test(phone || '')) return send(400, { error: 'Invalid number' });

      if (req.url === '/send-code') {
        const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
        if (!limit('p' + phone, 3, 3600e3) || !limit('i' + ip, 10, 3600e3) || !limit('all', 100, 86400e3))
          return send(429, { error: 'Too many requests. Try later.' });
        const c = String(crypto.randomInt(100000, 1000000));
        await sms(phone, 'Your Chatterly code is ' + c + '. It expires in 5 minutes.');
        codes.set(phone, { c, exp: Date.now() + 300e3, tries: 0 });
        return send(200, { ok: true });
      }

      if (req.url === '/verify-code') {
        const x = codes.get(phone);
        if (!x || Date.now() > x.exp || x.tries >= 5) return send(400, { error: 'Code expired. Request a new one.' });
        x.tries++;
        if (x.c !== String(code)) return send(400, { error: 'Wrong code' });
        codes.delete(phone);
        return send(200, { ok: true });
      }
      send(404, { error: 'Not found' });
    } catch (e) {
      console.error(e.message);
      send(500, { error: 'Server error. Try again.' });
    }
  });
}).listen(PORT, () => console.log('Chatterly server on ' + PORT));
