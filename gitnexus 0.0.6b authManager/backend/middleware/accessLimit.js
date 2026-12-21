// Fixed windows per client. Account link issuance is also limited in PostgreSQL.
function limit(max, { failuresOnly = false } = {}) {
  const clients = new Map();
  const windowMs = 15 * 60 * 1000;
  setInterval(() => {
    for (const [ip, entry] of clients) if (entry.until <= Date.now()) clients.delete(ip);
  }, windowMs).unref();

  return (req, res, next) => {
    const time = Date.now();
    let entry = clients.get(req.ip);
    if (!entry || entry.until <= time) {
      entry = { count: 0, until: time + windowMs };
      clients.set(req.ip, entry);
    }
    if (entry.count >= max) {
      return res.set('Retry-After', String(Math.ceil((entry.until - time) / 1000)))
        .status(429).json({ success: false, error: 'Too many attempts. Try again later.' });
    }
    entry.count++;
    if (failuresOnly) res.once('finish', () => { if (res.statusCode < 400) entry.count--; });
    next();
  };
}

module.exports = limit;
