// UTF-8 BOM, semicolons and decimal commas for Russian regional settings in Excel.
function textCell(value) {
  const text = value.replace(/[\x00-\x1f\x7f]/g, ' ');
  // Spreadsheet programs may treat a quoted name as a formula after trimming.
  const prefix = /^[\s\p{Cf}]*[=+@\-＝＋＠－]/u.test(text) ? "'" : '';
  return '"' + prefix + text.replaceAll('"', '""') + '"';
}

function numberCell(value) {
  return value == null ? '' : String(value).replace('.', ',');
}

function resultsCsv(rows) {
  const header = ['Booking ID', 'Platform ID', 'Platform', 'Format', 'Start UTC', 'End UTC',
    'Pricing', 'Agreed price', 'Currency', 'Target metric', 'Target', 'Actual', 'Difference',
    'Completion (%)', 'Impressions', 'Clicks', 'Actions', 'CTR (%)', 'Click-to-action (%)', 'Report version'];
  const lines = rows.map(row => [
    row.booking_id, row.platform_id, textCell(row.platform_name), row.ad_format, row.start_date, row.end_date,
    row.pricing_model, numberCell(row.agreed_price), row.currency, row.plan?.field, row.plan?.target,
    row.comparison?.actual, row.comparison?.difference, numberCell(row.comparison?.completion),
    row.impressions, row.clicks, row.conversions, numberCell(row.ctr), numberCell(row.conversion_rate), row.version
  ].join(';'));
  return '\uFEFF' + [header.join(';'), ...lines].join('\r\n') + '\r\n';
}

module.exports = resultsCsv;
