// Optional integration check for a Windows workstation with desktop Excel.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const resultsCsv = require('../backend/services/campaign/resultsCsv');

const sample = { booking_id: 1, platform_id: 2, platform_name: 'Газета "Город"; Москва',
  ad_format: 'native', start_date: '2026-03-01', end_date: '2026-03-02', pricing_model: 'flat_rate',
  agreed_price: '40.25', currency: 'EUR', impressions: 1200, clicks: 36, conversions: 4,
  ctr: 3, conversion_rate: 11.11, version: 1 };

const check = `
$ErrorActionPreference = 'Stop'
$excel = New-Object -ComObject Excel.Application
try {
  $excel.DisplayAlerts = $false
  $missing = [Type]::Missing
  $excel.Workbooks.OpenText($env:CHECK_FILE, 65001, 1, 1, 1, $false, $false, $true,
    $false, $false, $false, $missing, $missing, $missing, ',', ' ')
  $book = $excel.ActiveWorkbook
  $data = $book.Worksheets.Item(1).UsedRange
  if ($data.Rows.Count -ne 3 -or $data.Columns.Count -ne 20) { throw 'Incorrect CSV dimensions' }
  $values = $data.Value2
  if ($values[2,3] -cne $env:CHECK_NAME) { throw 'Incorrect Unicode name or quoting' }
  if ($values[2,8] -isnot [double] -or $values[2,8] -ne 40.25) { throw 'Incorrect price' }
  if ($values[2,19] -isnot [double] -or $values[2,19] -ne 11.11) { throw 'Incorrect action rate' }
  if ($data.Cells.Item(3,3).HasFormula) { throw 'Name interpreted as a formula' }
  Write-Output 'Excel CSV import passed.'
} finally {
  if ($book) { $book.Close($false) }
  $excel.Quit()
}`;

if (process.platform !== 'win32') {
  console.error('This check requires Windows and desktop Excel.');
  process.exitCode = 1;
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adnexus-excel-'));
  const file = path.join(dir, 'sample.csv');
  try {
    fs.writeFileSync(file, resultsCsv([sample, { ...sample, booking_id: 2, platform_name: '=1+2' }]));
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', check], {
      env: { ...process.env, CHECK_FILE: file, CHECK_NAME: sample.platform_name }, stdio: 'inherit'
    });
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmdirSync(dir);
  }
}
