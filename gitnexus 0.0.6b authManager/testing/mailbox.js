// Disposable SMTP receiver. No forwarding, no network listener outside loopback.
const net = require('node:net');
const { once } = require('node:events');
const letters = [];
let server;

async function start() {
  server = net.createServer(socket => {
    socket.setEncoding('utf8');
    socket.on('error', () => socket.destroy());
    const reply = text => socket.write(text + '\r\n');
    reply('220 localhost');
    let buffer = '', to, data;
    socket.on('data', chunk => {
      buffer += chunk;
      while (buffer.includes('\r\n')) {
        const pos = buffer.indexOf('\r\n');
        const line = buffer.slice(0, pos);
        buffer = buffer.slice(pos + 2);
        if (data && line !== '.') { data.push(line); continue; }
        if (data) {
          const message = data.join('\n');
          const body = message.split('\n\n').slice(1).join('\n\n');
          const text = /encoding: base64/i.test(message) ? Buffer.from(body, 'base64').toString()
            : body.replace(/=\n/g, '').replace(/=3D/g, '=');
          const messageId = message.match(/^Message-ID:\s*(<[^>]+>)/im)?.[1];
          if (module.exports.disconnectOnce) {
            module.exports.disconnectOnce = false;
            module.exports.interruptedId = messageId;
            socket.destroy();
            return;
          }
          letters.push({ to, text, messageId });
          data = null;
          reply('250 accepted');
        } else if (line.startsWith('RCPT TO:')) {
          to = line.match(/<([^>]+)>/)[1];
          reply(module.exports.reject ? '550 delivery rejected' : '250 OK');
        } else if (line === 'DATA') {
          data = [];
          reply('354 send data');
        } else if (line === 'QUIT') socket.end('221 bye\r\n');
        else reply('250 localhost');
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  Object.assign(process.env, {
    MAIL_MODE: 'smtp', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(server.address().port),
    SMTP_USER: '', SMTP_PASSWORD: '', MAIL_FROM: 'test@example.com'
  });
}

function link(address, action = 'verify') {
  const item = letters.findLast(m => m.to === address && m.text.includes('#' + action + '='));
  return item?.text.match(/http:\/\/[^\s]+/)?.[0];
}

async function stop() {
  server.close();
  await once(server, 'close');
}

module.exports = { start, stop, link, letters, reject: false };
