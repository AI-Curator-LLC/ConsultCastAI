// AI Curator Consulting Suite: js/clientfile.js
// The unified client file (docs/CLIENT_FILE.md, SPEC_Unified_Client_File.md).
// One `<client-slug>.client.json` per client, in one folder the consultant
// chooses. Every app reads and writes the same file: the shared `client`,
// `consultant`, `stage` and `lifecycle` blocks, plus each app's own section
// (`cbai`, `abai`, `ccai`).
//
// THIS FILE IS SHARED. The suite holds the original; ClientBriefAI,
// AdoptBriefAI and ConsultCastAI each carry an identical copy, and a test in
// every repo fails if a copy drifts. Change it here first, then copy it.
//
// Save rules:
//   - An app writes only its own section, never another app's.
//   - The shared blocks are merged field by field, last write wins: a save
//     carries only the fields this app changed since it opened the file.
//   - Anything the app did not touch, including fields it does not know
//     (added by hand or by a newer app), is kept exactly as it is on disk.
//   - The client's people (`client.contacts`) merge person by person, the
//     deals (`deals`) deal by deal and are never removed by a save, and
//     "No thanks" and Do not contact (`client.contactPrefs`) once set stay
//     set: only unmarkContactPrefs(), the consultant's own choice, clears them.
//
// The folder lives on the consultant's device. Nothing here talks to a
// server. Browser folder permission belongs to one site, so each app (each
// subdomain) asks for the same folder once; Chrome and Edge then offer
// "Allow on every visit". Browsers without folder access (Firefox, Safari,
// mobile) use one-file mode: open a single file, save downloads it.
//
// Prospects (the suite's LeadGen Hub) may get a file of their own before
// they are clients: the same format, named `.prospect.json`, under
// `Prospects/` (see "Prospect files" below). list() never returns one, so no
// client list or count shows a prospect; Convert makes it a client file.
//
// A folder in OneDrive or Google Drive is read through js/cloudfolder.js, which
// keeps in this browser what it last read: a listing first asks the provider
// what changed, and only the changed files are downloaded. A save always reads
// the file itself before it writes, so a newer file is never overwritten.
//
// Works in the browser (window.ClientFile) and under node for the tests
// (module.exports); the folder functions take any object shaped like a
// FileSystemDirectoryHandle.

const ClientFile = (function () {
  const FORMAT = 'aicsuite.client';
  const VERSION = 1;
  const EXT = '.client.json';
  const ARCHIVE_DIR = 'archive';
  const PRACTICE_FILE = '_practice' + EXT;
  // a prospect's own file (LeadGen Hub), in its folder under Prospects/
  const PROSPECT_EXT = '.prospect.json';
  const PROSPECTS_DIR = 'Prospects';
  const isProspectFile = name => String(name || '').toLowerCase().endsWith(PROSPECT_EXT);
  // the consultant's own file (the suite's Planner): personal tasks, the day's
  // focus and notes. At the top of the clients folder, made on first use,
  // never synced anywhere; not a client file, so no app lists it.
  const ME_FILE = '_me.json';
  const ME_FORMAT = 'aicsuite.me';
  const APPS = ['cbai', 'abai', 'ccai', 'suite'];
  const SECTION_APPS = ['cbai', 'abai', 'ccai'];
  const STAGES = ['diagnose', 'scope', 'deliver', 'adopt', 'measure', 'closed'];
  const LIFECYCLE_FLAGS = ['readinessDone', 'scopeDone', 'aiaDone', 'policyPackDone', 'businessCaseDone', 'adoptionPlanDone'];
  const LIFECYCLE_DATES = ['lastCheckIn', 'lastImpactReport', 'lastPracticeSession'];
  // the shared blocks an app may write, and the nested objects inside them
  // that are merged one level deeper (a change to the logo must not undo a
  // change to the contact line made by another app)
  const SHARED = ['client', 'consultant', 'lifecycle'];
  const NESTED = { consultant: ['branding'] };
  const MAX_FILE_BYTES = 16 * 1024 * 1024;
  const IDB = { name: 'aicsuite-clientfile', store: 'handles', key: 'clientsDir' };

  class ClientFileError extends Error {
    constructor(code, message) { super(message); this.code = code; this.name = 'ClientFileError'; }
  }

  // ---- pure helpers ------------------------------------------------------

  const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const same = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

  function newId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    // older browsers: RFC 4122 version 4 from getRandomValues
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  // Accents dropped, "&" read as "and", anything else not a letter or digit
  // becomes one hyphen. "Harbor & Vine Kitchen" -> "harbor-and-vine-kitchen".
  function slugify(name) {
    const s = String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
    return s || 'client';
  }

  // The name used to match one client across files (the migration, and the
  // apps' old name-based links): case, accents, punctuation, "&"/"and" and a
  // trailing company suffix do not matter.
  function nameKey(name) {
    return String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim()
      .replace(/\s+(inc|llc|ltd|limited|co|corp|corporation|company|pllc|plc)$/, '').replace(/\s+/g, ' ');
  }

  function blankClient() {
    return { name: '', industry: '', headcount: '', revenueBand: '', region: '', reportLanguage: 'en',
             contacts: [], currentSoftware: '', notes: '' };
  }
  function blankLifecycle() {
    const l = {};
    LIFECYCLE_FLAGS.forEach(k => { l[k] = false; });
    LIFECYCLE_DATES.forEach(k => { l[k] = null; });
    return l;
  }

  // A new file: the shared blocks only. App sections are added by the apps
  // the first time they save; a missing section reads as empty.
  function blank(client, app) {
    return {
      format: FORMAT, version: VERSION, id: newId(),
      updatedAt: new Date().toISOString(), updatedBy: APPS.includes(app) ? app : 'suite',
      client: Object.assign(blankClient(), isObj(client) ? clone(client) : {}),
      consultant: { notes: '', branding: { logoRef: '', name: '', contactLine: '' } },
      stage: 'diagnose',
      lifecycle: blankLifecycle(),
    };
  }

  // Reads a parsed file: refuses anything that is not a client file or comes
  // from a newer format, fills the shared blocks' missing fields, and keeps
  // every field it does not know.
  function normalize(doc) {
    if (!isObj(doc) || doc.format !== FORMAT) throw new ClientFileError('not_client_file', 'This is not a client file.');
    if (typeof doc.version !== 'number' || doc.version > VERSION) {
      throw new ClientFileError('newer_version', 'This client file was saved by a newer version. Update the app to open it.');
    }
    if (typeof doc.id !== 'string' || !doc.id) throw new ClientFileError('no_id', 'This client file has no id.');
    const out = clone(doc);
    out.client = Object.assign(blankClient(), isObj(doc.client) ? clone(doc.client) : {});
    if (!Array.isArray(out.client.contacts)) out.client.contacts = [];
    const c = isObj(doc.consultant) ? clone(doc.consultant) : {};
    out.consultant = Object.assign({ notes: '' }, c,
      { branding: Object.assign({ logoRef: '', name: '', contactLine: '' }, isObj(c.branding) ? c.branding : {}) });
    out.lifecycle = Object.assign(blankLifecycle(), isObj(doc.lifecycle) ? clone(doc.lifecycle) : {});
    if (!STAGES.includes(out.stage)) out.stage = 'diagnose';
    return out;
  }

  function parse(text) {
    let doc;
    try { doc = JSON.parse(text); } catch (e) { throw new ClientFileError('unreadable', 'This file could not be read as JSON.'); }
    return normalize(doc);
  }

  // The file as written: two-space JSON with a final newline, so a hand edit
  // or a diff stays readable.
  function serialize(doc) { return JSON.stringify(doc, null, 2) + '\n'; }

  // A shared block, field by field: start from what is on disk and apply the
  // fields this app changed since it opened the file (base -> mine). A field
  // missing from the app's copy is "not touched", never "deleted": an app
  // leaves out what it does not know, and that must survive. To clear a
  // shared field an app writes an empty value ('', [], null).
  function mergeFields(disk, base, mine, nested) {
    const out = isObj(disk) ? clone(disk) : {};
    const b = isObj(base) ? base : {}, m = isObj(mine) ? mine : {};
    for (const k of Object.keys(m)) {
      if (nested && nested.includes(k) && isObj(m[k])) {
        out[k] = mergeFields(out[k], b[k], m[k], null);
        continue;
      }
      if (!same(b[k], m[k])) out[k] = clone(m[k]);
    }
    return out;
  }

  // The app's own section. Only this app writes it, so the keys it manages
  // (`keys`) are written exactly as the app has them, removals included: a
  // cleared Business Case must not come back. Any other key in the section
  // (added by hand, or by a newer version of the app) is kept. Without a key
  // list nothing is removed, only written.
  function mergeSection(disk, mine, keys) {
    const out = isObj(disk) ? clone(disk) : {};
    const m = isObj(mine) ? mine : {};
    if (Array.isArray(keys)) keys.forEach(k => { if (!(k in m)) delete out[k]; });
    for (const k of Object.keys(m)) out[k] = clone(m[k]);
    return out;
  }

  // The calendar block (docs/SPEC_Meetings_Calendar.md section 6,
  // docs/SPEC_Google_Workspace.md section 4): the per-client switch and, per
  // dated item, the id of the event put on each of the consultant's
  // calendars for it (js/calendar.js): Outlook's under `events`, Google's
  // under `google`. Every writer may change it, so it merges three ways:
  // `enabled` and each event entry are taken from this writer's copy only
  // where it changed them since it opened the file (an entry it removed is
  // removed), else kept from disk. Another writer's new event ids are never
  // lost, and a writer that knows nothing of Google leaves `google` as it is.
  function mergeCalendar(disk, base, mine) {
    const d = isObj(disk) ? disk : {}, b = isObj(base) ? base : {}, m = isObj(mine) ? mine : {};
    const out = clone(d);
    if ('enabled' in m && !same(b.enabled, m.enabled)) out.enabled = m.enabled;
    const mergeMap = name => {
      const dm = isObj(d[name]) ? d[name] : {}, bm = isObj(b[name]) ? b[name] : {}, mm = isObj(m[name]) ? m[name] : {};
      const map = clone(dm);
      for (const k of new Set([...Object.keys(bm), ...Object.keys(mm)])) {
        if (same(bm[k], mm[k])) continue;
        if (mm[k] === undefined) delete map[k]; else map[k] = clone(mm[k]);
      }
      return map;
    };
    out.events = mergeMap('events');
    if ('google' in m) out.google = mergeMap('google');
    return out;
  }

  // The meetings list (docs/SPEC_Meetings_Calendar.md section 5.3): written
  // by the suite (a meeting and its transcript, summary and follow-ups) and
  // by the apps (the suggestions BriefPilot and AdoptPilot make from it, and
  // what the consultant decides). Merged by meeting id, then each follow-up
  // and suggestion by its id: what this writer changed since it opened the
  // file is taken, anything else stays as on disk, and a decision on disk
  // (accepted, dismissed) is never undone by a writer still showing it
  // pending. A meeting or an item this writer removed is removed.
  const DECIDED = ['accepted', 'dismissed'];
  const byId = list => new Map((Array.isArray(list) ? list : []).filter(x => isObj(x) && x.id).map(x => [String(x.id), x]));
  function mergeById(disk, base, mine, mergeOne) {
    const d = byId(disk), b = byId(base), m = byId(mine);
    const out = new Map(Array.from(d, ([k, v]) => [k, clone(v)]));
    for (const id of new Set([...b.keys(), ...m.keys()])) {
      const bi = b.get(id), mi = m.get(id), di = out.get(id);
      if (same(bi, mi)) continue;
      if (mi === undefined) { out.delete(id); continue; }
      out.set(id, di === undefined ? clone(mi) : mergeOne(di, bi, mi));
    }
    return Array.from(out.values());
  }
  function mergeItem(di, bi, mi) {
    if (DECIDED.includes(di.status) && !DECIDED.includes(mi.status)) return di;
    const out = clone(di);
    for (const k of Object.keys(mi)) if (!same(bi && bi[k], mi[k])) out[k] = clone(mi[k]);
    return out;
  }
  function mergeMeeting(dm, bm, mm) {
    const out = clone(dm);
    for (const k of Object.keys(mm)) {
      if (k === 'followUps' || k === 'suggestions') out[k] = mergeById(dm[k], bm && bm[k], mm[k], mergeItem);
      else if (k === 'analyzed') out[k] = Object.assign({}, isObj(dm[k]) ? dm[k] : {}, isObj(mm[k]) ? mm[k] : {});
      else if (!same(bm && bm[k], mm[k])) out[k] = clone(mm[k]);
    }
    return out;
  }
  function mergeMeetings(disk, base, mine) {
    return mergeById(disk, base, mine, mergeMeeting)
      .sort((x, y) => String(y.start || '').localeCompare(String(x.start || '')));
  }

  // The tasks the consultant adds in the suite's Planner (a suite-owned
  // list, in a client file or in _me.json): merged by task id, each task
  // field by field, so two tabs ticking different tasks both keep theirs.
  function mergeTask(di, bi, mi) {
    const out = clone(di);
    for (const k of Object.keys(mi)) if (!same(bi && bi[k], mi[k])) out[k] = clone(mi[k]);
    return out;
  }
  function mergeTasks(disk, base, mine) { return mergeById(disk, base, mine, mergeTask); }
  // A map kept per key (the Planner's focus and notes, by date): each key this
  // writer changed is taken (an emptied one removed), the rest kept from disk.
  function mergeByKey(disk, base, mine) {
    const out = isObj(disk) ? clone(disk) : {};
    const b = isObj(base) ? base : {}, m = isObj(mine) ? mine : {};
    for (const k of new Set([...Object.keys(b), ...Object.keys(m)])) {
      if (same(b[k], m[k])) continue;
      if (m[k] === undefined) delete out[k]; else out[k] = clone(m[k]);
    }
    return out;
  }

  // The client's people (`client.contacts`), person by person (Scott,
  // 2026-12-30): a person is known by their email, else their name, else
  // their place in the list. What this writer changed since it opened the file
  // is taken field by field; a person another writer added meanwhile is kept;
  // a person this writer removed is removed; one another writer removed and
  // this writer did not touch stays removed. The order is this writer's, with
  // the people added meanwhile after it.
  function personKeys(list) {
    const seen = new Map();
    return (Array.isArray(list) ? list : []).map((c, i) => {
      const p = isObj(c) ? c : {};
      const mail = String(p.email || '').trim().toLowerCase(), name = String(p.name || '').trim().toLowerCase();
      const k = mail ? 'e:' + mail : name ? 'n:' + name : 'p:' + i;
      const n = (seen.get(k) || 0) + 1;
      seen.set(k, n);
      return n > 1 ? k + '#' + n : k;
    });
  }
  const byPerson = list => {
    const keys = personKeys(list), out = new Map();
    (Array.isArray(list) ? list : []).forEach((c, i) => out.set(keys[i], c));
    return out;
  };
  function mergeContacts(disk, base, mine) {
    const d = byPerson(disk), b = byPerson(base), m = byPerson(mine);
    const out = [];
    for (const [k, mi] of m) {
      const bi = b.get(k), di = d.get(k);
      if (same(bi, mi)) { if (di !== undefined) out.push(clone(di)); continue; }      // not touched here: as on disk
      if (di === undefined || !isObj(di) || !isObj(mi)) { out.push(clone(mi)); continue; }
      const one = clone(di);
      for (const f of Object.keys(mi)) if (!same(isObj(bi) ? bi[f] : undefined, mi[f])) one[f] = clone(mi[f]);
      out.push(one);
    }
    for (const [k, di] of d) if (!m.has(k) && !b.has(k)) out.push(clone(di));   // added by another writer meanwhile
    return out;
  }

  // "No thanks" and Do not contact on a client (`client.contactPrefs`:
  // { noThanks, doNotContact, at, by }): once set, no save, merge, import or
  // one-file save can clear them. Only unmarkContactPrefs() can, and only for
  // the flags it names.
  const PREF_FLAGS = ['noThanks', 'doNotContact'];
  const UNMARK = typeof Symbol === 'function' ? Symbol('unmark') : '__unmark';
  function mergeContactPrefs(disk, base, mine, unmark) {
    const d = isObj(disk) ? disk : {}, b = isObj(base) ? base : {}, m = isObj(mine) ? mine : {};
    const out = clone(d);
    let changed = false;
    for (const f of PREF_FLAGS) {
      if (same(b[f], m[f]) || !(f in m)) continue;
      if (m[f] === true && d[f] !== true) { out[f] = true; changed = true; }
      else if (m[f] !== true && d[f] === true && Array.isArray(unmark) && unmark.includes(f)) { out[f] = false; changed = true; }
    }
    if (changed) { out.at = typeof m.at === 'string' && m.at ? m.at : new Date().toISOString(); if (m.by) out.by = String(m.by); }
    for (const f of PREF_FLAGS) if (d[f] === true && !(Array.isArray(unmark) && unmark.includes(f))) out[f] = true;
    return Object.keys(out).length ? out : undefined;
  }
  // Both flags on: the one way to clear them is the consultant's own choice,
  // made on the business's page (the CRM). `which`: the flags to clear.
  async function unmarkContactPrefs(entry, which, app) {
    const flags = (Array.isArray(which) ? which : [which]).filter(f => PREF_FLAGS.includes(f));
    if (!flags.length) throw new ClientFileError('bad_flag', 'Nothing to clear.');
    const mine = clone(entry.doc);
    mine.client = isObj(mine.client) ? mine.client : {};
    mine.client.contactPrefs = Object.assign({}, isObj(mine.client.contactPrefs) ? mine.client.contactPrefs : {});
    flags.forEach(f => { mine.client.contactPrefs[f] = false; });
    mine.client.contactPrefs.at = new Date().toISOString();
    return save(entry, mine, APPS.includes(app) ? app : 'suite', { [UNMARK]: flags });
  }

  // The client's deals (`deals`, the CRM): by deal id, each deal field by
  // field. A deal is never removed by a save: one missing from this writer's
  // copy is kept as on disk (a deal is archived with `archived: true`).
  function mergeDeals(disk, base, mine) {
    const d = byId(disk), b = byId(base), m = byId(mine);
    const out = new Map(Array.from(d, ([k, v]) => [k, clone(v)]));
    for (const [id, mi] of m) {
      const bi = b.get(id), di = out.get(id);
      if (same(bi, mi)) continue;
      out.set(id, di === undefined ? clone(mi) : mergeTask(di, bi, mi));
    }
    return Array.from(out.values());
  }

  // What one app's save does to the file on disk. `base` is the file as this
  // app opened it (or last saved it); `mine` is the app's current copy;
  // `opts.keys` lists the keys the app manages in its own section. The shared
  // blocks merge field by field, the app's section as above; another app's
  // section, the id and anything else stay as they are on disk.
  function merge(disk, base, mine, app, opts) {
    if (!APPS.includes(app)) throw new ClientFileError('bad_app', 'Unknown app: ' + app);
    if (!isObj(mine)) throw new ClientFileError('bad_copy', 'Nothing to save.');
    if (!isObj(disk)) return Object.assign(clone(mine), { updatedAt: new Date().toISOString(), updatedBy: app });
    if (base && base.id && disk.id !== base.id) {
      throw new ClientFileError('replaced', 'This client file was replaced by another client. Open it again.');
    }
    const out = clone(disk);
    for (const k of SHARED) {
      if (isObj(mine[k])) out[k] = mergeFields(disk[k], base && base[k], mine[k], NESTED[k]);
    }
    const dc = isObj(disk.client) ? disk.client : {}, bc = isObj(base && base.client) ? base.client : {}, mc = isObj(mine.client) ? mine.client : {};
    if (isObj(out.client)) {
      // person by person against the copy this writer opened; a writer with no such copy (an entry read for
      // a list, a new file) writes its list as before
      if (Array.isArray(mc.contacts) && isObj(base) && !same(bc.contacts, mc.contacts)) out.client.contacts = mergeContacts(dc.contacts, bc.contacts, mc.contacts);
      const prefs = mergeContactPrefs(dc.contactPrefs, bc.contactPrefs, mc.contactPrefs, opts && opts[UNMARK]);
      if (prefs) out.client.contactPrefs = prefs; else delete out.client.contactPrefs;
    }
    if (SECTION_APPS.includes(app) && (isObj(mine[app]) || app in disk)) {
      out[app] = mergeSection(disk[app], mine[app], opts && opts.keys);
    }
    if (!same(base && base.stage, mine.stage) && STAGES.includes(mine.stage)) out.stage = mine.stage;
    if (isObj(mine.calendar)) out.calendar = mergeCalendar(disk.calendar, base && base.calendar, mine.calendar);
    if (Array.isArray(mine.meetings)) out.meetings = mergeMeetings(disk.meetings, base && base.meetings, mine.meetings);
    // the saved summary of recent email with the client's contacts (docs/SPEC_Meetings_Calendar.md
    // section 7): whole, from the writer that changed it
    if (isObj(mine.correspondence) && !same(base && base.correspondence, mine.correspondence)) out.correspondence = clone(mine.correspondence);
    // Income by Client (docs/SPEC_Income_by_Client.md section 6): the figures read from the
    // consultant's books and their "This is [client]" links, written by the suite only: whole
    if (isObj(mine.income) && !same(base && base.income, mine.income)) out.income = clone(mine.income);
    // the consultant's own tasks for this client (the suite's Planner): by task id
    if (Array.isArray(mine.tasks)) out.tasks = mergeTasks(disk.tasks, base && base.tasks, mine.tasks);
    // the client's deals (the CRM): by deal id, never removed by a save
    if (Array.isArray(mine.deals)) out.deals = mergeDeals(disk.deals, base && base.deals, mine.deals);
    out.updatedAt = new Date().toISOString();
    out.updatedBy = app;
    return out;
  }

  // ---- the folder ----------------------------------------------------------

  let DIR = null;               // the clients folder (FileSystemDirectoryHandle, or js/cloudfolder.js's OneDrive / Drive folder)
  const nativeFolders = () => typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
  // OneDrive and Google Drive (js/cloudfolder.js), when the page loads it. A
  // folder kept on the account opens in any browser (restore); choosing one
  // here needs this browser's own folders too, for the "this computer" choice
  // beside it (elsewhere it is chosen on the Account page).
  const cloud = () => typeof CloudFolder !== 'undefined';
  const hasFolderAccess = nativeFolders;

  function idb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB.name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(IDB.store);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function idbGet() {
    try {
      const db = await idb();
      return await new Promise(resolve => {
        const r = db.transaction(IDB.store, 'readonly').objectStore(IDB.store).get(IDB.key);
        r.onsuccess = () => resolve(r.result || null);
        r.onerror = () => resolve(null);
      });
    } catch (e) { return null; }
  }
  async function idbPut(handle) {
    try {
      const db = await idb();
      await new Promise(resolve => {
        const r = db.transaction(IDB.store, 'readwrite').objectStore(IDB.store).put(handle, IDB.key);
        r.onsuccess = r.onerror = () => resolve();
      });
    } catch (e) { /* not remembered; the next visit asks again */ }
  }

  async function permission(handle, ask) {
    if (!handle || typeof handle.queryPermission !== 'function') return handle ? 'granted' : 'none';
    const opts = { mode: 'readwrite' };
    let p = await handle.queryPermission(opts);
    if (p !== 'granted' && ask && typeof handle.requestPermission === 'function') p = await handle.requestPermission(opts);
    return p;
  }

  // The account's folder in OneDrive or Google Drive, asked for and checked
  // (js/cloudfolder.js open): 'ready' (DIR is set), 'none' (the account keeps
  // none) or 'cloud' (it keeps one that can't be opened now). In the last case
  // the page shows why with one button (CloudFolder.showProblem), and no other
  // folder is ever opened in its place: the kept folder is only changed by the
  // consultant choosing another.
  let CLOUD_PROBLEM = null;
  async function cloudFirst(fresh) {
    if (!cloud() || typeof CloudFolder.open !== 'function') return 'none';
    let got;
    try { got = await CloudFolder.open(fresh); } catch (e) { got = { state: 'problem', problem: CloudFolder.problemOf(null) }; }
    CLOUD_PROBLEM = got.state === 'problem' ? got.problem : null;
    if (got.state === 'ready') { DIR = got.handle; localCopy(false); CloudFolder.hideProblem(); return 'ready'; }
    if (got.state === 'problem') {
      // the safety net: the same folder on this computer, when this browser may still open it.
      // Offered with one button, never opened silently; once chosen it holds on every page of
      // this browser session (said in a bar on each), and the kept folder stays on the account.
      const local = await localTwin(got.problem);
      if (local && localCopy() && await permission(local, false) === 'granted') {
        DIR = local;
        if (typeof document !== 'undefined') CloudFolder.showLocalNote(got.problem, async () => { localCopy(false); });
        return 'ready';
      }
      if (typeof document !== 'undefined') {
        CloudFolder.showProblem(got.problem, local ? { local: async () => {
          if (await permission(local, true) !== 'granted') return false;
          localCopy(true);
          return true;
        } } : null);
      }
      return 'cloud';
    }
    return 'none';
  }
  // "Open the copy on this computer for now", remembered for this browser session only
  const COPY_KEY = 'aicsuite_local_copy';
  function localCopy(on) {
    try {
      if (on === undefined) return sessionStorage.getItem(COPY_KEY) === '1';
      if (on) sessionStorage.setItem(COPY_KEY, '1'); else sessionStorage.removeItem(COPY_KEY);
    } catch (e) { /* storage blocked: asked on each page */ }
    return !!on;
  }
  // The folder this browser remembers on this computer, when it is the same folder as the kept one
  // (the same name, as a synced OneDrive or Google Drive folder has); null otherwise.
  async function localTwin(problem) {
    if (!nativeFolders() || !problem) return null;
    const h = await idbGet();
    if (!h) return null;
    // the suite couldn't be asked which folder is kept: the one this browser remembers is all there is
    if (problem.folder && String(h.name || '').toLowerCase() !== String(problem.folder).toLowerCase()) return null;
    return h;
  }
  // A cloud folder that opened and then failed while it was being read: the same bar.
  function cloudFailed(e) {
    if (!inCloud() || !cloud() || typeof CloudFolder.problemOf !== 'function') return false;
    DIR = null;
    CloudFolder.current().then(async folder => {
      CLOUD_PROBLEM = CloudFolder.problemOf(folder, e);
      const local = await localTwin(CLOUD_PROBLEM);
      CloudFolder.showProblem(CLOUD_PROBLEM, local ? { local: async () => {
        if (await permission(local, true) !== 'granted') return false;
        localCopy(true);
        return true;
      } } : null);
    }, () => {});
    return true;
  }

  // On page load: the remembered folder, if this browser still lets us use it.
  // Returns 'ready', 'reconnect' (remembered, needs one click: the browser's
  // permission prompt must come from a user action), 'choose' (none
  // remembered), 'unsupported' (one-file mode) or 'cloud' (the account's
  // folder is in OneDrive or Google Drive and can't be opened now; the bar on
  // the page says why).
  async function restore() {
    if (DIR) return 'ready';
    // the folder in OneDrive or Google Drive kept on the account comes first
    const c = await cloudFirst(false);
    if (c !== 'none') return c;
    if (!nativeFolders()) return 'unsupported';
    const h = await idbGet();
    if (!h) return 'choose';
    const p = await permission(h, false);
    if (p === 'granted') { DIR = h; return 'ready'; }
    return 'reconnect';
  }
  // From a click: ask again for the remembered folder.
  async function reconnect() {
    if (DIR && DIR.cloud) DIR = null;      // asked for again, from the account
    const c = await cloudFirst(true);
    if (c !== 'none') return c;
    const h = await idbGet();
    if (!h) return 'choose';
    const p = await permission(h, true);
    if (p === 'granted') { DIR = h; return 'ready'; }
    return 'reconnect';
  }
  // From a click: "Choose clients folder". The same picker id in every app
  // starts the picker where the consultant chose last time.
  // With js/cloudfolder.js on the page it asks first where the folder is:
  // OneDrive, Google Drive, or "a folder on this computer" (this picker).
  async function pick() {
    if (!hasFolderAccess()) return 'unsupported';
    if (cloud()) {
      const h = await CloudFolder.choose(pickHere);
      if (h) { DIR = h; CLOUD_PROBLEM = null; if (typeof CloudFolder.hideProblem === 'function') CloudFolder.hideProblem(); }
      return DIR ? 'ready' : CLOUD_PROBLEM ? 'cloud' : 'choose';
    }
    const h = await pickHere();
    if (h) DIR = h;
    return DIR ? 'ready' : 'choose';
  }
  // "Use a folder on this computer" on its own (the Account page): the account
  // then stops opening its OneDrive or Google Drive folder.
  async function pickLocal() {
    if (!nativeFolders()) return 'unsupported';
    const h = await pickHere();
    if (!h) return DIR ? 'ready' : 'choose';
    DIR = h;
    if (cloud()) await CloudFolder.forget();
    return 'ready';
  }
  async function pickHere() {
    let h;
    try {
      h = await window.showDirectoryPicker({ id: 'aicsuite-clients', mode: 'readwrite' });
    } catch (e) {
      if (e && e.name === 'AbortError') return null;
      throw e;
    }
    await idbPut(h);
    return h;
  }
  function useFolder(handle) { DIR = handle || null; }
  function folderName() { return DIR ? (DIR.label || DIR.name) : ''; }
  const inCloud = () => !!(DIR && DIR.cloud);
  function requireDir() {
    if (!DIR) throw new ClientFileError('no_folder', 'Choose your clients folder again.');
    return DIR;
  }

  // kept: for a listing only. A folder in OneDrive or Google Drive (js/cloudfolder.js)
  // may then give the copy kept in this browser, when the provider has just said the
  // file hasn't changed. A save never asks for it: it always reads the file itself.
  // A folder on this computer ignores it.
  async function readHandle(fileHandle, kept) {
    return readKept(fileHandle, kept, async f => {
      if (f.size > MAX_FILE_BYTES) throw new ClientFileError('too_large', 'This client file is too large to open.');
      return parse(await f.text());
    });
  }
  // `read(file)`; when the file was the copy kept in this browser and can't be read,
  // that copy is dropped and the file is read from OneDrive or Google Drive once more.
  async function readKept(handle, kept, read) {
    const f = await (kept ? handle.getFile({ kept: true }) : handle.getFile());
    try { return await read(f); } catch (e) {
      if (!(kept && f.kept && typeof handle.dropKept === 'function')) throw e;
      await handle.dropKept();
      return read(await handle.getFile({ kept: true }));
    }
  }
  // `fn` over every item, a few at a time, the results in the items' order.
  const AT_ONCE = 4;
  async function each(items, fn) {
    const out = new Array(items.length);
    let next = 0;
    async function worker() { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } }
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, worker));
    return out;
  }

  // ---- never save over a file that could not be read in full ------------------
  // The rule for every file here, and for _prospects.json and _marketing.json: a file
  // that is there but can't be read in full (no connection, a refusal, half a file, an
  // empty or damaged one) is never written over, and only a file the folder itself says
  // is not there may be started new. Any other answer is a failure, never "it isn't there".
  const gone = e => !!e && e.name === 'NotFoundError';
  // The file's handle, or null when it is confirmed not to be there.
  async function lookup(dir, name) {
    try { return await dir.getFileHandle(name); } catch (e) { if (gone(e)) return null; throw e; }
  }
  // Files this page made and has not written yet: the only empty files that may be written.
  const unwritten = new WeakMap();
  const waiting = (dir, name) => unwritten.has(dir) && unwritten.get(dir).has(name);
  function setWaiting(dir, name, on) {
    if (!unwritten.has(dir)) unwritten.set(dir, new Set());
    if (on) unwritten.get(dir).add(name); else unwritten.get(dir).delete(name);
  }
  // What is on disk now, for a save: `read(handle)` in full, or null for a file confirmed
  // not to be there (made here, and entry.handle set). Throws for anything else.
  // `entry.handle` may be missing (not there when the page opened): it is looked for again.
  async function current(entry, dir, name, read) {
    let h = entry.handle || await lookup(dir, name);
    if (h) {
      try { const doc = await read(h); entry.handle = h; return doc; } catch (e) {
        if (gone(e)) {
          h = await lookup(dir, name);
          if (h) { const doc = await read(h); entry.handle = h; return doc; }
        } else if (waiting(dir, name) && (await h.getFile()).size === 0) { entry.handle = h; return null; }
        else throw e;
      }
    }
    h = await dir.getFileHandle(name, { create: true });
    setWaiting(dir, name, true);
    // another tab or device made it in between: then it is read like any other
    if ((await h.getFile()).size) { const doc = await read(h); setWaiting(dir, name, false); entry.handle = h; return doc; }
    entry.handle = h;
    return null;
  }
  const written = (dir, name) => setWaiting(dir, name, false);
  // The file could not be read, so nothing was saved: file_damaged (empty, half a file, not
  // ours), file_newer (a newer version of the suite saved it) or file_unread (not reached).
  const DAMAGED = ['unreadable', 'not_client_file', 'no_id', 'not_me_file', 'not_prospects_file', 'not_marketing_file', 'too_large'];
  const whyOf = e => (e && e.code === 'newer_version' ? 'newer' : e && DAMAGED.includes(e.code) ? 'damaged' : 'unread');
  function refused(e, fileName) {
    const err = new ClientFileError('file_' + whyOf(e), 'Not saved: ' + fileName + ' could not be read in full, so it was not written over.');
    err.fileName = fileName; err.why = whyOf(e); err.cause = e;
    return err;
  }
  // ---- only if unchanged ---------------------------------------------------------------
  // In OneDrive or Google Drive (js/cloudfolder.js) a merging save writes the file only if it is
  // still the version this save read. When it changed in between (AcquisPilot, another tab or
  // device), the save reads it again, merges again and writes again: 3 tries, then file_busy,
  // with nothing written and this page's changes kept for the next save (the entry's base stays).
  // Saves of the same file from this page go one after another. A folder on this computer: as before.
  const TRIES = 3;
  const queues = new Map();
  function unchanged(fileName, attempt, label) {
    const before = queues.get(fileName) || Promise.resolve();
    const run = before.catch(() => {}).then(async () => {
      for (let i = 1; ; i++) {
        try { return await attempt(); } catch (e) {
          if (!(e && e.code === 'changed')) throw e;
          if (i >= TRIES) {
            const err = new ClientFileError('file_busy', 'Not saved: ' + fileName + ' kept changing while it was saved.');
            err.fileName = fileName; err.why = 'busy'; err.cause = e; err.label = label || '';
            // the notice's Try again: the same save once more (read, merge, write), said again if it fails
            err.retry = () => saving(fileName, () => unchanged(fileName, attempt, label));
            throw err;
          }
        }
      }
    });
    queues.set(fileName, run);
    run.catch(() => {}).then(() => { if (queues.get(fileName) === run) queues.delete(fileName); });
    return run;
  }
  // The writer for a save: "only if unchanged" in OneDrive or Google Drive when `checked`.
  const writable = (handle, checked) => (checked && handle && handle.provider ? handle.createWritable({ ifUnchanged: true }) : handle.createWritable());

  // Every save that fails says so on the page, whoever asked for it and whatever they do
  // with the error (js/core.js FileNotice shows it).
  async function saving(fileName, work) {
    try { return await work(); } catch (e) {
      if (typeof document !== 'undefined' && typeof CustomEvent !== 'undefined' && document.dispatchEvent && !(e && e.told)) {
        try { e.told = true; } catch (x) { /* a frozen error */ }
        const why = e && e.why ? e.why : e instanceof ClientFileError || (e && /FileError$/.test(e.name)) ? 'other' : 'unread';
        document.dispatchEvent(new CustomEvent('aicsuite:notsaved', { detail: { error: e, why, fileName: (e && e.fileName) || fileName } }));
      }
      throw e;
    }
  }
  // current(), its failures as refused().
  async function readForSave(entry, dir, name, read) {
    try { return await current(entry, dir, name, read); } catch (e) { throw refused(e, name); }
  }

  // Whether the name is taken. A lookup that fails is a failure, never "the name is free".
  async function exists(dir, name) {
    try { return !!(await lookup(dir, name)); } catch (e) { if (e && e.name === 'TypeMismatchError') return true; throw e; }
  }
  async function freeName(dir, base, ext) {
    const x = ext || EXT;
    let name = base + x, n = 2;
    while (await exists(dir, name)) name = `${base}-${n++}${x}`;
    return name;
  }
  async function writeHandle(fileHandle, doc, checked) {
    const w = await writable(fileHandle, checked);
    await w.write(serialize(doc));
    await w.close();
  }

  // ---- the folder's layout -------------------------------------------------
  // A client file sits directly in the clients folder or in a subfolder up to
  // MAX_DEPTH levels down: one folder per client, with that client's file and
  // its exported reports. Hidden folders, the archive and tool folders are
  // not entered, and only the files asked for are ever read.
  const MAX_DEPTH = 3;
  const SKIP_DIRS = [ARCHIVE_DIR, 'node_modules', '__pycache__'];
  // The suite's own folders, which never hold a client or prospect file: its
  // marketing folder at the top (js/marketingfile.js), and under a client or a
  // prospect the saved outreach emails and exported reports.
  const TOOL_TOP = ['_marketing'];
  const TOOL_BELOW = ['outreach', 'reports'];
  function skipDir(name) { return name.startsWith('.') || SKIP_DIRS.includes(name.toLowerCase()); }
  // Whether a folder is entered: `name` in the folder at `depth` (0: the clients
  // folder itself). opts.only: at the top, this folder alone (the prospect
  // files, all under Prospects/); opts.not: at the top, never these (the
  // client files are never under Prospects/).
  function skipper(opts) {
    const only = opts && opts.only ? String(opts.only).toLowerCase() : '';
    const not = ((opts && opts.not) || []).map(n => String(n).toLowerCase());
    return (name, folder, depth) => {
      const n = String(name).toLowerCase();
      if (skipDir(name)) return true;
      if (depth === 0) return TOOL_TOP.includes(n) || not.includes(n) || (!!only && n !== only);
      return TOOL_BELOW.includes(n);
    };
  }

  // Every file under the clients folder (or `root`) whose name passes `want`:
  // [{ name, path, handle, dir, folder }]. `path` is relative to the clients
  // folder ("Acme/acme.client.json"), `folder` is its folder's path ("" at
  // the top), `dir` that folder's handle. `opts`: see skipper().
  // A folder in OneDrive or Google Drive answers for its whole tree at once
  // (js/cloudfolder.js tree()); a folder on this computer is read folder by
  // folder, a few at a time.
  // the same order every time, whichever folder answered first
  const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  async function walk(want, root, opts) {
    const top = root || requireDir(), skip = skipper(opts);
    if (typeof top.tree === 'function') {
      let all = null;
      try { all = await top.tree({ depth: MAX_DEPTH, skip }); } catch (e) {
        // the provider's own refusals are the caller's to show; anything else falls back to the folder-by-folder read
        if (e && (e.code || e.status || e.name === 'NotFoundError')) throw e;
      }
      if (all) return all.filter(f => want(f.name)).map(f => ({ name: f.name, path: f.path, handle: f.handle, dir: f.dir, folder: f.folder })).sort(byPath);
    }
    const out = [];
    let busy = 0;
    const waiting = [];
    const turn = () => (busy < AT_ONCE ? (busy++, Promise.resolve()) : new Promise(go => waiting.push(go)));
    const done = () => { const go = waiting.shift(); if (go) go(); else busy--; };
    async function visit(dir, folder, depth) {
      const below = [];
      await turn();
      try {
        for await (const entry of dir.values()) {
          if (entry.kind === 'directory') {
            if (depth < MAX_DEPTH && !skip(entry.name, folder, depth)) below.push([entry, folder ? folder + '/' + entry.name : entry.name]);
          } else if (want(entry.name)) {
            out.push({ name: entry.name, path: folder ? folder + '/' + entry.name : entry.name, handle: entry, dir, folder });
          }
        }
      } finally { done(); }
      await Promise.all(below.map(([d, f]) => visit(d, f, depth + 1)));
    }
    await visit(top, '', 0);
    return out.sort(byPath);
  }

  // Every client file in the folder and its subfolders (not the archive),
  // newest first, with the files that could not be read listed apart so
  // nothing is hidden. Each entry: { fileName (its path), handle, doc, dir,
  // folder }. ConsultCastAI's practice file (sessions with no client), at the
  // top of the folder, is not a client: it comes back on its own as
  // `practice` (or null).
  const isClientFile = n => n.toLowerCase().endsWith(EXT);
  const NOT_PROSPECTS = { not: [PROSPECTS_DIR] };
  const ONLY_PROSPECTS = { only: PROSPECTS_DIR };
  // The files read, a few at a time: [{ f, doc }] or [{ f, error }], in the walk's order.
  const readAll = files => each(files, async f => {
    try { return { f, doc: await readHandle(f.handle, true) }; } catch (e) { return { f, error: e }; }
  });
  async function list() {
    const clients = [], unreadable = [];
    let practice = null;
    for (const { f, doc, error } of await readAll(await walk(isClientFile, null, NOT_PROSPECTS))) {
      if (error) { unreadable.push({ fileName: f.path, reason: error.code || 'unreadable' }); continue; }
      const entry = { fileName: f.path, handle: f.handle, doc, dir: f.dir, folder: f.folder };
      if (!f.folder && f.name.toLowerCase() === PRACTICE_FILE) { practice = entry; continue; }
      clients.push(entry);
    }
    clients.sort((a, b) => String(b.doc.updatedAt || '').localeCompare(String(a.doc.updatedAt || '')));
    return { clients, unreadable, practice };
  }

  // The practice file, created the first time: where ConsultCastAI keeps the
  // sessions practised with no client. An entry like open()'s.
  async function openPractice(app) {
    const dir = requireDir();
    return saving(PRACTICE_FILE, async () => {
      const entry = { handle: null };
      let doc = await readForSave(entry, dir, PRACTICE_FILE, h => readHandle(h));
      if (!doc) {
        doc = blank({ name: 'Practice sessions' }, app || 'ccai');
        await writeHandle(entry.handle, doc);
        written(dir, PRACTICE_FILE);
      }
      return { fileName: PRACTICE_FILE, handle: entry.handle, doc, base: clone(doc), dir, folder: '' };
    });
  }
  // A client file as it is on disk now, before it is replaced on purpose (an uploaded newer copy).
  async function readNow(entry) {
    try { return await readHandle(entry.handle); } catch (e) { throw refused(e, entry.fileName); }
  }

  // One client, by id (the `?client=<id>` the suite opens an app with). The
  // entry keeps the file as opened (`base`) for the merge at save time.
  async function open(id) {
    const { clients } = await list();
    const hit = clients.find(c => c.doc.id === id);
    if (!hit) throw new ClientFileError('not_found', 'That client is not in your clients folder.');
    return { fileName: hit.fileName, handle: hit.handle, doc: hit.doc, base: clone(hit.doc), dir: hit.dir, folder: hit.folder };
  }

  // The folder a new client gets: its name as typed, minus what a folder
  // name cannot hold.
  function folderNameFor(name) {
    const s = String(name || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim()
      .replace(/^\.+/, '').slice(0, 80).replace(/[. ]+$/, '');
    return s || 'Client';
  }

  // A new client file holding the shared blocks only. `client` is the
  // client block's fields (at least the name). It goes into a folder named
  // after the client (made, or the one already there), or into `opts.dir`
  // (with `opts.folder`, its path) when given: the migration writes next to
  // the old files.
  const create = (client, app, opts) => saving(slugify(client && client.name) + EXT, () => createNow(client, app, opts));
  async function createNow(client, app, opts) {
    const root = requireDir();
    const doc = blank(client, app);
    let dir = opts && opts.dir, folder = opts && opts.dir ? String(opts.folder || '') : '';
    if (!dir) {
      folder = folderNameFor(doc.client.name);
      dir = await root.getDirectoryHandle(folder, { create: true });
    }
    const fileName = await freeName(dir, slugify(doc.client.name));
    const handle = await dir.getFileHandle(fileName, { create: true });
    await writeHandle(handle, doc);
    return { fileName: folder ? folder + '/' + fileName : fileName, handle, doc, base: clone(doc), dir, folder };
  }

  // A silent save from `app`: re-read the file, merge this app's changes into
  // it, write it back. `opts.keys`: the keys the app manages in its own
  // section (see mergeSection). Returns the saved document; the entry's base
  // moves on so the next save only carries later changes.
  // A file that can't be read in full (or is no longer there) is never written: the save is
  // refused (file_unread, file_damaged, file_newer) and the entry stays as it was.
  const save = (entry, mine, app, opts) => {
    const name = (entry && entry.fileName) || '';
    const label = (entry && entry.doc && entry.doc.client && entry.doc.client.name) || '';      // the client, by name, in the notice
    return saving(name, () => unchanged(name, () => saveNow(entry, mine, app, opts), label));
  };
  async function saveNow(entry, mine, app, opts) {
    if (!entry || !entry.handle) throw new ClientFileError('no_file', 'This client has no file to save to.');
    // a prospect converted meanwhile (in another tab or app) is a client file now: never written as a prospect again
    if (isProspectFile(entry.fileName) && entry.dir) {
      let there;
      try { there = await exists(entry.dir, entry.handle.name); } catch (e) { throw refused(e, entry.fileName); }
      if (!there) await prospectGone(entry);
    }
    const disk = await readNow(entry);
    const doc = merge(disk, entry.base, mine, app, opts);
    await writeHandle(entry.handle, doc, true);
    entry.doc = doc;
    entry.base = clone(doc);
    return doc;
  }

  // ---- prospect files (the suite's LeadGen Hub) ------------------------------------
  // A prospect gets a file the first time the consultant runs a tool on it
  // (Run SEO Audit), so its work is saved before it is a client:
  // `Prospects/<name>/<slug>.prospect.json`, a client file in every way plus
  // a `prospect` block ({ id: its entry in _prospects.json, placeId, since }).
  // An app opens and saves it like a client file (openProspect, save); no
  // client list or count includes it, because list() reads *.client.json only.
  // The suite fills the shared `client` block with what the consultant
  // confirmed: name, industry, website, city and the contact person.
  // Convert (convertProspect) moves it, with every file in its folder, to the
  // client's own folder as `<slug>.client.json`, keeping its id, so the work
  // and the reports come along and nothing is copied twice.

  // Every prospect file in the folder: { prospects, unreadable }, newest first.
  async function listProspects() {
    const prospects = [], unreadable = [];
    for (const { f, doc, error } of await readAll(await walk(isProspectFile, null, ONLY_PROSPECTS))) {
      if (error) unreadable.push({ fileName: f.path, reason: error.code || 'unreadable' });
      else prospects.push({ fileName: f.path, handle: f.handle, doc, dir: f.dir, folder: f.folder });
    }
    prospects.sort((a, b) => String(b.doc.updatedAt || '').localeCompare(String(a.doc.updatedAt || '')));
    return { prospects, unreadable };
  }

  // A prospect that is no longer there: 'prospect_converted' (with the client
  // file's `fileName` and `clientId`) when it became a client, else not_found.
  async function prospectGone(entryOrId) {
    const id = typeof entryOrId === 'string' ? entryOrId : ((entryOrId.base || entryOrId.doc || {}).id || '');
    const { clients } = await list();
    const c = id && clients.find(x => x.doc.id === id);
    if (c) {
      const err = new ClientFileError('prospect_converted', 'This prospect is now a client.');
      err.fileName = c.fileName; err.clientId = c.doc.id;
      throw err;
    }
    throw new ClientFileError('not_found', 'That prospect is not in your clients folder.');
  }

  // One prospect file, by its id (the `?prospect=<id>` the suite opens an app with).
  async function openProspect(id) {
    const { prospects } = await listProspects();
    const hit = prospects.find(p => p.doc.id === id);
    if (!hit) await prospectGone(String(id || ''));
    return { fileName: hit.fileName, handle: hit.handle, doc: hit.doc, base: clone(hit.doc), dir: hit.dir, folder: hit.folder };
  }

  // A new prospect file: `client` is the client block's fields (at least the
  // name), `prospect` { id, placeId } links it to its entry in
  // _prospects.json. Its own folder under Prospects/, a new one per prospect
  // (two prospects with one name never share a folder).
  const createProspect = (client, prospect, app) => saving(slugify(client && client.name) + PROSPECT_EXT, () => createProspectNow(client, prospect, app));
  async function createProspectNow(client, prospect, app) {
    const root = requireDir();
    const doc = blank(client, app);
    const p = isObj(prospect) ? prospect : {};
    doc.prospect = { id: String(p.id || ''), placeId: String(p.placeId || ''), since: doc.updatedAt };
    const top = await root.getDirectoryHandle(PROSPECTS_DIR, { create: true });
    const leaf = folderNameFor(doc.client.name);
    let name = leaf, n = 2;
    while (await dirExists(top, name)) name = `${leaf}-${n++}`;
    const dir = await top.getDirectoryHandle(name, { create: true });
    const fileName = await freeName(dir, slugify(doc.client.name), PROSPECT_EXT);
    const handle = await dir.getFileHandle(fileName, { create: true });
    await writeHandle(handle, doc);
    const folder = PROSPECTS_DIR + '/' + name;
    return { fileName: folder + '/' + fileName, handle, doc, base: clone(doc), dir, folder };
  }

  // Convert: the prospect file becomes `<slug>.client.json` in the client's
  // own folder (made, or the one already there, as create() does), same id,
  // `client` updated with `client` (the name and industry the consultant
  // confirmed) and `prospect.convertedAt` set. The other files in the
  // prospect's own folder (its exported reports) move with it, renamed only
  // if the client folder already has one by that name. The client file is
  // written before anything is removed. `target`: an entry or its fileName.
  const convertProspect = (target, client, app) => saving(typeof target === 'string' ? target : target.fileName, () => convertNow(target, client, app));
  async function convertNow(target, client, app) {
    const root = requireDir();
    const path = typeof target === 'string' ? target : target.fileName;
    const all = await walk(isProspectFile, null, ONLY_PROSPECTS);
    const me = all.find(f => f.path === path);
    if (!me) await prospectGone(typeof target === 'string' ? '' : target);
    const now = new Date().toISOString();
    const doc = clone(await readHandle(me.handle));
    const had = isObj(doc.client) && isObj(doc.client.contactPrefs) ? doc.client.contactPrefs : null;
    doc.client = Object.assign(doc.client, isObj(client) ? clone(client) : {});
    // "No thanks" and Do not contact: set on either side stays set
    if (had) doc.client.contactPrefs = mergeContactPrefs(had, had, isObj(client) && client.contactPrefs, null) || had;
    doc.prospect = Object.assign({}, isObj(doc.prospect) ? doc.prospect : {}, { convertedAt: now });
    doc.updatedAt = now;
    doc.updatedBy = APPS.includes(app) ? app : 'suite';
    const folder = folderNameFor(doc.client.name);
    const dir = await root.getDirectoryHandle(folder, { create: true });
    const fileName = await freeName(dir, slugify(doc.client.name));
    const handle = await dir.getFileHandle(fileName, { create: true });
    await writeHandle(handle, doc);
    // the prospect's own folder: under Prospects/, no other prospect in it or under it
    const own = me.folder.startsWith(PROSPECTS_DIR + '/') &&
      !all.some(f => f !== me && (f.folder === me.folder || f.folder.startsWith(me.folder + '/')));
    await me.dir.removeEntry(me.name);
    if (own) {
      for await (const entry of me.dir.values()) {
        // its Outreach folder joins one the client folder already has, rather than becoming "Outreach-2"
        if (entry.kind === 'directory' && entry.name === 'Outreach' && await dirExists(dir, 'Outreach')) {
          await mergeDir(entry, await dir.getDirectoryHandle('Outreach'));
          continue;
        }
        if (entry.kind === 'directory') {
          let n = entry.name, i = 2;
          while (await dirExists(dir, n)) n = `${entry.name}-${i++}`;
          await copyDir(entry, await dir.getDirectoryHandle(n, { create: true }));
          continue;
        }
        const dot = entry.name.lastIndexOf('.');
        const stem = dot > 0 ? entry.name.slice(0, dot) : entry.name, ext = dot > 0 ? entry.name.slice(dot) : '';
        let n = entry.name, i = 2;
        while (await exists(dir, n)) n = `${stem}-${i++}${ext}`;
        const f = await entry.getFile();
        const data = typeof f.arrayBuffer === 'function' ? await f.arrayBuffer() : await f.text();
        const w = await (await dir.getFileHandle(n, { create: true })).createWritable();
        await w.write(data);
        await w.close();
      }
      const parts = me.folder.split('/');
      const leaf = parts.pop();
      let parent = root;
      for (const p of parts) parent = await parent.getDirectoryHandle(p);
      await parent.removeEntry(leaf, { recursive: true });
    }
    return { fileName: folder + '/' + fileName, handle, doc, base: clone(doc), dir, folder };
  }

  // ---- the consultant's own file (_me.json) ------------------------------------
  const blankBranding = () => ({ logoRef: '', name: '', contactLine: '', email: '', phone: '', website: '', accent: '' });
  function blankMe() {
    return { format: ME_FORMAT, version: VERSION, id: 'me', updatedAt: new Date().toISOString(), tasks: [], focus: {}, notes: {}, calendar: {},
             consultant: { branding: blankBranding() } };
  }
  function normalizeMe(doc) {
    if (!isObj(doc) || doc.format !== ME_FORMAT) throw new ClientFileError('not_me_file', 'This is not the planner file.');
    if (typeof doc.version !== 'number' || doc.version > VERSION) {
      throw new ClientFileError('newer_version', 'This file was saved by a newer version. Update the app to open it.');
    }
    const out = clone(doc);
    if (!Array.isArray(out.tasks)) out.tasks = [];
    ['focus', 'notes', 'calendar'].forEach(k => { if (!isObj(out[k])) out[k] = {}; });
    const c = isObj(out.consultant) ? out.consultant : {};
    out.consultant = Object.assign({}, c, { branding: Object.assign(blankBranding(), isObj(c.branding) ? c.branding : {}) });
    return out;
  }
  async function readMe(handle, kept) {
    return readKept(handle, kept, async f => {
      if (f.size > MAX_FILE_BYTES) throw new ClientFileError('too_large', 'The planner file is too large to open.');
      const text = await f.text();
      let raw;
      try { raw = JSON.parse(text); } catch (e) { throw new ClientFileError('unreadable', 'The planner file could not be read as JSON.'); }
      return normalizeMe(raw);
    });
  }
  // The file as an entry like open()'s; a blank one (not yet written) only when
  // it is confirmed not to be there: it is made by the first save.
  async function openMe() {
    const dir = requireDir();
    let handle, doc;
    try {
      handle = await lookup(dir, ME_FILE);
      doc = handle ? await readMe(handle, true) : blankMe();
    } catch (e) { try { e.fileName = ME_FILE; } catch (x) { /* a frozen error */ } throw e; }
    return { fileName: ME_FILE, handle, doc, base: clone(doc), dir, folder: '' };
  }
  // A silent save with the same rules as a client file: re-read, merge this
  // writer's changes (tasks by id, focus and notes by date, the calendar
  // block three ways), write back. Made the first time.
  // Refused, with nothing written, when the file is there and can't be read in full.
  async function saveMe(entry, mine) {
    const dir = requireDir();
    return saving(ME_FILE, () => unchanged(ME_FILE, () => saveMeNow(entry, mine, dir)));
  }
  async function saveMeNow(entry, mine, dir) {
    const disk = await readForSave(entry, dir, ME_FILE, h => readMe(h));
    const base = entry.base || blankMe();
    const from = disk || clone(base);      // no longer there: made again from all this page has, never from nothing
    const out = clone(from);
    out.tasks = mergeTasks(from.tasks, base.tasks, mine.tasks);
    out.focus = mergeByKey(from.focus, base.focus, mine.focus);
    out.notes = mergeByKey(from.notes, base.notes, mine.notes);
    if (isObj(mine.calendar)) out.calendar = mergeCalendar(from.calendar, base.calendar, mine.calendar);
    // the consultant's branding (the suite's Account page), field by field
    if (isObj(mine.consultant)) out.consultant = mergeFields(from.consultant, base.consultant, mine.consultant, ['branding']);
    out.updatedAt = new Date().toISOString();
    await writeHandle(entry.handle, out, true);
    written(dir, ME_FILE);
    entry.doc = out;
    entry.base = clone(out);
    return out;
  }

  // The branding a report for this client carries (the suite's Branding page,
  // docs/SPEC_Branding.md): the consultant's own, from _me.json, the single
  // source. A client never has a logo of its own; whatever a client file
  // holds under consultant.branding is not used. `doc` is kept so callers
  // need not change; `me` may be missing.
  // { logoRef, name, contactLine, accent, source: 'suite' | 'none' }.
  const LOGO = /^data:image\/(png|jpe?g|gif|webp|svg\+xml);base64,/;
  function branding(me, doc) {
    const pick = (b, source) => ({ logoRef: typeof b.logoRef === 'string' && LOGO.test(b.logoRef) ? b.logoRef : '', name: String(b.name || ''),
      contactLine: String(b.contactLine || ''), accent: /^#[0-9a-f]{6}$/i.test(String(b.accent || '')) ? String(b.accent) : '', source });
    const has = b => !!(b.logoRef || b.name || b.contactLine);
    const suite = isObj(me) && isObj(me.consultant) && isObj(me.consultant.branding) ? me.consultant.branding : {};
    if (has(suite)) return pick(suite, 'suite');
    return pick({}, 'none');
  }

  // Archive: into `archive/` at the top of the clients folder. A client
  // with a folder of its own (no other client file in it or under it) moves
  // with the whole folder, its exported reports included, keeping its path
  // under archive/; a client file on its own moves alone. There is no
  // delete; restoring is moving it back by hand. `target` is an entry from
  // list() or its fileName (path). Returns where it went.
  async function archive(target) {
    const root = requireDir();
    const path = typeof target === 'string' ? target : target.fileName;
    const all = await walk(isClientFile, null, NOT_PROSPECTS);
    const me = all.find(f => f.path === path);
    if (!me) throw new ClientFileError('not_found', 'That client is not in your clients folder.');
    const arch = await root.getDirectoryHandle(ARCHIVE_DIR, { create: true });
    const own = me.folder && !all.some(f => f !== me && (f.folder === me.folder || f.folder.startsWith(me.folder + '/')));
    if (own) {
      const parts = me.folder.split('/');
      const leaf = parts.pop();
      let into = arch, parent = root;
      for (const p of parts) {
        into = await into.getDirectoryHandle(p, { create: true });
        parent = await parent.getDirectoryHandle(p);
      }
      let name = leaf, n = 2;
      while (await dirExists(into, name)) name = `${leaf}-${n++}`;
      await copyDir(me.dir, await into.getDirectoryHandle(name, { create: true }));
      await parent.removeEntry(leaf, { recursive: true });
      return [ARCHIVE_DIR, ...parts, name].join('/');
    }
    const text = await (await me.handle.getFile()).text();
    const stem = me.name.slice(0, -EXT.length);
    const fileName = await freeName(arch, stem);
    const dst = await arch.getFileHandle(fileName, { create: true });
    const w = await dst.createWritable();
    await w.write(text);
    await w.close();
    await me.dir.removeEntry(me.name);
    return ARCHIVE_DIR + '/' + fileName;
  }
  async function dirExists(dir, name) {
    try { await dir.getDirectoryHandle(name); return true; } catch (e) {
      if (gone(e)) return false;
      if (e && e.name === 'TypeMismatchError') return true;      // a file has that name
      throw e;
    }
  }
  // Every file and folder of `src` into `dst`, byte for byte.
  // Copies src into dst, keeping what dst has: a file whose name is taken there gets "-2", "-3"...
  async function mergeDir(src, dst) {
    for await (const entry of src.values()) {
      if (entry.kind === 'directory') { await mergeDir(entry, await dst.getDirectoryHandle(entry.name, { create: true })); continue; }
      const dot = entry.name.lastIndexOf('.');
      const stem = dot > 0 ? entry.name.slice(0, dot) : entry.name, ext = dot > 0 ? entry.name.slice(dot) : '';
      let n = entry.name, i = 2;
      while (await exists(dst, n)) n = `${stem}-${i++}${ext}`;
      const f = await entry.getFile();
      const data = typeof f.arrayBuffer === 'function' ? await f.arrayBuffer() : await f.text();
      const w = await (await dst.getFileHandle(n, { create: true })).createWritable();
      await w.write(data);
      await w.close();
    }
  }
  async function copyDir(src, dst) {
    for await (const entry of src.values()) {
      if (entry.kind === 'directory') {
        await copyDir(entry, await dst.getDirectoryHandle(entry.name, { create: true }));
      } else {
        const f = await entry.getFile();
        const data = typeof f.arrayBuffer === 'function' ? await f.arrayBuffer() : await f.text();
        const w = await (await dst.getFileHandle(entry.name, { create: true })).createWritable();
        await w.write(data);
        await w.close();
      }
    }
  }

  // ---- one-file mode (no folder access) ----------------------------------

  // Pick one client file. Resolves to an entry without a handle, or null.
  function openOneFile() {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.onchange = async () => {
        const f = input.files && input.files[0];
        if (!f) { resolve(null); return; }
        try {
          const doc = parse(await f.text());
          resolve({ fileName: f.name, handle: null, doc, base: clone(doc), oneFile: true });
        } catch (e) { reject(e); }
      };
      input.click();
    });
  }
  // Save in one-file mode: the merge runs against the file as opened, and the
  // result downloads under the same name.
  function downloadOneFile(entry, mine, app, opts) {
    const doc = merge(entry.base, entry.base, mine, app, opts);
    const url = URL.createObjectURL(new Blob([serialize(doc)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = entry.fileName || slugify(doc.client.name) + EXT;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    entry.doc = doc; entry.base = clone(doc);
    return doc;
  }

  return {
    FORMAT, VERSION, EXT, ARCHIVE_DIR, PRACTICE_FILE, ME_FILE, PROSPECT_EXT, PROSPECTS_DIR, isProspectFile, APPS, SECTION_APPS, STAGES, LIFECYCLE_FLAGS, LIFECYCLE_DATES,
    ClientFileError, newId, slugify, nameKey, blank, normalize, parse, serialize, merge, mergeFields, mergeSection, mergeCalendar, mergeMeetings, mergeTasks,
    mergeContacts, mergeContactPrefs, mergeDeals, unmarkContactPrefs, PREF_FLAGS,
    hasFolderAccess, restore, reconnect, pick, pickLocal, useFolder, folderName, inCloud, cloudFailed, cloudProblem: () => CLOUD_PROBLEM, walk, folderNameFor, list, open, openPractice, openMe, saveMe, branding, create, save, archive,
    listProspects, openProspect, createProspect, convertProspect,
    lookup, readForSave, written, saving, readNow, unchanged, writable,
    openOneFile, downloadOneFile,
    // signing out: what js/cloudfolder.js kept of the folder in this browser goes
    forgetKept: async () => { if (cloud() && typeof CloudFolder.forgetKept === 'function') await CloudFolder.forgetKept(); },
  };
})();
if (typeof module !== 'undefined') module.exports = ClientFile;
