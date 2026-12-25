import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  DriveError,
  describeSyncError,
  downloadBytes,
  updateBinaryFile,
  isBookMissingError,
  isReauthError,
  isTransientSyncError,
} from './googleDrive';

describe('describeSyncError', () => {
  it('translates the invalid-session 401 into actionable guidance', () => {
    const err = new DriveError(
      'Drive 401: { "error": { "code": 401, "message": "The caller does not have permission", "errors": [ { "message": "Active session is invalid. Error code: 4" } ] } }',
      401,
    );
    const msg = describeSyncError(err);
    expect(msg).toMatch(/sign in again/i);
    expect(msg).toMatch(/single personal Google account/i);
    expect(msg).not.toMatch(/Active session is invalid/);
  });

  it('passes other Drive errors through unchanged', () => {
    const err = new DriveError('Drive 500: backend error', 500);
    expect(describeSyncError(err)).toBe('Drive 500: backend error');
  });

  it('translates a 403 insufficient-scopes error into a reconnect prompt', () => {
    const err = new DriveError(
      'Drive 403: { "error": { "code": 403, "message": "Request had insufficient authentication scopes.", "errors": [ { "message": "Insufficient Permission", "domain": "global" } ] } }',
      403,
    );
    const msg = describeSyncError(err);
    expect(msg).toMatch(/Drive permission/i);
    expect(msg).toMatch(/reconnect/i);
    expect(msg).not.toMatch(/insufficient authentication scopes/i);
    expect(isReauthError(err)).toBe(true);
  });

  it('does not misfire on an unrelated 403 (e.g. no folder permission)', () => {
    const err = new DriveError('Drive 403: The user does not have sufficient permissions for file', 403);
    expect(describeSyncError(err)).toBe(
      'Drive 403: The user does not have sufficient permissions for file',
    );
    expect(isReauthError(err)).toBe(false);
  });

  it('says a book that is gone (deleted, or no longer shared) keeps entries here, and what to do', () => {
    const err = new DriveError('Drive 404: { "error": { "code": 404, "message": "File not found: abc." } }', 404);
    const msg = describeSyncError(err);
    expect(msg).toMatch(/no longer shared/);
    expect(msg).toMatch(/kept on this device/);
    expect(msg).toMatch(/share it with you again/);
    expect(isBookMissingError(err)).toBe(true);
    expect(isTransientSyncError(err)).toBe(false);
    expect(isBookMissingError(new DriveError('Drive 500: backend error', 500))).toBe(false);
  });

  it('handles non-Error values', () => {
    expect(describeSyncError('boom')).toBe('boom');
    expect(describeSyncError(null)).toBe('Sync failed');
    expect(isReauthError('boom')).toBe(false);
  });
});

describe('downloadBytes', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reports bytes as they arrive and returns the whole file', async () => {
    const parts = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])];
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        parts.forEach((p) => c.enqueue(p));
        c.close();
      },
    });
    vi.stubGlobal('fetch', async () => new Response(body, { headers: { 'Content-Length': '5' } }));
    const seen: [number, number][] = [];
    const bytes = await downloadBytes('t', 'f', (done, total) => seen.push([done, total]));
    expect([...bytes]).toEqual([1, 2, 3, 4, 5]);
    expect(seen).toEqual([[3, 5], [5, 5]]);
  });
});

describe('updateBinaryFile', () => {
  afterEach(() => vi.unstubAllGlobals());

  // Just enough of XMLHttpRequest: the test decides how the request ends.
  class FakeXhr {
    static end: (x: FakeXhr) => void = () => {};
    upload: { onprogress?: (e: { loaded: number; total: number; lengthComputable: boolean }) => void } = {};
    status = 0;
    responseText = '';
    timeout = 0;
    headers: Record<string, string> = {};
    onload?: () => void;
    onerror?: () => void;
    ontimeout?: () => void;
    open() {}
    setRequestHeader(k: string, v: string) {
      this.headers[k] = v;
    }
    send() {
      setTimeout(() => FakeXhr.end(this));
    }
  }
  function fakeXhr(end: (x: FakeXhr) => void) {
    FakeXhr.end = end;
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
  }

  it('reports bytes as they go up, never all of them before Drive answers, and returns the file', async () => {
    let sent!: FakeXhr;
    fakeXhr((x) => {
      sent = x;
      x.upload.onprogress?.({ loaded: 50, total: 200, lengthComputable: true });
      x.upload.onprogress?.({ loaded: 200, total: 200, lengthComputable: true });
      x.status = 200;
      x.responseText = '{"id":"f","version":"7"}';
      x.onload?.();
    });
    const seen: [number, number][] = [];
    const file = await updateBinaryFile('t', 'f', 'application/gzip', new Uint8Array(200), (d, t) => seen.push([d, t]));
    expect(file).toMatchObject({ id: 'f', version: '7' });
    expect(seen).toEqual([[50, 200], [198, 200]]);
    // Sent as a fetch to Drive would be: signed in, typed, and given up on in time.
    expect(sent.headers).toEqual({ Authorization: 'Bearer t', 'Content-Type': 'application/gzip' });
    expect(sent.timeout).toBeGreaterThan(0);
  });

  it('fails the way a fetch does, so sync retries what passes by itself', async () => {
    fakeXhr((x) => {
      x.status = 503;
      x.responseText = 'busy';
      x.onload?.();
    });
    const busy = await updateBinaryFile('t', 'f', 'm', new Uint8Array(1)).catch((e) => e);
    expect(busy).toBeInstanceOf(DriveError);
    expect(isTransientSyncError(busy)).toBe(true);

    fakeXhr((x) => {
      x.status = 404;
      x.onload?.();
    });
    expect(isBookMissingError(await updateBinaryFile('t', 'f', 'm', new Uint8Array(1)).catch((e) => e))).toBe(true);

    fakeXhr((x) => x.onerror?.());
    expect(isTransientSyncError(await updateBinaryFile('t', 'f', 'm', new Uint8Array(1)).catch((e) => e))).toBe(true);

    fakeXhr((x) => x.ontimeout?.());
    expect(isTransientSyncError(await updateBinaryFile('t', 'f', 'm', new Uint8Array(1)).catch((e) => e))).toBe(true);
  });
});

describe('isTransientSyncError', () => {
  it('treats a dropped connection or a busy Google as passing', () => {
    expect(isTransientSyncError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isTransientSyncError(new TypeError('Load failed'))).toBe(true);
    expect(isTransientSyncError(new TypeError('network error'))).toBe(true);
    expect(isTransientSyncError(new DriveError('Backend Error', 503))).toBe(true);
    expect(isTransientSyncError(new DriveError('Too many requests', 429))).toBe(true);
    expect(isTransientSyncError(new DriveError('User rate limit exceeded', 403))).toBe(true);
    expect(describeSyncError(new TypeError('Failed to fetch'))).toMatch(/Couldn't reach Google Drive/);
  });

  it('does not hide real problems', () => {
    expect(isTransientSyncError(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(false);
    expect(isTransientSyncError(new DriveError('Request had insufficient authentication scopes.', 403))).toBe(false);
    expect(isTransientSyncError(new DriveError('File not found', 404))).toBe(false);
    expect(isTransientSyncError(new Error('Sync failed'))).toBe(false);
  });
});
