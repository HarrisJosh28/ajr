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
    (r.sector == null || (typeof r.sector === 'string' && r.sector.length <= 40));
  const clean = r => ({ emp: String(r.emp).trim().slice(0, 80), month: r.month, status: r.status, days: Math.round(r.days),
    area: r.area ? String(r.area).slice(0, 40) : null, sector: r.sector ? String(r.sector).slice(0, 40) : null });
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
    const load = async () => {
      const out = []; let from = 0;
      for (;;) {
        const { data, error } = await sb.from('payreports').select('emp,month,status,days,area,sector').order('id').range(from, from + 999);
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
    const { error } = await sb.from('payreports').insert({ ...rec, emp_key: norm(rec.emp) });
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

  /* ---------- accounts ---------- */
  // profile: {kind:'emp'|'par', name, licence?, role?, emp_key?, mail}
  A.signUp = async ({ mail, password, kind, name, licence, role, invite }) => {
    const prof = { kind, name: String(name).trim().slice(0, 80), licence: licence || null, role: role || null, emp_key: kind === 'emp' ? norm(name) : null };
    if (!live) {
      const acc = rd('ajr.live.accounts', {}), k = mail.toLowerCase();
      if (acc[k]) throw new Error('An account with this email already exists. Sign in instead.');
      if (kind === 'par' && invite !== (cfg.partnerInvite || 'AJR-PARTNER')) throw new Error('That invite code is not right.');
      acc[k] = { ...prof, mail: k, pw: await sha(k + '|' + password) }; wr('ajr.live.accounts', acc);
      return { ...prof, mail: k };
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
      const { pw, ...p } = a; return p;
    }
    const { error } = await sb.auth.signInWithPassword({ email: mail, password });
    if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Wrong email or password.' : error.message);
    return A.me();
  };
  A.me = async () => {
    if (!live) return null;
    const { data } = await sb.auth.getSession(); const s = data && data.session;
    if (!s) return null;
    const { data: p } = await sb.from('accounts').select('kind,name,licence,role,emp_key').eq('user_id', s.user.id).maybeSingle();
    return p ? { ...p, mail: s.user.email } : null;
  };
  A.signOut = async () => { if (live) await sb.auth.signOut() };
  window.AjrData = A;
})();
