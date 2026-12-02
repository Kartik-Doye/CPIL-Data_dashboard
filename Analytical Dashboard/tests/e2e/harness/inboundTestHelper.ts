import {
  buildAuthorizedPhoneDirectory,
  type StationContactMapping,
} from '../../../src/engine/stationContactMapping.js';
import type { ExecutiveTelemetry } from '../../../src/types.js';
import type { DbAdapter } from './dbAdapter.js';

export function buildInboundHandlerInput(params: {
  fromPhone: string;
  body: string;
  now?: Date;
  telemetry: ExecutiveTelemetry;
  mappings: StationContactMapping[];
  db: DbAdapter;
  actionStore?: Record<string, any>;
  replies?: string[];
}) {
  const storeRef = params.actionStore ?? {};
  const replies = params.replies ?? [];
  const directory = buildAuthorizedPhoneDirectory(params.mappings);

  return {
    fromPhone: params.fromPhone,
    body: params.body,
    now: params.now ?? new Date('2026-12-01T08:00:00Z'),
    deps: {
      directory,
      stations: params.telemetry.all_stations,
      tmSummaries: params.telemetry.tm_summary,
      saleDate: params.telemetry.date,
      loadActionStore: async () => storeRef,
      saveActionStore: async (next: Record<string, any>) => {
        for (const k of Object.keys(storeRef)) delete storeRef[k];
        Object.assign(storeRef, next);
      },
      insertFieldNote: async (note: any) => {
        await params.db.queryLoader(
          `INSERT INTO station_field_notes (
             note_date, erp_code, station_name, tm, sender_phone, sender_role,
             command_type, action_status, reason_text, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            note.note_date,
            note.erp_code,
            note.station_name ?? null,
            note.tm ?? null,
            note.sender_phone,
            note.sender_role,
            note.command_type,
            note.action_status ?? null,
            note.reason_text ?? null,
            note.created_at ?? new Date().toISOString(),
          ],
        );
      },
      insertInboundLog: async (entry: any) => {
        await params.db.queryLoader(
          `INSERT INTO whatsapp_inbound_log (
             received_at, sender_phone, normalized_phone, authorized,
             mapped_name, mapped_role, raw_body, command_parsed,
             erp_code, reply_sent, error_message
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            entry.receivedAt,
            entry.senderPhone,
            entry.normalizedPhone,
            entry.authorized,
            entry.mappedName ?? null,
            entry.mappedRole ?? null,
            entry.rawBody,
            entry.commandParsed ?? null,
            entry.erpCode ?? null,
            entry.replySent ?? null,
            entry.errorMessage ?? null,
          ],
        );
      },
      sendReply: async (replyText: string) => {
        replies.push(replyText);
      },
    },
  };
}
