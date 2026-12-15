/* Ajr shared data layer.
   With config.js filled in, reports, replies and accounts live in Supabase and update live for everyone.
   Without it, everything is kept in this browser (localStorage), and other tabs of the same site update live,
   which is enough to rehearse the demo on one laptop. */
(function () {
  const cfg = window.AJR_CONFIG || {};
  const STS = { unpaid: 1, late: 1, ontime: 1 };
  const norm = n => String(n || '').toLowerCase().replace(/[.,'’"()]/g, ' ')
    .replace(/\b(llc|l l c|fze|fzco|co|company|ltd|est|establishment)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const okRep = r => r && typeof r.emp === 'string' && r.emp.trim() && r.emp.length <= 80 && /^\d{4}-\d{2}$/.test(r.month) &&
    STS[r.status] && typeof r.days === 'number' && r.days >= 0 && r.days <= 365 &&
    (r.area == null || (typeof r.area === 'string' && r.area.length <= 40)) &&
    (r.sector == null || (typeof r.sector === 'string' && r.sector.length <= 40)) &&
    (r.happy == null || typeof r.happy === 'boolean');
  const clean = r => ({ emp: String(r.emp).trim().slice(0, 80), month: r.month, status: r.status, days: Math.round(r.days),
    area: r.area ? String(r.area).slice(0, 40) : null, sector: r.sector ? String(r.sector).slice(0, 40) : null,
    happy: typeof r.happy === 'boolean' ? r.happy : null });
  const rd = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d } catch (e) { return d } };
  const wr = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch (e) { } };
  const sha = async s => { try { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('') } catch (e) { return s } };

  const live = !!(cfg.supabaseUrl && cfg.supabaseKey && window.supabase && window.supabase.createClient);
  const sb = live ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey) : null;
  const A = { mode: live ? 'supabase' : 'local', norm, okRep };

  /* ---------- reports ---------- */
  A.watchReports = cb => {
    if (!live) {
      const send = () => cb(rd('ajr.live.reports', []).filter(okRep));
      send(); addEventListener('storage', e => { if (e.key === 'ajr.live.reports') send() });
      A._localReports = send; return;
    }
    let t;
    const base = 'emp,month,status,days,area,sector'; let cols = base + ',happy';
    const load = async () => {
      const out = []; let from = 0;
      for (;;) {
        const { data, error } = await sb.from('payreports').select(cols).order('id').range(from, from + 999);
        if (error && cols !== base && /happy/.test(error.message || '')) { cols = base; continue }
        if (error) { cb(null, error); return }
        out.push(...data); if (data.length < 1000) break; from += 1000;
      }
      cb(out.filter(okRep));
    };
    load();
    sb.channel('payreports').on('postgres_changes', { event: '*', schema: 'public', table: 'payreports' }, () => { clearTimeout(t); t = setTimeout(load, 250) }).subscribe();
    setInterval(load, 60000);
  };
  A.addReport = async r => {
    if (!okRep(r)) throw new Error('bad report');
    const rec = clean(r);
    if (!live) { const l = rd('ajr.live.reports', []); l.push(rec); wr('ajr.live.reports', l); A._localReports && A._localReports(); return }
    let { error } = await sb.from('payreports').insert({ ...rec, emp_key: norm(rec.emp) });
    if (error && /happy/.test(error.message || '')) { const { happy, ...old } = rec; ({ error } = await sb.from('payreports').insert({ ...old, emp_key: norm(rec.emp) })) }
    if (error) throw error;
  };

  /* ---------- employer replies to alarms (key: company key | month) ---------- */
  A.watchReplies = cb => {
    if (!live) {
      const send = () => cb(rd('ajr.live.replies', {}));
      send(); addEventListener('storage', e => { if (e.key === 'ajr.live.replies') send() });
      A._localReplies = send; return;
    }
    const load = async () => {
      const { data, error } = await sb.from('replies').select('emp_key,month,pay_date,msg,done,updated_at');
      if (error) { cb(null, error); return }
      const o = {}; for (const x of data) o[x.emp_key + '|' + x.month] = { date: x.pay_date, msg: x.msg, done: x.done, when: new Date(x.updated_at).toLocaleDateString('en', { day: 'numeric', month: 'short' }) };
      cb(o);
    };
    load();
    sb.channel('replies').on('postgres_changes', { event: '*', schema: 'public', table: 'replies' }, load).subscribe();
  };
  A.setReply = async (empKey, month, v) => {
    if (!live) { const o = rd('ajr.live.replies', {}); o[empKey + '|' + month] = { ...v, when: new Date().toLocaleDateString('en', { day: 'numeric', month: 'short' }) }; wr('ajr.live.replies', o); A._localReplies && A._localReplies(); return }
    const { error } = await sb.from('replies').upsert({ emp_key: empKey, month, pay_date: v.date, msg: v.msg, done: !!v.done, updated_at: new Date().toISOString() });
    if (error) throw error;
  };

  /* ---------- Happy Place to Work tag ----------
     Earned only from workers' own anonymous reports, over the company's latest 3 months with reports:
     at least 85% paid on time in each of those months (months need 3+ reports), no late pay alarm (5+ late reports in a month),
     at least 8 reports in all, and at least 75% of the workers who answered say they would recommend the company. */
  A.HAPPY_RULES = ['85% or more paid on time in each of the last 3 months', 'No late pay alarm in those months', 'At least 75% of workers would recommend it', 'At least 8 worker reports'];
  A.happy = list => {
    const ms = [...new Set(list.map(r => r.month))].sort().slice(-3), L = list.filter(r => ms.includes(r.month));
    const by = m => L.filter(r => r.month === m), late = r => r.status !== 'ontime';
    const ontime = ms.length > 0 && ms.every(m => { const l = by(m); return l.length < 3 || l.filter(r => !late(r)).length / l.length >= .85 }) && ms.some(m => by(m).length >= 3);
    const noAlarm = ms.every(m => by(m).filter(late).length < 5);
    const ans = L.filter(r => typeof r.happy === 'boolean'), rec = ans.length >= 3 ? ans.filter(r => r.happy).length / ans.length : null;
    const checks = [ontime, noAlarm, rec != null && rec >= .75, L.length >= 8];
    return { ok: checks.every(Boolean), checks, rec, n: L.length, answered: ans.length };
  };

  /* ---------- jobs and applications ---------- */
  // job: {id, emp_key, company, title, sector, area, salary, housing, positions, details, open}
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const localWatch = (key, cb, def) => { const send = () => cb(rd(key, def)); send(); addEventListener('storage', e => { if (e.key === key) send() }); return send };
  A.watchJobs = cb => {
    if (!live) { A._localJobs = localWatch('ajr.live.jobs', cb, []); return }
    const load = async () => { const { data, error } = await sb.from('jobs').select('*').order('created_at', { ascending: false }); cb(error ? null : data, error) };
    load(); sb.channel('jobs').on('postgres_changes', { event: '*', schema: 'public', table: 'jobs' }, load).subscribe();
  };
  A.saveJob = async j => {
    const rec = { emp_key: j.emp_key, company: String(j.company).slice(0, 80), title: String(j.title).slice(0, 80), sector: j.sector || null, area: j.area ? String(j.area).slice(0, 40) : null,
      salary: Math.max(0, Math.round(+j.salary || 0)), housing: !!j.housing, positions: Math.max(1, Math.min(500, Math.round(+j.positions || 1))), details: j.details ? String(j.details).slice(0, 400) : null, open: j.open !== false };
    if (!live) { const l = rd('ajr.live.jobs', []); if (j.id) { const i = l.findIndex(x => x.id === j.id); if (i >= 0) l[i] = { ...l[i], ...rec } } else l.unshift({ ...rec, id: uid(), created_at: new Date().toISOString() }); wr('ajr.live.jobs', l); A._localJobs && A._localJobs(); return }
    const q = j.id ? sb.from('jobs').update(rec).eq('id', j.id) : sb.from('jobs').insert(rec);
    const { error } = await q; if (error) throw error;
  };
  A.apply = async (job, a) => {
    const rec = { job_id: job.id, emp_key: job.emp_key, name: String(a.name).trim().slice(0, 60), phone: String(a.phone).trim().slice(0, 20), langs: a.langs ? String(a.langs).slice(0, 60) : null, experience: a.experience ? String(a.experience).slice(0, 200) : null, status: 'new', ...(a.worker_id ? { worker_id: a.worker_id } : {}) };
    if (!rec.name || !/^[+\d][\d\s-]{6,19}$/.test(rec.phone)) throw new Error('Enter your name and a phone number.');
    if (!live) { const l = rd('ajr.live.apps', []); l.push({ ...rec, id: uid(), created_at: new Date().toISOString() }); wr('ajr.live.apps', l); A._localApps && A._localApps(); return }
    const { error } = await sb.from('applications').insert(rec); if (error) throw error;
  };
  A.watchApplications = (empKey, cb) => {
    if (!live) { A._localApps = localWatch('ajr.live.apps', l => cb(l.filter(x => x.emp_key === empKey)), []); return }
    const load = async () => { const { data, error } = await sb.from('applications').select('*').eq('emp_key', empKey).order('created_at', { ascending: false }); cb(error ? null : data, error) };
    load(); sb.channel('applications').on('postgres_changes', { event: '*', schema: 'public', table: 'applications' }, load).subscribe();
  };
  A.setApplication = async (id, status) => {
    if (!live) { const l = rd('ajr.live.apps', []); const x = l.find(y => y.id === id); if (x) { x.status = status; x.updated_at = new Date().toISOString() } wr('ajr.live.apps', l); A._localApps && A._localApps(); return }
    const { error } = await sb.from('applications').update({ status, updated_at: new Date().toISOString() }).eq('id', id); if (error) throw error;
  };

  /* ---------- accounts ---------- */
  // profile: {kind:'emp'|'par', name, licence?, role?, emp_key?, mail}
  A.signUp = async ({ mail, password, kind, name, licence, role, invite }) => {
    const prof = { kind, name: String(name).trim().slice(0, 80), licence: licence || null, role: role || null, emp_key: kind === 'emp' ? norm(name) : null };
    if (!live) {
      const acc = rd('ajr.live.accounts', {}), k = mail.toLowerCase();
      if (acc[k]) throw new Error('An account with this email already exists. Sign in instead.');
      if (kind === 'par' && invite !== (cfg.partnerInvite || 'AJR-PARTNER') && invite !== 'AJR-TEAM') throw new Error('That invite code is not right.');
      acc[k] = { ...prof, mail: k, uid: 'u' + uid(), team: kind === 'par' && invite === 'AJR-TEAM', pw: await sha(k + '|' + password) }; wr('ajr.live.accounts', acc);
      wr('ajr.live.me', k); const { pw, ...p } = acc[k]; return p;
    }
    const { data, error } = await sb.auth.signUp({ email: mail, password, options: { data: { ...prof, invite: invite || null } } });
    if (error) throw error;
    if (!data.session) return { pending: true };
    return A.me();
  };
  A.signIn = async (mail, password) => {
    if (!live) {
      const a = rd('ajr.live.accounts', {})[mail.toLowerCase()];
      if (!a || a.pw !== await sha(mail.toLowerCase() + '|' + password)) throw new Error('Wrong email or password.');
      wr('ajr.live.me', mail.toLowerCase()); const { pw, ...p } = a; return p;
    }
    const { error } = await sb.auth.signInWithPassword({ email: mail, password });
    if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Wrong email or password.' : error.message);
    return A.me();
  };
  A.me = async () => {
    if (!live) { const k = rd('ajr.live.me', null), a = k && rd('ajr.live.accounts', {})[k]; if (!a) return null; const { pw, ...p } = a; return p }
    const { data } = await sb.auth.getSession(); const s = data && data.session;
    if (!s) return null;
    const { data: p } = await sb.from('accounts').select('kind,name,licence,role,emp_key,team').eq('user_id', s.user.id).maybeSingle();
    return p ? { ...p, mail: s.user.email, uid: s.user.id } : null;
  };
  A.signOut = async () => { if (live) await sb.auth.signOut(); else { try { localStorage.removeItem('ajr.live.me') } catch (e) { } } };
  const myId = async () => { const m = await A.me(); if (!m) throw new Error('Sign in first.'); return m.uid };

  /* ---------- worker profiles, CVs and certificates ---------- */
  const PF = ['name', 'phone', 'nationality', 'langs', 'pref_lang', 'skills', 'quals', 'experience', 'pref_jobs', 'area', 'cv_path', 'visible'];
  const LIM = { name: 60, phone: 20, nationality: 40, langs: 80, pref_lang: 10, skills: 300, quals: 300, experience: 1200, pref_jobs: 200, area: 40 };
  A.myProfile = async () => {
    const id = await myId();
    if (!live) return (rd('ajr.live.profiles', {})[id]) || null;
    const { data, error } = await sb.from('worker_profiles').select('*').eq('user_id', id).maybeSingle(); if (error) throw error; return data;
  };
  A.saveProfile = async p => {
    const id = await myId(), rec = {};
    for (const k of PF) if (k in p) rec[k] = k === 'visible' ? p[k] !== false : (p[k] == null ? null : String(p[k]).slice(0, LIM[k] || 300));
    rec.updated_at = new Date().toISOString();
    if (!live) { const o = rd('ajr.live.profiles', {}); o[id] = { ...(o[id] || {}), ...rec, user_id: id }; wr('ajr.live.profiles', o); return }
    const { error } = await sb.from('worker_profiles').upsert({ ...rec, user_id: id }); if (error) throw error;
  };
  A.uploadCV = async file => {
    const id = await myId();
    if (!file || file.size > 5 * 1024 * 1024) throw new Error('Choose a file under 5 MB.');
    const ext = (file.name.split('.').pop() || 'pdf').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'pdf';
    const path = id + '/cv.' + ext;
    if (!live) { const url = await new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(file) }); try { localStorage.setItem('ajr.live.cv.' + id, url) } catch (e) { throw new Error('File too big for offline demo mode.') } return path }
    const { error } = await sb.storage.from('cvs').upload(path, file, { upsert: true, contentType: file.type || 'application/octet-stream' }); if (error) throw error;
    return path;
  };
  A.cvUrl = async path => {
    if (!path) return null;
    if (!live) { try { return localStorage.getItem('ajr.live.cv.' + path.split('/')[0]) } catch (e) { return null } }
    const { data, error } = await sb.storage.from('cvs').createSignedUrl(path, 600); if (error) throw error; return data.signedUrl;
  };
  A.myCerts = async () => {
    const id = await myId();
    if (!live) return rd('ajr.live.certs', []).filter(c => c.user_id === id);
    const { data, error } = await sb.from('certificates').select('*').eq('user_id', id); if (error) throw error; return data;
  };
  A.addCert = async c => {
    const id = await myId(), rec = { course: c.course, title: c.title, score: c.score, code: c.code };
    if (!live) { const l = rd('ajr.live.certs', []).filter(x => !(x.user_id === id && x.course === c.course)); l.push({ ...rec, user_id: id, issued_at: new Date().toISOString() }); wr('ajr.live.certs', l); return }
    const { error } = await sb.from('certificates').upsert({ ...rec, user_id: id }, { onConflict: 'user_id,course' }); if (error) throw error;
  };
  // for verified employers and the Ajr team
  A.listProfiles = async () => {
    if (!live) { const c = rd('ajr.live.certs', []); return Object.values(rd('ajr.live.profiles', {})).filter(p => p.visible !== false).map(p => ({ ...p, certs: c.filter(x => x.user_id === p.user_id) })) }
    const { data, error } = await sb.from('worker_profiles').select('*').eq('visible', true).order('updated_at', { ascending: false }); if (error) throw error;
    const { data: c } = await sb.from('certificates').select('user_id,course,title,issued_at');
    return data.map(p => ({ ...p, certs: (c || []).filter(x => x.user_id === p.user_id) }));
  };

  /* ---------- employer verification (checked by the Ajr team) ---------- */
  A.watchVerifications = cb => {
    if (!live) { A._localVer = localWatch('ajr.live.ver', cb, {}); return }
    const load = async () => { const { data, error } = await sb.from('verifications').select('*'); if (error) { cb(null, error); return } const o = {}; data.forEach(v => o[v.emp_key] = v); cb(o) };
    load(); sb.channel('verifications').on('postgres_changes', { event: '*', schema: 'public', table: 'verifications' }, load).subscribe();
  };
  A.setVerification = async v => {
    const rec = { emp_key: v.emp_key, company: v.company, identity: !!v.identity, licence: !!v.licence, practices: !!v.practices, wages: !!v.wages, complaints: !!v.complaints, verified: !!(v.identity && v.licence && v.practices && v.wages && v.complaints), notes: v.notes ? String(v.notes).slice(0, 300) : null, updated_at: new Date().toISOString() };
    if (!live) { const o = rd('ajr.live.ver', {}); o[v.emp_key] = rec; wr('ajr.live.ver', o); A._localVer && A._localVer(); return }
    const { error } = await sb.from('verifications').upsert(rec); if (error) throw error;
  };
  A.listEmployers = async () => {
    if (!live) return Object.values(rd('ajr.live.accounts', {})).filter(a => a.kind === 'emp').map(({ pw, ...a }) => a);
    const { data, error } = await sb.from('accounts').select('name,licence,emp_key,kind').eq('kind', 'emp'); if (error) throw error; return data;
  };
  window.AjrData = A;
})();
