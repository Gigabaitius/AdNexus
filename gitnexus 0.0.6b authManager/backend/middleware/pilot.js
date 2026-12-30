const { isIP } = require('node:net');

// For direct clients on a restricted network only. Do not trust forwarding
// headers or use a shared reverse proxy's address to identify participants.
function network(req, res, next) {
  const list = process.env.PILOT_ALLOWED_IPS;
  if (list === undefined) return next();
  const allowed = list.split(',').map(ip => ip.trim().toLowerCase());
  const peer = req.socket.remoteAddress?.toLowerCase().replace(/^::ffff:(?=\d+\.)/,'');
  if (allowed.every(ip => isIP(ip)) && allowed.includes(peer)) return next();
  res.status(403).json({success:false,message:'Access is restricted to the private pilot network.'});
}

function paused(setting, message) {
  return (req,res,next) => {
    const value = process.env[setting];
    if (value === undefined || /^(false|0)$/i.test(value)) return next();
    res.status(403).json({success:false,message});
  };
}

const registration = paused('PILOT_REGISTRATION_PAUSED','Registration is paused. Existing accounts can still sign in.');
const placement = paused('PILOT_PLACEMENTS_PAUSED','New placements are paused. Existing bookings remain accessible.');
const decision = (req,res,next) => req.body.status==='accepted' ? placement(req,res,next) : next();

module.exports = { network, registration, placement, decision };
