const resource = require('../../models/platform/resource');
const { randomBytes, randomUUID } = require('node:crypto');
const { Resolver } = require('node:dns/promises');
const { isIP } = require('node:net');
const { lockReviewer } = require('../user/reviewerAccess');
const { database } = require('../../config/database');
const { AppError, NotFoundError, BusinessError } = require('../../utils/errors');
const notifications = require('../notification/notificationService');
const PlatformVerificationModel = require('../../models/platform/platformVerificationModel');
const PlatformAudienceModel = require('../../models/platform/platformAudienceModel');
const PlatformModel = require('../../models/platform/platformModel');

function recordName(platform) {
  const url = new URL(platform.url);
  const domain = url.hostname.replace(/\.$/, '');
  if (platform.type !== 'website' || !['https:', 'http:'].includes(url.protocol) ||
      url.username || url.password || isIP(domain) || domain.length > 243 ||
      !domain.includes('.') || !domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) {
    throw new BusinessError('DNS verification requires a website with a domain name');
  }
  return '_adnexus.' + domain;
}

const source = `FROM platforms p JOIN platform_verification v ON p.id = v.platform_id
  JOIN current_platform_verification cv ON cv.platform_id = p.id WHERE p.deleted_at IS NULL`;

async function getProof(id, owner, lock = false) {
  const row = await database.get(`SELECT p.id, p.user_id, p.type, p.url, p.name,
    CASE WHEN v.challenge_id IS NOT NULL AND v.proof_expires_at > now() THEN 'pending'
      ELSE cv.verification_status END AS status,
    CASE WHEN v.challenge_id IS NOT NULL THEN coalesce(v.renewal_method, v.ownership_method)
      ELSE v.ownership_method END AS method, cv.ownership_verified AS valid,
    v.expires_at <= (now() AT TIME ZONE 'UTC') + interval '30 days' AS can_renew,
    v.expires_at AT TIME ZONE 'UTC' AS valid_until, p.access_lost,
    EXISTS (SELECT 1 FROM platforms other WHERE ${resource.competing} AND other.id < p.id) AS contested, v.verification_code AS code,
    v.challenge_id, v.proof_expires_at AS expires_at, v.proof_submitted_at AS submitted_at,
    v.proof_note AS note, v.dns_checked_at > now() - interval '10 seconds' AS cooling
    ${source} AND p.id = $1 AND ($2::int IS NULL OR p.user_id = $2)
    ${lock ? 'FOR UPDATE OF p, v' : ''}`, [id, owner]);
  if (!row) throw new NotFoundError('Platform not found');
  return row;
}

function describe(row) {
  const proof = { status: row.status, method: row.method, note: row.note, valid_until: row.valid_until, can_renew: row.valid && row.can_renew };
  if (row.status !== 'pending') return proof;
  return { ...proof, code: row.code, challenge_id: row.challenge_id,
    expires_at: row.expires_at, submitted: !!row.submitted_at,
    record: row.method === 'dns_record' ? recordName(row) : undefined };
}

function checkActive(row, challenge) {
  if (row.status !== 'pending' || row.challenge_id !== challenge || !row.code) {
    throw new AppError('Verification expired or changed. Reopen verification.', 409);
  }
}

async function finish(row, moderatorId, approved, notes) {
  if (approved) {
    await resource.checkApproval(row, moderatorId);
    if (row.access_lost) {
      await database.run(`UPDATE platform_access_interruptions SET restored_on=(now() AT TIME ZONE 'UTC')::date
        WHERE platform_id=$1 AND restored_on IS NULL`, [row.id]);
      await database.run('UPDATE platforms SET access_lost = false WHERE id = $1', [row.id]);
    }
  }
  const status = approved ? 'verified' : 'failed';
  const result = await database.run(`UPDATE platform_verification SET verification_status = CASE WHEN $7 THEN verification_status ELSE $2 END,
    ownership_method = CASE WHEN $3 THEN coalesce(renewal_method, ownership_method) ELSE ownership_method END,
    renewal_method = NULL, verification_code = NULL, ownership_verified = $3 OR $7,
    verified_by = CASE WHEN $7 THEN verified_by ELSE $4 END, proof_note = $5,
    expires_at = CASE WHEN $3 THEN (now() AT TIME ZONE 'UTC') + interval '365 days' WHEN $7 THEN expires_at END,
    last_verification_at = CASE WHEN $7 THEN last_verification_at ELSE now() END, challenge_id = NULL, proof_submitted_at = NULL, proof_expires_at = NULL
    WHERE platform_id = $1 AND challenge_id = $6 AND proof_expires_at > clock_timestamp()`,
  [row.id, status, approved, moderatorId, notes, row.challenge_id, !approved && !!row.valid]);
  if (!result.changes) throw new AppError('Verification expired. Request a new code.', 409);
  await PlatformVerificationModel.updateVerificationLevel(row.id);
  await notifications.send(row.user_id, 'platform_ownership', approved ? 'Ownership verified' : 'Ownership not verified',
    [row.name, notes].filter(Boolean).join(' — '), 'platforms');
  return { status, method: row.method, note: notes };
}

class PlatformVerificationService {
  static async status(id, owner) {
    return describe(await getProof(id, owner));
  }

  static async initiateVerification(id, owner, method) {
    return database.withTransaction(async () => {
      const row = await getProof(id, owner, true);
      if (row.valid && !row.can_renew) throw new AppError('Ownership is already verified', 409);
      if (row.status === 'pending' && row.submitted_at) throw new AppError('Awaiting moderator review', 409);
      if (method === 'dns_record') {
        if (row.access_lost || row.contested) throw new AppError('Independent manual review required', 409);
        recordName(row);
      }
      if (row.status === 'pending' && row.method === method) return describe(row);
      await database.run(`UPDATE platform_verification SET ownership_method = CASE WHEN $5 THEN ownership_method ELSE $2 END,
        renewal_method = CASE WHEN $5 THEN $2 END, verification_code = $3, challenge_id = $4,
        verification_status = CASE WHEN $5 THEN 'verified' ELSE 'pending' END,
        ownership_verified = $5, verification_level = CASE WHEN $5 THEN verification_level ELSE 0 END,
        expires_at = CASE WHEN $5 THEN expires_at END, proof_expires_at = now() + interval '72 hours',
        proof_submitted_at = NULL, proof_note = NULL, verified_by = CASE WHEN $5 THEN verified_by END, verification_attempts = 0
        WHERE platform_id = $1`, [id, method, 'adnexus-verify-' + randomBytes(16).toString('hex'), randomUUID(), !!row.valid]);
      return describe(await getProof(id, owner));
    });
  }

  static async verifyPlatform(id, owner, challenge) {
    const row = await database.withTransaction(async () => {
      const active = await getProof(id, owner, true);
      checkActive(active, challenge);
      if (active.method === 'manual') {
        if (active.submitted_at) throw new AppError('Already awaiting review', 409);
        await database.run('UPDATE platform_verification SET proof_submitted_at = now() WHERE platform_id = $1', [id]);
        return getProof(id, owner);
      }
      if (active.cooling) throw new AppError('Wait 10 seconds before checking DNS again.', 429);
      await database.run(`UPDATE platform_verification SET dns_checked_at = now(),
        verification_attempts = verification_attempts + 1 WHERE platform_id = $1`, [id]);
      return active;
    });
    if (row.method === 'manual') return describe(row);

    // Query only the derived TXT name. No HTTP requests, no transaction during network I/O.
    const host = recordName(row);
    let records;
    try {
      records = await new Resolver({ timeout: 3000, tries: 1 }).resolveTxt(host + '.');
    } catch (error) {
      if (!['ENODATA', 'ENOTFOUND'].includes(error.code)) throw new AppError('DNS lookup failed. Retry later.', 503);
      records = [];
    }
    if (!records.some(parts => parts.join('') === row.code)) {
      throw new BusinessError('Matching TXT record not found. Allow time for DNS changes, then retry.');
    }
    return database.withTransaction(async () => {
      const current = await getProof(id, owner, true);
      checkActive(current, challenge);
      return finish(current, null, true, null);
    });
  }

  static async queue(moderator, page) {
    const limit = 10;
    const where = `${source} AND p.user_id <> $1 AND NOT EXISTS
      (SELECT 1 FROM platforms other WHERE ${resource.competing} AND other.user_id = $1)
      AND ((v.proof_expires_at > now() AND coalesce(v.renewal_method, v.ownership_method) = 'manual'
        AND v.proof_submitted_at IS NOT NULL) OR p.access_lost)`;
    const { total } = await database.get(`SELECT count(*)::int AS total ${where}`, [moderator]);
    const data = await database.all(`SELECT p.id, p.name, p.url, p.type, p.access_lost,
      EXISTS (SELECT 1 FROM platforms other WHERE ${resource.competing}) AS contested,
      ARRAY(SELECT b.id FROM campaign_platforms b WHERE b.platform_id = p.id AND ${resource.openBooking}) AS affected,
      CASE WHEN v.proof_submitted_at IS NOT NULL AND v.proof_expires_at > now() THEN v.challenge_id END AS challenge_id,
      v.proof_expires_at AS expires_at ${where} ORDER BY v.proof_submitted_at, p.id LIMIT $2 OFFSET $3`,
    [moderator, limit, (page - 1) * limit]);
    return { data, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
  }

  static async review(id, moderator, { challenge_id, decision, code, notes, owner_field }) {
    return database.withTransaction(async () => {
      const row = await getProof(id, null, true);
      await lockReviewer(moderator);
      if (row.user_id === moderator || await database.get(`SELECT 1 FROM platforms p JOIN platforms other
        ON ${resource.competing} WHERE p.id = $1 AND other.user_id = $2`, [id, moderator])) throw new AppError('Another moderator must verify your platform', 403);
      checkActive(row, challenge_id);
      if (row.method !== 'manual' || !row.submitted_at) throw new AppError('No pending review', 409);
      if (decision === 'approved' && code !== row.code) throw new BusinessError('The published code does not match');
      if (decision === 'approved' && row.type !== 'website' && owner_field !== true) {
        throw new BusinessError('Confirm the code in the owner-controlled public channel description');
      }
      return finish(row, moderator, decision === 'approved', notes || null);
    });
  }

  /**
   * Проверяет аналитику площадки
   * @param {number} platformId - ID площадки
   * @param {Object} analyticsData - Данные аналитики
   * @returns {Promise<boolean>} Результат проверки
   */
  static async verifyAnalytics(platformId, analyticsData) {
    const platform = await PlatformModel.findById(platformId);
    
    if (!platform) {
      throw new NotFoundError('Platform not found');
    }

    // Проверяем соответствие данных
    const audience = await PlatformAudienceModel.findByPlatformId(platformId);
    
    if (!audience) {
      throw new BusinessError('Platform audience data not found');
    }

    // Допустимая погрешность 20%
    const tolerance = 0.2;
    const reportedSize = audience.audience_size;
    const actualSize = analyticsData.audience_size;
    
    const difference = Math.abs(reportedSize - actualSize) / reportedSize;
    
    if (difference > tolerance) {
      return false;
    }

    // Обновляем верификацию аналитики
    await PlatformVerificationModel.update(platformId, {
      analytics_verified: true,
      verification_data: {
        ...audience.verification_data,
        analytics: {
          verified_at: new Date().toISOString(),
          actual_size: actualSize,
          reported_size: reportedSize
        }
      }
    });

    await PlatformVerificationModel.updateVerificationLevel(platformId);

    return true;
  }

  /**
   * Проверяет истекающие верификации
   * @returns {Promise<Array>} Список площадок с истекающей верификацией
   */
  static async checkExpiringVerifications() {
    return await PlatformVerificationModel.findExpiringVerifications(30);
  }

  /**
   * Обновляет истекшие верификации
   * @returns {Promise<number>} Количество обновленных записей
   */
  static async updateExpiredVerifications() {
    return await PlatformVerificationModel.checkExpiredVerifications();
  }
}

module.exports = PlatformVerificationService;