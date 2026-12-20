const sharp = require('sharp');
const { database } = require('../../config/database');
const { ValidationError, NotFoundError } = require('../../utils/errors');
const { tables, visible } = require('./bookingScope');

const image = { types: ['image/png', 'image/jpeg', 'image/webp'], min: 1, max: 1, megabytes: 3 };
const specs = {
  native: { ...image, min: 0 },
  banner: image,
  stories: image,
  carousel: { ...image, min: 2, max: 5 },
  audio: { types: ['audio/mpeg', 'audio/wav'], min: 1, max: 1, megabytes: 8 },
  video: { types: ['video/mp4', 'video/webm'], min: 1, max: 1, megabytes: 16 }
};

// Decode static raster images and remove metadata. Never trust a client-supplied MIME type.
async function prepare(files, spec) {
  const { fileTypeFromBuffer } = await import('file-type');
  const prepared = [];
  for (const { buffer } of files) {
    try {
      const type = await fileTypeFromBuffer(buffer);
      if (!type || !spec.types.includes(type.mime)) throw new ValidationError('Unsupported file for this ad format');
      if (type.mime.startsWith('image/')) {
        const input = sharp(buffer, { limitInputPixels: 16000000, failOn: 'error' });
        const meta = await input.metadata();
        if (meta.pages > 1 || !['jpeg', 'png', 'webp'].includes(meta.format)) {
          throw new ValidationError('Use a static JPEG, PNG or WebP image');
        }
        const bytes = await input.rotate().webp({ quality: 92 }).toBuffer();
        if (bytes.length > 3 * 1024 * 1024) throw new ValidationError('Please use a smaller image');
        prepared.push({ mime: 'image/webp', bytes });
      } else {
        prepared.push({ mime: type.mime, bytes: buffer });
      }
    } catch (error) {
      if (error instanceof ValidationError) throw error;
      throw new ValidationError('Cannot read this file. Check its format and image dimensions.');
    }
  }
  return prepared;
}

async function attach(id, version, previous, mode, files, spec, submit) {
  if (mode === 'keep') {
    if (previous && previous.version !== version) {
      await database.run(`INSERT INTO booking_creative_media (booking_id, version, position, file_id)
        SELECT booking_id, $2, position, file_id FROM booking_creative_media
        WHERE booking_id = $1 AND version = $3`, [id, version, previous.version]);
    }
  } else {
    await database.run('DELETE FROM booking_creative_media WHERE booking_id = $1 AND version = $2', [id, version]);
    // Never delete files that are still referenced by an earlier submission.
    await database.run(`DELETE FROM booking_creative_files f WHERE booking_id = $1
      AND NOT EXISTS (SELECT 1 FROM booking_creative_media m WHERE m.booking_id = $1 AND m.file_id = f.id)`, [id]);
    for (const [index, file] of files.entries()) {
      await database.run(`WITH uploaded AS (
          INSERT INTO booking_creative_files (booking_id, mime, bytes) VALUES ($1,$2,$3) RETURNING id
        ) INSERT INTO booking_creative_media (booking_id, version, position, file_id)
          SELECT $1,$4,$5,id FROM uploaded`, [id, file.mime, file.bytes, version, index + 1]);
    }
  }
  if (submit && spec.min) {
    const { count } = await database.get(`SELECT count(*)::int AS count FROM booking_creative_media
      WHERE booking_id = $1 AND version = $2`, [id, version]);
    if (count < spec.min) throw new ValidationError(spec.min === 2 ? 'Add at least two carousel images' : 'Attach the ad file');
  }
}

async function read(userId, bookingId, fileId) {
  const file = await database.get(`SELECT f.bytes, f.mime ${tables}
    JOIN booking_creative_files f ON f.booking_id = b.id
    WHERE ${visible} AND b.id = $2 AND f.id = $3 AND EXISTS (
      SELECT 1 FROM booking_creative_media m JOIN booking_creatives v USING (booking_id, version)
      WHERE m.booking_id = b.id AND m.file_id = f.id AND (c.user_id = $1 OR v.status <> 'draft')
    )`, [userId, bookingId, fileId]);
  if (!file) throw new NotFoundError('File not found');
  return file;
}

module.exports = { specs, prepare, attach, read };
