// Builds a nicely formatted .xlsx workbook from a report ({ columns, rows }).
import ExcelJS from 'exceljs';
import { tzString } from '../time.js';

const BRAND = 'FF4F46E5'; // indigo (matches the dashboard)
const BRAND_DARK = 'FF3730A3';
const HEAD_TEXT = 'FFFFFFFF';
const ZEBRA = 'FFF3F4FB';
const BORDER = 'FFE3E6F0';
const GOOD = 'FFE7F7EA';
const WARN = 'FFFFF5DC';
const BAD = 'FFFDECEC';

const thin = { style: 'thin', color: { argb: BORDER } };
const allBorders = { top: thin, left: thin, bottom: thin, right: thin };

// Column type -> how the cell value and number format look in Excel.
function cellValue(value, type) {
  if (value == null || value === '') return null;
  if (type === 'hours') return Math.round((value / 3600) * 100) / 100; // seconds -> hours (2 dp)
  if (type === 'datetime') return new Date(value);
  if (type === 'num' || type === 'pct') return Number(value);
  return String(value);
}

const NUM_FMT = {
  hours: '0.00',
  pct: '0"%"',
  num: '0',
  datetime: 'yyyy-mm-dd  hh:mm',
};

function scoreFill(v) {
  if (v >= 70) return GOOD;
  if (v >= 40) return WARN;
  return BAD;
}

/**
 * @param report { title, columns, rows }
 * @param meta   { rangeLabel, generatedAt, scope, totalRows }
 */
export async function toXlsx(report, meta = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Office Monitor';
  wb.created = new Date();
  const ws = wb.addWorksheet(report.title.slice(0, 28), {
    views: [{ state: 'frozen', ySplit: 6 }], // keep the header visible while scrolling
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } },
  });

  const cols = report.columns;
  const lastCol = cols.length;
  const lastColLetter = ws.getColumn(lastCol).letter;

  // ---- Letterhead ----
  ws.mergeCells(`A1:${lastColLetter}1`);
  const t1 = ws.getCell('A1');
  t1.value = 'Office Monitor';
  t1.font = { name: 'Calibri', size: 18, bold: true, color: { argb: 'FFFFFFFF' } };
  t1.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  t1.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND } };
  ws.getRow(1).height = 30;

  ws.mergeCells(`A2:${lastColLetter}2`);
  const t2 = ws.getCell('A2');
  t2.value = report.title;
  t2.font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  t2.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  t2.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND_DARK } };
  ws.getRow(2).height = 22;

  // meta lines
  const metaBits = [];
  if (meta.rangeLabel) metaBits.push(`Period:  ${meta.rangeLabel}`);
  if (meta.scope) metaBits.push(`Employees:  ${meta.scope}`);
  metaBits.push(`Rows:  ${meta.totalRows ?? report.rows.length}`);
  ws.mergeCells(`A3:${lastColLetter}3`);
  ws.getCell('A3').value = metaBits.join('      ');
  ws.getCell('A3').font = { size: 10, color: { argb: 'FF555B70' } };
  ws.getCell('A3').alignment = { indent: 1 };
  ws.mergeCells(`A4:${lastColLetter}4`);
  ws.getCell('A4').value = `Generated:  ${meta.generatedAt || new Date().toLocaleString()}  (${tzString()})`;
  ws.getCell('A4').font = { size: 10, color: { argb: 'FF555B70' } };
  ws.getCell('A4').alignment = { indent: 1 };
  ws.getRow(5).height = 6; // spacer

  // ---- Header row (row 6) ----
  const headerRow = ws.getRow(6);
  cols.forEach((c, i) => {
    const cell = headerRow.getCell(i + 1);
    cell.value = c.label;
    cell.font = { bold: true, color: { argb: HEAD_TEXT }, size: 11 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BRAND } };
    cell.alignment = { vertical: 'middle', horizontal: numeric(c.type) ? 'right' : 'left', wrapText: true };
    cell.border = allBorders;
  });
  headerRow.height = 26;

  // ---- Data rows ----
  report.rows.forEach((r, ri) => {
    const row = ws.getRow(7 + ri);
    cols.forEach((c, ci) => {
      const cell = row.getCell(ci + 1);
      cell.value = cellValue(r[c.key], c.type);
      if (NUM_FMT[c.type]) cell.numFmt = NUM_FMT[c.type];
      cell.alignment = { vertical: 'middle', horizontal: numeric(c.type) ? 'right' : 'left', wrapText: c.key === 'title' };
      cell.border = allBorders;
      let fill = ri % 2 ? ZEBRA : 'FFFFFFFF';
      if (c.key === 'score' && typeof cell.value === 'number') {
        fill = scoreFill(cell.value);
        cell.font = { bold: true };
      }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } };
    });
    row.height = 18;
  });

  // ---- Column widths (from content length) ----
  cols.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    let max = c.label.length + 2;
    for (const r of report.rows) {
      const v = r[c.key];
      const len = c.type === 'hours' ? 6 : c.type === 'datetime' ? 16 : v == null ? 1 : String(v).length;
      if (len > max) max = len;
    }
    col.width = Math.min(Math.max(max + 2, 9), c.key === 'title' ? 50 : 26);
  });

  const buffer = await wb.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

function numeric(type) {
  return type === 'hours' || type === 'num' || type === 'pct';
}
