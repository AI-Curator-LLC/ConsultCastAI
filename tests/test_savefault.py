"""A file in the clients folder that can't be read is never written over
(the suite's fault fixed in aicsuite fc95691, here in ConsultCastAI; a damaged
download never kept in the browser: aicsuite c9f2e89).

Run:  python tests/test_savefault.py
      CCAI_FRONTEND=<a folder with older copies of the three scripts> python tests/test_savefault.py

The real frontend/cloudfolder.js, clientfile.js and client_practice.js run in
a browser (Playwright) on a stand-in page, against three stand-in folders:
a folder on this computer (in memory), and a OneDrive and a Google Drive that
answer as Microsoft Graph and Google Drive do (in the page, nothing leaves this
machine). Each can fail on demand, for one file:

  unread   the provider answers 503 (a server error); on this computer the
           file can't be read (NotReadableError)
  network  offline for a moment, or a dropped download (fetch fails)
  auth     the sign-in is refused (401, also after a fresh token)
  half     half the file arrives
  empty    the file is empty
  damaged  the file is not JSON
  lookup   looking the file up fails (not "not found"), until it is mended;
           on this computer: lookup-once, a lookup that fails once
  listing  the folder can't be listed
  rate     a rate limit (429 with Retry-After) once

What each check asks: the files in the folder are byte for byte what they
were (nothing written, nothing made), the debrief stays on the page with the
suite's words for why it wasn't saved and Try again, and once the fault is
gone Try again saves it where it belongs with everything else in the file
kept. Every file ConsultCastAI reads or saves: a client file, a prospect file,
the practice file (_practice.client.json), and the folder read when the app
opens. The controls at the end (a practice file that is not there yet, a
sign-in refused once) must pass before and after the fix.

Plain asserts, no test framework."""

import json
import os
import pathlib
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
FRONT = pathlib.Path(os.environ.get("CCAI_FRONTEND") or (ROOT / "frontend"))

fails = []
results = []


def check(label, cond, extra=""):
    print(("[PASS] " if cond else "[FAIL] ") + label + (("  " + str(extra)[:600]) if (extra and not cond) else ""))
    results.append((label, bool(cond)))
    if not cond:
        fails.append(label)


try:
    from playwright.sync_api import sync_playwright
except ImportError:
    print("[SKIP] Playwright not installed: these checks need a browser")
    sys.exit(0)

# ---- the files ------------------------------------------------------------------------------
HV_ID = "6f1c2a7e-3b9d-4c51-9a0e-2f4d8b6c1a35"
P_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
HARBOR_PATH = "Harbor & Vine Kitchen/harbor-and-vine-kitchen.client.json"
BLUE_PATH = "Bluebird Dental/bluebird-dental.client.json"
PROSPECT_PATH = "Prospects/Sunrise Bakery/sunrise-bakery.prospect.json"
PRACTICE = "_practice.client.json"
HARBOR = {"format": "aicsuite.client", "version": 1, "id": HV_ID, "updatedAt": "2026-10-20T10:00:00.000Z", "updatedBy": "cbai",
          "client": {"name": "Harbor & Vine Kitchen", "industry": "restaurant"}, "cbai": {"readiness": {"result": {"total_score": 58}}},
          "abai": {"roles": [{"id": "r1", "name": "Server"}]}, "ccai": {"sessions": [{"id": "old-1", "debrief": "An earlier one."}]},
          "stage": "adopt", "lifecycle": {"readinessDone": True}, "tasks": [{"id": "t1", "title": "Send the proposal"}]}
BLUE = {"format": "aicsuite.client", "version": 1, "id": "11111111-2222-3333-4444-555555555555", "updatedAt": "2026-10-21T10:00:00.000Z",
        "updatedBy": "abai", "client": {"name": "Bluebird Dental"}, "stage": "diagnose", "lifecycle": {}}
SUNRISE = {"format": "aicsuite.client", "version": 1, "id": P_ID, "updatedAt": "2026-11-25T10:00:00.000Z", "updatedBy": "cbai",
           "client": {"name": "Sunrise Bakery"}, "prospect": {"id": "p-1", "placeId": "pl-1"}, "cbai": {"seo": {"score": 41}},
           "stage": "diagnose", "lifecycle": {}}
OLD_PRACTICE = {"format": "aicsuite.client", "version": 1, "id": "99999999-2222-3333-4444-555555555555", "updatedAt": "2026-10-01T10:00:00.000Z",
                "updatedBy": "ccai", "client": {"name": "Practice sessions"}, "ccai": {"sessions": [{"id": "old-p", "debrief": "Practice before."}]},
                "stage": "diagnose", "lifecycle": {}}
FILES = {HARBOR_PATH: HARBOR, BLUE_PATH: BLUE, PROSPECT_PATH: SUNRISE, PRACTICE: OLD_PRACTICE}
END = {"session_id": "s-new", "debrief": "You held your price well.", "duration_sec": 312, "pressure": 40, "trust": 65, "specificity": 70,
       "persona_name": "Dana Ruiz", "scenario_title": "Price objection", "created_at": "2026-12-22T15:04:05.123456"}

# ---- the suite's words (aicsuite web/js/i18n.js, Part A), for ConsultCastAI's files ----------------
def what(path):
    if not path:
        return "your clients folder"
    return "your practice sessions file (_practice.client.json)" if path == PRACTICE else "the file " + path


RENAME = ("If this keeps happening, put back an older version or a backup copy of the file. If you have neither, "
          "rename the file (do not delete it) and reload this page")
SAY = {
    "unread": lambda p: f"Not saved. ConsultCastAI could not reach {what(p)} just now. Check your connection and your clients folder, then try again.",
    "damaged": lambda p: (f"Not saved. ConsultCastAI could not read all of {what(p)}, so it did not write over it. Try again. " + RENAME
                          + (": ConsultCastAI starts a new, empty one." if p == PRACTICE else ".")),
    "open": lambda p: f"ConsultCastAI could not open {what(p)} just now, so what is in it is not shown here. Nothing was changed. Reload this page to try again.",
    "openDamaged": lambda p: (f"ConsultCastAI could not read all of {what(p)}, so what is in it is not shown here. Nothing was changed. Reload this page. "
                              "If this keeps happening, put back an older version or a backup copy of the file. If you have neither, "
                              "rename the file (do not delete it) and reload."),
}
DAMAGED_KINDS = ("half", "empty", "damaged")


def said_for(kind, path):
    return SAY["damaged"](path) if kind in DAMAGED_KINDS else SAY["unread"](path)
# lookup-once is said the same way as any file not reached


# ---- the stand-in folders, in the page ---------------------------------------------------------
FAKES = r"""
(() => {
  const CFG = __CFG__;
  window.__faults = Object.assign({}, CFG.faults || {});
  window.__log = [];
  window.__hits = 0;      // faults that were met
  const F = () => window.__faults;
  const reply = (status, body, headers) => new Response(JSON.stringify(body), { status, headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}) });
  const bodyText = async b => (b && typeof b.text === 'function' ? b.text() : String(b || ''));
  // the bytes a read gives for a damaged file
  const bad = (kind, text) => kind === 'half' ? text.slice(0, Math.floor(text.length / 2)) : kind === 'empty' ? '' : kind === 'damaged' ? 'this is not a client file' : null;
  const DAMAGED = ['half', 'empty', 'damaged'];
  const once = p => { const k = F()[p]; window.__hits++; if (k === 'lookup-once' || k === 'rate' || k === 'auth-once') delete F()[p]; return k; };

  // ---- a folder on this computer ----
  class FFile {
    constructor(name, text, path) { this.kind = 'file'; this.name = name; this.text = text || ''; this.path = path; }
    async getFile() {
      const k = F()[this.path];
      if (k) window.__hits++;
      if (k === 'unread' || k === 'network') throw new DOMException('The file could not be read.', 'NotReadableError');
      const b = bad(k, this.text);
      return new File([b !== null ? b : this.text], this.name, { type: 'application/json' });
    }
    async createWritable() {
      let b = ''; const self = this;
      return { async write(s) { b += typeof s === 'string' ? s : await new Blob([s && s.data !== undefined ? s.data : s]).text(); },
               async close() { self.text = b; window.__log.push('write ' + self.path); }, async abort() {} };
    }
    async queryPermission() { return 'granted'; }
    async requestPermission() { return 'granted'; }
  }
  class FDir {
    constructor(name, path) { this.kind = 'directory'; this.name = name; this.path = path; this.entries_ = new Map(); }
    sub(n) { return this.path ? this.path + '/' + n : n; }
    async *values() {
      if (F()[this.path + '/'] === 'listing') throw new DOMException('The folder could not be read.', 'NotReadableError');
      for (const e of [...this.entries_.values()]) yield e;
    }
    async *entries() { for await (const h of this.values()) yield [h.name, h]; }
    async getFileHandle(n, o) {
      const p = this.sub(n);
      if (F()[p] === 'lookup' || F()[p] === 'lookup-once') { once(p); throw new DOMException('The lookup failed.', 'InvalidStateError'); }
      const e = this.entries_.get(n);
      if (e) { if (e.kind !== 'file') throw new DOMException('A folder has that name.', 'TypeMismatchError'); return e; }
      if (!o || !o.create) throw new DOMException('Not found.', 'NotFoundError');
      const f = new FFile(n, '', p); this.entries_.set(n, f); window.__log.push('create ' + p); return f;
    }
    async getDirectoryHandle(n, o) {
      const e = this.entries_.get(n);
      if (e) { if (e.kind !== 'directory') throw new DOMException('A file has that name.', 'TypeMismatchError'); return e; }
      if (!o || !o.create) throw new DOMException('Not found.', 'NotFoundError');
      const d = new FDir(n, this.sub(n)); this.entries_.set(n, d); return d;
    }
    async removeEntry(n) { this.entries_.delete(n); window.__log.push('remove ' + this.sub(n)); }
    async queryPermission() { return 'granted'; }
    async requestPermission() { return 'granted'; }
  }
  function localPut(root, path, text) {
    const parts = path.split('/'), name = parts.pop();
    let d = root;
    for (const part of parts) { if (!d.entries_.has(part)) d.entries_.set(part, new FDir(part, d.sub(part))); d = d.entries_.get(part); }
    d.entries_.set(name, new FFile(name, text, d.sub(name)));
  }

  // ---- a OneDrive in memory, answering as Microsoft Graph does (the suite's tests/js/cloudfakes.js) ----
  const GRAPH = 'https://graph.microsoft.com/v1.0';
  class FakeOneDrive {
    constructor() { this.items = new Map(); this.seq = 0; this.log = []; this.root = this.add(null, 'Clients', true); }
    add(parent, name, folder, text) {
      const id = 'ID' + (++this.seq) + '!s' + this.seq;
      this.items.set(id, { id, name, parent, folder: !!folder, text: text || '', v: 1, gone: false });
      this.log.push(id);
      return id;
    }
    child(parent, name) { for (const it of this.items.values()) if (!it.gone && it.parent === parent && it.name === name) return it; return null; }
    put(p, text) {
      const parts = p.split('/'), name = parts.pop();
      let at = this.root;
      for (const part of parts) { const c = this.child(at, part); at = c ? c.id : this.add(at, part, true); }
      return this.add(at, name, false, text);
    }
    pathOf(id) { const parts = []; for (let it = this.items.get(id); it && it.id !== this.root; it = this.items.get(it.parent)) parts.unshift(it.name); return parts.join('/'); }
    under(id) { for (let it = this.items.get(id); it; it = this.items.get(it.parent)) if (it.id === this.root) return true; return false; }
    json(it) {
      const out = { id: it.id, name: it.name, eTag: `"{${it.id}},${it.v}"`, size: it.text.length, lastModifiedDateTime: '2026-12-01T10:00:00Z',
                    parentReference: { driveId: 'D1', id: it.parent || 'TOP' } };
      if (it.folder) out.folder = { childCount: [...this.items.values()].filter(c => !c.gone && c.parent === it.id).length };
      else { out.file = {}; out.cTag = `"c:{${it.id}},${it.v}"`; }
      return out;
    }
    files() { const out = {}; for (const it of this.items.values()) if (!it.gone && !it.folder && this.under(it.id)) out[this.pathOf(it.id)] = it.text; return out; }
    // what a request is for: { kind: read | lookup | list | write, path }
    target(url, method) {
      const rest = url.slice(GRAPH.length); let m;
      const join = (id, name) => { const p = this.pathOf(id); return p ? p + '/' + name : name; };
      if ((m = /^\/drives\/D1\/items\/([^/:?]+):\/([^:?]+):\/content/.exec(rest))) return { kind: 'write', path: join(m[1], decodeURIComponent(m[2])) };
      if ((m = /^\/drives\/D1\/items\/([^/:?]+):\/([^:?]+)\?/.exec(rest))) return { kind: 'lookup', path: join(m[1], decodeURIComponent(m[2])) };
      if ((m = /^\/drives\/D1\/items\/([^/:?]+)\/(children|delta)/.exec(rest)) && method === 'GET') return { kind: 'list', path: this.pathOf(m[1]), id: m[1], delta: m[2] === 'delta' };
      if ((m = /^\/drives\/D1\/items\/([^/:?]+)\/content/.exec(rest))) return { kind: method === 'PUT' ? 'write' : 'read', path: this.pathOf(m[1]) };
      return { kind: 'other', path: '' };
    }
    async answer(url, opts) {
      const method = (opts && opts.method) || 'GET';
      if (!opts || !opts.headers || opts.headers.Authorization !== 'Bearer T') return reply(401, { error: { code: 'InvalidAuthenticationToken' } });
      const rest = url.slice(GRAPH.length);
      let m;
      if ((m = /^\/drives\/D1\/items\/([^/:?]+)\/delta\?(.*)$/.exec(rest))) {
        const token = /(?:^|&)token=([^&]+)/.exec(m[2]);
        const link = t => `${GRAPH}/drives/D1/items/${m[1]}/delta?token=${t}`;
        if (!token) {
          const all = [...this.items.values()].filter(it => !it.gone && this.under(it.id));
          const value = all.concat(all.filter(it => it.folder)).map(it => this.json(it));
          const half = Math.ceil(value.length / 2);
          this.pages = { rest: value.slice(half), at: this.log.length };
          return reply(200, { value: value.slice(0, half), '@odata.nextLink': link('page2') });
        }
        if (token[1] === 'page2') return reply(200, { value: this.pages.rest, '@odata.deltaLink': link('at' + this.pages.at) });
        const from = Number(token[1].slice(2));
        const ids = [...new Set(this.log.slice(from))].filter(id => this.under(id) || this.items.get(id).gone);
        return reply(200, { value: ids.map(id => { const it = this.items.get(id); return it.gone ? { id, deleted: { state: 'deleted' } } : this.json(it); }), '@odata.deltaLink': link('at' + this.log.length) });
      }
      if ((m = /^\/drives\/D1\/items\/([^/:?]+)\/children/.exec(rest)) && method === 'GET') {
        const dir = this.items.get(m[1]);
        if (!dir || dir.gone) return reply(404, { error: { code: 'itemNotFound' } });
        return reply(200, { value: [...this.items.values()].filter(c => !c.gone && c.parent === dir.id).map(c => this.json(c)) });
      }
      if ((m = /^\/drives\/D1\/items\/([^/:?]+)\/children/.exec(rest)) && method === 'POST') {
        const id = this.add(m[1], JSON.parse(opts.body).name, true);
        return reply(201, this.json(this.items.get(id)));
      }
      if ((m = /^\/drives\/D1\/items\/([^/:?]+):\/([^:?]+):\/content/.exec(rest)) && method === 'PUT') {
        if (this.child(m[1], decodeURIComponent(m[2]))) return reply(409, { error: { code: 'nameAlreadyExists' } });
        const id = this.add(m[1], decodeURIComponent(m[2]), false, '');
        window.__log.push('create ' + this.pathOf(id));
        return reply(201, this.json(this.items.get(id)));
      }
      if ((m = /^\/drives\/D1\/items\/([^/:?]+):\/([^:?]+)\?/.exec(rest))) {
        const it = this.child(m[1], decodeURIComponent(m[2]));
        return it ? reply(200, this.json(it)) : reply(404, { error: { code: 'itemNotFound' } });
      }
      if ((m = /^\/drives\/D1\/items\/([^/:?]+)\/content/.exec(rest))) {
        const it = this.items.get(m[1]);
        if (!it || it.gone) return reply(404, { error: { code: 'itemNotFound' } });
        if (method === 'PUT') { it.text = await bodyText(opts.body); it.v++; this.log.push(it.id); window.__log.push('write ' + this.pathOf(it.id)); return reply(200, this.json(it)); }
        return new Response(it.text, { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if ((m = /^\/drives\/D1\/items\/([^/:?]+)(\?|$)/.exec(rest))) {
        const it = this.items.get(m[1]);
        return it && !it.gone ? reply(200, { id: it.id }) : reply(404, { error: { code: 'itemNotFound' } });
      }
      return reply(400, { error: { code: 'unexpected', message: method + ' ' + rest } });
    }
  }
  // ---- a Google Drive in memory: listings, downloads and writes ----
  const DRIVE = 'https://www.googleapis.com/drive/v3', UPLOAD = 'https://www.googleapis.com/upload/drive/v3', G_FOLDER = 'application/vnd.google-apps.folder';
  class FakeGDrive {
    constructor() { this.items = new Map(); this.seq = 0; this.root = this.add(null, 'Clients', true); }
    add(parent, name, folder, text) { const id = 'G' + (++this.seq); this.items.set(id, { id, name, parent, folder: !!folder, text: text || '', v: 1 }); return id; }
    child(parent, name) { for (const it of this.items.values()) if (it.parent === parent && it.name === name) return it; return null; }
    put(p, text) {
      const parts = p.split('/'), name = parts.pop();
      let at = this.root;
      for (const part of parts) { const c = this.child(at, part); at = c ? c.id : this.add(at, part, true); }
      return this.add(at, name, false, text);
    }
    pathOf(id) { const parts = []; for (let it = this.items.get(id); it && it.id !== this.root; it = this.items.get(it.parent)) parts.unshift(it.name); return parts.join('/'); }
    files() { const out = {}; for (const it of this.items.values()) if (!it.folder && it.id !== this.root) out[this.pathOf(it.id)] = it.text; return out; }
    json(it) { return it.folder ? { id: it.id, name: it.name, mimeType: G_FOLDER, modifiedTime: '2026-12-01T10:00:00Z' }
      : { id: it.id, name: it.name, mimeType: 'application/json', modifiedTime: '2026-12-01T10:00:00Z', size: String(it.text.length), md5Checksum: CloudFolder._md5(new TextEncoder().encode(it.text)) }; }
    target(url, method) {
      let m;
      if (url.startsWith(UPLOAD)) return { kind: 'write', path: '' };
      const rest = url.slice(DRIVE.length);
      if ((m = /^\/files\?q=([^&]+)/.exec(rest))) { const id = /'([^']+)' in parents/.exec(decodeURIComponent(m[1]))[1]; return { kind: 'list', path: this.pathOf(id), id }; }
      if ((m = /^\/files\/([^/?]+)\?alt=media/.exec(rest))) return { kind: 'read', path: this.pathOf(m[1]) };
      return { kind: 'other', path: '' };
    }
    async answer(url, opts) {
      const method = (opts && opts.method) || 'GET';
      let m;
      if ((m = /^\/files\/([^/?]+)\?uploadType=media/.exec(url.startsWith(UPLOAD) ? url.slice(UPLOAD.length) : ''))) {
        const it = this.items.get(m[1]); it.text = await bodyText(opts.body); it.v++; window.__log.push('write ' + this.pathOf(it.id)); return reply(200, this.json(it));
      }
      if (url.startsWith(UPLOAD) && method === 'POST') {
        const meta = JSON.parse(/\{"name".*?\}/.exec(await bodyText(opts.body))[0]);
        const id = this.add(meta.parents[0], meta.name, false, '');
        window.__log.push('create ' + this.pathOf(id));
        return reply(200, this.json(this.items.get(id)));
      }
      const rest = url.slice(DRIVE.length);
      if (rest.startsWith('/files?supportsAllDrives=true') && method === 'POST') {
        const meta = JSON.parse(opts.body);
        return reply(200, this.json(this.items.get(this.add(meta.parents[0], meta.name, true))));
      }
      if ((m = /^\/files\?q=([^&]+)/.exec(rest))) {
        const parent = /'([^']+)' in parents/.exec(decodeURIComponent(m[1]))[1];
        return reply(200, { files: [...this.items.values()].filter(c => c.parent === parent).map(c => this.json(c)) });
      }
      if ((m = /^\/files\/([^/?]+)\?alt=media/.exec(rest))) return new Response(this.items.get(m[1]).text, { status: 200 });
      if ((m = /^\/files\/([^/?]+)\?fields=id,trashed/.exec(rest))) return reply(200, { id: m[1], trashed: false });
      // the check before a write (only if unchanged, the suite's step 0): `changing` is another
      // writer that changes the file between this page's read and its write, every time
      if ((m = /^\/files\/([^/?]+)\?fields=md5Checksum/.exec(rest))) {
        const it = this.items.get(m[1]);
        if (F()[this.pathOf(it.id)] === 'changing') { window.__hits++; it.text += ' '; it.v++; }
        return reply(200, { md5Checksum: this.json(it).md5Checksum });
      }
      if ((m = /^\/files\/root\?/.exec(rest))) return reply(200, this.json(this.items.get(this.root)));
      return reply(400, { error: { code: 400, message: method + ' ' + rest } });
    }
  }

  // ---- the folder for this page, and its faults ----
  const mode = CFG.mode;
  let drive = null;
  if (mode === 'local') {
    const root = new FDir('Clients', '');
    for (const [p, t] of Object.entries(CFG.files)) localPut(root, p, t);
    window.__dir = root;
    window.showDirectoryPicker = async () => root;
    window.__files = () => { const out = {}; const walk = d => { for (const e of d.entries_.values()) { if (e.kind === 'file') out[e.path] = e.text; else walk(e); } }; walk(root); return out; };
  } else {
    drive = mode === 'onedrive' ? new FakeOneDrive() : new FakeGDrive();
    for (const [p, t] of Object.entries(CFG.files)) drive.put(p, t);
    window.showDirectoryPicker = async () => { throw new DOMException('not in these tests', 'AbortError'); };
    window.__files = () => drive.files();
  }
  const SUITE = 'https://suite.test/api';
  const real = window.fetch;
  window.fetch = async (url, opts) => {
    url = String(url);
    if (url.startsWith(SUITE)) {
      const path = url.slice(SUITE.length);
      if (path.startsWith('/cloud-folder/current')) {
        if (mode === 'local') return reply(200, { folder: null, providers: {} });
        return reply(200, { folder: { provider: mode, item_id: drive.root, drive_id: mode === 'onedrive' ? 'D1' : '', path: ['Clients'], account: '' },
                            providers: { onedrive: mode === 'onedrive' ? 'ready' : 'not_connected', gdrive: mode === 'gdrive' ? 'ready' : 'not_connected' } });
      }
      if (path.includes('/onedrive/token')) return reply(200, { access_token: 'T', expires_at: new Date(Date.now() + 3600000).toISOString(), scopes: ['Files.ReadWrite'] });
      if (path.includes('/google/token')) return reply(200, { access_token: 'T', expires_at: new Date(Date.now() + 3600000).toISOString(), scopes: ['https://www.googleapis.com/auth/drive'] });
      return reply(200, {});
    }
    if (!drive || !(url.startsWith(GRAPH) || url.startsWith(DRIVE) || url.startsWith(UPLOAD))) return real(url, opts);
    await new Promise(r => setTimeout(r, 2));
    const method = (opts && opts.method) || 'GET';
    const t = drive.target(url, method), faults = F();
    if (t.kind === 'read') {
      const k = faults[t.path];
      if (k) window.__hits++;
      if (k === 'unread') return reply(503, { error: { code: 'serviceNotAvailable' } });
      if (k === 'network') throw new TypeError('Failed to fetch');
      if (k === 'auth') return reply(401, { error: { code: 'InvalidAuthenticationToken' } });
      if (k === 'auth-once') { once(t.path); return reply(401, { error: { code: 'InvalidAuthenticationToken' } }); }
      if (k === 'rate') { once(t.path); return reply(429, { error: { code: 'TooManyRequests' } }, { 'Retry-After': '1' }); }
      if (DAMAGED.includes(k)) { const r = await drive.answer(url, opts); return new Response(bad(k, await r.text()), { status: 200, headers: { 'Content-Type': 'application/json' } }); }
    }
    if (t.kind === 'lookup' && faults[t.path] === 'lookup') { once(t.path); return reply(500, { error: { code: 'generalException' } }); }
    if (t.kind === 'list') {
      if (faults[t.path + '/'] === 'listing') { window.__hits++; return reply(503, { error: { code: 'serviceNotAvailable' } }); }
      // a file's lookup fails: so does every listing it would be found in
      for (const [p, k] of Object.entries(faults)) {
        if (k === 'lookup' && p.split('/').slice(0, -1).join('/') === t.path) { once(p); return reply(500, { error: { code: 'generalException' } }); }
      }
    }
    return drive.answer(url, opts);
  };
})();
"""

PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body>
<div id="setupBlock"><div class="field"><span class="field-label">Persona</span><select id="personaSelect"></select></div></div>
<div id="debriefScreen"><div class="debrief-body" id="debriefText">You held your price well.</div></div>
<script src="__CF__" data-suite="https://suite.test"></script>
<script src="__CLIENTFILE__"></script>
__USE__
<script src="__PRACTICE__"></script>
</body></html>"""
tmp = pathlib.Path(tempfile.mkdtemp())
n_pages = [0]


def page(b, mode, query="", files=None, faults=None):
    n_pages[0] += 1
    p = tmp / f"p{n_pages[0]}.html"
    html = (PAGE.replace("__CF__", (FRONT / "cloudfolder.js").as_uri())
            .replace("__CLIENTFILE__", (FRONT / "clientfile.js").as_uri())
            .replace("__PRACTICE__", (FRONT / "client_practice.js").as_uri())
            # a folder on this computer this browser already remembers (clientfile.js restore() on a later visit)
            .replace("__USE__", "<script>ClientFile.useFolder(window.__dir)</script>" if mode == "local" else ""))
    p.write_text(html, encoding="utf-8")
    ctx = b.new_context()
    pg = ctx.new_page()
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    files = FILES if files is None else files
    cfg = {"mode": mode, "faults": faults or {}, "files": {k: (v if isinstance(v, str) else json.dumps(v, indent=2) + "\n") for k, v in files.items()}}
    pg.add_init_script(FAKES.replace("__CFG__", json.dumps(cfg)))
    pg.goto(p.as_uri() + query)
    pg.wait_for_function("() => { const n = document.getElementById('ccaiClientNote'); return n && n.textContent.length > 0; }", timeout=20000)
    pg.wait_for_timeout(400)
    return ctx, pg, errs


def files_now(pg):
    return pg.evaluate("() => window.__files()")


def record(pg):
    pg.evaluate("async r => { await CcaiClientFile.record(r, {}); }", END)
    pg.wait_for_timeout(300)


def note(pg):
    return pg.evaluate("() => { const n = document.getElementById('ccaiFileNote'); return n ? { text: (n.querySelector('span') || n).textContent, button: (n.querySelector('button') || {}).textContent || '' } : null; }")


def try_again(pg, expect="Saved to", wait=0):
    pg.evaluate("() => { window.__faults = {}; }")
    if wait:
        pg.wait_for_timeout(wait)
    if not pg.query_selector("#ccaiFileNote button"):
        return
    pg.click("#ccaiFileNote button")
    try:
        pg.wait_for_function("t => { const n = document.getElementById('ccaiFileNote'); return n && n.textContent.includes(t); }", arg=expect, timeout=15000)
    except Exception:
        pass
    pg.wait_for_timeout(300)


def doc(files, path):
    try:
        return json.loads(files.get(path) or "")
    except Exception:
        return None


def contains(big, small):
    """Everything in `small` is in `big` as it was (the suite fills in a block's missing fields when it reads a file)."""
    if isinstance(small, dict):
        return isinstance(big, dict) and all(k in big and contains(big[k], v) for k, v in small.items())
    return big == small


def kept_and_added(before, after_doc, session_id="s-new"):
    """The session is in the file and everything else in it is as it was."""
    if not after_doc:
        return False, "no file"
    sessions = (after_doc.get("ccai") or {}).get("sessions") or []
    if not any(s.get("id") == session_id for s in sessions):
        return False, "the session is not in it"
    for k, v in before.items():
        if k in ("updatedAt", "updatedBy", "lifecycle"):
            continue
        if k == "ccai":
            old = [s["id"] for s in (v.get("sessions") or [])]
            if not all(i in [s.get("id") for s in sessions] for i in old):
                return False, "earlier sessions lost"
            continue
        if not contains(after_doc.get(k), v):
            return False, f"{k} changed"
    return True, ""


def outcome(pg, start):
    """The files that changed since `start`, and what the page says under the debrief."""
    now = files_now(pg)
    return now, sorted(p for p in set(start) | set(now) if start.get(p) != now.get(p)), note(pg) or {}


def scenario(label, parts, extra):
    """One check per scenario: it passes only when every part of it holds."""
    bad = [d for d, ok in parts if not ok]
    check(label, not bad, {"not so": bad, **extra})


def after_fault(pg, start, want_said):
    """The parts every fault shares: nothing written, the suite's words, the debrief waiting with Try again."""
    now, changed, n = outcome(pg, start)
    return now, changed, n, [
        ("nothing written", not changed),
        ("the suite's words", n.get("text") == want_said),
        ("the debrief waits with Try again", n.get("button") == "Try again"),
    ]


def saved_later(pg, start, path, before_doc, others_untouched=True):
    """Try again once the fault is gone: saved where it belongs, everything else in the file kept."""
    try_again(pg)
    after = files_now(pg)
    ok, why = kept_and_added(before_doc, doc(after, path))
    untouched = all(after.get(p) == start.get(p) for p in start if p != path) if others_untouched else True
    return after, [(f"Try again saves it there with everything else kept ({why or 'ok'})", ok),
                   ("no other file changed", untouched)]


with sync_playwright() as p:
    b = p.chromium.launch()
    MODES = ("local", "onedrive", "gdrive")
    NAMES = {"local": "a folder on this computer", "onedrive": "OneDrive", "gdrive": "Google Drive"}
    SAVE_KINDS = {"local": ("unread", "half", "empty", "damaged"),
                  "onedrive": ("unread", "network", "auth", "half", "empty", "damaged"),
                  "gdrive": ("unread", "network", "auth", "half", "empty", "damaged")}

    for mode in MODES:
        where = NAMES[mode]

        # ---- A. a client file that can't be read when the debrief is saved ----
        print(f"\n=== A. {where}: the client's file can't be read when the debrief is saved ===")
        for kind in SAVE_KINDS[mode]:
            ctx, pg, errs = page(b, mode, "?client=" + HV_ID)
            start = files_now(pg)
            pg.evaluate("f => Object.assign(window.__faults, f)", {HARBOR_PATH: kind})
            record(pg)
            now, changed, n, parts = after_fault(pg, start, said_for(kind, HARBOR_PATH))
            _, later = saved_later(pg, start, HARBOR_PATH, HARBOR)
            scenario(f"{where}, client file, {kind} at the save", parts + later + [("no page errors", not errs)],
                     {"changed": changed, "said": n.get("text"), "errors": errs})
            ctx.close()

        # ---- A2. the file opens, then the read just before the write fails (the wipe) ----
        # The test wraps ClientFile's open calls so the fault starts the moment the file has
        # opened: the save's own read of the file, just before it writes, is the one that fails.
        print(f"\n=== A2. {where}: the file opens, then can't be read just before it is written ===")
        LATE = "(late) => { for (const k of ['open', 'openProspect', 'openPractice']) { const real = ClientFile[k]; " \
               "ClientFile[k] = async (...a) => { const r = await real(...a); if (window.__late) { Object.assign(window.__faults, window.__late); window.__late = null; } return r; }; } window.__late = late; }"
        for target, path, before_doc, query in (("client file", HARBOR_PATH, HARBOR, "?client=" + HV_ID),
                                                 ("prospect file", PROSPECT_PATH, SUNRISE, "?prospect=" + P_ID),
                                                 ("practice file", PRACTICE, OLD_PRACTICE, "")):
            for kind in SAVE_KINDS[mode]:
                ctx, pg, errs = page(b, mode, query)
                start = files_now(pg)
                pg.evaluate(LATE, {path: kind})
                record(pg)
                now, changed, n, parts = after_fault(pg, start, said_for(kind, path))
                wiped = path in changed and not (kept_and_added(before_doc, doc(now, path), session_id="old-1" if path == HARBOR_PATH else "s-new")[0]
                                                 if path == HARBOR_PATH else False)
                _, later = saved_later(pg, start, path, before_doc)
                scenario(f"{where}, {target}, {kind} on the read just before the write", parts + later,
                         {"changed": changed, "said": n.get("text"),
                          "file now": (lambda d: sorted(d.keys()) if isinstance(d, dict) else d)(doc(now, path))})
                ctx.close()

        # ---- B. the practice file (sessions with no client) ----
        print(f"\n=== B. {where}: the practice file can't be read when the debrief is saved ===")
        for kind in SAVE_KINDS[mode] + (("lookup-once",) if mode == "local" else ("lookup",)):
            # a cloud folder answers lookups from the listing it read when the page opened: its
            # failed lookup is there from the start (the folder can't be listed); on this computer, at the save
            preset = kind == "lookup"
            ctx, pg, errs = page(b, mode, faults={PRACTICE: kind} if preset else None)
            start = files_now(pg)
            if not preset:
                pg.evaluate("f => Object.assign(window.__faults, f)", {PRACTICE: kind})
            record(pg)
            met = pg.evaluate("() => window.__hits") > 0
            now, changed, n, parts = after_fault(pg, start, SAY["unread"]("") if preset else said_for(kind, PRACTICE))
            _, later = saved_later(pg, start, PRACTICE, OLD_PRACTICE)
            scenario(f"{where}, practice file, {kind}" + (" when the page opens" if preset else " at the save"),
                     [("the fault was met", met)] + parts + later, {"changed": changed, "said": n.get("text")})
            ctx.close()

        # ---- C. a prospect file ----
        print(f"\n=== C. {where}: the prospect's file can't be read when the debrief is saved ===")
        for kind in ("unread", "damaged"):
            ctx, pg, errs = page(b, mode, "?prospect=" + P_ID)
            start = files_now(pg)
            pg.evaluate("f => Object.assign(window.__faults, f)", {PROSPECT_PATH: kind})
            record(pg)
            now, changed, n, parts = after_fault(pg, start, said_for(kind, PROSPECT_PATH))
            _, later = saved_later(pg, start, PROSPECT_PATH, SUNRISE)
            scenario(f"{where}, prospect file, {kind} at the save", parts + later, {"changed": changed, "said": n.get("text")})
            ctx.close()

        # ---- D. opening the app: the client's file can't be read ----
        print(f"\n=== D. {where}: opening the app when the client's file can't be read ===")
        for kind in ("unread", "damaged"):
            # the fault is there from the start: the page reads the folder with it
            ctx, pg, errs = page(b, mode, "?client=" + HV_ID, faults={HARBOR_PATH: kind})
            start = files_now(pg)
            picked = pg.evaluate("() => { const s = document.getElementById('ccaiClientSelect'); return { value: s.value, note: document.getElementById('ccaiClientNote').textContent }; }")
            opening = [("the client stays picked", picked["value"] == HV_ID),
                       ("the page says the client's file could not be opened", picked["note"] == SAY["openDamaged" if kind in DAMAGED_KINDS else "open"](HARBOR_PATH)),
                       ("opening wrote nothing", pg.evaluate("() => window.__log.length") == 0)]
            record(pg)
            now, changed, n, parts = after_fault(pg, start, said_for(kind, HARBOR_PATH))
            # a cloud folder keeps what it downloaded (cloudfolder.js): a damaged download read when
            # the page opened must not stand in for the file once the file reads well again
            _, later = saved_later(pg, start, HARBOR_PATH, HARBOR)
            scenario(f"{where}, client file, {kind} when the page opens", opening + parts + later,
                     {"picked": picked, "changed": changed, "said": n.get("text")})
            ctx.close()

        # ---- H. opening the app: the practice file can't be read ----
        # The practice file (no client) is read when the page lists the folder, and again when a
        # debrief with no client is saved: opening the app never writes it, and a debrief saved
        # while it can't be read in full never starts it new over the old one.
        print(f"\n=== H. {where}: opening the app when the practice file can't be read ===")
        for kind in SAVE_KINDS[mode]:
            ctx, pg, errs = page(b, mode, faults={PRACTICE: kind})
            pg.wait_for_timeout(300)
            start = files_now(pg)
            opening = [("the fault was met", pg.evaluate("() => window.__hits") > 0),
                       ("opening wrote nothing", pg.evaluate("() => window.__log.length") == 0)]
            record(pg)
            now, changed, n, parts = after_fault(pg, start, said_for(kind, PRACTICE))
            _, later = saved_later(pg, start, PRACTICE, OLD_PRACTICE)
            scenario(f"{where}, practice file, {kind} when the page opens, then a debrief with no client",
                     opening + parts + later + [("no page errors", not errs)],
                     {"changed": changed, "said": n.get("text"), "errors": errs})
            ctx.close()

        # ---- E. opening the app: the folder can't be listed ----
        print(f"\n=== E. {where}: opening the app when the folder can't be read ===")
        ctx, pg, errs = page(b, mode, "?client=" + HV_ID, faults={"/": "listing"})
        start = files_now(pg)
        st = pg.evaluate("() => ({ note: document.getElementById('ccaiClientNote').textContent, button: document.getElementById('ccaiFolderBtn').textContent })")
        opening = [("the page says the folder could not be opened", st["note"] == SAY["open"]("")),
                   ("its button is Try again", st["button"] == "Try again"),
                   ("opening wrote nothing", pg.evaluate("() => window.__log.length") == 0)]
        record(pg)
        now, changed, n, parts = after_fault(pg, start, SAY["unread"](""))
        _, later = saved_later(pg, start, HARBOR_PATH, HARBOR)
        scenario(f"{where}, the folder can't be listed when the page opens", opening + parts + later,
                 {"opening": st, "changed": changed, "said": n.get("text")})
        ctx.close()

        # ---- F. a rate limit is waited out ----
        if mode != "local":
            print(f"\n=== F. {where}: a rate limit when the debrief is saved ===")
            ctx, pg, errs = page(b, mode, "?client=" + HV_ID)
            pg.evaluate("f => Object.assign(window.__faults, f)", {HARBOR_PATH: "rate"})
            record(pg)
            pg.wait_for_function("() => { const n = document.getElementById('ccaiFileNote'); return n && n.textContent.length > 0; }", timeout=15000)
            pg.wait_for_timeout(1500)
            now, changed, n = outcome(pg, start := files_now(pg))
            ok, why = kept_and_added(HARBOR, doc(now, HARBOR_PATH))
            scenario(f"{where}, a rate limit (429 with Retry-After) at the save", [("waited for, then saved", ok and n.get("text", "").startswith("Saved"))],
                     {"why": why, "said": n.get("text")})
            ctx.close()

        # ---- I. the file keeps changing somewhere else while the debrief is saved (Google Drive) ----
        # Another writer changes the client's file between each read and write: nothing of this
        # page's is written over it, the client is named, and Try again saves it once it settles.
        if mode == "gdrive":
            print(f"\n=== I. {where}: the client's file keeps changing somewhere else at the save ===")
            ctx, pg, errs = page(b, mode, "?client=" + HV_ID)
            start = files_now(pg)
            pg.evaluate("f => Object.assign(window.__faults, f)", {HARBOR_PATH: "changing"})
            record(pg)
            pg.wait_for_timeout(500)
            n = note(pg) or {}
            mid = doc(files_now(pg), HARBOR_PATH)
            parts = [("the other change was met", pg.evaluate("() => window.__hits") > 0),
                     ("nothing of this page's written", bool(mid) and not any(s.get("id") == "s-new" for s in (mid.get("ccai") or {}).get("sessions", []))),
                     ("the client by name", n.get("text") == "Not saved. Harbor & Vine Kitchen changed somewhere else at the same moment. Your changes are still here."),
                     ("the debrief waits with Try again", n.get("button") == "Try again")]
            _, later = saved_later(pg, start, HARBOR_PATH, HARBOR)
            scenario(f"{where}, client file, changed somewhere else at every save", parts + later + [("no page errors", not errs)],
                     {"said": n.get("text"), "errors": errs})
            ctx.close()

        # ---- G. controls: these pass before and after the fix ----
        print(f"\n=== G. {where}: controls (pass before and after) ===")
        no_practice = {k: v for k, v in FILES.items() if k != PRACTICE}
        ctx, pg, errs = page(b, mode, files=no_practice)
        record(pg)
        pg.wait_for_timeout(500)
        made = doc(files_now(pg), PRACTICE)
        check(f"{where}, control: a practice file that is not there is made, with the session",
              bool(made) and any(s.get("id") == "s-new" for s in (made.get("ccai") or {}).get("sessions", [])), (note(pg) or {}).get("text"))
        ctx.close()
        if mode != "local":
            ctx, pg, errs = page(b, mode, "?client=" + HV_ID)
            pg.evaluate("f => Object.assign(window.__faults, f)", {HARBOR_PATH: "auth-once"})
            record(pg)
            pg.wait_for_timeout(500)
            ok, why = kept_and_added(HARBOR, doc(files_now(pg), HARBOR_PATH))
            check(f"{where}, control: a sign-in refused once is asked again with a fresh token, and saved", ok, why or (note(pg) or {}).get("text"))
            ctx.close()
    b.close()

print("\n" + ("ALL PASS" if not fails else f"{len(fails)} FAILED"))
sys.exit(1 if fails else 0)
