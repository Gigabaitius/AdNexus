const { database } = require('../../config/database');
const { AuthorizationError } = require('../../utils/errors');

const activeReviewer = "u.status='active' AND (u.is_moderator=1 OR u.is_admin=1)";

// Call inside the decision transaction after locking the resource. The HTTP
// check may predate a wait. Hold the current role through the final write.
async function lockReviewer(user) {
  const active = await database.get(`SELECT 1 FROM users u WHERE u.id=$1 AND ${activeReviewer} FOR SHARE`,[user]);
  if (!active) throw new AuthorizationError('Reviewer role required');
}

module.exports = { activeReviewer, lockReviewer };
