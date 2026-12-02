import http from 'node:http';
import nodemailer from 'nodemailer';

export interface WhatsAppGatewayPayload {
  to: string;
  recipient: string;
  message: string;
  body: string;
  authorization: string;
  receivedAt: string;
}

export interface GeminiInterceptCall {
  url: string;
  endpointType: 'vertex_express' | 'ai_studio';
  apiKey: string;
  prompt: string;
  receivedAt: string;
}

export interface CapturedEmailMessage {
  from: string;
  to: string | string[];
  cc?: string | string[];
  subject: string;
  text: string;
  html: string;
  attachments: Array<{ filename: string; contentType?: string }>;
  sentAt: string;
}

export interface MockWhatsAppGatewayHandle {
  url: string;
  token: string;
  captured: WhatsAppGatewayPayload[];
  failNextWithStatus: (status: number | null) => void;
  clear: () => void;
  close: () => Promise<void>;
}

export async function startMockWhatsAppGateway(token = 'e2e-wa-token'): Promise<MockWhatsAppGatewayHandle> {
  const captured: WhatsAppGatewayPayload[] = [];
  let forcedErrorStatus: number | null = null;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(Buffer.from(c)));
    req.on('end', () => {
      if (forcedErrorStatus !== null) {
        const status = forcedErrorStatus;
        forcedErrorStatus = null;
        res.statusCode = status;
        res.end(`Mock gateway error ${status}`);
        return;
      }
      const auth = String(req.headers.authorization || '');
      if (auth !== `Bearer ${token}`) {
        res.statusCode = 401;
        res.end('Unauthorized');
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf-8');
      const json = raw ? JSON.parse(raw) : {};
      captured.push({
        to: String(json.to || ''),
        recipient: String(json.recipient || ''),
        message: String(json.message || ''),
        body: String(json.body || ''),
        authorization: auth,
        receivedAt: new Date().toISOString(),
      });
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, id: `wa-msg-${captured.length}` }));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${port}/send`;

  return {
    url,
    token,
    captured,
    failNextWithStatus: (status) => {
      forcedErrorStatus = status;
    },
    clear: () => {
      captured.length = 0;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

export interface FetchMockController {
  geminiCalls: GeminiInterceptCall[];
  waCalls: WhatsAppGatewayPayload[];
  restore: () => void;
}

export function installFetchInterceptor(options: {
  whatsappGatewayUrl?: string;
  whatsappToken?: string;
  geminiResponder?: (call: GeminiInterceptCall, attemptIndex: number) => Promise<{
    status: number;
    body: unknown;
  }> | {
    status: number;
    body: unknown;
  };
}): FetchMockController {
  const originalFetch = globalThis.fetch.bind(globalThis);
  const geminiCalls: GeminiInterceptCall[] = [];
  const waCalls: WhatsAppGatewayPayload[] = [];
  let attemptCounter = 0;

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    if (options.whatsappGatewayUrl && url === options.whatsappGatewayUrl) {
      const headers = new Headers(init?.headers || {});
      const auth = headers.get('authorization') || '';
      if (options.whatsappToken && auth !== `Bearer ${options.whatsappToken}`) {
        return new Response('Unauthorized', { status: 401 });
      }
      const parsed = init?.body ? JSON.parse(String(init.body)) : {};
      waCalls.push({
        to: String(parsed.to || ''),
        recipient: String(parsed.recipient || ''),
        message: String(parsed.message || ''),
        body: String(parsed.body || ''),
        authorization: auth,
        receivedAt: new Date().toISOString(),
      });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (
      url.startsWith('https://aiplatform.googleapis.com/')
      || url.startsWith('https://generativelanguage.googleapis.com/')
    ) {
      const headers = new Headers(init?.headers || {});
      const apiKey = headers.get('x-goog-api-key') || '';
      const bodyObj = init?.body ? JSON.parse(String(init.body)) : {};
      const prompt = String(bodyObj?.contents?.[0]?.parts?.[0]?.text || '');
      const call: GeminiInterceptCall = {
        url,
        endpointType: url.includes('aiplatform.googleapis.com') ? 'vertex_express' : 'ai_studio',
        apiKey,
        prompt,
        receivedAt: new Date().toISOString(),
      };
      geminiCalls.push(call);
      attemptCounter++;

      const outcome = options.geminiResponder
        ? await options.geminiResponder(call, attemptCounter)
        : {
            status: 200,
            body: {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          executive_board_memo: 'Grounded executive memo.',
                          executive_board_memo_hi: 'सत्यापित बोर्ड मेमो।',
                          recommendations: [],
                        }),
                      },
                    ],
                  },
                },
              ],
            },
          };

      return new Response(JSON.stringify(outcome.body), {
        status: outcome.status,
        headers: { 'content-type': 'application/json' },
      });
    }

    return originalFetch(input, init);
  };

  return {
    geminiCalls,
    waCalls,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

export interface NodemailerStubController {
  capturedEmails: CapturedEmailMessage[];
  setFailure: (errMessage: string | null) => void;
  restore: () => void;
}

export function installNodemailerStub(): NodemailerStubController {
  const originalCreateTransport = nodemailer.createTransport;
  const capturedEmails: CapturedEmailMessage[] = [];
  let failMessage: string | null = null;

  (nodemailer as any).createTransport = () => ({
    sendMail: async (mailOptions: any) => {
      if (failMessage) {
        throw new Error(failMessage);
      }
      capturedEmails.push({
        from: String(mailOptions?.from || ''),
        to: mailOptions?.to,
        cc: mailOptions?.cc,
        subject: String(mailOptions?.subject || ''),
        text: String(mailOptions?.text || ''),
        html: String(mailOptions?.html || ''),
        attachments: Array.isArray(mailOptions?.attachments)
          ? mailOptions.attachments.map((a: any) => ({
              filename: String(a?.filename || ''),
              contentType: a?.contentType ? String(a.contentType) : undefined,
            }))
          : [],
        sentAt: new Date().toISOString(),
      });
      return { messageId: `<e2e-${capturedEmails.length}@gogas.local>`, accepted: mailOptions?.to || [] };
    },
  });

  return {
    capturedEmails,
    setFailure: (errMessage) => {
      failMessage = errMessage;
    },
    restore: () => {
      (nodemailer as any).createTransport = originalCreateTransport;
    },
  };
}
