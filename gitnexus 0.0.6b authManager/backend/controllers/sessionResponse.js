const { MODEL_LIMITS } = require('../constants');

const cookieName = 'adnexus_refresh';
const options = {
  httpOnly: true,
  sameSite: 'strict',
  secure: process.env.NODE_ENV === 'production',
  path: '/api/users'
};

// Browser clients opt in with a custom header. Other clients retain JSON tokens.
function browserSession(req) {
  return req.get('X-Session-Mode') === 'cookie';
}

function readRefreshToken(req) {
  if (!browserSession(req)) return req.body?.refreshToken;
  const prefix = cookieName + '=';
  return req.get('Cookie')?.split(/;\s*/).find(pair => pair.startsWith(prefix))?.slice(prefix.length);
}

function clearSession(req, res) {
  if (browserSession(req)) res.clearCookie(cookieName, options);
}

function sendSession(req, res, result, message, status = 200) {
  const { refreshToken, ...data } = result;
  if (refreshToken && browserSession(req)) {
    res.cookie(cookieName, refreshToken, { ...options, maxAge: MODEL_LIMITS.USER.REFRESH_TOKEN_DURATION });
  } else if (refreshToken) {
    data.refreshToken = refreshToken;
  }
  res.set('Cache-Control', 'no-store').status(status).json({ success: true, message, ...data });
}

function clientInfo(req) {
  return { ipAddress: req.ip, userAgent: req.get('User-Agent') };
}

module.exports = { readRefreshToken, sendSession, clearSession, clientInfo };
