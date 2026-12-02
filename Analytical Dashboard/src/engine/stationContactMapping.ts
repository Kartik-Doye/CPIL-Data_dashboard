import type ExcelJS from 'exceljs';

export interface StationContactMapping {
  erpCode: string;
  stationName: string;
  state: string;
  region: string;
  tm: string;
  tmPhone?: string;
  coordinator?: string;
  coordinatorPhone?: string;
  ssName?: string;
  ssPhone?: string;
  ssPhones?: string[];
}

export type StationContactMappingRow = StationContactMapping;

export interface StationContactMappingImport {
  mappings: StationContactMapping[];
  skippedMissingTm: number;
}

export type AuthorizedContactRole = 'TM' | 'COORDINATOR';

export interface AuthorizedContactEntry {
  normalizedPhone: string;
  role: AuthorizedContactRole;
  primaryName: string;
  tmNames: string[];
  coordinatorNames: string[];
  erpCodes: string[];
  stations: StationContactMapping[];
}

const normalizeHeader = (value: string) => value.trim().toLowerCase().replace(/[\s_.]+/g, '');
const normalizeValue = (value: string) => value.trim().replace(/\s+/g, ' ');
const normalizeNameKey = (value: string) => normalizeValue(value).toLowerCase();

function unwrapCellRawValue(raw: unknown): unknown {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
  if (typeof raw !== 'object') return raw;

  const obj = raw as Record<string, unknown>;
  if ('error' in obj && obj.error !== undefined) return null;
  if ('result' in obj && obj.result !== undefined && obj.result !== null) {
    return unwrapCellRawValue(obj.result);
  }
  if ('richText' in obj && Array.isArray(obj.richText)) {
    return obj.richText
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text?: unknown }).text ?? '') : ''))
      .join('');
  }
  if ('text' in obj && typeof obj.text === 'string') {
    return obj.text;
  }
  return null;
}

function extractCellString(cell: ExcelJS.Cell): string {
  const unwrapped = unwrapCellRawValue(cell.value);
  if (unwrapped !== null && unwrapped !== undefined) {
    return String(unwrapped);
  }
  return String(cell.text ?? '');
}

function cleanTextField(raw: unknown): string {
  const unwrapped = unwrapCellRawValue(raw);
  if (unwrapped === null || unwrapped === undefined) return '';
  const text = normalizeValue(String(unwrapped));
  if (!text || text === '0' || text === '-') return '';
  return text;
}

function normalizePhoneToken(rawToken: string): string | null {
  const trimmed = rawToken.trim();
  if (!trimmed) return null;

  // Reject WhatsApp LID and group JIDs explicitly.
  if (/@(?:lid|g\.us)\b/i.test(trimmed)) return null;

  // Strip individual WhatsApp JID suffix (including optional :device suffix).
  let candidate = trimmed.replace(/(?::\d+)?@(?:c\.us|s\.whatsapp\.net)$/i, '').trim();
  if (!candidate) return null;

  // Handle scientific notation numbers such as 9.87654321e9 or 9.87654321E+09.
  if (/^[+-]?\d+(?:\.\d+)?e[+-]?\d+$/i.test(candidate)) {
    const parsed = Number(candidate);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    candidate = Math.round(parsed).toString();
  }

  const digits = candidate.replace(/\D/g, '');
  if (!digits) return null;

  let match = digits.match(/^([6-9]\d{9})$/);
  if (match) return `91${match[1]}`;

  match = digits.match(/^0([6-9]\d{9})$/);
  if (match) return `91${match[1]}`;

  match = digits.match(/^91([6-9]\d{9})$/);
  if (match) return `91${match[1]}`;

  match = digits.match(/^0{1,2}91([6-9]\d{9})$/);
  if (match) return `91${match[1]}`;

  return null;
}

export function normalizeIndianPhones(raw: unknown): string[] {
  const unwrapped = unwrapCellRawValue(raw);
  if (unwrapped === null || unwrapped === undefined) return [];

  if (typeof unwrapped === 'number') {
    if (!Number.isFinite(unwrapped) || unwrapped <= 0) return [];
    const rounded = Math.round(unwrapped);
    if (Math.abs(unwrapped - rounded) > 1e-6) return [];
    const normalized = normalizePhoneToken(String(rounded));
    return normalized ? [normalized] : [];
  }

  const text = String(unwrapped).trim();
  if (!text) return [];

  const tokens = text.split(/[/,;|\n&]+/);
  const seen = new Set<string>();
  const results: string[] = [];

  for (const token of tokens) {
    const normalized = normalizePhoneToken(token);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      results.push(normalized);
    }
  }
  return results;
}

export function normalizeIndianPhone(raw: unknown): string | null {
  return normalizeIndianPhones(raw)[0] ?? null;
}

export function extractPhoneLast10(raw: unknown): string | null {
  const normalized = normalizeIndianPhone(raw);
  return normalized ? normalized.slice(-10) : null;
}

function findOptionalColumn(columnByHeader: Map<string, number>, aliases: string[]): number | undefined {
  for (const alias of aliases) {
    const col = columnByHeader.get(alias);
    if (col !== undefined) return col;
  }
  return undefined;
}

export function parseStationContactMappings(workbook: ExcelJS.Workbook): StationContactMappingImport {
  const sheet = workbook.worksheets.find((worksheet) => worksheet.name.trim().toLowerCase() === 'contact');
  if (!sheet) throw new Error('Contact.xlsx must contain a worksheet named "contact".');

  const requiredHeaders = ['erpcode', 'stationname', 'state', 'region', 'tm'];
  let headerRow = 0;
  let columnByHeader = new Map<string, number>();

  for (let rowNumber = 1; rowNumber <= Math.min(sheet.rowCount, 10); rowNumber++) {
    const candidateColumns = new Map<string, number>();
    sheet.getRow(rowNumber).eachCell((cell, columnNumber) => {
      const header = normalizeHeader(extractCellString(cell));
      if (header) candidateColumns.set(header, columnNumber);
    });
    if (requiredHeaders.every((header) => candidateColumns.has(header))) {
      headerRow = rowNumber;
      columnByHeader = candidateColumns;
      break;
    }
  }
  if (!headerRow) {
    throw new Error('Contact.xlsx "contact" sheet is missing the ERP Code, Station Name, State, Region, or TM header.');
  }

  const tmPhoneCol = findOptionalColumn(columnByHeader, [
    'tmcontactno',
    'tmcontact',
    'tmphone',
    'tmmobileno',
    'tmmobile',
  ]);
  const ssNameCol = findOptionalColumn(columnByHeader, [
    'ss',
    'ssname',
    'stationsupervisor',
  ]);
  const ssPhoneCol = findOptionalColumn(columnByHeader, [
    'mobileno',
    'ssmobile',
    'ssmobileno',
    'ssphone',
    'sscontact',
    'sscontactno',
  ]);
  const coordinatorCol = findOptionalColumn(columnByHeader, [
    'coordinator',
    'coordinatorname',
  ]);
  const coordinatorPhoneCol = findOptionalColumn(columnByHeader, [
    'coordinatorphone',
    'coordinatorcontact',
    'coordinatorcontactno',
    'coordinatormobile',
    'coordinatormobileno',
  ]);

  const mappingsByCode = new Map<string, StationContactMapping>();
  let skippedMissingTm = 0;
  for (let rowNumber = headerRow + 1; rowNumber <= sheet.rowCount; rowNumber++) {
    const row = sheet.getRow(rowNumber);
    const getText = (header: string) => cleanTextField(extractCellString(row.getCell(columnByHeader.get(header)!)));
    const erpCode = getText('erpcode');
    const stationName = getText('stationname');
    const state = getText('state');
    const region = getText('region');
    const tm = getText('tm');
    if (![erpCode, stationName, state, region, tm].some(Boolean)) continue;
    if (!tm) {
      skippedMissingTm++;
      continue;
    }
    if (!erpCode || !stationName || !state || !region) {
      throw new Error(`Contact.xlsx "contact" sheet row ${rowNumber} has a TM but is missing a required mapping field.`);
    }

    const mapping: StationContactMapping = { erpCode, stationName, state, region, tm };

    if (tmPhoneCol !== undefined) {
      const tmPhone = normalizeIndianPhone(row.getCell(tmPhoneCol).value ?? row.getCell(tmPhoneCol).text);
      if (tmPhone) mapping.tmPhone = tmPhone;
    }
    if (coordinatorCol !== undefined) {
      const coordinator = cleanTextField(extractCellString(row.getCell(coordinatorCol)));
      if (coordinator) mapping.coordinator = coordinator;
    }
    if (coordinatorPhoneCol !== undefined) {
      const coordinatorPhone = normalizeIndianPhone(
        row.getCell(coordinatorPhoneCol).value ?? row.getCell(coordinatorPhoneCol).text,
      );
      if (coordinatorPhone) mapping.coordinatorPhone = coordinatorPhone;
    }
    if (ssNameCol !== undefined) {
      const ssName = cleanTextField(extractCellString(row.getCell(ssNameCol)));
      if (ssName) mapping.ssName = ssName;
    }
    if (ssPhoneCol !== undefined) {
      const ssPhones = normalizeIndianPhones(row.getCell(ssPhoneCol).value ?? row.getCell(ssPhoneCol).text);
      if (ssPhones.length > 0) {
        mapping.ssPhone = ssPhones[0];
        mapping.ssPhones = ssPhones;
      }
    }

    const codeKey = erpCode.toUpperCase();
    const previous = mappingsByCode.get(codeKey);
    if (previous) {
      if (
        normalizeHeader(previous.stationName) !== normalizeHeader(stationName)
        || normalizeHeader(previous.state) !== normalizeHeader(state)
        || normalizeHeader(previous.region) !== normalizeHeader(region)
        || normalizeHeader(previous.tm) !== normalizeHeader(tm)
      ) {
        throw new Error(`Contact.xlsx contains conflicting non-empty mappings for ERP code on row ${rowNumber}.`);
      }
      const merged: StationContactMapping = { ...previous };
      if (!merged.tmPhone && mapping.tmPhone) merged.tmPhone = mapping.tmPhone;
      if (!merged.coordinator && mapping.coordinator) merged.coordinator = mapping.coordinator;
      if (!merged.coordinatorPhone && mapping.coordinatorPhone) merged.coordinatorPhone = mapping.coordinatorPhone;
      if (!merged.ssName && mapping.ssName) merged.ssName = mapping.ssName;
      if (!merged.ssPhone && mapping.ssPhone) merged.ssPhone = mapping.ssPhone;
      if (!merged.ssPhones && mapping.ssPhones) merged.ssPhones = mapping.ssPhones;
      mappingsByCode.set(codeKey, merged);
      continue;
    }
    mappingsByCode.set(codeKey, mapping);
  }

  if (mappingsByCode.size === 0) {
    throw new Error('Contact.xlsx did not contain any complete station mappings with a TM assigned.');
  }
  return { mappings: [...mappingsByCode.values()], skippedMissingTm };
}

export function mergeTmContactsWithMappings(
  mappings: StationContactMapping[],
  tmWhatsappContacts: Record<string, string>,
): StationContactMapping[] {
  const phoneByTmKey = new Map<string, string>();
  for (const [rawName, rawPhone] of Object.entries(tmWhatsappContacts ?? {})) {
    const key = normalizeNameKey(rawName);
    const normalized = normalizeIndianPhone(rawPhone);
    if (key && normalized && !phoneByTmKey.has(key)) {
      phoneByTmKey.set(key, normalized);
    }
  }

  return mappings.map((mapping) => {
    const clone: StationContactMapping = { ...mapping };
    if (!clone.tmPhone) {
      const override = phoneByTmKey.get(normalizeNameKey(clone.tm));
      if (override) clone.tmPhone = override;
    }
    return clone;
  });
}

export function buildAuthorizedPhoneDirectory(
  mappings: StationContactMapping[],
  tmWhatsappContacts?: Record<string, string>,
  coordinatorContacts?: Record<string, string>,
): Map<string, AuthorizedContactEntry> {
  const directory = new Map<string, AuthorizedContactEntry>();

  const upsert = (
    phone: string,
    role: AuthorizedContactRole,
    name: string,
    station?: StationContactMapping,
  ) => {
    let entry = directory.get(phone);
    if (!entry) {
      entry = {
        normalizedPhone: phone,
        role,
        primaryName: name,
        tmNames: [],
        coordinatorNames: [],
        erpCodes: [],
        stations: [],
      };
      directory.set(phone, entry);
    } else if (role === 'TM' && entry.role !== 'TM') {
      entry.role = 'TM';
      if (name) entry.primaryName = name;
    }

    const cleanName = normalizeValue(name);
    if (cleanName) {
      if (role === 'TM') {
        if (!entry.tmNames.some((existing) => normalizeNameKey(existing) === normalizeNameKey(cleanName))) {
          entry.tmNames.push(cleanName);
        }
      } else if (!entry.coordinatorNames.some((existing) => normalizeNameKey(existing) === normalizeNameKey(cleanName))) {
        entry.coordinatorNames.push(cleanName);
      }
    }

    if (station) {
      const erpKey = station.erpCode.toUpperCase();
      if (!entry.erpCodes.some((code) => code.toUpperCase() === erpKey)) {
        entry.erpCodes.push(station.erpCode);
        entry.stations.push(station);
      }
    }
  };

  // 1. Index TM and Coordinator phones from station contact mappings (strictly excluding ssPhone / ssPhones).
  for (const mapping of mappings) {
    if (mapping.tmPhone) {
      for (const phone of normalizeIndianPhones(mapping.tmPhone)) {
        upsert(phone, 'TM', mapping.tm, mapping);
      }
    }
    if (mapping.coordinatorPhone) {
      const coordName = mapping.coordinator ? normalizeValue(mapping.coordinator) : 'Coordinator';
      for (const phone of normalizeIndianPhones(mapping.coordinatorPhone)) {
        upsert(phone, 'COORDINATOR', coordName, mapping);
      }
    }
  }

  // 2. Index configured TM WhatsApp contacts (and fallback coordinator entries if explicitly named there).
  for (const [rawName, rawPhone] of Object.entries(tmWhatsappContacts ?? {})) {
    const cleanName = normalizeValue(rawName);
    if (!cleanName) continue;
    const phones = normalizeIndianPhones(rawPhone);
    if (phones.length === 0) continue;

    const nameKey = normalizeNameKey(cleanName);
    const tmStations = mappings.filter((m) => normalizeNameKey(m.tm) === nameKey);
    const coordStations = tmStations.length === 0
      ? mappings.filter((m) => m.coordinator && normalizeNameKey(m.coordinator) === nameKey)
      : [];

    for (const phone of phones) {
      if (tmStations.length > 0) {
        for (const station of tmStations) upsert(phone, 'TM', cleanName, station);
      } else if (coordStations.length > 0) {
        for (const station of coordStations) upsert(phone, 'COORDINATOR', cleanName, station);
      } else {
        upsert(phone, 'TM', cleanName);
      }
    }
  }

  // 3. Index explicit Coordinator contacts.
  for (const [rawName, rawPhone] of Object.entries(coordinatorContacts ?? {})) {
    const cleanName = normalizeValue(rawName);
    if (!cleanName) continue;
    const phones = normalizeIndianPhones(rawPhone);
    if (phones.length === 0) continue;

    const nameKey = normalizeNameKey(cleanName);
    const coordStations = mappings.filter((m) => m.coordinator && normalizeNameKey(m.coordinator) === nameKey);
    for (const phone of phones) {
      if (coordStations.length > 0) {
        for (const station of coordStations) upsert(phone, 'COORDINATOR', cleanName, station);
      } else {
        upsert(phone, 'COORDINATOR', cleanName);
      }
    }
  }

  return directory;
}

export function lookupAuthorizedPhone(
  rawPhone: unknown,
  directory: Map<string, AuthorizedContactEntry>,
): AuthorizedContactEntry | null {
  const normalized = normalizeIndianPhone(rawPhone);
  if (!normalized) return null;

  const exact = directory.get(normalized);
  if (exact) return exact;

  const last10 = normalized.slice(-10);
  for (const entry of directory.values()) {
    if (entry.normalizedPhone.slice(-10) === last10) {
      return entry;
    }
  }
  return null;
}
