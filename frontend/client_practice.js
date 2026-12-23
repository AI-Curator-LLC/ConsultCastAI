/* =====================================================================
   THE UNIFIED CLIENT FILE in ConsultCastAI (the suite's
   docs/CLIENT_FILE.md). The consultant picks which client a practice
   session is for (or none); when the session ends, its debrief and final
   scores go into that client's file in the clients folder, in the `ccai`
   section:

     ccai.sessions: [{ id, persona, scenario, createdAt, durationSec,
                       scores: { pressure, trust, specificity }, debrief }]

   and lifecycle.lastPracticeSession. A session with no client goes into
   _practice.client.json. The transcript never leaves the server (its own
   retention rules apply there). clientfile.js is the suite's shared
   module, copied unchanged.

   The client comes preselected when the suite opens this app for a client
   (?client=<id>, kept for the tab so it survives signing in). A prospect
   too (the suite's LeadGen Hub, ?prospect=<id>): the picker lists the
   prospect files under Prospects/ after the clients, and a session for one
   goes into its prospect file the same way, so it stays with it when it
   becomes a client (the suite's convertProspect keeps the file whole). A
   prospect made a client meanwhile is written to its client file. Plain
   script, loaded before the page's module; the module calls
   CcaiClientFile.record() once a debrief is shown.

   A file that is there but can't be read in full is never written over
   (clientfile.js refuses the save), and a client whose file can't be read
   is never taken for one that isn't there: only a folder that was read in
   full may say a client is gone. Every save that doesn't happen is said
   under the debrief, in the suite's words, and the debrief waits on the
   page with Try again.
   ===================================================================== */
(function(){
  const PICK_KEY = 'consultcastai_client';   // sessionStorage: the client chosen in this tab
  // folder: 'ready' | 'choose' | 'reconnect' | 'unreachable' (there, but not opened just now) | 'unsupported' | 'cloud'
  // unreadable: the files the last listing could not read in full; partial: a listing that failed
  const S = { folder: 'none', clients: [], prospects: [], unreadable: [], partial: false, pending: null };
  // the picked value: a client file's id, or PROSPECT + a prospect file's id
  const PROSPECT = 'prospect:';
  const isProspectPick = v => String(v || '').startsWith(PROSPECT);

  const $ = id => document.getElementById(id);
  const arr = v => (Array.isArray(v) ? v : []);
  function el(tag, cls, text){
    const n = document.createElement(tag);
    if(cls) n.className = cls;
    if(text != null) n.textContent = text;
    return n;
  }
  // ---- what is said when a file can't be read or saved (the suite's own words) ------------
  const PRACTICE_FILE = '_practice.client.json';
  const isPractice = f => String(f || '').split('/').pop().toLowerCase() === PRACTICE_FILE;
  function what(files){
    files = [].concat(files || []).filter(Boolean);
    if(!files.length) return 'your clients folder';
    if(files.length === 1) return isPractice(files[0]) ? 'your practice sessions file (' + PRACTICE_FILE + ')' : 'the file ' + files[0];
    return 'the files ' + files.join(', ');
  }
  const RENAME = 'If this keeps happening, put back an older version or a backup copy of the file. If you have neither, rename the file (do not delete it) and reload this page';
  const TEXT = {
    unread: w => 'Not saved. ConsultCastAI could not reach ' + w + ' just now. Check your connection and your clients folder, then try again.',
    damaged: (w, practice) => 'Not saved. ConsultCastAI could not read all of ' + w + ', so it did not write over it. Try again. ' + RENAME
      + (practice ? ': ConsultCastAI starts a new, empty one.' : '.'),
    newer: w => 'Not saved. A newer version of the suite saved ' + w + '. Reload this page and try again.',
    // the file changed somewhere else while it was saved, 3 times (only if unchanged, the suite's step 0): the client by name
    busy: name => 'Not saved. ' + name + ' changed somewhere else at the same moment. Your changes are still here.',
    open: w => 'ConsultCastAI could not open ' + w + ' just now, so what is in it is not shown here. Nothing was changed. Reload this page to try again.',
    openDamaged: w => 'ConsultCastAI could not read all of ' + w + ', so what is in it is not shown here. Nothing was changed. Reload this page. '
      + 'If this keeps happening, put back an older version or a backup copy of the file. If you have neither, rename the file (do not delete it) and reload.',
  };
  // a file read that failed because the file itself is damaged (empty, half a file, not JSON, not a client file)
  const DAMAGED = /^(unreadable|not_|no_id|too_large)/;
  const damagedReason = r => DAMAGED.test(String(r || '')) && r !== 'not_connected';
  // the folder itself can't be used until it is chosen or allowed again
  const needsFolder = e => !!e && (['no_folder', 'not_connected', 'no_files', 'no_access'].includes(e.code) || e.name === 'NotAllowedError' || e.name === 'SecurityError');
  // Why a save didn't happen, in words: e is clientfile.js's refusal (file_unread, file_damaged,
  // file_newer, with fileName) or anything else that stopped it (the folder not reached).
  function notSaved(e){
    const file = e && e.fileName;
    if(e && e.why === 'damaged') return TEXT.damaged(what(file), isPractice(file));
    if(e && e.why === 'newer') return TEXT.newer(what(file));
    if(e && e.why === 'busy') return TEXT.busy(String(e.label || String(file || '').split('/').slice(-2, -1)[0] || 'Your practice sessions'));
    if(e && e.code === 'file_not_opened') return damagedReason(e.reason) ? TEXT.damaged(what(e.files), e.files.length === 1 && isPractice(e.files[0])) : TEXT.unread(what(e.files));
    return TEXT.unread(what(file));
  }
  // The client's (or prospect's) file was not found in a listing that could not read every
  // file: it may be one of those. Never taken for "not there".
  function notOpened(files){
    const err = new Error('The client file could not be opened.');
    err.code = 'file_not_opened';
    err.files = files.map(f => f.fileName);
    err.reason = files.every(f => damagedReason(f.reason)) ? 'unreadable' : 'unread';
    return err;
  }
  // The listing of every client (and prospect) file, and whether it was read in full.
  async function listAll(withProspects){
    const l = await ClientFile.list();
    let unreadable = (l.unreadable || []).slice();
    if(withProspects) unreadable = unreadable.concat((await ClientFile.listProspects()).unreadable || []);
    return sortOut(unreadable);
  }
  // list() says 'unreadable' both for a damaged file and for one that could not be read at all
  // (a folder on this computer gives no reason then): each is tried once more to tell which.
  async function sortOut(unreadable){
    if(!unreadable.some(f => f.reason === 'unreadable')) return unreadable;
    const unread = f => Object.assign({}, f, { reason: 'unread' });
    let files;
    try{ files = await ClientFile.walk(() => true); }catch(_){ return unreadable.map(f => f.reason === 'unreadable' ? unread(f) : f); }
    return Promise.all(unreadable.map(async f => {
      if(f.reason !== 'unreadable') return f;
      const hit = files.find(x => x.path === f.fileName);
      try{ if(hit) await hit.handle.getFile(); return f; }catch(_){ return unread(f); }
    }));
  }

  function chosen(){ try{ return sessionStorage.getItem(PICK_KEY) || ''; }catch(_){ return ''; } }
  function choose(id){ try{ if(id) sessionStorage.setItem(PICK_KEY, id); else sessionStorage.removeItem(PICK_KEY); }catch(_){} }

  // ?client=<id>&step=... (or ?prospect=<id>) from the suite: remembered for
  // this tab, then taken out of the address bar
  (function fromAddress(){
    const q = new URLSearchParams(location.search);
    if(!q.get('client') && !q.get('prospect')) return;
    choose(q.get('client') || PROSPECT + q.get('prospect'));
    q.delete('client'); q.delete('prospect'); q.delete('step');
    try{ history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash); }catch(_){}
  })();

  // ---- the picker on the setup panel -----------------------------------------
  function render(){
    const sel = $('ccaiClientSelect'), btn = $('ccaiFolderBtn'), note = $('ccaiClientNote');
    if(!sel) return;
    const want = chosen();
    sel.replaceChildren(el('option', null, 'No client: practice only'));
    sel.firstChild.value = '';
    const opt = (text, value) => { const o = el('option', null, text); o.value = value; return o; };
    const clients = S.clients.map(c => opt(c.doc.client.name || c.fileName, c.doc.id));
    if(S.prospects.length){
      const cg = el('optgroup'); cg.label = 'Clients'; cg.append(...clients);
      const pg = el('optgroup'); pg.label = 'Prospects';
      pg.append(...S.prospects.map(p => opt(p.doc.client.name || p.fileName, PROSPECT + p.doc.id)));
      if(clients.length) sel.append(cg);
      sel.append(pg);
    }else{
      sel.append(...clients);
    }
    const known = v => [...sel.options].some(o => o.value && o.value === v);
    // the client picked is not in the folder: forgotten only when every file was read; a client
    // whose file could not be read stays picked, and its debrief waits until the file opens
    let missing = false;
    if(want && !known(want) && S.folder === 'ready'){
      if(S.unreadable.length || S.partial){
        missing = true;
        const o = opt(isProspectPick(want) ? 'Prospect file could not be opened' : 'Client file could not be opened', want);
        sel.append(o);
      }else{
        choose('');
      }
    }
    sel.value = known(want) ? want : '';
    // the closed select shows a prospect as one (the options are made anew on each render)
    const picked = sel.selectedOptions[0];
    if(picked && isProspectPick(picked.value) && !missing) picked.textContent += ' (prospect)';
    sel.disabled = S.folder !== 'ready';
    btn.hidden = S.folder === 'unsupported';
    btn.textContent = S.folder === 'ready' ? 'Change folder' : S.folder === 'reconnect' ? 'Reconnect folder'
      : S.folder === 'unreachable' ? 'Try again' : 'Choose clients folder';
    const unread = S.unreadable.filter(f => !damagedReason(f.reason)), damaged = S.unreadable.filter(f => damagedReason(f.reason));
    note.textContent = S.folder === 'unreachable' ? TEXT.open(what([]))
      : S.folder === 'ready' && missing
      ? (damaged.length && !unread.length ? TEXT.openDamaged(what(damaged.map(f => f.fileName))) : TEXT.open(what(S.unreadable.map(f => f.fileName))))
      : S.folder === 'ready'
      ? (isProspectPick(sel.value) ? 'The debrief and scores go into this prospect’s file, and stay with it when it becomes a client.'
        : sel.value ? 'The debrief and scores go into this client’s file.' : 'The debrief and scores go into your practice file.')
      : S.folder === 'reconnect' ? 'Reconnect your clients folder to keep debriefs in your client files.'
      : S.folder === 'unsupported' ? 'This browser cannot open your clients folder. Use Chrome or Edge to keep debriefs in your client files.'
      : 'Choose the folder where you keep your client files to keep each debrief with its client.';
  }
  // Reading the folder writes nothing. A listing that fails leaves the pick as it was and says so.
  async function load(){
    S.folder = ClientFile.hasFolderAccess() ? await ClientFile.restore().catch(() => 'choose') : 'unsupported';
    S.clients = []; S.prospects = []; S.unreadable = []; S.partial = false;
    if(S.folder === 'ready'){
      try{
        const l = await ClientFile.list();
        S.clients = l.clients; S.unreadable = await sortOut((l.unreadable || []).slice());
      }catch(e){ S.folder = needsFolder(e) ? 'reconnect' : 'unreachable'; }
      if(S.folder === 'ready'){
        try{
          const l = await ClientFile.listProspects();
          S.prospects = l.prospects; S.unreadable = S.unreadable.concat(await sortOut(l.unreadable || []));
        }catch(_){ S.prospects = []; S.partial = true; }
      }
    }
    render();
  }
  async function ensureFolder(pickAnother){
    if(!pickAnother && S.folder === 'unreachable') return (await ClientFile.restore()) === 'ready';     // the same folder, read again
    let st = pickAnother ? await ClientFile.pick() : await ClientFile.restore();
    if(st === 'reconnect') st = await ClientFile.reconnect();
    if(st === 'choose') st = await ClientFile.pick();
    return st === 'ready';
  }
  function mount(){
    const block = $('setupBlock');
    if(!block || $('ccaiClientSelect')) return;
    const field = el('div', 'field ccai-client');
    const label = el('label', 'field-label', 'Client');
    label.htmlFor = 'ccaiClientSelect';
    const row = el('div', 'ccai-client-row');
    const sel = el('select');
    sel.id = 'ccaiClientSelect';
    const btn = el('button', 'btn ghost small', 'Choose clients folder');
    btn.type = 'button';
    btn.id = 'ccaiFolderBtn';
    row.append(sel, btn);
    const note = el('div', 'ccai-client-note');
    note.id = 'ccaiClientNote';
    field.append(label, row, note);
    block.insertBefore(field, block.firstChild);
    sel.addEventListener('change', () => { choose(sel.value); render(); });
    btn.addEventListener('click', async () => {
      try{ await ensureFolder(S.folder === 'ready'); }catch(_){}
      await load();
    });
    load();
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();

  // ---- after the debrief: into the client file ----------------------------------
  function iso(s){
    if(!s) return new Date().toISOString();
    const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + 'Z');   // the server writes UTC without a zone
    return isNaN(d) ? new Date().toISOString() : d.toISOString();
  }
  function noteBox(){
    let n = $('ccaiFileNote');
    if(!n){
      n = el('div', 'ccai-file-note');
      n.id = 'ccaiFileNote';
      n.setAttribute('role', 'status');
      const anchor = $('debriefText');
      if(anchor) anchor.parentNode.insertBefore(n, anchor.nextSibling);
    }
    return n;
  }
  function say(text, action){
    const n = noteBox();
    n.replaceChildren(el('span', null, text));
    if(action){
      const b = el('button', 'btn ghost small', action.label);
      b.type = 'button';
      b.addEventListener('click', action.run);
      n.append(b);
    }
    n.hidden = false;
  }
  // The client's (or prospect's) file, or the practice file. "Not found" stands only when the
  // folder was read in full; otherwise the file could not be opened, and nothing is written.
  async function opened(id, prospect){
    const open = () => prospect ? ClientFile.openProspect(id.slice(PROSPECT.length)) : ClientFile.open(id);
    try{
      return await open();
    }catch(e){
      if(e && e.code === 'not_found'){
        const unreadable = await listAll(prospect);
        if(unreadable.length) throw notOpened(unreadable);
        // the folder read anew, every file in full (a damaged kept copy dropped): asked once more
        return open();
      }
      throw e;
    }
  }
  async function write(rec){
    const id = rec.clientId, prospect = isProspectPick(id);
    const entry = id ? await opened(id, prospect) : await ClientFile.openPractice('ccai');
    const had = arr((entry.doc.ccai || {}).sessions).filter(s => s && s.id !== rec.session.id);
    await ClientFile.save(entry, { ccai: { sessions: had.concat([rec.session]) }, lifecycle: { lastPracticeSession: rec.session.createdAt } },
                          'ccai', { keys: ['sessions'] });
    if(!id) return null;
    const name = entry.doc.client.name || (prospect ? 'the prospect' : 'the client');
    return 'Saved to ' + name + (prospect ? '’s prospect file.' : '’s client file.');
  }
  async function flush(){
    const rec = S.pending;
    if(!rec) return;
    try{
      const saved = await write(rec);
      S.pending = null;
      say(saved || 'Saved to your practice file (no client).');
    }catch(e){
      // the prospect became a client meanwhile: its client file (same id) takes the session
      if(e && e.code === 'prospect_converted' && e.clientId){
        rec.clientId = e.clientId;
        choose(e.clientId);
        load();
        return flush();
      }
      // the folder was read in full and the client is not in it: the practice file takes it
      if(e && e.code === 'not_found'){
        rec.clientId = '';
        choose('');
        return flush();
      }
      // nothing was written; the debrief waits here until the file can be read
      if(needsFolder(e)){
        S.folder = 'reconnect';
        say('This debrief is not in a client file yet: the clients folder could not be opened.', { label: 'Reconnect folder', run: retry });
        return;
      }
      say(notSaved(e), { label: 'Try again', run: again });
    }
  }
  // Try again after a save that didn't happen: the same debrief, the folder read anew.
  async function again(){
    if(S.folder !== 'ready'){ return retry(); }
    await flush();
    load();
  }
  async function retry(){
    try{ if(!await ensureFolder(false)) return; }catch(_){ return; }
    S.folder = 'ready';
    await flush();
    load();
  }

  window.CcaiClientFile = {
    // res: the /sessions/{id}/end response; extra: what the page knows
    // (persona, scenario) when the server did not say
    record(res, extra){
      extra = extra || {};
      if(!res || !res.session_id) return;
      const session = {
        id: res.session_id,
        persona: res.persona_name || extra.persona || '',
        scenario: res.scenario_title || extra.scenario || '',
        createdAt: iso(res.created_at),
        durationSec: Math.max(0, Math.round(Number(res.duration_sec) || 0)),
        scores: { pressure: res.pressure ?? null, trust: res.trust ?? null, specificity: res.specificity ?? null },
        debrief: String(res.debrief || ''),
      };
      S.pending = { clientId: chosen(), session };
      if(!ClientFile.hasFolderAccess()){
        say('This browser cannot open your clients folder, so this debrief stays in Debrief History only.');
        return;
      }
      if(S.folder === 'ready') return flush();
      if(S.folder === 'unreachable'){ say(TEXT.unread(what([])), { label: 'Try again', run: retry }); return; }
      say('Keep this debrief in your client files?', { label: S.folder === 'reconnect' ? 'Reconnect folder' : 'Choose clients folder', run: retry });
    },
  };
})();
