import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { BrowserContext, Page, Route } from '@playwright/test';

// A Google Drive in memory, for the calls Copper's sync makes (src/sync/
// googleDrive.ts). Install it on several browser contexts and they're devices
// sharing one Drive: the way to test sync between devices without Google.

interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  version: number;
  createdTime: string;
  modifiedTime: string;
  appProperties?: Record<string, string>;
  bytes: Buffer;
}

export class FakeDrive {
  files = new Map<string, FakeFile>();
  private next = 1;
  /** Requests served, by kind: what a sync cost. */
  calls: string[] = [];
  /** Holds each download this long: a slow connection, to watch a sync in progress. */
  downloadDelayMs = 0;
  /** Holds each book upload (create or replace) this long: a slow connection going up. */
  uploadDelayMs = 0;
  /** Holds each metadata request this long: a slow "anything new?" check. */
  metaDelayMs = 0;
  /** Requests of these kinds ('meta', 'download', …) never get an answer: a stalled connection. */
  stalled = new Set<string>();
  /** Every request fails at once, as with no connection. */
  offline = false;
  /** The next request of each of these kinds is refused (401): the sign-in ran out partway through a sync. */
  expiredOnce = new Set<string>();
  /** The sign-in each request came with ("Bearer …"), in order. */
  tokens: string[] = [];

  async install(target: BrowserContext | Page): Promise<void> {
    await target.route(/https:\/\/www\.googleapis\.com\/(upload\/)?drive\/v3\/.*/, (route) => this.handle(route));
  }

  /** The book changed on another device: new bytes (the same book packed again), a new version. */
  changeElsewhere(f = this.book()) {
    if (!f) return;
    f.bytes = gzipSync(gunzipSync(f.bytes), { level: f.version % 2 ? 1 : 9 });
    f.version++;
  }

  /** What real Drive does now and then: a new version with the same content. */
  touch(f = this.book()) {
    if (f) f.version++;
  }

  /** The shared book, as stored. */
  book(): FakeFile | undefined {
    return [...this.files.values()].find((f) => f.name.endsWith('.json.gz') && !f.parents.some((p) => this.isBackups(p)));
  }

  private isBackups(id: string) {
    return this.files.get(id)?.name === 'Backups';
  }

  private meta(f: FakeFile) {
    return {
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      parents: f.parents,
      version: String(f.version),
      md5Checksum: createHash('md5').update(f.bytes).digest('hex'),
      createdTime: f.createdTime,
      modifiedTime: f.modifiedTime,
      size: String(f.bytes.length),
      appProperties: f.appProperties,
      owners: [{ displayName: 'Me', emailAddress: 'me@example.com', me: true }],
      capabilities: { canShare: true },
    };
  }

  private create(name: string, mimeType: string, parents: string[], bytes: Buffer, appProperties?: Record<string, string>) {
    const now = new Date().toISOString();
    const f: FakeFile = { id: `file${this.next++}`, name, mimeType, parents, version: 1, createdTime: now, modifiedTime: now, bytes, appProperties };
    this.files.set(f.id, f);
    return f;
  }

  // Just the query clauses Copper writes: name, mimeType, parent, "name contains".
  private matches(f: FakeFile, q: string): boolean {
    const name = /(?:^| and )name='((?:\\'|[^'])*)'/.exec(q)?.[1]?.replace(/\\'/g, "'");
    const contains = /name contains '((?:\\'|[^'])*)'/.exec(q)?.[1];
    const mime = /mimeType='([^']*)'/.exec(q)?.[1];
    const parent = /'([^']*)' in parents/.exec(q)?.[1];
    return (
      (name === undefined || f.name === name) &&
      (contains === undefined || f.name.includes(contains)) &&
      (mime === undefined || f.mimeType === mime) &&
      (parent === undefined || f.parents.includes(parent))
    );
  }

  private async handle(route: Route): Promise<void> {
    if (this.offline) return route.abort('internetdisconnected');
    const req = route.request();
    this.tokens.push(req.headers()['authorization'] ?? '');
    const url = new URL(req.url());
    const method = req.method();
    const path = url.pathname.replace(/^\/(upload\/)?drive\/v3/, '');
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    const missing = () => route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":404}}' });
    const id = /^\/files\/([^/]+)/.exec(path)?.[1];

    if (path === '/files' && method === 'GET') {
      this.calls.push('list');
      const q = url.searchParams.get('q') ?? '';
      const found = [...this.files.values()]
        .filter((f) => this.matches(f, q))
        .sort((a, b) => a.createdTime.localeCompare(b.createdTime) || a.id.localeCompare(b.id));
      return json({ files: found.map((f) => this.meta(f)) });
    }
    if (path === '/files' && method === 'POST') {
      const body = req.postDataBuffer() ?? Buffer.alloc(0);
      if (url.searchParams.get('uploadType') === 'multipart') {
        this.calls.push('create');
        if (this.uploadDelayMs) await new Promise((r) => setTimeout(r, this.uploadDelayMs));
        const boundary = /boundary=(.+)$/.exec(req.headers()['content-type'] ?? '')?.[1] ?? '';
        const parts = splitMultipart(body, boundary);
        const meta = JSON.parse(parts[0].toString('utf8'));
        return json(this.meta(this.create(meta.name, meta.mimeType, meta.parents ?? [], parts[1])));
      }
      this.calls.push('folder');
      const meta = JSON.parse(body.toString('utf8'));
      return json(this.meta(this.create(meta.name, meta.mimeType, meta.parents ?? [], Buffer.alloc(0))));
    }
    if (!id) return missing();
    const f = this.files.get(id);
    if (!f) return missing();
    if (path.endsWith('/copy') && method === 'POST') {
      this.calls.push('copy');
      const meta = JSON.parse(req.postData() ?? '{}');
      return json(this.meta(this.create(meta.name ?? f.name, f.mimeType, meta.parents ?? f.parents, f.bytes, meta.appProperties)));
    }
    if (path.endsWith('/permissions')) return json({ id: 'perm' });
    if (method === 'PATCH') {
      this.calls.push('upload');
      if (this.expiredOnce.delete('upload')) {
        return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":{"code":401,"message":"Invalid Credentials"}}' });
      }
      if (this.uploadDelayMs) await new Promise((r) => setTimeout(r, this.uploadDelayMs));
      f.bytes = req.postDataBuffer() ?? Buffer.alloc(0);
      f.version++;
      f.modifiedTime = new Date().toISOString();
      return json(this.meta(f));
    }
    if (method === 'DELETE') {
      this.calls.push('delete');
      this.files.delete(id);
      return route.fulfill({ status: 204, body: '' });
    }
    if (url.searchParams.get('alt') === 'media') {
      this.calls.push('download');
      if (this.downloadDelayMs) await new Promise((r) => setTimeout(r, this.downloadDelayMs));
      // The page may have given up on it meanwhile (a stopped sync).
      return route
        .fulfill({ status: 200, contentType: f.mimeType, body: f.bytes, headers: { 'Content-Length': String(f.bytes.length) } })
        .catch(() => {});
    }
    this.calls.push('meta');
    if (this.stalled.has('meta')) return new Promise<void>(() => {});
    if (this.metaDelayMs) await new Promise((r) => setTimeout(r, this.metaDelayMs));
    return json(this.meta(f));
  }
}

function splitMultipart(body: Buffer, boundary: string): Buffer[] {
  const sep = Buffer.from(`--${boundary}`);
  const parts: Buffer[] = [];
  let at = body.indexOf(sep);
  while (at !== -1) {
    const start = at + sep.length;
    const end = body.indexOf(sep, start);
    if (end === -1) break;
    const part = body.subarray(start, end);
    const headerEnd = part.indexOf('\r\n\r\n');
    // Drop the headers and the CRLF before the next boundary.
    if (headerEnd !== -1) parts.push(part.subarray(headerEnd + 4, part.length - 2));
    at = end;
  }
  return parts;
}

/** A Google sign-in saved on this device, so it syncs without a popup. */
export async function signInFake(page: Page): Promise<void> {
  await page.evaluate(() => {
    localStorage.setItem('expense-tracker.auth.trust-device', '1');
    localStorage.setItem(
      'expense-tracker.auth.identities',
      JSON.stringify({
        google: {
          identity: { provider: 'google', sub: '1', email: 'me@example.com', name: 'Me' },
          accessToken: 'fake',
          // Long enough for a test that moves the clock on by days.
          expiresAt: Date.now() + 365 * 24 * 3_600_000,
          scopes: ['https://www.googleapis.com/auth/drive.file'],
        },
      }),
    );
  });
}
