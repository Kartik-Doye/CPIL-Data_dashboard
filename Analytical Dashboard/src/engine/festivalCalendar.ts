import fs, { readFileSync } from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { readSpreadsheetRows } from './excel.js';
import { setSettingFireAndForget, loadAppSettingWithMeta } from './runtimeSettingsStore.js';
import { resolveProjectRoot } from './projectRoot.js';

export interface FestivalEntry {
  date: string;
  name: string;
  impact?: 'Dip' | 'Surge' | 'Uncertain';
  impactPct?: number;
  note?: string;
}

interface FestivalCalendarFile {
  festivals: FestivalEntry[];
}

export interface HolidayCalendarSummary {
  sourceFile: string;
  totalHolidays: number;
  yearsCovered: number[];
  updatedAt: string;
  holidays: FestivalEntry[];
}

const PROJECT_ROOT = resolveProjectRoot(import.meta.url);
const JSON_CALENDAR_PATH = path.join(PROJECT_ROOT, 'festival-calendar.json');
export const HOLIDAY_EXCEL_PATH = path.join(PROJECT_ROOT, 'Holiday Calendar.xlsx');

const DEFAULT_2026_2027_HOLIDAYS: FestivalEntry[] = [
  // 2026 Major Indian Holidays & Festivals
  { date: '2026-01-01', name: "New Year's Day", impact: 'Dip', note: 'Commercial fleet early-morning slowdown' },
  { date: '2026-01-14', name: 'Makar Sankranti / Pongal', impact: 'Dip', note: 'Regional holiday across MH, GJ, South' },
  { date: '2026-01-23', name: 'Vasant Panchami', impact: 'Uncertain' },
  { date: '2026-01-26', name: 'Republic Day', impact: 'Dip', note: 'National holiday — commercial auto ridership lower' },
  { date: '2026-02-15', name: 'Maha Shivaratri', impact: 'Uncertain' },
  { date: '2026-03-04', name: 'Holi (Dhulandi)', impact: 'Dip', note: 'Half-day commercial auto operations in North/West' },
  { date: '2026-03-19', name: 'Ugadi / Gudi Padwa', impact: 'Uncertain', note: 'New Year festival in MH, KA, TG, AP' },
  { date: '2026-03-21', name: 'Eid-ul-Fitr', impact: 'Uncertain', note: 'Subject to moon sighting' },
  { date: '2026-03-26', name: 'Rama Navami', impact: 'Uncertain' },
  { date: '2026-04-14', name: 'Vaisakhi / Ambedkar Jayanti / Vishu', impact: 'Dip' },
  { date: '2026-05-01', name: 'Maharashtra Day / Labour Day / Buddha Purnima', impact: 'Dip' },
  { date: '2026-05-27', name: 'Eid-ul-Adha (Bakrid)', impact: 'Uncertain', note: 'Subject to moon sighting' },
  { date: '2026-07-16', name: 'Jagannath Rath Yatra', impact: 'Uncertain' },
  { date: '2026-08-15', name: 'Independence Day', impact: 'Dip', note: 'National holiday' },
  { date: '2026-08-28', name: 'Raksha Bandhan', impact: 'Surge', note: 'Intra-city family travel uptick' },
  { date: '2026-09-04', name: 'Krishna Janmashtami', impact: 'Uncertain' },
  { date: '2026-09-14', name: 'Ganesh Chaturthi', impact: 'Dip', note: 'Major festival in MH, KA, TG' },
  { date: '2026-10-02', name: 'Gandhi Jayanti', impact: 'Dip', note: 'National holiday' },
  { date: '2026-10-11', name: 'Sharad Navratri Start', impact: 'Surge' },
  { date: '2026-10-20', name: 'Dussehra (Vijayadashami)', impact: 'Dip' },
  { date: '2026-11-06', name: 'Dhanteras', impact: 'Surge', note: 'Approximate / regional variant' },
  { date: '2026-11-08', name: 'Diwali & Lakshmi Puja', impact: 'Dip', note: 'Evening commercial fleet off-road' },
  { date: '2026-11-10', name: 'Govardhan Puja / Diwali Padwa', impact: 'Dip' },
  { date: '2026-11-11', name: 'Bhai Dooj', impact: 'Surge' },
  { date: '2026-11-15', name: 'Chhath Puja', impact: 'Dip' },
  { date: '2026-11-24', name: 'Guru Nanak Jayanti', impact: 'Uncertain' },
  { date: '2026-12-20', name: 'Gita Jayanti / Mokada Ekadashi', impact: 'Uncertain' },
  { date: '2026-12-25', name: 'Christmas', impact: 'Dip' },

  // 2027 Major Indian Holidays & Festivals (Editable in Holiday Calendar.xlsx!)
  { date: '2027-01-01', name: "New Year's Day", impact: 'Dip', note: '2027 New Year holiday' },
  { date: '2027-01-14', name: 'Makar Sankranti / Pongal', impact: 'Dip' },
  { date: '2027-01-26', name: 'Republic Day', impact: 'Dip', note: 'National holiday' },
  { date: '2027-03-06', name: 'Maha Shivaratri', impact: 'Uncertain' },
  { date: '2027-03-10', name: 'Eid-ul-Fitr', impact: 'Uncertain', note: 'Approximate 2027 lunar date — update in Excel if needed' },
  { date: '2027-03-22', name: 'Holi (Dhulandi)', impact: 'Dip', note: '2027 Holi date shifted vs 2026' },
  { date: '2027-04-07', name: 'Ugadi / Gudi Padwa', impact: 'Uncertain' },
  { date: '2027-04-14', name: 'Vaisakhi / Ambedkar Jayanti', impact: 'Dip' },
  { date: '2027-04-15', name: 'Rama Navami', impact: 'Uncertain' },
  { date: '2027-05-01', name: 'Maharashtra Day / Labour Day', impact: 'Dip' },
  { date: '2027-05-17', name: 'Eid-ul-Adha (Bakrid)', impact: 'Uncertain', note: 'Approximate 2027 lunar date' },
  { date: '2027-08-15', name: 'Independence Day', impact: 'Dip', note: 'National holiday' },
  { date: '2027-08-17', name: 'Raksha Bandhan', impact: 'Surge' },
  { date: '2027-08-25', name: 'Krishna Janmashtami', impact: 'Uncertain' },
  { date: '2027-09-04', name: 'Ganesh Chaturthi', impact: 'Dip' },
  { date: '2027-09-30', name: 'Sharad Navratri Start', impact: 'Surge' },
  { date: '2027-10-02', name: 'Gandhi Jayanti', impact: 'Dip', note: 'National holiday' },
  { date: '2027-10-09', name: 'Dussehra (Vijayadashami)', impact: 'Dip' },
  { date: '2027-10-27', name: 'Dhanteras', impact: 'Surge' },
  { date: '2027-10-29', name: 'Diwali & Lakshmi Puja', impact: 'Dip', note: '2027 Diwali date shifted vs 2026' },
  { date: '2027-10-30', name: 'Govardhan Puja / Diwali Padwa', impact: 'Dip' },
  { date: '2027-10-31', name: 'Bhai Dooj', impact: 'Surge' },
  { date: '2027-11-04', name: 'Chhath Puja', impact: 'Dip' },
  { date: '2027-11-14', name: 'Guru Nanak Jayanti', impact: 'Uncertain' },
  { date: '2027-12-25', name: 'Christmas', impact: 'Dip' },
];

function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function normalizeDateInput(raw: unknown): string | null {
  if (!raw) return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  if (typeof raw === 'number') {
    const dt = new Date((raw - 25569) * 86400 * 1000);
    if (!Number.isNaN(dt.getTime())) {
      const iso = dt.toISOString().slice(0, 10);
      return isValidDate(iso) ? iso : null;
    }
  }
  const str = String(raw).trim();
  if (isValidDate(str)) return str;
  const parts = str.split(/[-/.]/);
  if (parts.length === 3) {
    if (parts[2].length === 4) {
      const candidate = `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
      return isValidDate(candidate) ? candidate : null;
    }
    if (parts[0].length === 4) {
      const candidate = `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
      return isValidDate(candidate) ? candidate : null;
    }
  }
  return null;
}

const festivalsByDate = new Map<string, FestivalEntry>();
let activeCalendarSource = 'festival-calendar.json';
let lastLoadedIso = new Date().toISOString();

// Synchronous bootstrap from defaults + festival-calendar.json so unit tests & sync callers work immediately
function loadInitialSyncFallback() {
  for (const item of DEFAULT_2026_2027_HOLIDAYS) {
    if (isValidDate(item.date)) {
      festivalsByDate.set(item.date, item);
    }
  }
  if (fs.existsSync(JSON_CALENDAR_PATH)) {
    const calendarFile = JSON.parse(readFileSync(JSON_CALENDAR_PATH, 'utf8')) as FestivalCalendarFile;
    if (!calendarFile || !Array.isArray(calendarFile.festivals)) {
      throw new Error(`Festival calendar must contain a festivals array: ${JSON_CALENDAR_PATH}`);
    }
    for (const festival of calendarFile.festivals) {
      if (
        !festival
        || typeof festival.date !== 'string'
        || !isValidDate(festival.date)
        || typeof festival.name !== 'string'
        || !festival.name.trim()
      ) {
        throw new Error(`Festival calendar contains an invalid entry: ${JSON_CALENDAR_PATH}`);
      }
      const existing = festivalsByDate.get(festival.date);
      festivalsByDate.set(festival.date, {
        ...existing,
        ...festival,
      });
    }
  }
}

loadInitialSyncFallback();

export async function writeHolidayCalendarWorkbook(
  targetPath = HOLIDAY_EXCEL_PATH,
  entries: FestivalEntry[] = Array.from(festivalsByDate.values()).sort((a, b) => a.date.localeCompare(b.date)),
): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'GO Gas Analytics Suite';
  const sheet = wb.addWorksheet('Holiday Calendar');

  sheet.columns = [
    { header: 'Date', key: 'date', width: 15 },
    { header: 'Year', key: 'year', width: 10 },
    { header: 'Holiday Name', key: 'name', width: 38 },
    { header: 'Impact', key: 'impact', width: 14 },
    { header: 'Impact %', key: 'impactPct', width: 12 },
    { header: 'Note', key: 'note', width: 48 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFEA580C' },
  };

  for (const item of entries) {
    sheet.addRow({
      date: item.date,
      year: Number(item.date.slice(0, 4)),
      name: item.name,
      impact: item.impact || 'Uncertain',
      impactPct: item.impactPct ?? '',
      note: item.note || '',
    });
  }

  await wb.xlsx.writeFile(targetPath);
}

export function parseHolidaySpreadsheetRows(rows: Record<string, unknown>[]): FestivalEntry[] {
  if (!rows || rows.length === 0) {
    throw new Error('Holiday Calendar Excel sheet is empty.');
  }
  const seen = new Set<string>();
  const parsed: FestivalEntry[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const rowNum = Number(r.__rowNumber || i + 2);
    const entries = Object.entries(r);
    const find = (aliases: string[]) => {
      const normalizeHeader = (s: string) => s.trim().toLowerCase().replace(/%/g, 'pct').replace(/[\s_/-]+/g, '');
      const wanted = new Set(aliases.map(normalizeHeader));
      return entries.find(([k]) => wanted.has(normalizeHeader(k)))?.[1];
    };

    const rawDate = find(['Date', 'Holiday Date', 'Festival Date']);
    const rawName = find(['Holiday Name', 'Festival Name', 'Name', 'Holiday', 'Festival', 'HolidayFestivalName']);
    if ((rawDate === undefined || rawDate === '') && (rawName === undefined || rawName === '')) {
      continue;
    }
    const dateStr = normalizeDateInput(rawDate);
    if (!dateStr) {
      throw new Error(`Row ${rowNum}: invalid Date "${String(rawDate ?? '')}" (use YYYY-MM-DD or DD-MM-YYYY).`);
    }
    const nameStr = String(rawName ?? '').trim();
    if (!nameStr) {
      throw new Error(`Row ${rowNum} (${dateStr}): Holiday Name is required.`);
    }
    if (seen.has(dateStr)) {
      throw new Error(`Row ${rowNum}: duplicate Holiday Date "${dateStr}".`);
    }
    seen.add(dateStr);

    const rawImpact = String(find(['Impact', 'Demand Impact', 'Type']) ?? '').trim().toLowerCase();
    const impact: FestivalEntry['impact'] =
      rawImpact === 'dip' ? 'Dip' : rawImpact === 'surge' ? 'Surge' : 'Uncertain';

    const rawPct = find(['ImpactPct', 'Impact %', 'Adjustment %', 'Change %']);
    let impactPct: number | undefined;
    if (rawPct !== undefined && rawPct !== null && String(rawPct).trim() !== '') {
      const cleaned = Number(String(rawPct).replace(/%/g, '').trim());
      if (Number.isFinite(cleaned)) {
        impactPct = Math.max(-50, Math.min(50, cleaned));
      }
    }

    const noteVal = String(find(['Note', 'Notes', 'Remark']) ?? '').trim();
    parsed.push({
      date: dateStr,
      name: nameStr,
      impact,
      ...(impactPct !== undefined ? { impactPct } : {}),
      ...(noteVal ? { note: noteVal } : {}),
    });
  }

  if (parsed.length === 0) {
    throw new Error('No valid holiday rows found in Excel file. Include "Date" and "Holiday Name" columns.');
  }

  return parsed.sort((a, b) => a.date.localeCompare(b.date));
}

export async function ensureAndLoadHolidayCalendarExcel(
  excelPath = HOLIDAY_EXCEL_PATH,
): Promise<HolidayCalendarSummary> {
  // Check DB persisted holiday entries first so multi-node/containerized runs stay synced
  try {
    const dbMeta = await loadAppSettingWithMeta<{ entries?: FestivalEntry[] }>('holiday_calendar_entries', {}, true);
    if (Array.isArray(dbMeta.value?.entries) && dbMeta.value.entries.length > 0 && !fs.existsSync(excelPath)) {
      festivalsByDate.clear();
      for (const entry of dbMeta.value.entries) {
        if (entry?.date && isValidDate(entry.date)) {
          festivalsByDate.set(entry.date, entry);
        }
      }
      activeCalendarSource = 'PostgreSQL settings';
      lastLoadedIso = new Date().toISOString();
      return getHolidayCalendarSummary();
    }
  } catch {
    // Fallback to Excel file
  }
  if (!fs.existsSync(excelPath)) {
    await writeHolidayCalendarWorkbook(excelPath);
  }
  const rows = await readSpreadsheetRows(excelPath);
  const parsed = parseHolidaySpreadsheetRows(rows);
  festivalsByDate.clear();
  for (const entry of parsed) {
    festivalsByDate.set(entry.date, entry);
  }
  activeCalendarSource = path.basename(excelPath);
  lastLoadedIso = new Date().toISOString();
  setSettingFireAndForget('holiday_calendar_entries', { entries: parsed }, 'holiday-loader');
  return getHolidayCalendarSummary();
}

export async function uploadHolidayCalendarBuffer(buffer: Buffer): Promise<HolidayCalendarSummary> {
  const rows = await readSpreadsheetRows(buffer);
  const parsed = parseHolidaySpreadsheetRows(rows);
  await writeHolidayCalendarWorkbook(HOLIDAY_EXCEL_PATH, parsed);
  festivalsByDate.clear();
  for (const entry of parsed) {
    festivalsByDate.set(entry.date, entry);
  }
  activeCalendarSource = path.basename(HOLIDAY_EXCEL_PATH);
  lastLoadedIso = new Date().toISOString();
  setSettingFireAndForget('holiday_calendar_entries', { entries: parsed }, 'holiday-upload');
  return getHolidayCalendarSummary();
}

export function getHolidayCalendarSummary(): HolidayCalendarSummary {
  const holidays = Array.from(festivalsByDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  const years = [...new Set(holidays.map((h) => Number(h.date.slice(0, 4))).filter(Number.isFinite))].sort();
  return {
    sourceFile: activeCalendarSource,
    totalHolidays: holidays.length,
    yearsCovered: years,
    updatedAt: lastLoadedIso,
    holidays,
  };
}

export function getFestivalEntry(date: Date): FestivalEntry | undefined {
  const dateKey = date.toISOString().slice(0, 10);
  return festivalsByDate.get(dateKey);
}

export function getFestivalName(date: Date): string | undefined {
  return getFestivalEntry(date)?.name;
}

export function isFestivalDate(date: Date): boolean {
  return getFestivalEntry(date) !== undefined;
}
