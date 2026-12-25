import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

export interface AndroidBridge {
  rsaEncryptPkcs1(pubB64: string, plaintext: string): string;
  httpGet(url: string, headersJson: string, timeoutMs: number): Promise<string>;
  httpPost(url: string, body: string, headersJson: string, timeoutMs: number): Promise<string>;
  reportSongResult(ok: 'ok' | 'fail', host: string, musicno: string, detail: string): void;
}

export interface HttpRequestInput {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
}

export interface HttpResponse {
  status: number;
  body: string;
}

export type HttpRequestFn = (req: HttpRequestInput) => Promise<HttpResponse>;

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export function pemFromBase64(b64: string): string {
  const clean = b64.replace(/\s+/g, '');
  const lines = clean.match(/.{1,64}/g) ?? [];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join('\n')}\n-----END PUBLIC KEY-----\n`;
}

export function rsaEncryptPkcs1Public(pubB64: string, plaintext: string): string {
  return crypto
    .publicEncrypt(
      { key: pemFromBase64(pubB64), padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(plaintext, 'utf8'),
    )
    .toString('base64');
}

/** Minimal clean HTTP client: only sends the headers it is given (Host is added by Node). */
export function nodeHttpRequest(req: HttpRequestInput): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    let target: URL;
    try {
      target = new URL(req.url);
    } catch (error) {
      reject(error);
      return;
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      reject(new Error(`unsupported protocol: ${target.protocol}`));
      return;
    }
    const lib = target.protocol === 'https:' ? https : http;

    const request = lib.request(
      {
        method: req.method,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: target.pathname + target.search,
        headers: req.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_RESPONSE_BYTES) {
            request.destroy(new Error('response too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () =>
          finish(() => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })),
        );
        res.on('error', (error) => finish(() => reject(error)));
      },
    );
    request.setTimeout(req.timeoutMs, () => request.destroy(new Error('timeout')));
    request.on('error', (error) => finish(() => reject(error)));
    if (req.body !== undefined) request.write(req.body);
    request.end();
  });
}

export function createAndroidBridge(
  opts: { request?: HttpRequestFn; log?: (message: string) => void } = {},
): AndroidBridge {
  const request = opts.request ?? nodeHttpRequest;
  const log = opts.log ?? (() => {});

  async function requestJson(
    method: 'GET' | 'POST',
    url: string,
    headersJson: string,
    timeoutMs: number,
    body?: string,
  ): Promise<string> {
    let headers: Record<string, string> = {};
    try {
      const parsed = JSON.parse(headersJson || '{}');
      if (parsed && typeof parsed === 'object') headers = parsed as Record<string, string>;
    } catch {
      /* ignore malformed headers */
    }
    const res = await request({ method, url, headers, body, timeoutMs: timeoutMs || 8000 });
    return JSON.stringify(res);
  }

  return {
    rsaEncryptPkcs1: rsaEncryptPkcs1Public,
    httpGet: (url, headersJson, timeoutMs) => requestJson('GET', url, headersJson, timeoutMs),
    httpPost: (url, body, headersJson, timeoutMs) => requestJson('POST', url, headersJson, timeoutMs, body),
    reportSongResult: (ok, host, musicno, detail) => {
      log(`song result ${ok} host=${host} musicno=${musicno} detail=${detail}`);
    },
  };
}
