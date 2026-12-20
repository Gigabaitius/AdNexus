const { createHash } = require('node:crypto');

// RFC 5545 TEXT values cannot introduce a content line of their own.
function escapeText(value) {
  return value.replace(/\\/g, '\\\\')
    .replace(/\r\n|[\r\n\u0085\u2028\u2029]/g, '\\n')
    .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
    .replace(/[;,]/g, '\\$&');
}

// Fold at 75 UTF-8 bytes, including the leading space on continuation lines.
function fold(line) {
  if (Buffer.byteLength(line) <= 75) return line;
  let bytes = 0;
  let result = '';
  for (const character of line) {
    const size = Buffer.byteLength(character);
    if (bytes + size > 75) {
      result += '\r\n ';
      bytes = 1;
    }
    result += character;
    bytes += size;
  }
  return result;
}

function calendarIcs(events, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//AdNexus//Placement calendar//EN', 'CALSCALE:GREGORIAN'];
  for (const item of events) {
    // The request timestamp and booking ID survive moves, renames and filter changes.
    const uid = createHash('sha256').update('adnexus/booking/' + item.id + '/' + item.request_stamp).digest('hex');
    const details = ['AdNexus booking #' + item.id, 'Format · ' + item.ad_format];
    if (item.pending_change === 'cancel') details.push('Cancellation requested. The booking is still confirmed.');
    if (item.pending_change === 'reschedule') details.push('Move requested. The original dates still apply.');
    lines.push('BEGIN:VEVENT', 'UID:' + uid, 'DTSTAMP:' + stamp, 'SEQUENCE:' + item.sequence,
      'DTSTART;VALUE=DATE:' + item.first_day,
      // 31 December 9999 has no representable exclusive end in the DATE format.
      item.exclusive_end ? 'DTEND;VALUE=DATE:' + item.exclusive_end : 'DURATION:P' + item.duration + 'D',
      'SUMMARY:' + escapeText(item.title + ' — ' + item.platform_name),
      'DESCRIPTION:' + escapeText(details.join('\n')),
      'STATUS:CONFIRMED', 'CLASS:PRIVATE', 'TRANSP:TRANSPARENT', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

module.exports = calendarIcs;
