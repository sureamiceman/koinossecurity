/* Koinos Security — PWA client
 * Plain JavaScript, no build step. Talks to Supabase with the public anon key;
 * every permission is enforced by the database rules in supabase/schema.sql.
 */
(() => {
  'use strict';

  const cfg = window.KOINOS_CONFIG;
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });

  // ------------------------------------------------------------------
  // State
  // ------------------------------------------------------------------
  const emptyData = () => ({ bulletins: [], sops: [], sop_categories: [], contacts: [], contact_categories: [], roster: [], profiles: [], events: [], shifts: [], calendar_feeds: [], event_series: [], series_posts: [], rotation_slots: [], posts: [], post_replies: [], attendance_settings: [], attendance_sections: [], attendance_fields: [], attendance_counts: [], attendance_values: [], teams: [], team_activations: [], app_settings: [], background_checks: [], contact_filters: [], contact_filter_members: [], map_areas: [], map_categories: [], map_markers: [], map_views: [] });
  const state = {
    session: null,
    profile: null,
    profileError: null,
    booting: true,
    auth: { step: 'signin', email: '', busy: false, error: '' },
    data: emptyData(),
    sched: { view: 'list', filter: 'upcoming', person: '', day: null, month: new Date() },
    photoUrls: {},   // photo path → address of this device's saved copy
    showArchived: false,
    sopQuery: '',
    sopTab: null,
    sopTrail: [],   // SOPs you followed a link from, so Back returns to them
    channel: null,
    installPrompt: null,
    lastSeenAlerts: 0,
    att: { weeks: 8, drafts: {}, timer: null, inflight: null, correcting: null, setup: null, setupDirty: false, emailTried: {} },
    attMissing: false,
    viewAsMember: false,
    myBgOk: true
  };

  const ROLE_LABELS = { pending: 'Pending approval', member: 'Member', admin: 'Admin', superuser: 'Superuser' };
  const realRole = () => (state.profile && state.profile.role) || null;
  // "View as member" (admins, this device only): the app acts as if you were a
  // member, hiding every admin tool. The database still knows you're an admin.
  const role = () => { const r = realRole(); return state.viewAsMember && (r === 'admin' || r === 'superuser') ? 'member' : r; };
  const realAdmin = () => ['admin', 'superuser'].includes(realRole());
  // Office Admin (the church office): an extra flag on top of any role. Sees and
  // sets background checks. Hidden while an admin uses "View as member".
  const isOfficeAdmin = () => !state.viewAsMember && isMember() && !!(state.profile && state.profile.is_office_admin);
  const isMember = () => ['member', 'admin', 'superuser'].includes(role());
  const isAdmin = () => ['admin', 'superuser'].includes(role());
  const isSuper = () => role() === 'superuser';

  // ------------------------------------------------------------------
  // Small DOM helpers (all text goes in as text nodes — no HTML injection)
  // ------------------------------------------------------------------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    append(el, kids);
    return el;
  }
  function append(el, kids) {
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false || kid === '') continue;
      el.append(kid instanceof Node ? kid : String(kid));
    }
  }

  const ICONS = {
    bell: ['M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9', 'M13.73 21a2 2 0 0 1-3.46 0'],
    book: ['M4 19.5A2.5 2.5 0 0 1 6.5 17H20', 'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z'],
    phone: ['M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z'],
    users: ['M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2', 'M9 3a4 4 0 1 0 0 8a4 4 0 1 0 0-8z', 'M23 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
    menu: ['M3 12h18', 'M3 6h18', 'M3 18h18'],
    back: ['M15 18l-6-6 6-6'],
    chev: ['M9 18l6-6-6-6'],
    x: ['M18 6L6 18', 'M6 6l12 12'],
    msg: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
    mail: ['M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z', 'M22 6l-10 7L2 6'],
    shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'],
    calendar: ['M19 4H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z', 'M16 2v4', 'M8 2v4', 'M3 10h18'],
    globe: ['M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20z', 'M2 12h20', 'M12 2a15.3 15.3 0 0 1 4 10a15.3 15.3 0 0 1-4 10a15.3 15.3 0 0 1-4-10a15.3 15.3 0 0 1 4-10z'],
    clipboard: ['M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2', 'M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z', 'M9 12h6', 'M9 16h4']
  };
  function icon(name) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of ICONS[name] || []) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      svg.append(p);
    }
    return svg;
  }

  let toastTimer;
  function toast(msg, ms = 2800) {
    let t = document.getElementById('toast');
    if (!t) { t = h('div', { id: 'toast', role: 'status', 'aria-live': 'polite' }); document.body.append(t); }
    // An open window (dialog) covers everything else on the page, so show the
    // message inside the top one, or it's hidden behind it. When that window
    // closes the message moves back to the page (a closed window is deleted,
    // and would take the message box with it).
    const dlgs = document.querySelectorAll('dialog[open]');
    const host = dlgs.length ? dlgs[dlgs.length - 1] : document.body;
    if (t.parentNode !== host) {
      host.append(t);
      if (host !== document.body) host.addEventListener('close', () => { if (t.parentNode === host) document.body.append(t); }, { once: true });
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }

  function friendlyError(e) {
    const msg = (e && (e.message || e.error_description)) || String(e);
    if (/failed to fetch|networkerror|load failed/i.test(msg)) return "Can't reach the server. Check your connection and try again.";
    if (/token has expired|otp.*(invalid|expired)|invalid.*token/i.test(msg)) return "That code didn't work or has expired. Check it or send a new one.";
    if (/row-level security|permission denied|not authorized/i.test(msg)) return "You don't have permission to do that.";
    if (/attendance_values_value_check|invalid input syntax for type (numeric|integer)/i.test(msg)) return 'Counts must be whole numbers (0 or more).';
    return msg;
  }

  // ------------------------------------------------------------------
  // Formatting
  // ------------------------------------------------------------------
  function relTime(iso) {
    if (!iso) return '';
    const diff = (Date.now() - new Date(iso).getTime()) / 1000;
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    if (diff < 7 * 86400) return Math.floor(diff / 86400) + 'd ago';
    return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  }
  function fmtDateTime(iso) {
    if (!iso) return '';
    return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  }
  function toLocalInput(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function nameOf(uid) {
    if (!uid) return '';
    const p = state.data.profiles.find((x) => x.id === uid);
    return p ? (p.full_name || p.email) : '';
  }
  function initials(name) {
    return (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  }
  const telHref = (p) => 'tel:' + String(p).replace(/[^0-9+*#,;]/g, '');
  // US phone numbers always show as (555) 123-4567 (anything else is shown as typed).
  function fmtPhone(p) {
    const raw = String(p || '').trim();
    let d = raw.replace(/\D/g, '');
    if (d.length === 11 && d[0] === '1') d = d.slice(1);
    return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : raw;
  }
  // While typing: 5551234567 → (555) 123-4567, a digit at a time.
  function fmtPhoneTyping(v) {
    let d = String(v || '').replace(/\D/g, '');
    if (d.length > 10 && d[0] === '1') d = d.slice(1);
    if (d.length > 10) return v;   // longer (extension, international): leave as typed
    if (d.length < 4) return d.length ? `(${d}` : '';
    if (d.length < 7) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
    return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  }
  function phoneInput(input) {
    input.addEventListener('input', (e) => {
      if (e.inputType && e.inputType.startsWith('delete')) return;   // let backspace work naturally
      const atEnd = input.selectionStart === input.value.length;
      const next = fmtPhoneTyping(input.value);
      if (next !== input.value) { input.value = next; if (atEnd) input.setSelectionRange(next.length, next.length); }
    });
    input.addEventListener('blur', () => { input.value = fmtPhone(input.value); });
    if (input.value) input.value = fmtPhone(input.value);
    return input;
  }
  const smsHref = (p) => 'sms:' + String(p).replace(/[^0-9+]/g, '');
  const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e || '');

  // ------------------------------------------------------------------
  // Simple formatting for posts, replies, alerts and notes. Text stays plain
  // text (so search, notifications and the offline copy keep working) with a
  // few marks the toolbar adds for you:
  //   **bold**   *italic* or _italic_   - bullet   1. numbered   (indent = sub-list)
  // Web links become tappable. Everything is built as text nodes: no HTML
  // typed into a post can ever run.
  // ------------------------------------------------------------------
  const LIST_RE = /^([ \t]*)(?:([-*•])|(\d{1,3})[.)])[ \t]+(.*)$/;
  const indentOf = (ws) => { let n = 0; for (const c of ws) n += c === '\t' ? 2 : 1; return Math.floor(n / 2); };

  function inlineNodes(text) {
    const out = [];
    // bold | italic with * | italic with _ | web link
    const re = /\*\*(?=\S)([\s\S]*?\S)\*\*|(^|[^\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])|(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)|(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'])/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
      let start = m.index;
      const lead = m[2] != null ? m[2] : m[4] != null ? m[4] : '';
      start += lead.length;
      if (start > last) out.push(text.slice(last, start));
      if (m[1] != null) out.push(h('strong', {}, inlineNodes(m[1])));
      else if (m[3] != null) out.push(h('em', {}, inlineNodes(m[3])));
      else if (m[5] != null) out.push(h('em', {}, inlineNodes(m[5])));
      else if (m[6] != null) out.push(h('a', { href: m[6], target: '_blank', rel: 'noopener noreferrer' }, m[6]));
      last = re.lastIndex;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }

  // Text with marks → a block of paragraphs and (nested) lists.
  function richText(text, cls) {
    const root = h('div', { class: 'rt' + (cls ? ' ' + cls : '') });
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    let para = null;
    let stack = [];   // open lists: { el, level, type }
    const closeLists = () => { stack = []; };
    const lineBreakTo = (el, nodes) => { if (el.childNodes.length) el.append(h('br')); append(el, nodes); };
    for (const line of lines) {
      const m = LIST_RE.exec(line);
      if (m) {
        para = null;
        const level = indentOf(m[1]);
        const type = m[3] != null ? 'ol' : 'ul';
        while (stack.length && (stack[stack.length - 1].level > level || (stack[stack.length - 1].level === level && stack[stack.length - 1].type !== type))) stack.pop();
        let top = stack[stack.length - 1];
        if (!top || top.level < level) {
          // A top-level numbered list may start at another number (e.g. "5."); sub-lists always start at 1.
          const list = h(type, type === 'ol' && level === 0 && !stack.length && m[3] !== '1' ? { start: m[3] } : {});
          const parentLi = top && top.el.lastElementChild;
          (parentLi || root).append(list);
          top = { el: list, level, type };
          stack.push(top);
        }
        top.el.append(h('li', {}, inlineNodes(m[4])));
      } else if (!line.trim()) {
        para = null;
        closeLists();
      } else {
        const lead = /^[ \t]+/.exec(line);
        if (stack.length && lead) {   // continuation of a list item
          lineBreakTo(stack[stack.length - 1].el.lastElementChild, inlineNodes(line.trim()));
          continue;
        }
        closeLists();
        if (!para) { para = h('p'); root.append(para); }
        lineBreakTo(para, inlineNodes(line));
      }
    }
    return root;
  }

  // For previews and search: the words without the marks.
  function plainText(text) {
    return String(text || '')
      .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '$1')
      .replace(/(^|[^\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])/g, '$1$2')
      .replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/g, '$1$2');
  }

  // Formatted SOPs are stored as HTML from the admin editor. Shown through
  // this allow-list: only these tags (and links to web/mail/phone or to
  // another SOP) survive, rebuilt as new elements, so nothing in the HTML can
  // ever run. Pictures are <img data-photo="sops/<file>"> (a path in the
  // private photo storage, never a web address); with { media: true } they
  // are shown from this device's saved copy (see SOP pictures below).
  const SOP_HREF = /^#\/sops\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
  const SOP_PHOTO = /^sops\/[A-Za-z0-9-]{1,64}\.(jpg|png|webp)$/;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const SAFE_TAGS = new Set(['P', 'BR', 'H2', 'H3', 'H4', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'MARK', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'HR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'A']);
  const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'SVG', 'MATH', 'NOSCRIPT', 'FORM', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'IMG', 'VIDEO', 'AUDIO', 'LINK', 'META', 'COLGROUP', 'COL']);
  function safeHtml(html, cls, opts) {
    const media = !!(opts && opts.media);
    // (style attributes are renamed first, so the site's no-inline-styles rule never has to step in)
    const src = new DOMParser().parseFromString(String(html || '').replace(/\sstyle\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, ' data-st=$1'), 'text/html').body;
    const copy = (from, to) => {
      for (const n of from.childNodes) {
        if (n.nodeType === 3) { to.append(n.textContent); continue; }
        if (n.nodeType === 1 && n.tagName === 'IMG') {
          const path = n.getAttribute('data-photo') || '';
          if (media && SOP_PHOTO.test(path)) to.append(sopFigure(path, n.getAttribute('alt') || ''));
          continue;
        }
        if (n.nodeType === 1 && n.tagName === 'DIV' && n.hasAttribute('data-mapview')) {
          const vid = (n.getAttribute('data-mapview') || '').toLowerCase();
          if (media && UUID_RE.test(vid)) { const f = sopMapFigure(vid); if (f) to.append(f); }
          continue;
        }
        if (n.nodeType !== 1 || DROP_TAGS.has(n.tagName)) continue;
        if (!SAFE_TAGS.has(n.tagName)) { copy(n, to); continue; }   // unknown wrapper: keep its text
        const el = document.createElement(n.tagName === 'B' ? 'strong' : n.tagName === 'I' ? 'em' : n.tagName.toLowerCase());
        if (n.tagName === 'A') {
          const href = (n.getAttribute('href') || '').trim();
          const sm = SOP_HREF.exec(href);
          const cm = CONTACTS_HREF.exec(href);
          if (cm) {
            // A link to a group of contacts: opens Contacts on that filter's tab.
            const fl = filterById(cm[1].toLowerCase());
            if (!fl) {
              // Deleted, or an "Admins only" filter this person can't see.
              const span = h('span', { class: isAdmin() ? 'sop-link-gone' : '', title: isAdmin() ? 'The linked contact filter was deleted' : null });
              copy(n, span); to.append(span); continue;
            }
            el.setAttribute('href', '#/contacts/' + fl.id);
            el.className = `sop-link contact-link tc-${fl.color}`;
          } else if (sm) {
            // A link to another SOP: opens it in the app. Shows in that SOP's tab color.
            const target = visibleSops().find((x) => x.id === sm[1].toLowerCase());
            if (!target && state.data.sops.some((x) => x.id === sm[1].toLowerCase())) {   // hidden while Teams is off: just the words
              copy(n, to);
              continue;
            }
            if (!target) {
              const gone = h('span', { class: 'sop-link-gone', title: 'The linked SOP was deleted' });
              copy(n, gone);
              to.append(gone);
              continue;
            }
            el.setAttribute('href', '#/sops/' + encodeURIComponent(target.id));
            el.className = `sop-link tc-${sopTabOf(target.category).color}`;
          } else if (/^(https?:\/\/|mailto:|tel:)/i.test(href)) { el.setAttribute('href', href); el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); }
        }
        if (n.tagName === 'OL' && /^\d{1,4}$/.test(n.getAttribute('start') || '')) el.setAttribute('start', n.getAttribute('start'));
        if ((n.tagName === 'TD' || n.tagName === 'TH')) for (const a of ['colspan', 'rowspan']) if (/^\d{1,2}$/.test(n.getAttribute(a) || '')) el.setAttribute(a, n.getAttribute(a));
        copy(n, el);
        to.append(n.tagName === 'TABLE' ? h('div', { class: 'rt-table' }, el) : el);
      }
    };
    const root = h('div', { class: 'rt rt-doc' + (cls ? ' ' + cls : '') });
    copy(src, root);
    return root;
  }
  // An SOP body (or its previous version) as something to show / search / preview.
  const sopBody = (body, format, cls) => (format === 'html' ? safeHtml(body, cls, { media: true }) : richText(body, cls));
  const sopPlainCache = new Map();
  function sopPlain(body, format) {
    if (format !== 'html') return plainText(body);
    const key = body || '';
    if (!sopPlainCache.has(key)) {
      const d = safeHtml(key);
      for (const b of d.querySelectorAll('p, li, h2, h3, h4, td, th, br, tr')) b.append('\n');
      sopPlainCache.set(key, d.textContent.replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim());
      if (sopPlainCache.size > 300) sopPlainCache.delete(sopPlainCache.keys().next().value);
    }
    return sopPlainCache.get(key);
  }
  // Plain/marked text → HTML for the editor (old SOPs, "Make SOP" from a thread).
  const textToHtml = (text) => richText(text).innerHTML;

  // Small toolbar above a text box: Bold, Italic, bullets, numbers. Tab /
  // Shift-Tab indent list lines; Enter continues a list (twice ends it).
  function formatBar(ta) {
    const wrapSel = (mark) => {
      const { selectionStart: a, selectionEnd: b, value: v } = ta;
      const sel = v.slice(a, b);
      if (sel.startsWith(mark) && sel.endsWith(mark) && sel.length > mark.length * 2) {
        ta.setRangeText(sel.slice(mark.length, -mark.length), a, b, 'select');
      } else if (v.slice(a - mark.length, a) === mark && v.slice(b, b + mark.length) === mark) {
        ta.setRangeText(sel, a - mark.length, b + mark.length, 'select');
      } else {
        const lead = sel.match(/^\s*/)[0], trail = sel.match(/\s*$/)[0];
        const core = sel.trim() || (mark === '**' ? 'bold text' : 'italic text');
        ta.setRangeText(lead + mark + core + mark + trail, a, b, 'end');
        const end = a + lead.length + mark.length;
        ta.setSelectionRange(end, end + core.length);
      }
      ta.focus();
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const lineRange = () => {
      const v = ta.value;
      const a = v.lastIndexOf('\n', ta.selectionStart - 1) + 1;
      let b = v.indexOf('\n', Math.max(ta.selectionEnd - (ta.selectionEnd > ta.selectionStart && v[ta.selectionEnd - 1] === '\n' ? 1 : 0), ta.selectionStart));
      if (b < 0) b = v.length;
      return [a, b];
    };
    const toggleList = (kind) => {
      const [a, b] = lineRange();
      const lines = ta.value.slice(a, b).split('\n');
      const isKind = (l) => { const m = LIST_RE.exec(l); return m && (kind === 'ol' ? m[3] != null : m[2] != null); };
      if (!lines.some((l) => l.trim())) {   // empty line: start a list here
        ta.setRangeText(kind === 'ol' ? '1. ' : '- ', ta.selectionStart, ta.selectionEnd, 'end');
        ta.focus();
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      const all = lines.filter((l) => l.trim()).every(isKind);
      let n = 0;
      const out = lines.map((l) => {
        if (!l.trim()) return l;
        const m = LIST_RE.exec(l);
        const ws = m ? m[1] : (l.match(/^[ \t]*/)[0]);
        const body = m ? m[4] : l.trim();
        if (all) return ws + body;
        n++;
        return ws + (kind === 'ol' ? `${n}. ` : '- ') + body;
      });
      ta.setRangeText(out.join('\n'), a, b, 'end');
      ta.focus();
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    };
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        const [a, b] = lineRange();
        const lines = ta.value.slice(a, b).split('\n');
        if (!lines.some((l) => LIST_RE.test(l))) return;   // not in a list: Tab moves on as usual
        e.preventDefault();
        // Indenting a numbered step makes it the first sub-step ("1.");
        // outdenting continues the numbering of the list it rejoins.
        const before = ta.value.slice(0, a).split('\n');
        const nextNumber = (ws) => {
          for (let i = before.length - 1; i >= 0; i--) {
            const m = LIST_RE.exec(before[i]);
            if (!m) { if (before[i].trim()) break; continue; }
            if (indentOf(m[1]) === indentOf(ws)) return m[3] != null ? Number(m[3]) + 1 : null;
            if (indentOf(m[1]) < indentOf(ws)) break;
          }
          return 1;
        };
        const out = lines.map((l) => {
          if (!LIST_RE.test(l)) return l;
          if (!e.shiftKey) return '  ' + l.replace(/^([ \t]*)\d{1,3}([.)])/, '$11$2');
          const up = l.replace(/^( {1,2}|\t)/, '');
          const m = LIST_RE.exec(up);
          const n = m && m[3] != null ? nextNumber(m[1]) : null;
          return n ? up.replace(/^([ \t]*)\d{1,3}([.)])/, `$1${n}$2`) : up;
        });
        ta.setRangeText(out.join('\n'), a, b, 'end');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      } else if (e.key === 'Enter' && !e.shiftKey && ta.selectionStart === ta.selectionEnd) {
        const [a] = lineRange();
        const line = ta.value.slice(a, ta.selectionStart);
        const m = LIST_RE.exec(line);
        if (!m) return;
        e.preventDefault();
        if (!m[4].trim()) { ta.setRangeText('', a, ta.selectionStart, 'end'); }   // empty item: end the list
        else ta.setRangeText('\n' + m[1] + (m[3] != null ? `${Number(m[3]) + 1}. ` : `${m[2]} `), ta.selectionStart, ta.selectionStart, 'end');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      } else if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'b' || e.key === 'i')) {
        e.preventDefault();
        wrapSel(e.key === 'b' ? '**' : '_');
      }
    });
    const btn = (label, title, fn, cls) => h('button', { type: 'button', class: 'fmt-btn' + (cls ? ' ' + cls : ''), title, 'aria-label': title, onmousedown: (e) => e.preventDefault(), onclick: fn }, label);
    return h('div', { class: 'fmt-bar', role: 'toolbar', 'aria-label': 'Formatting' },
      btn('B', 'Bold (Ctrl/⌘+B)', () => wrapSel('**'), 'b'),
      btn('I', 'Italic (Ctrl/⌘+I)', () => wrapSel('_'), 'i'),
      btn('• List', 'Bulleted list', () => toggleList('ul')),
      btn('1. List', 'Numbered list', () => toggleList('ol')),
      h('span', { class: 'fmt-hint' }, 'Tab indents list items'));
  }

  // ------------------------------------------------------------------
  // Offline copy (kept on this device only; cleared on sign-out)
  // ------------------------------------------------------------------
  const CP = 'koinos:';
  function cacheGet(k) { try { return JSON.parse(localStorage.getItem(CP + k)); } catch { return null; } }
  function cacheSet(k, v) { try { localStorage.setItem(CP + k, JSON.stringify(v)); } catch { /* storage full or blocked */ } }
  function cacheClear() {
    try { Object.keys(localStorage).filter((k) => k.startsWith(CP)).forEach((k) => localStorage.removeItem(k)); } catch { /* ignore */ }
  }

  // ------------------------------------------------------------------
  // Data
  // ------------------------------------------------------------------
  const since = () => new Date(Date.now() - 90 * 864e5).toISOString();
  const QUERIES = {
    bulletins: (t) => t.select('*').order('created_at', { ascending: false }),
    sops: (t) => t.select('*').order('category').order('sort_order').order('title'),
    sop_categories: (t) => t.select('*').order('sort_order'),
    contact_categories: (t) => t.select('*').order('sort_order'),
    contacts: (t) => t.select('*').order('category').order('sort_order').order('name'),
    roster: (t) => t.select('*').order('sort_order').order('name'),
    profiles: (t) => t.select('*').order('full_name'),
    events: (t) => t.select('*').gte('ends_at', since()).order('starts_at'),
    shifts: (t) => t.select('*, events!inner(ends_at)').gte('events.ends_at', since()).order('sort_order'),
    calendar_feeds: (t) => t.select('*').order('created_at'),
    event_series: (t) => t.select('*'),
    series_posts: (t) => t.select('*').order('sort_order'),
    rotation_slots: (t) => t.select('*'),
    posts: (t) => t.select('*').order('last_activity_at', { ascending: false }),
    post_replies: (t) => t.select('*').order('created_at'),
    // Attendance: optional until the database has been updated (see OPTIONAL_TABLES).
    attendance_settings: (t) => t.select('*'),
    attendance_sections: (t) => t.select('*').order('sort_order'),
    attendance_fields: (t) => t.select('*').order('sort_order'),
    attendance_counts: (t) => t.select('*').gte('service_date', attSince()).order('service_date', { ascending: false }),
    attendance_values: (t) => t.select('*, attendance_counts!inner(service_date)').gte('attendance_counts.service_date', attSince()),
    teams: (t) => t.select('*').order('sort_order'),
    team_activations: (t) => t.select('*').order('created_at', { ascending: false }).limit(10),
    app_settings: (t) => t.select('*'),
    background_checks: (t) => t.select('*'),   // only admins and Office Admins get rows
    contact_filters: (t) => t.select('*').order('sort_order'),   // "Admins only" filters come back to admins only
    contact_filter_members: (t) => t.select('*'),
    map_areas: (t) => t.select('*'),
    map_categories: (t) => t.select('*').order('sort_order'),
    map_markers: (t) => t.select('*').order('created_at'),
    map_views: (t) => t.select('*').order('sort_order').order('name')
  };
  const attSince = () => isoDay(new Date(Date.now() - 200 * 864e5));
  const OPTIONAL_TABLES = new Set(['sop_categories', 'contact_categories', 'teams', 'team_activations', 'app_settings', 'background_checks', 'contact_filters', 'contact_filter_members', 'map_areas', 'map_categories', 'map_markers', 'map_views', 'attendance_settings', 'attendance_sections', 'attendance_fields', 'attendance_counts', 'attendance_values']);

  function loadCachedData() {
    if (cacheGet('myBgOk') === false) state.myBgOk = false;
    for (const t of Object.keys(QUERIES)) {
      const rows = cacheGet('data:' + t);
      if (Array.isArray(rows)) state.data[t] = rows;
    }
  }

  async function refreshTable(t) {
    const { data, error } = await QUERIES[t](sb.from(t));
    if (error) return error;
    if (t === 'shifts') for (const r of data) delete r.events;
    if (t === 'attendance_values') for (const r of data) delete r.attendance_counts;
    if (t.startsWith('attendance')) state.attMissing = false;
    state.data[t] = data;
    cacheSet('data:' + t, data);
    return null;
  }

  async function refreshAll(showToast) {
    if (isMember() && Date.now() - (state.extendedAt || 0) > 12 * 3600 * 1000) {
      state.extendedAt = Date.now();
      try { await sb.rpc('extend_series'); } catch { /* offline */ }
    }
    const results = await Promise.all(Object.keys(QUERIES).map(async (t) => [t, await refreshTable(t)]));
    // Can I take posts? (background check). Unknown/offline = keep what we knew.
    try { const { data, error } = await sb.rpc('my_background_ok'); if (!error && typeof data === 'boolean') { state.myBgOk = data; cacheSet('myBgOk', data); } } catch { /* offline */ }
    // Attendance tables missing = the database hasn't been updated yet; the rest of the app still works.
    if (results.some(([t, e]) => e && t.startsWith('attendance') && /does not exist|schema cache|could not find/i.test(e.message || ''))) state.attMissing = true;
    const errors = results.filter(([t, e]) => e && !OPTIONAL_TABLES.has(t)).map(([, e]) => e);
    if (!errors.length) retryAttendanceEmails();
    if (!errors.length) await purgeBoard().catch(() => {});
    await resolvePhotos({ prune: !errors.length });
    syncSopImages();
    render();
    if (errors.length) toast(navigator.onLine ? 'Could not refresh — showing saved information' : 'Offline — showing saved information');
    else if (showToast) toast('Up to date');
  }

  // Photos (roster, profiles, alerts, board) are downloaded once per phone and
  // saved there (browser Cache Storage). A photo's path never changes (a new
  // photo gets a new path), so the saved copy is always right. This keeps the
  // Supabase download allowance tiny and makes photos work offline.
  const PHOTO_CACHE = 'koinos-photos';
  const photoKey = (path) => '/__photo/' + path;
  async function openCache(name) { try { return window.caches ? await caches.open(name) : null; } catch { return null; } }
  // Paths → { path: local address } for those found in the cache or downloaded now.
  async function loadPhotoFiles(cacheName, paths) {
    const out = {};
    const cache = await openCache(cacheName);
    const missing = [];
    for (const p of paths) {
      const hit = cache ? await cache.match(photoKey(p)).catch(() => null) : null;
      if (hit) out[p] = URL.createObjectURL(await hit.blob()); else missing.push(p);
    }
    if (missing.length && navigator.onLine) {
      const { data } = await sb.storage.from('photos').createSignedUrls(missing, 600).catch(() => ({ data: null }));
      await Promise.all((data || []).map(async (d) => {
        if (!d.signedUrl || !d.path) return;
        try {
          const res = await fetch(d.signedUrl);
          if (!res.ok) return;
          const blob = await res.blob();
          if (cache) await cache.put(photoKey(d.path), new Response(blob, { headers: { 'Content-Type': blob.type || 'image/jpeg' } })).catch(() => {});
          out[d.path] = URL.createObjectURL(blob);
        } catch { /* try again next time */ }
      }));
    }
    return out;
  }
  // Saved copies no longer used anywhere are removed (only when online and up to date).
  async function pruneCache(cacheName, keep) {
    const cache = await openCache(cacheName);
    if (!cache || !navigator.onLine) return;
    for (const req of await cache.keys().catch(() => [])) {
      const path = new URL(req.url).pathname;
      const p = path.startsWith('/__photo/') ? decodeURIComponent(path.slice(9)) : null;   // (older saved copies used another name)
      if (!p || !keep.has(p)) cache.delete(req).catch(() => {});
    }
  }

  const photoPaths = () => new Set([...state.data.bulletins, ...state.data.roster, ...state.data.profiles, state.profile || {}, ...state.data.posts, ...state.data.post_replies]
    .map((r) => r.photo_path).concat(state.data.map_categories.map((c) => c.icon_path)).filter(Boolean));
  async function resolvePhotos({ prune = false } = {}) {
    const want = photoPaths();
    const missing = [...want].filter((p) => !state.photoUrls[p]);
    if (missing.length) Object.assign(state.photoUrls, await loadPhotoFiles(PHOTO_CACHE, missing));
    if (prune) {
      for (const p of Object.keys(state.photoUrls)) if (!want.has(p)) { URL.revokeObjectURL(state.photoUrls[p]); delete state.photoUrls[p]; }
      pruneCache(PHOTO_CACHE, want);
    }
  }

  function subscribe() {
    if (state.channel) return;
    state.channel = sb.channel('koinos-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bulletins' }, async (payload) => {
        await refreshTable('bulletins');
        await resolvePhotos();
        render();
        if (payload.eventType === 'INSERT') {
          const b = payload.new || {};
          toast((b.priority === 'urgent' ? 'URGENT: ' : 'New: ') + (b.title || 'bulletin posted'), 5000);
          if (navigator.vibrate && b.priority === 'urgent') navigator.vibrate([200, 100, 200]);
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shifts' }, (payload) => {
        clearTimeout(state.shiftsTimer);
        state.shiftsTimer = setTimeout(async () => { await refreshTable('shifts'); render(); }, 400);
        const n = payload.new || {};
        const me = myRoster();
        if (n.cover_requested && /asked for cover$/.test(n.last_change || '') && (!me || n.roster_id !== me.id)) {
          const e = eventOf(n);
          toast(`Cover needed: ${n.post || 'a post'}${e ? ' – ' + e.title : ''}`, 5000);
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'posts' }, (payload) => {
        clearTimeout(state.boardTimer);
        state.boardTimer = setTimeout(async () => { await Promise.all([refreshTable('posts'), refreshTable('post_replies')]); await resolvePhotos(); render(); }, 400);
        const n = payload.new || {};
        if (payload.eventType === 'INSERT' && n.author_id !== state.profile.id && route()[0] !== 'board') toast(n.kind === 'swap' ? 'New cover request on the board' : 'New post on the team board', 4000);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'post_replies' }, () => {
        clearTimeout(state.boardTimer);
        state.boardTimer = setTimeout(async () => { await Promise.all([refreshTable('posts'), refreshTable('post_replies')]); await resolvePhotos(); render(); }, 400);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'team_activations' }, async (payload) => {
        await refreshTable('team_activations');
        render();
        const n = payload.new || {};
        if (payload.eventType === 'INSERT') {
          toast((n.drill ? 'DRILL: ' : '') + 'SECURITY TEAM ACTIVATED. Go to: ' + myRally().where, 8000);
          if (navigator.vibrate) navigator.vibrate([400, 150, 400, 150, 400]);
        } else if (n.ended_at && !(payload.old || {}).ended_at) toast((n.drill ? 'Drill over: ' : '') + 'Stand down. The activation has ended.', 6000);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'teams' }, async () => { await refreshTable('teams'); render(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'app_settings' }, async () => { await refreshTable('app_settings'); render(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance_counts' }, () => {
        clearTimeout(state.attTimer);
        state.attTimer = setTimeout(async () => { await Promise.all([refreshTable('attendance_counts'), refreshTable('attendance_values')]); render(); }, 400);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'events' }, () => {
        clearTimeout(state.eventsTimer);
        state.eventsTimer = setTimeout(async () => { await Promise.all([refreshTable('events'), refreshTable('shifts')]); render(); }, 400);
      })
      .subscribe();
  }
  function unsubscribe() {
    if (state.channel) { sb.removeChannel(state.channel); state.channel = null; }
  }

  // ------------------------------------------------------------------
  // Photos
  // ------------------------------------------------------------------
  // iPhone photos are often HEIC files. Safari opens them; Chrome and most
  // other browsers can't.
  const isHeic = (file) => /hei[cf]/i.test((file && file.type) || '') || /\.(heic|heif)$/i.test((file && file.name) || '');
  const HEIC_HELP = 'This is an iPhone photo in HEIC format, which this browser can\'t open. Drag it in from the Photos app instead (that turns it into a JPG), or in Photos use File → Export → Export 1 Photo with "JPEG", or use Safari.';
  async function resizeImage(file, max = 1400, quality = 0.85) {
    let src;
    try {
      src = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      src = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => {
          // Logged so a picture that won't load can be traced (browser console).
          console.warn('[photo] could not read image', { name: file && file.name, type: file && file.type, size: file && file.size });
          reject(new Error(isHeic(file) ? HEIC_HELP : 'Could not read that image (' + ((file && (file.type || file.name)) || 'unknown type') + '). Try a JPG or PNG photo.'));
        };
        img.src = URL.createObjectURL(file);
      });
    }
    const w = src.width, ht = src.height;
    const scale = Math.min(1, max / Math.max(w, ht));
    const c = document.createElement('canvas');
    c.width = Math.round(w * scale);
    c.height = Math.round(ht * scale);
    const g = c.getContext('2d');
    g.fillStyle = '#fff';   // see-through parts of a PNG turn white, not black
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(src, 0, 0, c.width, c.height);
    return new Promise((resolve, reject) =>
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not process that image.'))), 'image/jpeg', quality));
  }

  // Returns { path, oldToRemove }
  async function applyPhoto(folder, oldPath, photo) {
    if (photo && photo.file) {
      const blob = await resizeImage(photo.file);
      const path = `${folder}/${crypto.randomUUID()}.jpg`;
      const { error } = await sb.storage.from('photos').upload(path, blob, { contentType: 'image/jpeg', upsert: false });
      if (error) throw error;
      return { path, oldToRemove: oldPath || null };
    }
    if (photo && photo.remove) return { path: null, oldToRemove: oldPath || null };
    return { path: oldPath || null, oldToRemove: null };
  }
  function removePhoto(path) {
    if (path) sb.storage.from('photos').remove([path]).then(() => {}, () => {});
  }

  function viewPhoto(url) {
    const dlg = h('dialog', { class: 'photo-dialog' },
      h('img', { src: url, alt: '' }),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('x')));
    dlg.addEventListener('click', (e) => { if (e.target === dlg || e.target.tagName === 'IMG') dlg.close(); });
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  // ------------------------------------------------------------------
  // SOP pictures (maps, annotated screenshots)
  // ------------------------------------------------------------------
  // Kept larger and sharper than other photos so labels on a map stay
  // readable when zoomed. Every SOP picture is saved on each phone (browser
  // Cache Storage) the first time the app sees it online, so SOPs keep their
  // maps with no signal. The saved copies are removed when they're no longer
  // in any SOP, and on sign-out.
  const SOP_IMG_CACHE = 'koinos-sop-images';
  const sopImg = { urls: new Map(), keep: new Set(), running: null, again: false };
  const sopImagePaths = (html) => [...String(html || '').matchAll(/data-photo="(sops\/[A-Za-z0-9-]{1,64}\.(?:jpg|png|webp))"/g)].map((m) => m[1]);
  async function loadSopImages(paths) {
    const got = await loadPhotoFiles(SOP_IMG_CACHE, paths.filter((p) => !sopImg.urls.has(p)));
    for (const [p, u] of Object.entries(got)) sopImg.urls.set(p, u);
    return Object.keys(got).length > 0;
  }
  async function sopImageUrl(path) {
    if (!sopImg.urls.has(path)) await loadSopImages([path]);
    return sopImg.urls.get(path) || null;
  }

  // Make sure every picture in the current SOPs is saved on this device.
  function syncSopImages() {
    if (sopImg.running) { sopImg.again = true; return sopImg.running; }
    sopImg.running = (async () => {
      const want = new Set(state.data.sops.filter((s) => s.format === 'html').flatMap((s) => sopImagePaths(s.body)));
      const added = await loadSopImages([...want]);
      pruneCache(SOP_IMG_CACHE, new Set([...want, ...sopImg.keep]));
      if (added) render();
    })().catch(() => {}).finally(() => {
      sopImg.running = null;
      if (sopImg.again) { sopImg.again = false; syncSopImages(); }
    });
    return sopImg.running;
  }
  async function forgetSopImages() {
    for (const u of sopImg.urls.values()) URL.revokeObjectURL(u);
    sopImg.urls.clear();
    sopImg.keep.clear();
    try { if (window.caches) await caches.delete(SOP_IMG_CACHE); } catch { /* ignore */ }
  }

  // Shrinks a picture for an SOP and stores it. Returns its path.
  async function uploadSopImage(file) {
    try {
      let blob = await resizeImage(file, 2400, 0.9);
      if (blob.size > 4.5 * 1024 * 1024) blob = await resizeImage(file, 2000, 0.78);
      const path = `sops/${crypto.randomUUID()}.jpg`;
      const { error } = await sb.storage.from('photos').upload(path, blob, { contentType: 'image/jpeg', upsert: false });
      if (error) throw error;
      sopImg.keep.add(path);
      sopImg.urls.set(path, URL.createObjectURL(blob));
      const cache = await openCache(SOP_IMG_CACHE);
      if (cache) cache.put(photoKey(path), new Response(blob, { headers: { 'Content-Type': 'image/jpeg' } })).catch(() => {});
      return path;
    } catch (e) {
      console.warn('[photo] SOP picture not added', { name: file && file.name, type: file && file.type, size: file && file.size, error: e && e.message });
      toast(!navigator.onLine ? 'Pictures can only be added with a connection.' : isHeic(file) ? HEIC_HELP : 'Could not add the picture: ' + friendlyError(e), isHeic(file) ? 12000 : 6000);
      throw e;
    }
  }

  // Removes stored pictures that no SOP (current text or previous version) uses any more.
  async function cleanupSopImages(candidates) {
    const paths = [...new Set(candidates)].filter((p) => SOP_PHOTO.test(p));
    if (!paths.length) return;
    const { data, error } = await sb.from('sops').select('body, prev_body');
    if (error || !data) return;
    const used = new Set(data.flatMap((r) => [...sopImagePaths(r.body), ...sopImagePaths(r.prev_body)]));
    const gone = paths.filter((p) => !used.has(p));
    for (const p of paths) sopImg.keep.delete(p);
    if (gone.length) sb.storage.from('photos').remove(gone).then(() => {}, () => {});
  }

  // A picture inside an SOP: tap to see it full screen.
  function sopFigure(path, alt) {
    const url = sopImg.urls.get(path);
    if (!url) {
      return h('div', { class: 'rt-img missing' }, navigator.onLine ? 'Loading picture…'
        : 'This picture isn\'t saved on this device yet. Open this SOP once with a connection and it will be kept for offline use.');
    }
    return h('button', { type: 'button', class: 'rt-img', 'aria-label': (alt ? alt + '. ' : '') + 'Open the picture full screen', onclick: () => viewImage(url, alt) },
      h('img', { src: url, alt: alt || '' }),
      h('span', { class: 'rt-img-hint', 'aria-hidden': 'true' }, 'Tap to enlarge'));
  }

  // Full screen, with tap to zoom in on the spot you tapped (and tap again to fit).
  function viewImage(url, alt) {
    const img = h('img', { src: url, alt: alt || '' });
    const pane = h('div', { class: 'zoom-pane' }, img);
    const hint = h('div', { class: 'zoom-hint' }, 'Tap the picture to zoom in');
    const dlg = h('dialog', { class: 'photo-dialog zoomable' }, pane, hint,
      h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('x')));
    img.addEventListener('click', (e) => {
      e.stopPropagation();
      if (pane.classList.contains('zoomed')) {
        pane.classList.remove('zoomed');
        img.style.width = '';
        hint.textContent = 'Tap the picture to zoom in';
        return;
      }
      const r = img.getBoundingClientRect();
      const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
      pane.classList.add('zoomed');
      img.style.width = Math.max(img.naturalWidth, Math.round(r.width * 2.5)) + 'px';
      pane.scrollLeft = fx * img.offsetWidth - pane.clientWidth / 2;
      pane.scrollTop = fy * img.offsetHeight - pane.clientHeight / 2;
      hint.textContent = 'Drag to look around · tap to fit';
    });
    pane.addEventListener('click', (e) => { if (e.target === pane && !pane.classList.contains('zoomed')) dlg.close(); });
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
  }

  // Pick a contact filter to link to (from the SOP editor).
  function pickFilterDialog({ current }) {
    return new Promise((resolve) => {
      let result = null;
      const dlg = h('dialog', { class: 'sop-picker' });
      const choose = (r) => { result = r; dlg.close(); };
      const list = filtersSorted();
      append(dlg, [
        h('div', { class: 'dlg-head' }, h('h2', {}, 'Link to contacts'),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('x'))),
        h('div', { class: 'dlg-body' },
          h('p', { class: 'muted small' }, 'Readers tap the link to see who\'s in the group right now (with Call and Text), then Return to SOP. Tip: select words first to make them the link; otherwise the filter\'s name is put in.'),
          list.length ? h('div', { class: 'sop-picker-list' }, list.map((f) => h('button', { type: 'button', class: `sop-picker-item tc-${f.color}` + (f.id === current ? ' on' : ''), onclick: () => choose({ id: f.id, title: f.name }) },
            h('span', { class: 'grow' }, f.name), f.admins_only ? h('span', { class: 'muted small' }, 'admins only') : null, f.id === current ? h('span', { class: 'muted small' }, 'linked now') : null)))
            : h('div', { class: 'sop-empty' }, 'No contact filters yet. Add them on the Contacts page (Edit filters).')),
        h('div', { class: 'dlg-foot' },
          current ? h('button', { type: 'button', class: 'btn danger', onclick: () => choose({ remove: true }) }, 'Remove link') : null,
          h('div', { class: 'spacer' }),
          h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'))
      ]);
      dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
      document.body.append(dlg);
      dlg.showModal();
    });
  }

  // Pick an SOP to link to (from the SOP editor). Resolves { id, title },
  // { remove: true } or null.
  function pickSopDialog({ current }, excludeId) {
    return new Promise((resolve) => {
      let result = null;
      const dlg = h('dialog', { class: 'sop-picker' });
      const search = h('input', { class: 'search', type: 'search', placeholder: 'Search SOPs', 'aria-label': 'Search SOPs' });
      const list = h('div', { class: 'sop-picker-list' });
      const choose = (r) => { result = r; dlg.close(); };
      const draw = () => {
        const q = search.value.trim().toLowerCase();
        const tabs = sopTabs();
        const rows = state.data.sops.filter((x) => x.id !== excludeId && `${x.title} ${x.category}`.toLowerCase().includes(q));
        list.replaceChildren();
        if (!rows.length) { list.append(h('div', { class: 'muted small sop-empty' }, state.data.sops.length > 1 ? 'No SOPs match.' : 'There are no other SOPs yet. Save the SOP you want to link to first.')); return; }
        for (const t of tabs) {
          const inTab = rows.filter((x) => x.category === t.name).sort(sopSort);
          if (!inTab.length) continue;
          append(list, [h('div', { class: `sop-picker-tab tc-${t.color}` }, h('span', { class: `sop-chip tc-${t.color}` }, t.name)),
            inTab.map((x) => h('button', { type: 'button', class: `sop-picker-item tc-${t.color}` + (x.id === current ? ' on' : ''), onclick: () => choose({ id: x.id, title: x.title }) },
              h('span', { class: 'grow' }, x.title), x.id === current ? h('span', { class: 'muted small' }, 'linked now') : null))]);
        }
      };
      search.addEventListener('input', draw);
      draw();
      append(dlg, [
        h('div', { class: 'dlg-head' }, h('h2', {}, 'Link to an SOP'),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('x'))),
        h('div', { class: 'dlg-body' },
          h('p', { class: 'muted small' }, 'Tip: select some words first to turn them into the link. Otherwise the SOP\'s title is put in.'),
          search, list),
        h('div', { class: 'dlg-foot' },
          current ? h('button', { type: 'button', class: 'btn danger', onclick: () => choose({ remove: true }) }, 'Remove link') : null,
          h('div', { class: 'spacer' }),
          h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'))
      ]);
      dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
      document.body.append(dlg);
      dlg.showModal();
      search.focus();
    });
  }

  // ------------------------------------------------------------------
  // Dialogs and forms
  // ------------------------------------------------------------------
  function openDialog({ title, body, buttons }) {
    const dlg = h('dialog', {});
    const close = () => dlg.close();
    append(dlg, [
      h('div', { class: 'dlg-head' }, h('h2', {}, title),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: close }, icon('x'))),
      h('div', { class: 'dlg-body' }, body),
      buttons ? h('div', { class: 'dlg-foot' }, buttons(close)) : null
    ]);
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
    return { close };
  }

  // Generic form dialog. Field types: text (default), textarea, select, checkbox,
  // number, date, time, tel, email, password, photo, weekdays, posts.
  // A field may have visible(values) to show/hide it as other fields change.
  function openForm({ title, fields, values = {}, submitLabel = 'Save', cancelLabel = 'Cancel', onSubmit, onDelete, deleteLabel = 'Delete', deleteConfirm, intro, wide, submitClass }) {
    const dlg = h('dialog', { class: wide ? 'wide' : null });
    const cleanups = [];
    const getters = {};
    const wraps = {};
    const photo = { file: null, remove: false };
    const body = h('div', { class: 'dlg-body' }, intro || null);

    for (const f of fields) {
      const id = 'f_' + f.name;
      let wrap;
      if (f.type === 'checkbox') {
        const input = h('input', { type: 'checkbox', id });
        input.checked = values[f.name] != null ? !!values[f.name] : !!f.default;
        getters[f.name] = () => input.checked;
        wrap = h('div', { class: 'field check' }, h('label', { for: id }, input, f.label), f.hint && h('div', { class: 'hint' }, f.hint));
      } else if (f.type === 'photo') {
        const preview = h('img', { class: 'preview' + (f.currentUrl ? '' : ' hidden'), alt: '' });
        if (f.currentUrl) preview.src = f.currentUrl;
        const file = h('input', { type: 'file', accept: 'image/*', id });
        const removeBtn = h('button', { type: 'button', class: 'btn small danger' + (f.currentUrl ? '' : ' hidden') }, 'Remove photo');
        file.addEventListener('change', () => {
          if (!file.files || !file.files[0]) return;
          photo.file = file.files[0];
          photo.remove = false;
          preview.src = URL.createObjectURL(photo.file);
          preview.classList.remove('hidden');
          removeBtn.classList.remove('hidden');
        });
        removeBtn.addEventListener('click', () => {
          photo.file = null;
          photo.remove = true;
          file.value = '';
          preview.classList.add('hidden');
          removeBtn.classList.add('hidden');
        });
        wrap = h('div', { class: 'field photo-field' }, h('label', { for: id }, f.label), preview, file,
          h('div', { class: 'actions' }, removeBtn), f.hint && h('div', { class: 'hint' }, f.hint));
      } else if (f.type === 'weekdays') {
        const sel = new Set(values[f.name] || f.default || []);
        const names = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
        const full = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        const row = h('div', { class: 'weekday-row', role: 'group', 'aria-label': f.label });
        names.forEach((n, i) => {
          const b = h('button', { type: 'button', class: 'wd' + (sel.has(i) ? ' on' : ''), 'aria-pressed': sel.has(i) ? 'true' : 'false', title: full[i] }, n);
          b.addEventListener('click', () => {
            if (sel.has(i)) sel.delete(i); else sel.add(i);
            b.classList.toggle('on', sel.has(i));
            b.setAttribute('aria-pressed', sel.has(i) ? 'true' : 'false');
            refreshVisibility();
          });
          row.append(b);
        });
        getters[f.name] = () => [...sel].sort();
        wrap = h('div', { class: 'field' }, h('label', {}, f.label), row, f.hint && h('div', { class: 'hint' }, f.hint));
      } else if (f.type === 'custom') {
        const box = h('div', { class: 'custom-field' });
        wrap = h('div', { class: 'field' }, h('label', {}, f.label), box, f.hint && h('div', { class: 'hint' }, f.hint));
        const c = f.build(box);
        getters[f.name] = c.get;
        if (c.destroy) cleanups.push(c.destroy);
      } else if (f.type === 'posts') {
        const editor = postsEditor(values[f.name] || [], f);
        getters[f.name] = editor.get;
        wrap = h('div', { class: 'field' }, h('label', {}, f.label), f.hint && h('div', { class: 'hint' }, f.hint), editor.el);
      } else {
        let input;
        if (f.type === 'textarea') input = h('textarea', { id, rows: f.rows || 8 });
        else if (f.type === 'select') input = h('select', { id }, f.options.map(([v, l]) => h('option', { value: v }, l)));
        else input = h('input', { type: f.type || 'text', id, autocomplete: f.autocomplete || 'off', inputmode: f.inputmode, placeholder: f.placeholder, list: f.list ? id + '_list' : null });
        const v = values[f.name];
        input.value = v != null ? v : (f.default != null ? f.default : (f.type === 'select' ? f.options[0][0] : ''));
        if (f.type === 'tel') { phoneInput(input); input.setAttribute('placeholder', f.placeholder || '(555) 555-5555'); }
        getters[f.name] = () => f.type === 'number' ? Number(input.value || 0)
          : f.type === 'password' ? input.value : f.type === 'tel' ? fmtPhone(input.value) : input.value.trim();
        getters[f.name].el = input;
        wrap = h('div', { class: 'field' },
          h('label', { for: id }, f.label + (f.required ? ' *' : '')), f.rich ? formatBar(input) : null, input,
          f.list ? h('datalist', { id: id + '_list' }, f.list.map((o) => h('option', { value: o }))) : null,
          f.hint && h('div', { class: 'hint' }, typeof f.hint === 'function' ? '' : f.hint));
      }
      wraps[f.name] = wrap;
      body.append(wrap);
    }

    const collect = () => { const out = {}; for (const f of fields) if (getters[f.name]) out[f.name] = getters[f.name](); return out; };
    function refreshVisibility() {
      const vals = collect();
      for (const f of fields) if (f.visible) wraps[f.name].classList.toggle('hidden', !f.visible(vals));
    }
    body.addEventListener('input', refreshVisibility);
    body.addEventListener('change', refreshVisibility);
    refreshVisibility();

    const err = h('div', { class: 'error-text hidden' });
    body.append(err);
    const saveBtn = h('button', { type: 'submit', class: 'btn ' + (submitClass || 'primary') }, submitLabel);
    const showErr = (m) => { err.textContent = m; err.classList.remove('hidden'); err.scrollIntoView({ block: 'nearest' }); };

    const foot = h('div', { class: 'dlg-foot' },
      onDelete ? h('button', {
        type: 'button', class: 'btn danger', onclick: async (e) => {
          if (deleteConfirm !== false && !confirm(deleteConfirm || 'Delete this? This cannot be undone.')) return;
          const btn = e.currentTarget;
          btn.disabled = true;
          try { await onDelete(); dlg.close(); } catch (ex) { showErr(friendlyError(ex)); btn.disabled = false; }
        }
      }, deleteLabel) : null,
      h('div', { class: 'spacer' }),
      h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, cancelLabel),
      saveBtn);

    const form = h('form', {
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        err.classList.add('hidden');
        const out = collect();
        for (const f of fields) {
          if (f.visible && !f.visible(out)) continue;
          if (f.required && !out[f.name]) {
            showErr(`${f.label} is required.`);
            if (getters[f.name].el) getters[f.name].el.focus();
            return;
          }
        }
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';
        try {
          await onSubmit(out, photo);
          dlg.close();
        } catch (ex) {
          showErr(friendlyError(ex));
          saveBtn.disabled = false;
          saveBtn.textContent = submitLabel;
        }
      }
    },
    h('div', { class: 'dlg-head' }, h('h2', {}, title),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('x'))),
    body, foot);

    dlg.append(form);
    dlg.addEventListener('close', () => { for (const c of cleanups) try { c(); } catch { /* already gone */ } dlg.remove(); });
    // Long forms (the SOP editor): don't lose work to a stray Esc, ✕ or Cancel.
    if (wide) {
      const start = JSON.stringify(collect());
      const keep = () => JSON.stringify(collect()) !== start && !confirm('Close without saving your changes?');
      dlg.addEventListener('cancel', (e) => { if (keep()) e.preventDefault(); });
      for (const b of [form.querySelector('.dlg-head .icon-btn'), [...foot.querySelectorAll('button')].find((x) => x.textContent === cancelLabel)]) {
        if (!b) continue;
        const guarded = b.cloneNode(true);   // a copy without the plain "close" handler
        guarded.addEventListener('click', (e) => { e.preventDefault(); if (!keep()) dlg.close(); });
        b.replaceWith(guarded);
      }
    }
    document.body.append(dlg);
    dlg.showModal();
  }

  // Rows of: post name · CCW preferred · default person · remove
  function postsEditor(initial, f) {
    const el = h('div', { class: 'posts-editor' });
    const list = h('div', {});
    const rows = [];
    const people = state.data.roster.filter((r) => r.active);
    const listId = 'posts_' + Math.random().toString(36).slice(2);
    const addRow = (p = {}) => {
      const name = h('input', { type: 'text', class: 'pe-name', placeholder: 'Post (e.g. Parking lot)', list: listId, 'aria-label': 'Post name' });
      name.value = p.post || '';
      const ccw = h('input', { type: 'checkbox', 'aria-label': 'CCW preferred' });
      ccw.checked = !!p.requires_ccw;
      const who = h('select', { class: 'pe-who', 'aria-label': f.personLabel || 'Default person' },
        h('option', { value: '' }, f.openLabel || 'Open'),
        people.map((r) => h('option', { value: r.id, disabled: !bgCleared(r) && r.id !== p.roster_id }, r.name + (r.ccw_qualified && (!r.ccw_expires_on || daysUntil(r.ccw_expires_on) >= 0) ? ' · CCW' : '') + (bgCleared(r) ? '' : ` (check ${BG_LABELS[bgStatus(r)]})`))));
      who.value = p.roster_id || '';
      const warn = h('div', { class: 'pe-warn hidden' });
      const check = () => {
        const r = people.find((x) => x.id === who.value);
        const bad = ccw.checked && r && !(r.ccw_qualified && (!r.ccw_expires_on || daysUntil(r.ccw_expires_on) >= 0));
        warn.textContent = bad ? `Heads up: ${r.name} isn't CCW-qualified (or it has expired). That's allowed; the post will be flagged.` : '';
        warn.classList.toggle('hidden', !bad);
      };
      ccw.addEventListener('change', check);
      who.addEventListener('change', check);
      const row = { id: p.id || null, name, ccw, who };
      const rm = h('button', { type: 'button', class: 'icon-btn pe-rm', 'aria-label': 'Remove post', onclick: () => { rows.splice(rows.indexOf(row), 1); rowEl.remove(); } }, icon('x'));
      const rowEl = h('div', { class: 'pe-row' },
        h('div', { class: 'pe-line' }, name, rm),
        h('div', { class: 'pe-line' }, h('label', { class: 'pe-ccw' }, ccw, 'CCW preferred'), who),
        warn);
      rows.push(row);
      list.append(rowEl);
      check();
    };
    (initial.length ? initial : []).forEach(addRow);
    el.append(list,
      h('datalist', { id: listId }, knownPosts().map((o) => h('option', { value: o }))),
      h('button', { type: 'button', class: 'btn small', onclick: () => { addRow(); list.lastChild.querySelector('input').focus(); } }, '+ Add post'));
    return {
      el,
      get: () => rows.map((r) => ({ id: r.id, post: r.name.value.trim(), requires_ccw: r.ccw.checked, roster_id: r.who.value || null }))
        .filter((r) => r.post)
    };
  }

  async function saveRow(table, id, row) {
    if (id) {
      const { error } = await sb.from(table).update(row).eq('id', id);
      if (error) throw error;
      return id;
    }
    const { data, error } = await sb.from(table).insert(row).select('id').single();
    if (error) throw error;
    return data && data.id;
  }
  async function deleteRow(table, id) {
    const { error } = await sb.from(table).delete().eq('id', id);
    if (error) throw error;
  }
  async function afterSave(table, msg) {
    await refreshTable(table);
    await resolvePhotos();
    if (table === 'sops') syncSopImages();
    render();
    if (msg) toast(msg);
  }

  // ------------------------------------------------------------------
  // Auth screens
  // ------------------------------------------------------------------
  function authCard(...content) {
    return h('div', { class: 'auth' }, h('div', { class: 'auth-card' },
      h('div', { class: 'auth-logo' }, h('img', { src: '/icons/icon-192.png', alt: '' }),
        h('div', {}, h('h1', {}, 'Koinos Security'), h('p', {}, 'Security team app'))),
      content));
  }

  const MIN_PASSWORD = 8;

  function signInView() {
    const a = state.auth;
    const signup = a.step === 'signup';
    const email = h('input', { type: 'email', id: 'email', class: 'input', autocomplete: 'email', inputmode: 'email', placeholder: 'you@example.com' });
    email.value = a.email;
    const pw = h('input', { type: 'password', id: 'password', class: 'input', autocomplete: signup ? 'new-password' : 'current-password' });
    const name = signup ? h('input', { type: 'text', id: 'fullname', class: 'input', autocomplete: 'name', placeholder: 'First and last name' }) : null;
    const pw2 = signup ? h('input', { type: 'password', id: 'password2', class: 'input', autocomplete: 'new-password' }) : null;
    // Self-declared at sign-up; an admin confirms before it goes on the roster.
    const ccw = signup ? h('input', { type: 'checkbox', id: 'su_ccw' }) : null;
    const ccwDate = signup ? h('input', { type: 'date', id: 'su_ccw_date', class: 'input' }) : null;
    const med = signup ? h('input', { type: 'checkbox', id: 'su_med' }) : null;
    const medQuals = signup ? h('input', { type: 'text', id: 'su_med_quals', class: 'input', placeholder: 'e.g. RN, EMT, Nurse Practitioner, MD, CPR/AED' }) : null;
    const ccwWrap = signup ? h('div', { class: 'field sub-field hidden' }, h('label', { for: 'su_ccw_date' }, 'Date received (if known)'), ccwDate) : null;
    const medWrap = signup ? h('div', { class: 'field sub-field hidden' }, h('label', { for: 'su_med_quals' }, 'Qualifications / certifications'), medQuals) : null;
    if (signup) {
      ccw.addEventListener('change', () => ccwWrap.classList.toggle('hidden', !ccw.checked));
      med.addEventListener('change', () => medWrap.classList.toggle('hidden', !med.checked));
    }
    const errEl = h('div', { class: 'error-text' + (a.error ? '' : ' hidden') }, a.error);
    const submitBtn = h('button', { class: 'btn primary block', type: 'submit' }, signup ? 'Create account' : 'Sign in');
    // Update the form in place so typed values are never wiped.
    a.showError = (m) => { a.error = m || ''; errEl.textContent = a.error; errEl.classList.toggle('hidden', !a.error); };
    a.setBusy = (b) => { a.busy = b; submitBtn.disabled = b; submitBtn.textContent = b ? 'Please wait…' : (signup ? 'Create account' : 'Sign in'); };
    const fail = (m) => a.showError(m);

    const form = h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        a.email = email.value.trim().toLowerCase();
        if (!validEmail(a.email)) return fail('Enter a valid email address.');
        if (signup) {
          if (!name.value.trim()) return fail('Enter your name.');
          if (pw.value.length < MIN_PASSWORD) return fail(`Password must be at least ${MIN_PASSWORD} characters.`);
          if (pw.value !== pw2.value) return fail("Passwords don't match.");
          if (med.checked && !medQuals.value.trim()) return fail('List your medical qualifications (e.g. RN, EMT), or untick the medical box.');
          doSignUp(a.email, pw.value, name.value.trim(), {
            ccw: ccw.checked, ccw_received_on: ccw.checked ? ccwDate.value : '',
            medical: med.checked, medical_quals: med.checked ? medQuals.value.trim() : ''
          });
        } else {
          if (!pw.value) return fail('Enter your password.');
          doSignIn(a.email, pw.value);
        }
      }
    },
    h('p', { class: 'lead' }, signup ? 'Create your account. A team admin will approve it before you can see team information.' : 'Sign in to continue.'),
    signup ? h('div', { class: 'field' }, h('label', { for: 'fullname' }, 'Your name'), name) : null,
    h('div', { class: 'field' }, h('label', { for: 'email' }, 'Email'), email),
    h('div', { class: 'field' }, h('label', { for: 'password' }, 'Password'), pw,
      signup ? h('div', { class: 'hint' }, `At least ${MIN_PASSWORD} characters.`) : null),
    signup ? h('div', { class: 'field' }, h('label', { for: 'password2' }, 'Confirm password'), pw2) : null,
    signup ? h('fieldset', { class: 'declare' },
      h('legend', {}, 'About you (a team admin will confirm)'),
      h('div', { class: 'field check' }, h('label', { for: 'su_ccw' }, ccw, 'I have a CCW qualification')), ccwWrap,
      h('div', { class: 'field check' }, h('label', { for: 'su_med' }, med, 'I have medical training and can be a first responder for medical emergencies')), medWrap) : null,
    submitBtn,
    errEl,
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'btn small', onclick: () => { a.step = signup ? 'signin' : 'signup'; a.error = ''; a.email = email.value.trim(); render(); } },
        signup ? 'I already have an account' : 'Create an account')),
    signup ? null : h('p', { class: 'muted small' }, 'Forgot your password? Contact your team leader.'));
    return authCard(form);
  }

  async function doSignIn(email, password) {
    const a = state.auth;
    a.showError(''); a.setBusy(true);
    const { error } = await sb.auth.signInWithPassword({ email, password });
    a.setBusy(false);
    if (error) {
      a.showError(/invalid login credentials/i.test(error.message) ? 'Wrong email or password.' : friendlyError(error));
      return;
    }
    state.auth = { step: 'signin', email: '', busy: false, error: '' };
    // onAuthStateChange picks up the new session.
  }

  async function doSignUp(email, password, fullName, declared = {}) {
    const a = state.auth;
    a.showError(''); a.setBusy(true);
    const { data, error } = await sb.auth.signUp({ email, password, options: { data: { full_name: fullName, ...declared } } });
    a.setBusy(false);
    if (error) {
      a.showError(/already registered|already exists/i.test(error.message)
        ? 'An account with that email already exists. Sign in instead.'
        : friendlyError(error));
      return;
    }
    if (!data.session) {
      a.step = 'signin';
      a.error = 'Account created, but email confirmation is still turned on in Supabase. Ask your admin to turn it off, then sign in.';
      render();
      return;
    }
    state.auth = { step: 'signin', email: '', busy: false, error: '' };
  }

  function nameView() {
    const input = h('input', { type: 'text', id: 'fullname', class: 'input', autocomplete: 'name', placeholder: 'First and last name' });
    const err = h('div', { class: 'error-text hidden' });
    return authCard(h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        const name = input.value.trim();
        if (!name) { err.textContent = 'Please enter your name.'; err.classList.remove('hidden'); return; }
        const { error } = await sb.rpc('update_my_name', { new_name: name });
        if (error) { err.textContent = friendlyError(error); err.classList.remove('hidden'); return; }
        state.profile.full_name = name;
        cacheSet('profile', state.profile);
        await enterApp();
      }
    },
    h('p', { class: 'lead' }, 'Welcome! What name should the team see?'),
    h('div', { class: 'field' }, h('label', { for: 'fullname' }, 'Your name'), input),
    h('button', { class: 'btn primary block', type: 'submit' }, 'Continue'), err));
  }

  function pendingView() {
    return authCard(
      h('p', { class: 'lead' }, `Thanks, ${state.profile.full_name}. Your account is waiting for approval from a team admin.`),
      h('p', { class: 'muted small' }, `Signed in as ${state.profile.email}. Let your team leader know you've signed up.`),
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', onclick: async () => { await loadProfile(); await enterApp(); if (!isMember()) toast('Still waiting for approval'); } }, 'Check again'),
        h('button', { class: 'btn', onclick: signOut }, 'Sign out')));
  }

  function errorView() {
    return authCard(
      h('p', { class: 'lead' }, state.profileError),
      h('div', { class: 'actions' },
        h('button', { class: 'btn primary', onclick: async () => { await loadProfile(); await enterApp(); } }, 'Try again'),
        h('button', { class: 'btn', onclick: signOut }, 'Sign out')));
  }

  async function loadProfile() {
    const uid = state.session && state.session.user.id;
    if (!uid) return;
    const { data, error } = await sb.from('profiles').select('*').eq('id', uid).maybeSingle();
    if (error) {
      const cached = cacheGet('profile');
      if (cached && cached.id === uid) { state.profile = cached; state.profileError = null; return; }
      state.profile = null;
      state.profileError = /does not exist|PGRST20|schema cache/i.test(error.message || '')
        ? 'The app database has not been set up yet. Run supabase/schema.sql in the Supabase SQL editor, then try again.'
        : friendlyError(error);
      return;
    }
    if (!data) {
      state.profile = null;
      state.profileError = 'Your account profile was not found. If the database was set up after you signed up, sign out and sign in again.';
      return;
    }
    state.profile = data;
    state.profileError = null;
    cacheSet('profile', data);
  }

  async function enterApp() {
    if (isMember() && state.profile.full_name) {
      loadCachedData();
      render();
      syncSopImages();   // offline: show the saved pictures straight away
      resolvePhotos().then(render, () => {});
      await refreshAll();
      subscribe();
      syncPush();
      maybePromptProfile();
    } else {
      render();
    }
  }

  async function signOut() {
    unsubscribe();
    setIconBadge(0);
    try { await sb.auth.signOut(); } catch { /* offline — local session is still cleared below */ }
    cacheClear();
    state.session = null;
    state.profile = null;
    state.profileError = null;
    state.profilePrompted = false;
    state.data = emptyData();
    for (const u of Object.values(state.photoUrls)) URL.revokeObjectURL(u);
    state.photoUrls = {};
    state.sopTrail = [];
    forgetSopImages();
    forgetSiteMap();
    try { if (window.caches) caches.delete(PHOTO_CACHE); } catch { /* ignore */ }
    history.replaceState(null, '', '/');
    render();
  }

  // ------------------------------------------------------------------
  // Routing and main layout
  // ------------------------------------------------------------------
  const TABS = [
    ['alerts', 'Alerts', 'bell'],
    ['schedule', 'Sched', 'calendar'],
    ['sops', 'SOPs', 'book'],
    ['map', 'Map', 'globe'],
    ['board', 'Board', 'msg'],
    ['contacts', 'Contacts', 'phone'],
    ['attendance', 'Count', 'clipboard'],
    ['more', 'More', 'menu']
  ];
  function route() {
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    return [parts[0] || 'alerts', parts[1] ? decodeURIComponent(parts[1]) : null, parts[2] ? decodeURIComponent(parts[2]) : null];
  }
  const topAction = (label, fn) => h('button', { class: 'top-action', onclick: fn }, label);
  function empty(text, ic) { return h('div', { class: 'empty' }, ic ? icon(ic) : null, h('div', {}, text)); }
  const isLive = (b) => b.active && (!b.expires_at || new Date(b.expires_at).getTime() > Date.now());
  const unseenAlerts = () => state.data.bulletins.filter((b) => isLive(b) && new Date(b.created_at).getTime() > state.lastSeenAlerts).length;
  const pendingCount = () => state.data.profiles.filter((p) => p.role === 'pending').length;

  // App icon badge: the number on the Home Screen icon (iPhone 16.4+ from the
  // Home Screen with notifications allowed; Chrome/Edge on computers; Android
  // shows a dot from the notification instead). It counts what's new: unseen
  // alerts, unseen board posts and replies, and "are you still on?" checks to
  // answer. The count is also saved for the offline helper (sw.js), which adds
  // one for each notification that arrives while the app is closed.
  function setIconBadge(n) {
    if (state.iconBadge === n) return;
    state.iconBadge = n;
    try { if ('setAppBadge' in navigator) (n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {}); } catch { /* not supported */ }
    try { if (window.caches) caches.open('koinos-badge').then((c) => c.put('/badge-count', new Response(String(n)))).catch(() => {}); } catch { /* not supported */ }
  }

  // Swipe on the bottom bar to move one tab in the direction of the swipe.
  function swipeTabs(nav, activeTab) {
    let x0 = null, y0 = 0, swiped = false;
    nav.addEventListener('touchstart', (e) => { const t = e.touches[0]; x0 = t.clientX; y0 = t.clientY; swiped = false; }, { passive: true });
    nav.addEventListener('touchend', (e) => {
      if (x0 == null) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - x0, dy = t.clientY - y0;
      x0 = null;
      if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      const i = TABS.findIndex(([k]) => k === activeTab);
      // Follows the thumb: swipe left → the tab to the left; swipe right → the tab to the right.
      const next = TABS[Math.min(TABS.length - 1, Math.max(0, i + (dx < 0 ? -1 : 1)))];
      swiped = true;
      if (next && next[0] !== activeTab) location.hash = '#/' + next[0];
    }, { passive: true });
    // A swipe that ends on a tab shouldn't also count as tapping it.
    nav.addEventListener('click', (e) => { if (swiped) { e.preventDefault(); swiped = false; } }, true);
    return nav;
  }

  function mainView() {
    let [tab, id, sub] = route();
    if ((tab === 'users' || tab === 'assignments') && !isAdmin()) tab = 'more';
    if (tab !== 'users') state.pushDevicesAsked = false;   // reload who has notifications next time Manage users opens
    if (tab === 'attendance-setup' && !isAdmin()) tab = 'attendance';
    if (tab === 'background' && !(isAdmin() || isOfficeAdmin())) tab = 'more';
    if (tab !== 'contacts' && tab !== 'map' && state.returnTo && !(tab === 'sops' && '#/sops/' + id === state.returnTo.hash)) state.returnTo = null;
    if (tab === 'teams' && (!isAdmin() || !teamsEnabled())) tab = 'contacts';
    if (tab === 'team') {   // the old Team tab: now Contacts → Security Team
      tab = 'contacts'; state.contactQuery = '';
      history.replaceState(null, '', '#/contacts');
    }
    const views = { alerts: alertsView, schedule: scheduleView, confirm: confirmView, board: boardView, attendance: attendanceView, sops: sopsView, contacts: contactsView, more: moreView, users: usersView, assignments: assignmentsView, 'attendance-setup': attendanceSetupView, teams: teamsAdminView, activation: activationView, background: backgroundView, map: mapView };
    const v = (views[tab] || alertsView)(id, sub);
    const activeTab = (tab === 'users' || tab === 'background') ? 'more' : (tab === 'assignments' || tab === 'confirm') ? 'schedule' : tab === 'attendance-setup' ? 'attendance' : tab === 'teams' ? 'contacts' : tab === 'activation' ? 'alerts' : (views[tab] ? tab : 'alerts');

    if (activeTab === 'alerts') {
      state.lastSeenAlerts = Date.now();
      cacheSet('lastSeenAlerts', state.lastSeenAlerts);
    }
    const alertCount = activeTab === 'alerts' ? 0 : unseenAlerts();
    const moreCount = isAdmin() ? pendingCount() : 0;
    setIconBadge(unseenAlerts() + unseenBoard() + myAskedShifts().length);

    return h('div', { class: 'shell' },
      h('header', { class: 'topbar' },
        v.back ? h('button', { class: 'icon-btn', 'aria-label': 'Back', onclick: () => { if (v.onBack) v.onBack(); location.hash = v.back; } }, icon('back')) : null,
        h('h1', {}, v.title),
        v.action || null),
      navigator.onLine ? null : h('div', { class: 'offline-bar' }, 'Offline — showing saved information'),
      activationBar(),
      viewAsBar(),
      updateBar(),
      h('main', {}, v.content),
      swipeTabs(h('nav', { class: 'tabbar', 'aria-label': 'Main' }, TABS.map(([key, label, ic]) => {
        const count = key === 'alerts' ? alertCount : key === 'more' ? moreCount : key === 'schedule' ? coverCount() + myAskedShifts().length : key === 'board' && activeTab !== 'board' ? unseenBoard() : key === 'attendance' ? openCountsCount() : 0;
        return h('a', { href: '#/' + key, class: activeTab === key ? 'active' : null, 'aria-current': activeTab === key ? 'page' : null },
          icon(ic), label, count ? h('span', { class: 'dot' }, count > 9 ? '9+' : count) : null);
      })), activeTab));
  }

  // ------------------------------------------------------------------
  // Alerts (bulletins / BOLO)
  // ------------------------------------------------------------------
  const PRIORITY_RANK = { urgent: 0, caution: 1, info: 2 };
  function alertsView() {
    const live = state.data.bulletins.filter(isLive);
    const archived = state.data.bulletins.filter((b) => !isLive(b));
    const showing = (state.showArchived ? archived : live).slice().sort((a, b) =>
      state.showArchived
        ? new Date(b.created_at) - new Date(a.created_at)
        : (PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]) || (new Date(b.created_at) - new Date(a.created_at)));

    const content = [];
    const nudge = pushNudge();
    if (nudge) content.push(nudge);
    content.push(h('div', { class: 'chips' },
      h('button', { class: 'chip' + (state.showArchived ? '' : ' on'), onclick: () => { state.showArchived = false; render(); } }, `Current (${live.length})`),
      h('button', { class: 'chip' + (state.showArchived ? ' on' : ''), onclick: () => { state.showArchived = true; render(); } }, `Past (${archived.length})`)));
    if (!showing.length) content.push(empty(state.showArchived ? 'No past bulletins' : 'No active bulletins right now', 'bell'));
    for (const b of showing) content.push(bulletinCard(b));

    if (!activeActivation() && (isAdmin() || teamsOn() || teamWideRally())) {
      content.unshift(isAdmin()
        ? h('div', { class: 'actions activation-entry' }, h('button', { class: 'btn activate-btn', onclick: activateTeam }, '🚨 Activate Security Team'), h('a', { class: 'btn small', href: '#/activation' }, teamsOn() ? 'Teams & rally points' : 'Rally Location'))
        : h('a', { class: 'list-item card-link', href: '#/activation' }, h('div', { class: 'grow' }, h('div', { class: 'title' }, 'Emergency activation'),
          h('div', { class: 'sub' }, teamsOn() ? 'Your team, Rally Point and procedure' : 'Rally Location: ' + teamWideRally())), icon('chev')));
    }
    return { title: 'Alerts', action: isAdmin() ? topAction('+ New', () => editBulletin()) : null, content };
  }

  function bulletinCard(b) {
    const url = b.photo_path && state.photoUrls[b.photo_path];
    const live = isLive(b);
    return h('article', { class: `card bulletin p-${b.priority}` + (live ? '' : ' inactive') },
      h('div', { class: 'head' },
        h('span', { class: 'badge' + (b.kind === 'bolo' ? ' bolo' : '') }, b.kind === 'bolo' ? 'BOLO' : 'Bulletin'),
        b.priority !== 'info' ? h('span', { class: 'badge ' + b.priority }, b.priority) : null,
        !live ? h('span', { class: 'badge muted-badge' }, b.active ? 'Expired' : 'Archived') : null,
        h('time', { datetime: b.created_at, title: fmtDateTime(b.created_at) }, relTime(b.created_at))),
      url ? h('img', { class: 'bulletin-photo', src: url, alt: 'Bulletin photo', loading: 'lazy', onclick: () => viewPhoto(url) })
        : (b.photo_path ? h('div', { class: 'muted small' }, 'Photo available when online') : null),
      h('h3', {}, b.title),
      b.body ? richText(b.body, 'body-text') : null,
      h('div', { class: 'meta' },
        [nameOf(b.created_by) && `Posted by ${nameOf(b.created_by)}`, b.expires_at && `${live ? 'Expires' : 'Expired'} ${fmtDateTime(b.expires_at)}`].filter(Boolean).join(' · ')),
      isAdmin() ? h('div', { class: 'actions' },
        h('button', { class: 'btn small', onclick: () => editBulletin(b) }, 'Edit'),
        h('button', { class: 'btn small', onclick: () => setBulletinActive(b, !b.active) }, b.active ? 'Archive' : 'Restore')) : null);
  }

  async function setBulletinActive(b, active) {
    try {
      await saveRow('bulletins', b.id, { active });
      await afterSave('bulletins', active ? 'Bulletin restored' : 'Bulletin archived');
    } catch (e) { toast(friendlyError(e)); }
  }

  function editBulletin(b) {
    const isNew = !b;
    b = b || {};
    openForm({
      title: isNew ? 'New bulletin' : 'Edit bulletin',
      values: { ...b, expires_at: toLocalInput(b.expires_at) },
      fields: [
        { name: 'kind', label: 'Type', type: 'select', options: [['bulletin', 'Safety bulletin'], ['bolo', 'BOLO (be on the lookout)']] },
        { name: 'priority', label: 'Priority', type: 'select', options: [['info', 'Info'], ['caution', 'Caution'], ['urgent', 'Urgent']] },
        { name: 'title', label: 'Title', required: true, placeholder: 'e.g. Grey sedan seen circling lot' },
        { name: 'body', label: 'Details', type: 'textarea', rich: true, rows: 6, placeholder: 'Description, what to do, who to notify…' },
        { name: 'photo', label: 'Photo', type: 'photo', currentUrl: b.photo_path ? state.photoUrls[b.photo_path] : null },
        { name: 'expires_at', label: 'Expires (optional)', type: 'datetime-local', hint: 'Leave blank to keep it up until you archive it.' },
        ...(isNew ? [] : [{ name: 'active', label: 'Active', type: 'checkbox' }])
      ],
      submitLabel: isNew ? 'Post' : 'Save',
      onSubmit: async (v, photo) => {
        const ph = await applyPhoto('bulletins', b.photo_path, photo);
        const row = {
          kind: v.kind, priority: v.priority, title: v.title, body: v.body,
          photo_path: ph.path,
          expires_at: v.expires_at ? new Date(v.expires_at).toISOString() : null
        };
        if (!isNew) row.active = v.active;
        try { await saveRow('bulletins', b.id, row); } catch (e) { if (ph.path && ph.path !== b.photo_path) removePhoto(ph.path); throw e; }
        removePhoto(ph.oldToRemove);
        if (isNew) notifyServer();
        await afterSave('bulletins', isNew ? 'Bulletin posted' : 'Saved');
      },
      onDelete: isNew ? null : async () => {
        await deleteRow('bulletins', b.id);
        removePhoto(b.photo_path);
        await afterSave('bulletins', 'Bulletin deleted');
      },
      deleteConfirm: 'Delete this bulletin permanently? (Use Archive instead to keep a record.)'
    });
  }

  // ------------------------------------------------------------------
  // SOPs
  // ------------------------------------------------------------------
  function groupBy(rows, key) {
    const groups = new Map();
    for (const r of rows) {
      const k = r[key] || 'General';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    return groups;
  }
  const categoriesOf = (rows) => [...new Set(rows.map((r) => r.category).filter(Boolean))];

  // SOP tabs (rolodex): the admin-ordered, colored categories, plus a gray tab
  // for any category an SOP uses that isn't one of them (shouldn't happen
  // once tabs are set up, but nothing ever goes missing).
  const SOP_COLORS = [['red', 'Red'], ['orange', 'Orange'], ['yellow', 'Yellow'], ['green', 'Green'], ['teal', 'Teal'], ['blue', 'Blue'], ['purple', 'Purple'], ['pink', 'Pink'], ['gray', 'Gray']];
  const tabKey = (t) => (t.id ? 'id:' + t.id : 'name:' + t.name);
  function sopTabs() {
    const tabs = state.data.sop_categories.slice().sort((a, b) => a.sort_order - b.sort_order)
      .map((c) => ({ id: c.id, name: c.name, color: c.color }));
    for (const n of categoriesOf(state.data.sops)) if (!tabs.some((t) => t.name === n)) tabs.push({ name: n, color: 'gray' });
    if (!tabs.length) tabs.push({ name: 'General', color: 'green' });
    return tabs;
  }
  function currentSopTab() {
    const tabs = sopTabs();
    return tabs.find((t) => tabKey(t) === state.sopTab) || tabs[0];
  }
  // While Teams is off, the teams' own procedures (Alpha…Delta) are hidden from
  // members; admins still see them, marked, so they can keep working on them.
  const sopHiddenByTeams = (s) => !teamsEnabled() && state.data.teams.some((t) => t.sop_id === s.id);
  const visibleSops = () => (isAdmin() ? state.data.sops : state.data.sops.filter((s) => !sopHiddenByTeams(s)));
  const hiddenChip = (s) => (isAdmin() && sopHiddenByTeams(s) ? h('span', { class: 'badge muted-badge inline', title: 'Members don\'t see this while Teams is off (More → App settings).' }, 'Hidden: Teams off') : null);
  const sopTabOf = (name) => sopTabs().find((t) => t.name === name) || { name, color: 'gray' };
  const sopSort = (a, b) => (a.sort_order - b.sort_order) || a.title.localeCompare(b.title);

  function sopsView(id) {
    if (id) return sopDetailView(id);
    state.sopTrail = [];
    const search = h('input', { class: 'search', type: 'search', placeholder: 'Search all SOPs', 'aria-label': 'Search all SOPs' });
    search.value = state.sopQuery;
    const wrap = h('div', {});
    const draw = () => wrap.replaceChildren(rolodex(search, draw));
    search.addEventListener('input', () => { state.sopQuery = search.value; draw(); });
    draw();
    return { title: 'SOPs', action: isAdmin() ? topAction('+ New', () => editSop(null, { category: currentSopTab().name })) : null, content: [search, wrap] };
  }

  function rolodex(search, draw) {
    const tabs = sopTabs();
    const cur = currentSopTab();
    const ql = state.sopQuery.trim().toLowerCase();
    const searching = !!ql;
    const count = (t) => visibleSops().filter((s) => s.category === t.name).length;

    const rail = h('nav', { class: 'sop-rail', 'aria-label': 'SOP categories' }, tabs.map((t) => h('button', {
      type: 'button',
      class: `sop-tab tc-${t.color}` + (!searching && tabKey(t) === tabKey(cur) ? ' on' : ''),
      'aria-pressed': !searching && tabKey(t) === tabKey(cur) ? 'true' : 'false',
      title: `${t.name} (${count(t)})`,
      onclick: () => {
        state.sopTab = tabKey(t);
        cacheSet('sopTab', state.sopTab);
        if (state.sopQuery) { state.sopQuery = ''; search.value = ''; }
        draw();
      }
    }, h('span', {}, t.name))));

    let panel;
    if (searching) {
      const rows = visibleSops().filter((s) => `${s.title} ${s.category} ${sopPlain(s.body, s.format)}`.toLowerCase().includes(ql))
        .sort((a, b) => (tabs.findIndex((t) => t.name === a.category) - tabs.findIndex((t) => t.name === b.category)) || sopSort(a, b));
      panel = h('section', { class: 'sop-panel tc-search' },
        h('div', { class: 'sop-panel-head' }, h('h2', {}, 'Search results'), h('span', { class: 'muted small' }, `${rows.length} found in all tabs`)),
        rows.length ? h('div', { class: 'sop-items' }, rows.map((s) => sopItem(s, true)))
          : h('div', { class: 'sop-empty' }, state.data.sops.length ? 'No SOPs match your search.' : 'No SOPs yet.',
            isAdmin() ? h('div', { class: 'actions' }, h('button', { class: 'btn small primary', onclick: () => editSop(null, { category: cur.name, title: state.sopQuery.trim() }) }, '+ New SOP')) : null));
    } else {
      const rows = visibleSops().filter((s) => s.category === cur.name).sort(sopSort);
      panel = h('section', { class: `sop-panel tc-${cur.color}` },
        h('div', { class: 'sop-panel-head' }, h('h2', {}, cur.name), h('span', { class: 'muted small' }, rows.length === 1 ? '1 SOP' : `${rows.length} SOPs`)),
        rows.length ? h('div', { class: 'sop-items' }, rows.map((s) => sopItem(s, false)))
          : h('div', { class: 'sop-empty' }, `No SOPs in ${cur.name} yet.`),
        isAdmin() ? h('div', { class: 'sop-panel-foot' }, h('button', { class: 'btn small', onclick: editSopTabs }, 'Edit tabs')) : null);
    }
    return h('div', { class: 'rolodex' }, panel, rail);
  }

  function sopItem(s, showTab) {
    const t = sopTabOf(s.category);
    return h('a', { class: 'sop-item', href: '#/sops/' + encodeURIComponent(s.id) },
      h('div', { class: 'grow' },
        showTab ? h('span', { class: `sop-chip tc-${t.color}` }, t.name) : null,
        h('div', { class: 'title' }, s.title, hiddenChip(s)),
        h('div', { class: 'sub' }, sopPlain(s.body, s.format).split('\n').find((l) => l.trim()) || '')),
      icon('chev'));
  }

  // Admins: name, color and order the tabs.
  // Shared tab editor (SOP tabs, Contact tabs): name, color and order.
  function tabEditor({ title, intro, tabs, countOf, itemWord, rpc, onSaved, visibility = false, allowNone = false, removeText = null, addLabel = '+ Add tab', savedText = 'Tabs saved' }) {
    const rows = tabs.map((t) => ({ id: t.id || null, name: t.name, color: t.color, admins_only: !!t.admins_only, k: Math.random().toString(36).slice(2) }));
    const list = h('div', { class: 'tab-editor' });
    const draw = () => {
      list.replaceChildren(...rows.map((r, i) => {
        const n = r.id ? countOf(r.name) : 0;
        const name = h('input', { type: 'text', class: 'input', value: r.name, maxlength: 40, placeholder: 'Tab name', 'aria-label': 'Tab name', id: 'te_' + r.k });
        name.addEventListener('input', () => { r.name = name.value; });
        const palette = h('div', { class: 'te-palette' + (r.open ? '' : ' hidden'), role: 'group', 'aria-label': 'Tab color' },
          SOP_COLORS.map(([c, label]) => h('button', {
            type: 'button', class: `te-swatch tc-${c}` + (r.color === c ? ' on' : ''), title: label, 'aria-label': label,
            'aria-pressed': r.color === c ? 'true' : 'false',
            onclick: () => { r.color = c; r.open = false; draw(); }
          })));
        return h('div', { class: 'te-row' },
          h('div', { class: 'te-line' },
            h('span', { class: 'te-num' }, i),
            h('button', { type: 'button', class: `te-swatch tc-${r.color} on`, 'aria-label': 'Change color', title: 'Change color', onclick: () => { r.open = !r.open; draw(); } }),
            name,
            h('button', { type: 'button', class: 'icon-btn mini', 'aria-label': 'Move up', disabled: i === 0 || null, onclick: () => { [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]; draw(); } }, '↑'),
            h('button', { type: 'button', class: 'icon-btn mini', 'aria-label': 'Move down', disabled: i === rows.length - 1 || null, onclick: () => { [rows[i + 1], rows[i]] = [rows[i], rows[i + 1]]; draw(); } }, '↓'),
            h('button', {
              type: 'button', class: 'icon-btn mini', 'aria-label': 'Remove tab', onclick: () => {
                if (rows.length === 1 && !allowNone) { toast('Keep at least one tab.'); return; }
                const dest = rows.find((x) => x !== r);
                if (removeText) { if (r.id && !confirm(removeText(r, n))) return; }
                else if (n && !confirm(`${n} ${itemWord}${n > 1 ? 's' : ''} in "${r.name}" will move to "${dest.name}" (the first tab) when you save. Remove the tab?`)) return;
                rows.splice(i, 1); draw();
              }
            }, icon('x'))),
          visibility ? h('label', { class: 'te-vis' }, (() => {
            const cb = h('input', { type: 'checkbox' });
            cb.checked = r.admins_only;
            cb.addEventListener('change', () => { r.admins_only = cb.checked; });
            return cb;
          })(), 'Admins only (hidden from members)') : null,
          palette);
      }));
    };
    draw();
    openDialog({
      title,
      body: [
        h('p', { class: 'muted small dlg-intro' }, intro),
        list,
        h('button', { type: 'button', class: 'btn small', onclick: () => { const r = { id: null, name: '', color: 'gray', k: Math.random().toString(36).slice(2) }; rows.push(r); draw(); const el = document.getElementById('te_' + r.k); if (el) el.focus(); } }, addLabel)
      ],
      buttons: (close) => [
        h('button', { class: 'btn', onclick: close }, 'Cancel'),
        h('button', {
          class: 'btn primary', onclick: async (e) => {
            const btn = e.currentTarget;
            const clean = rows.map((r) => ({ id: r.id, name: r.name.trim(), color: r.color, ...(visibility ? { admins_only: r.admins_only } : {}) }));
            if (clean.some((r) => !r.name)) { toast('Every one needs a name.'); return; }
            btn.disabled = true;
            const { error } = await sb.rpc(rpc, { p: clean });
            if (error) { toast(friendlyError(error), 6000); btn.disabled = false; return; }
            close();
            await onSaved(clean);
            render();
            toast(savedText);
          }
        }, 'Save')
      ]
    });
  }
  function editSopTabs() {
    tabEditor({
      title: 'Edit SOP tabs',
      intro: 'Tabs show top to bottom in this order (0 is first). Tap the color dot to change a tab\'s color. Renaming a tab renames it on its SOPs.',
      tabs: sopTabs(), itemWord: 'SOP', rpc: 'save_sop_categories',
      countOf: (name) => state.data.sops.filter((s) => s.category === name).length,
      onSaved: async (clean) => {
        // Stay on the same tab even if it was renamed (tabs are remembered by id).
        const cur = currentSopTab();
        if (!cur.id) { const same = clean.find((r) => r.name === cur.name && !r.id); if (!same) state.sopTab = null; }
        await Promise.all([refreshTable('sop_categories'), refreshTable('sops')]);
        if (!state.sopTab || !sopTabs().some((t) => tabKey(t) === state.sopTab)) state.sopTab = tabKey(sopTabs()[0]);
        cacheSet('sopTab', state.sopTab);
      }
    });
  }


  function sopDetailView(id) {
    const s = visibleSops().find((x) => x.id === id);
    if (!s) return { title: 'SOP', back: '#/sops', content: empty('This SOP was not found.', 'book') };
    const who = nameOf(s.updated_by);
    // Back goes to the SOP whose link brought you here (e.g. Alpha → Fire).
    const trail = state.sopTrail;
    const at = trail.indexOf(s.id);
    if (at >= 0) trail.length = at;
    const from = sopById(trail[trail.length - 1]);
    if (trail.length && !from) trail.length = 0;
    const body = sopBody(s.body, s.format, 'sop-body');
    body.addEventListener('click', (e) => {
      const a = e.target.closest && e.target.closest('a.sop-link, a.rt-map');
      if (!a) return;
      if (a.classList.contains('rt-map')) mapState().routeId = undefined;   // open the view fresh each time
      if (a.classList.contains('contact-link') || a.classList.contains('rt-map')) state.returnTo = { hash: '#/sops/' + s.id, title: s.title, scroll: window.scrollY };
      else state.sopTrail.push(s.id);
    });
    // Other SOPs that link here.
    const needle = '#/sops/' + s.id;
    const linkedFrom = visibleSops().filter((x) => x.id !== s.id && x.format === 'html' && String(x.body || '').toLowerCase().includes(needle)).sort((a, b) => a.title.localeCompare(b.title));
    return {
      title: s.category || 'SOP',
      back: from ? '#/sops/' + encodeURIComponent(from.id) : '#/sops',
      onBack: () => { if (from) state.sopTrail.pop(); },
      action: isAdmin() ? topAction('Edit', () => editSop(s)) : null,
      content: h('article', { class: `card sop-detail tc-${sopTabOf(s.category).color}` },
        from ? h('a', { class: 'sop-back-link', href: '#/sops/' + encodeURIComponent(from.id), onclick: () => state.sopTrail.pop() }, '‹ Back to ' + from.title) : null,
        h('span', { class: `sop-chip tc-${sopTabOf(s.category).color}` }, s.category || 'General'),
        h('h2', {}, s.title),
        h('div', { class: 'meta' }, `Updated ${fmtDateTime(s.updated_at)}${who ? ' by ' + who : ''}`),
        isAdmin() && sopHiddenByTeams(s) ? h('div', { class: 'notice' }, 'This is a team procedure. Members don\'t see it while Teams is off (More → App settings).') : null,
        body,
        linkedFrom.length ? h('div', { class: 'sop-linked-from' }, h('span', { class: 'muted small' }, 'Linked from'),
          linkedFrom.map((x) => h('a', { class: `sop-link tc-${sopTabOf(x.category).color}`, href: '#/sops/' + encodeURIComponent(x.id) }, x.title))) : null,
        isAdmin() && s.prev_body != null ? h('div', { class: 'actions' },
          h('button', { class: 'btn small', onclick: () => revertSop(s) }, 'Revert to previous version')) : null)
    };
  }

  function revertSop(s) {
    const who = nameOf(s.prev_updated_by);
    openDialog({
      title: 'Previous version',
      body: [
        h('div', { class: 'notice' }, 'Reverting replaces the current text with this version. The current text becomes the new "previous version", so you can switch back if needed.'),
        h('div', { class: 'meta' }, `Saved ${fmtDateTime(s.prev_updated_at)}${who ? ' by ' + who : ''}`),
        h('h3', {}, s.prev_title),
        s.prev_category !== s.category ? h('div', { class: 'muted small' }, 'Category: ' + s.prev_category) : null,
        sopBody(s.prev_body, s.prev_format, 'sop-body')
      ],
      buttons: (close) => [
        h('button', { class: 'btn', onclick: close }, 'Cancel'),
        h('button', {
          class: 'btn primary', onclick: async (e) => {
            e.currentTarget.disabled = true;
            try {
              const row = { title: s.prev_title, category: s.prev_category, body: s.prev_body };
              if ('format' in s) row.format = s.prev_format || 'text';
              await saveRow('sops', s.id, row);
              close();
              await afterSave('sops', 'Reverted to previous version');
            } catch (ex) { toast(friendlyError(ex)); e.currentTarget.disabled = false; }
          }
        }, 'Revert')
      ]
    });
  }

  // The editor (≈140 KB) is only downloaded when an admin opens it.
  let sopEditorLoading = null;
  function loadSopEditor() {
    if (window.KoinosEditor) return Promise.resolve();
    if (!sopEditorLoading) {
      sopEditorLoading = new Promise((resolve, reject) => {
        const tag = h('script', { src: '/vendor/sop-editor.js?v=' + encodeURIComponent(cfg.appVersion) });
        tag.addEventListener('load', () => resolve());
        tag.addEventListener('error', () => { sopEditorLoading = null; tag.remove(); reject(new Error('Could not load the editor. Check your connection and try again.')); });
        document.head.append(tag);
      });
    }
    return sopEditorLoading;
  }

  async function editSop(s, prefill, fromThread) {
    const isNew = !s;
    s = s || {};
    const fancy = !s.id || 'format' in s;   // the database has been updated for formatted SOPs
    if (fancy) {
      const t = setTimeout(() => toast('Loading the editor…'), 300);
      try { await loadSopEditor(); } catch (e) { clearTimeout(t); toast(friendlyError(e), 5000); return; }
      clearTimeout(t);
    }
    let ed = null, saved = false;
    const uploaded = [];
    const before = [...sopImagePaths(s.body), ...sopImagePaths(s.prev_body)];
    const startHtml = !fancy ? null : isNew ? (prefill && prefill.body ? textToHtml(prefill.body) : '')
      : s.format === 'html' ? s.body : textToHtml(s.body);
    openForm({
      wide: fancy,
      title: isNew ? 'New SOP' : 'Edit SOP',
      intro: fromThread ? h('p', { class: 'muted small' }, 'Started from a board thread. Tidy it up, then save. The thread itself is not changed.') : null,
      values: isNew && prefill ? prefill : s,
      fields: [
        { name: 'title', label: 'Title', required: true, placeholder: 'e.g. Medical emergency response' },
        { name: 'category', label: 'Tab', type: 'select', options: sopTabs().map((t) => [t.name, t.name]), default: currentSopTab().name,
          hint: isNew ? 'Starts in the tab you were looking at. Change it if this belongs somewhere else.' : null },
        fancy ? { name: 'body', label: 'Procedure', type: 'custom', build: (box) => {
          ed = window.KoinosEditor.create(box, {
            html: startHtml,
            placeholder: 'Write the procedure. Tip: paste from Word or Google Docs to keep lists and tables.',
            uploadImage: async (file) => { const p = await uploadSopImage(file); uploaded.push(p); return p; },
            imageUrl: (p) => sopImageUrl(p),
            pickSop: (o) => pickSopDialog(o, s.id),
            pickFilter: (o) => pickFilterDialog(o),
            pickMapView: () => pickMapViewDialog(),
            mapViewLabel: (vid) => (mapViewById(String(vid || '').toLowerCase()) || {}).name || ''
          });
          return {
            get: () => (ed.isEmpty() ? '' : ed.getHTML()),
            // Closed without saving: pictures added this time aren't needed.
            destroy: () => { ed.destroy(); if (!saved) cleanupSopImages(uploaded); }
          };
        } } : { name: 'body', label: 'Procedure', type: 'textarea', rich: true, rows: 14, placeholder: '1. First step\n2. Second step\n…' },
        { name: 'sort_order', label: 'Sort order', type: 'number', default: 0, inputmode: 'numeric', hint: 'Lower numbers appear first within the category.' }
      ],
      onSubmit: async (v) => {
        if (ed && ed.isBusy()) throw new Error('A picture is still uploading. Wait a moment, then save.');
        if (fancy) v.format = 'html';
        await saveRow('sops', s.id, v);
        saved = true;
        cleanupSopImages([...before, ...uploaded]);   // pictures taken out of the SOP
        if (isNew) { const t = sopTabOf(v.category); state.sopTab = tabKey(t); cacheSet('sopTab', state.sopTab); }
        await afterSave('sops', isNew ? (fromThread ? 'SOP created from the thread' : 'SOP added') : 'SOP saved');
      },
      onDelete: isNew ? null : async () => {
        await deleteRow('sops', s.id);
        saved = true;
        cleanupSopImages([...before, ...uploaded]);
        location.hash = '#/sops';
        await afterSave('sops', 'SOP deleted');
      },
      deleteConfirm: 'Delete this SOP permanently? This cannot be undone.'
    });
  }

  // ------------------------------------------------------------------
  // Contacts
  // ------------------------------------------------------------------
  // One standard round button for each way to reach someone: Call (phone
  // receiver), Text (message bubble), Email (envelope). Same size and shape
  // everywhere; the label is read out by screen readers and shown on hover.
  function contactBtn(kind, href, label, tag) {
    return h('a', { class: `cbtn cbtn-${kind}`, href, 'aria-label': label, title: label },
      icon({ call: 'phone', text: 'msg', email: 'mail' }[kind]), tag ? h('span', { class: 'cbtn-tag', 'aria-hidden': 'true' }, tag) : null);
  }
  const callBtn = (phone, alt, who) => contactBtn('call', telHref(phone), `${alt ? 'Call alternate number' : 'Call'}${who ? ' ' + who : ''} (${fmtPhone(phone)})`, alt ? '2' : null);
  // Opens the phone's own messaging app, addressed to this number.
  const textBtn = (phone, who) => contactBtn('text', smsHref(phone), `Text${who ? ' ' + who : ''} (${fmtPhone(phone)})`);
  const emailBtn = (email, who) => contactBtn('email', 'mailto:' + email, `Email${who ? ' ' + who : ''} (${email})`);
  // The row of buttons for one person or contact.
  const reachBtns = ({ phone, alt_phone, email, name }) => {
    const btns = [phone ? callBtn(phone, false, name) : null, phone ? textBtn(phone, name) : null,
      alt_phone ? callBtn(alt_phone, true, name) : null, validEmail(email) ? emailBtn(email, name) : null].filter(Boolean);
    return btns.length ? h('div', { class: 'cbtns' }, btns) : null;
  };

  // Contacts: one list of everyone — Security Team members (the roster, which
  // links to app accounts and fills in from people's profiles) and other
  // contacts admins add — alphabetical, with search. No groups or tabs for now
  // (contact categories stay in the database, unused, for later).
  const MED_RE = /^medical$/i;
  function contactRow(c) {
    return h('div', { class: 'list-item contact-row' },
      h('div', { class: 'avatar', 'aria-hidden': 'true' }, initials(c.name)),
      h('div', { class: 'grow' },
        h('div', { class: 'title' }, c.name),
        c.organization ? h('div', { class: 'sub' }, c.organization) : null,
        c.phone ? h('div', { class: 'sub' }, fmtPhone(c.phone) + (c.alt_phone ? ' · ' + fmtPhone(c.alt_phone) : '')) : null,
        c.notes ? richText(c.notes, 'sub body-text') : null,
        isAdmin() && rosterTwin(c) ? h('div', { class: 'notice twin' }, `Looks like ${rosterTwin(c).name} from the Security Team.`,
          h('button', { class: 'btn small', onclick: () => mergeContact(c, rosterTwin(c)) }, 'Merge')) : null,
        isAdmin() ? h('button', { class: 'btn small', onclick: () => editContact(c) }, 'Edit') : null),
      reachBtns({ phone: c.phone, alt_phone: c.alt_phone, name: c.name }));
  }
  function personRow(r, { showTeam = true } = {}) {
    const t = showTeam && teamOfPerson(r);
    const c = isAdmin() && ccwStatus(r);
    return h('div', { class: 'list-item team-contact' + (r.active ? '' : ' inactive') },
      avatar(r),
      h('button', { type: 'button', class: 'grow plain', onclick: () => openPerson(r) },
        h('div', { class: 'title' }, r.name,
          isLead(r) ? [' ', leadBadge()] : null,
          r.is_medical ? h('span', { class: 'badge medical inline' }, 'Medical') : null,
          c ? h('span', { class: 'badge inline ' + c.cls }, c.label) : null,
          !r.active ? h('span', { class: 'badge inline muted-badge' }, 'Inactive') : null,
          bgBadge(r),
          t ? [' ', teamChip(t)] : null),
        r.is_medical && r.medical_notes ? h('div', { class: 'sub med-notes' }, r.medical_notes) : null,
        r.position ? h('div', { class: 'sub' }, r.position) : null,
        h('div', { class: 'sub' }, r.phone ? fmtPhone(r.phone) : 'No phone listed')),
      reachBtns({ phone: r.phone, name: r.name }));
  }
  const byName = (a, b) => (a.sort_order - b.sort_order) || a.name.localeCompare(b.name);
  const byAlpha = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

  // ---- Contact filters (admin-made groups shown as tabs; linkable from SOPs) ----
  // (The database already hides "Admins only" filters from members; this also hides them in View as member.)
  const visibleFilters = () => state.data.contact_filters.filter((f) => isAdmin() || !f.admins_only);
  const filtersSorted = () => visibleFilters().sort((a, b) => a.sort_order - b.sort_order);
  const filterById = (id) => visibleFilters().find((f) => f.id === id);
  const filterIdsOf = (kind, id) => state.data.contact_filter_members.filter((m) => (kind === 'r' ? m.roster_id : m.contact_id) === id).map((m) => m.filter_id);
  const inFilter = (f, kind, id) => state.data.contact_filter_members.some((m) => m.filter_id === f.id && (kind === 'r' ? m.roster_id : m.contact_id) === id);
  const CONTACTS_HREF = /^#\/contacts\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

  function editContactFilters() {
    tabEditor({
      title: 'Edit contact filters',
      intro: 'Filters are the tabs on the Contacts page (e.g. Medical, Pastor, Church Staff). Tick who belongs in each on the person\'s Edit form; someone can be in several. "Admins only" filters (e.g. CCW) are hidden from everyone else. SOPs can link to a filter with the Contacts link button.',
      tabs: filtersSorted(), itemWord: 'person', rpc: 'save_contact_filters', visibility: true, allowNone: true,
      addLabel: '+ Add filter', savedText: 'Filters saved',
      countOf: (name) => { const f = state.data.contact_filters.find((x) => x.name === name); return f ? state.data.contact_filter_members.filter((m) => m.filter_id === f.id).length : 0; },
      removeText: (r, n) => `Delete the "${r.name}" filter?${n ? ` ${n} ${n > 1 ? 'people are' : 'person is'} in it (they stay in Contacts).` : ''} SOP links to it will show crossed out.`,
      onSaved: async () => { await Promise.all([refreshTable('contact_filters'), refreshTable('contact_filter_members')]); }
    });
  }

  // Checkbox chips on a person's / contact's Edit form (admins).
  function filtersField(kind, id) {
    return { name: 'filters', label: 'Contact filters', type: 'custom', build: (box) => {
      const chosen = new Set(id ? filterIdsOf(kind, id) : []);
      const list = filtersSorted();
      if (!list.length) box.append(h('div', { class: 'muted small' }, 'No filters yet. Add them with Edit filters at the bottom of the Contacts page.'));
      for (const f of list) {
        const cb = h('input', { type: 'checkbox' });
        cb.checked = chosen.has(f.id);
        cb.addEventListener('change', () => { if (cb.checked) chosen.add(f.id); else chosen.delete(f.id); });
        box.append(h('label', { class: `filter-chip tc-${f.color}` }, cb, f.name, f.admins_only ? h('span', { class: 'muted tiny' }, ' (admins only)') : null));
      }
      return { get: () => [...chosen] };
    } };
  }
  async function saveFilters(kind, id, ids) {
    if (!id || !Array.isArray(ids) || !state.data.contact_filters.length) return;
    const before = filterIdsOf(kind, id).sort().join();
    if (before === ids.slice().sort().join()) return;
    const { error } = await sb.rpc('set_contact_filters', { p_roster: kind === 'r' ? id : null, p_contact: kind === 'c' ? id : null, p_filters: ids });
    if (error) throw error;
    await refreshTable('contact_filter_members');
  }

  // #/contacts = All, #/contacts/<filter id> = that filter's tab.
  function contactsView(filterId) {
    const f = filterId && filterById(filterId);
    const search = h('input', { class: 'search', type: 'search', placeholder: f ? `Search ${f.name}` : 'Search contacts', 'aria-label': 'Search contacts' });
    search.value = state.contactQuery || '';
    const wrap = h('div', {});
    const draw = () => { wrap.replaceChildren(); append(wrap, contactList(f)); };
    search.addEventListener('input', () => { state.contactQuery = search.value; draw(); });
    draw();
    const ret = state.returnTo;
    const back = ret ? h('button', { type: 'button', class: 'return-bar', onclick: () => returnToSop() },
      h('span', { class: 'rb-arrow', 'aria-hidden': 'true' }, '‹'), h('span', { class: 'grow' }, h('span', { class: 'small' }, 'Return to SOP'), h('strong', {}, ret.title))) : null;
    return { title: f ? f.name : 'Contacts', action: isAdmin() ? topAction('+ New', addContact) : null, content: [back, search, wrap] };
  }
  function returnToSop() {
    const ret = state.returnTo;
    if (!ret) return;
    state.pendingScroll = ret.scroll;
    state.returnTo = null;
    location.hash = ret.hash;
  }

  function contactList(f) {
    const ql = (state.contactQuery || '').trim().toLowerCase();
    let people = state.data.roster.filter((r) => r.active || isAdmin());
    let others = state.data.contacts;
    if (f) {
      people = people.filter((r) => inFilter(f, 'r', r.id) && r.active);
      others = others.filter((c) => inFilter(f, 'c', c.id));
    }
    const pText = (r) => `${r.name} ${r.position} ${r.phone} ${r.email} ${r.is_medical ? 'medical ' + (r.medical_notes || '') : ''} ${r.ccw_qualified && isAdmin() ? 'ccw' : ''} ${(teamOfPerson(r) || {}).name || ''}`;
    const cText = (c) => `${c.name} ${c.organization} ${c.phone} ${c.alt_phone} ${plainText(c.notes)}`;
    const rows = [
      ...people.filter((r) => !ql || pText(r).toLowerCase().includes(ql)).map((r) => ({ name: r.name, inactive: !r.active, el: () => personRow(r) })),
      ...others.filter((c) => !ql || cText(c).toLowerCase().includes(ql)).map((c) => ({ name: c.name, el: () => contactRow(c) }))
    ].sort((a, b) => (a.inactive ? 1 : 0) - (b.inactive ? 1 : 0) || byAlpha(a, b));
    const panelBody = [];
    // Admins: CCW qualifications that need attention (on All only).
    const problems = isAdmin() && !f ? state.data.roster.filter((r) => r.active && ccwStatus(r) && ccwStatus(r).problem) : [];
    if (problems.length && !ql) panelBody.push(h('div', { class: 'notice' },
      `${problems.length} CCW qualification${problems.length > 1 ? 's' : ''} expired, expiring within ${CCW_WARN_DAYS} days, or missing a date: ${problems.map((r) => r.name).join(', ')}`));
    panelBody.push(rows.length ? h('div', { class: 'list flat contact-list' }, rows.map((r) => r.el()))
      : h('div', { class: 'sop-empty' }, ql ? 'No contacts match your search.' : f ? `Nobody is in ${f.name} yet.${isAdmin() ? ' Tick it on a person\'s Edit form.' : ''}` : 'No contacts yet.'));
    const filters = filtersSorted();
    const count = f ? `${rows.length}` : `${people.filter((r) => r.active).length} on the Security Team · ${others.length} other${others.length === 1 ? '' : 's'}`;
    const panel = h('section', { class: `sop-panel tc-${f ? f.color : 'gray'}` },
      h('div', { class: 'sop-panel-head' }, h('h2', {}, f ? f.name : 'All contacts', f && f.admins_only ? h('span', { class: 'badge inline muted-badge' }, 'Admins only') : null), h('span', { class: 'muted small' }, count)),
      panelBody,
      isAdmin() ? h('div', { class: 'sop-panel-foot' }, h('button', { class: 'btn small', onclick: editContactFilters }, filters.length ? 'Edit filters' : '+ Add filters')) : null);
    if (!filters.length) return [panel];
    // Tabs down the right side: All, then the filters.
    const tab = (key, name, color) => h('a', {
      class: `sop-tab tc-${color}` + ((f ? f.id : null) === key ? ' on' : ''), href: key ? '#/contacts/' + key : '#/contacts',
      'aria-current': (f ? f.id : null) === key ? 'page' : null, title: name,
      onclick: (e) => { e.preventDefault(); state.contactQuery = ''; location.replace(key ? '#/contacts/' + key : '#/contacts'); }
    }, h('span', {}, name));
    return [h('div', { class: 'rolodex' }, panel, h('nav', { class: 'sop-rail', 'aria-label': 'Contact filters' }, tab(null, 'All', 'gray'), filters.map((x) => tab(x.id, x.name, x.color))))];
  }

  // Admins: + New → a Security Team member (can be linked to an app account,
  // goes on the schedule) or another contact (just a name and number).
  function addContact() {
    openForm({
      title: 'New contact',
      fields: [{ name: 'kind', label: 'Who is it?', type: 'select', options: [['team', 'A Security Team member'], ['other', 'Someone else (church staff, police non-emergency…)']],
        hint: 'Security Team members can be linked to their app account when they sign up; their phone and photo then fill in from their profile.' }],
      submitLabel: 'Continue',
      onSubmit: async (v) => { setTimeout(() => (v.kind === 'team' ? editPerson() : editContact()), 0); }
    });
  }

  function editContact(c) {
    const isNew = !c;
    c = c || {};
    openForm({
      title: isNew ? 'New contact' : 'Edit contact',
      values: c,
      fields: [
        { name: 'name', label: 'Name', required: true, placeholder: 'e.g. Police (non-emergency)' },
        { name: 'organization', label: 'Organization / role' },
        { name: 'phone', label: 'Phone', type: 'tel', autocomplete: 'tel', inputmode: 'tel' },
        { name: 'alt_phone', label: 'Alternate phone', type: 'tel', inputmode: 'tel' },
        { name: 'notes', label: 'Notes', type: 'textarea', rows: 3 },
        state.data.contact_filters.length ? filtersField('c', c.id) : null
      ].filter(Boolean),
      onSubmit: async (v) => {
        const ids = v.filters; delete v.filters;
        const id = await saveRow('contacts', c.id, v);
        await saveFilters('c', id, ids);
        await afterSave('contacts', 'Contact saved');
      },
      onDelete: isNew ? null : async () => { await deleteRow('contacts', c.id); await afterSave('contacts', 'Contact deleted'); }
    });
  }

  // ------------------------------------------------------------------
  // Team roster (with CCW qualification tracking)
  // ------------------------------------------------------------------
  const CCW_WARN_DAYS = 30;
  function dateOnly(s) { if (!s) return null; const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
  function daysUntil(s) {
    const d = dateOnly(s);
    if (!d) return null;
    const t = new Date(); t.setHours(0, 0, 0, 0);
    return Math.round((d - t) / 86400000);
  }
  const fmtDay = (s) => dateOnly(s).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });

  // ---- Background checks (seen by admins and Office Admins only) ----
  const BG_LABELS = { open: 'Open', complete: 'Complete', denied: 'Denied' };
  const bgFeature = () => state.data.background_checks.length > 0;   // database updated (and allowed to see)
  const canSeeBg = () => (isAdmin() || isOfficeAdmin()) && bgFeature();
  const bgStatus = (r) => ((r && state.data.background_checks.find((b) => b.roster_id === r.id)) || {}).status || 'open';
  const bgCleared = (r) => !bgFeature() || bgStatus(r) === 'complete';
  const bgBadge = (r, always) => {
    if (!canSeeBg() || !r) return null;
    const st = bgStatus(r);
    if (st === 'complete' && !always) return null;
    return h('span', { class: 'badge inline ' + (st === 'complete' ? 'ok-badge' : st === 'denied' ? 'urgent' : 'caution'), title: 'Background check' }, 'Check: ' + BG_LABELS[st]);
  };
  async function setBackgroundCheck(r, status) {
    const { error } = await sb.rpc('set_background_check', { p_roster: r.id, p_status: status });
    if (error) { toast(friendlyError(error), 5000); return false; }
    await refreshTable('background_checks');
    render();
    toast(`${r.name}: background check ${BG_LABELS[status]}`);
    return true;
  }
  function bgPicker(r) {
    const sel = h('select', { class: 'input small-select', 'aria-label': `Background check for ${r.name}` },
      Object.entries(BG_LABELS).map(([v, l]) => h('option', { value: v }, l)));
    sel.value = bgStatus(r);
    sel.addEventListener('change', async () => {
      const prev = bgStatus(r);
      if (sel.value === 'denied' && !confirm(`Mark ${r.name}'s background check as Denied? They won't be able to be scheduled.`)) { sel.value = prev; return; }
      if (!(await setBackgroundCheck(r, sel.value))) sel.value = prev;
    });
    return sel;
  }

  // #/background — the church office's list (admins can look, only Office Admins change).
  function backgroundView() {
    const people = state.data.roster.slice().sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name));
    const pending = people.filter((r) => r.active && bgStatus(r) !== 'complete');
    const showAll = state.bgShowAll || !pending.length;
    const chip = (all, label) => h('button', { class: 'chip' + (showAll === all ? ' on' : ''), onclick: () => { state.bgShowAll = all; render(); } }, label);
    const rows = showAll ? people : pending;
    const content = [
      h('p', { class: 'muted small' }, isOfficeAdmin()
        ? 'Mark each Security Team member Complete once their background check is done. Until then they can use the app but can\'t be put on the schedule (assigned, volunteer or cover). Only admins and the church office see this.'
        : 'Only the church office (Office Admins) can change these. Until someone is Complete they can\'t be put on the schedule.'),
      h('div', { class: 'chips' }, chip(false, `Needs attention (${pending.length})`), chip(true, `Everyone (${people.length})`))
    ];
    if (!bgFeature()) content.push(h('div', { class: 'notice' }, 'The database needs updating first: run supabase/schema.sql in the Supabase SQL editor.'));
    content.push(rows.length ? h('div', { class: 'list' }, rows.map((r) => {
      const b = state.data.background_checks.find((x) => x.roster_id === r.id);
      return h('div', { class: 'list-item bg-row' + (r.active ? '' : ' inactive') },
        h('div', { class: 'grow' },
          h('div', { class: 'title' }, r.name, !r.active ? h('span', { class: 'badge inline muted-badge' }, 'Inactive') : null),
          h('div', { class: 'sub' }, b && b.updated_by ? `${BG_LABELS[bgStatus(r)]} · set by ${nameOf(b.updated_by) || 'the office'} ${relTime(b.updated_at)}` : BG_LABELS[bgStatus(r)])),
        isOfficeAdmin() ? bgPicker(r) : bgBadge(r, true));
    })) : empty('Everyone on the team is Complete.', 'users'));
    return { title: 'Background checks', back: '#/more', content };
  }

  function ccwStatus(p) {
    if (!p.ccw_qualified) return null;
    const d = daysUntil(p.ccw_expires_on);
    if (d == null) return { cls: 'ccw', label: 'CCW', detail: 'No expiry date on file', problem: true };
    if (d < 0) return { cls: 'urgent', label: 'CCW expired', detail: `Expired ${fmtDay(p.ccw_expires_on)}`, problem: true };
    if (d <= CCW_WARN_DAYS) return { cls: 'caution', label: d === 0 ? 'CCW expires today' : `CCW expires in ${d}d`, detail: `Expires ${fmtDay(p.ccw_expires_on)}`, problem: true };
    return { cls: 'ccw', label: 'CCW', detail: `Qualified through ${fmtDay(p.ccw_expires_on)}` };
  }

  // Same person as a Security Team member? (same phone number, or same name)
  const digits = (x) => String(x || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  const normName = (x) => String(x || '').toLowerCase().replace(/[^a-z]/g, '');
  function rosterTwin(c) {
    const phones = [digits(c.phone), digits(c.alt_phone)].filter((d) => d.length >= 7);
    return state.data.roster.find((r) => (r.phone && phones.includes(digits(r.phone))) || (normName(r.name) && normName(r.name) === normName(c.name))) || null;
  }
  async function mergeContact(c, r) {
    const med = MED_RE.test(c.category || '');
    const what = [`Keep ${r.name} on the Security Team and delete the separate contact "${c.name}".`,
      !r.phone && c.phone ? `Their phone number becomes ${c.phone}.` : '',
      med ? 'They will be marked "Show on the Medical tab".' : ''].filter(Boolean).join(' ');
    if (!confirm(what + '\n\nMerge?')) return;
    try {
      const row = {};
      if (!r.phone && (c.phone || c.alt_phone)) row.phone = c.phone || c.alt_phone;
      if (med) {
        row.is_medical = true;
        if (!r.medical_notes) row.medical_notes = [c.organization, plainText(c.notes)].filter(Boolean).join(' · ').slice(0, 200) || null;
      }
      if (Object.keys(row).length) await saveRow('roster', r.id, row);
      await deleteRow('contacts', c.id);
      await refreshTable('roster');
      await afterSave('contacts', `Merged into ${r.name}`);
    } catch (e) { toast(friendlyError(e), 5000); }
  }

  function personPhoto(p, cls) {
    const url = p.photo_path && state.photoUrls[p.photo_path];
    return url ? h('img', { class: cls || 'photo', src: url, alt: p.name, loading: 'lazy' }) : h('div', { class: 'initials' }, initials(p.name));
  }

  function openPerson(p) {
    const url = p.photo_path && state.photoUrls[p.photo_path];
    const c = ccwStatus(p);
    openDialog({
      title: p.name,
      body: [
        url ? h('img', { class: 'profile-photo', src: url, alt: p.name, onclick: () => viewPhoto(url) }) : null,
        p.position ? h('div', { class: 'muted' }, p.position) : null,
        teamOfPerson(p) ? h('div', { class: 'card' }, teamChip(teamOfPerson(p), ' Team'), isLead(p) ? [' ', leadBadge()] : null,
          h('div', { class: 'meta' }, 'Rally Point: ' + (teamOfPerson(p).rally_point || 'not set'))) : null,
        p.is_medical ? h('div', { class: 'card' },
          h('span', { class: 'badge medical' }, 'Medical point of contact'),
          p.medical_notes ? h('div', { class: 'body-text' }, p.medical_notes) : null) : null,
        c ? h('div', { class: 'card' },
          h('span', { class: 'badge ' + c.cls }, c.label === 'CCW' ? 'CCW qualified' : c.label),
          h('div', { class: 'body-text' }, c.detail)) : null,
        filterIdsOf('r', p.id).length ? h('div', { class: 'filter-chips' }, filtersSorted().filter((f) => inFilter(f, 'r', p.id)).map((f) =>
          h('a', { class: `sop-chip tc-${f.color}`, href: '#/contacts/' + f.id, onclick: () => { const d = document.querySelector('dialog[open]'); if (d) d.close(); } }, f.name))) : null,
        canSeeBg() ? h('div', { class: 'card bg-card' }, h('div', { class: 'row' },
          h('div', { class: 'grow' }, h('strong', {}, 'Background check: '), BG_LABELS[bgStatus(p)],
            bgStatus(p) !== 'complete' ? h('div', { class: 'muted small' }, "Can't be put on the schedule until it's Complete.") : null),
          isOfficeAdmin() ? bgPicker(p) : null)) : null,
        p.phone ? h('div', { class: 'meta' }, fmtPhone(p.phone)) : null,
        p.email ? h('div', { class: 'meta' }, p.email) : null,
        reachBtns({ phone: p.phone, email: p.email, name: p.name })
      ],
      buttons: isAdmin() ? (close) => [h('button', { class: 'btn', onclick: () => { close(); editPerson(p); } }, 'Edit')] : null
    });
  }

  // In "Edit Security Team member": what the linked app account said about
  // itself, with a button to copy it into this roster entry (then check it).
  function declaredHelper(box) {
    const draw = () => {
      const sel = document.getElementById('f_profile_id');
      const acct = sel && state.data.profiles.find((a) => a.id === sel.value);
      box.replaceChildren();
      const bits = declaredBits(acct);
      box.closest('.field').classList.toggle('hidden', !bits.length);
      if (!bits.length) return;
      box.append(h('div', { class: 'notice declared-notice' },
        h('div', {}, h('strong', {}, `${acct.full_name || acct.email} says: `), bits.join(' · ')),
        acct.ccw_declared ? h('div', { class: 'small' }, 'CCW below needs the expiry date; they only gave the date received.') : null,
        h('button', { type: 'button', class: 'btn small', onclick: () => {
          const set = (id, fn) => { const el = document.getElementById(id); if (el) { fn(el); el.dispatchEvent(new Event('change', { bubbles: true })); } };
          if (acct.ccw_declared) set('f_ccw_qualified', (el) => { el.checked = true; });
          if (acct.medical_declared) {
            set('f_is_medical', (el) => { el.checked = true; });
            if (acct.medical_quals) set('f_medical_notes', (el) => { if (!el.value.trim()) el.value = acct.medical_quals; });
          }
          toast('Copied. Check it, add the CCW expiry date, then save.', 4000);
        } }, 'Use what they said')));
    };
    setTimeout(() => { const sel = document.getElementById('f_profile_id'); if (sel) sel.addEventListener('change', draw); draw(); }, 0);
    return { get: () => null };
  }

  function editPerson(p) {
    const isNew = !p;
    p = p || {};
    const accounts = state.data.profiles.filter((a) => a.role !== 'pending');
    openForm({
      title: isNew ? 'Add Security Team member' : 'Edit Security Team member',
      values: { ...p, profile_id: p.profile_id || '', ccw_expires_on: p.ccw_expires_on || '', team_id: p.team_id || '' },
      fields: [
        { name: 'name', label: 'Name', required: true },
        { name: 'position', label: 'Position / usual post', placeholder: 'e.g. Team lead, Parking lot, Sanctuary' },
        ...(teamsOn() ? [{ name: 'team_id', label: 'Team', type: 'select', options: [['', 'No team'], ...teamsSorted().map((t) => [t.id, `${t.name} Team`])] }] : []),
        { name: 'phone', label: 'Phone', type: 'tel', inputmode: 'tel' },
        { name: 'email', label: 'Email', type: 'email', inputmode: 'email' },
        { name: 'profile_id', label: 'App account', type: 'select',
          options: [['', 'Not linked'], ...accounts.map((a) => [a.id, `${a.full_name || '(no name)'} — ${a.email}`])],
          hint: 'Link the person\'s sign-in so they can see "My assignments" and volunteer or swap. Left blank, it links automatically when the email matches.' },
        { name: 'declared', label: '', type: 'custom', build: declaredHelper },
        ...(state.data.contact_filters.length ? [filtersField('r', p.id)] : []),
        { name: 'photo', label: 'Photo', type: 'photo', currentUrl: p.photo_path ? state.photoUrls[p.photo_path] : null },
        { name: 'is_medical', label: 'Show on the Medical tab (medical point of contact)', type: 'checkbox' },
        { name: 'medical_notes', label: 'Medical qualifications', placeholder: 'e.g. RN, EMT, CPR/AED certified', visible: (v) => v.is_medical, hint: 'Shown under their name on the Medical tab.' },
        { name: 'ccw_qualified', label: 'CCW qualified', type: 'checkbox' },
        { name: 'ccw_expires_on', label: 'CCW qualification expires', type: 'date', hint: `Admins are warned ${CCW_WARN_DAYS} days before it expires.` },
        { name: 'sort_order', label: 'Sort order', type: 'number', default: 0, inputmode: 'numeric' },
        { name: 'active', label: 'Active on the team', type: 'checkbox', default: true }
      ],
      onSubmit: async (v, photo) => {
        delete v.declared;
        const filterIds = v.filters; delete v.filters;
        if (!v.profile_id && v.email) {
          const match = accounts.find((a) => a.email && a.email.toLowerCase() === v.email.toLowerCase());
          const taken = match && state.data.roster.some((r) => r.profile_id === match.id && r.id !== p.id);
          if (match && !taken) v.profile_id = match.id;
        }
        if (v.ccw_qualified && !v.ccw_expires_on && !confirm('CCW is checked but there is no expiry date. Save anyway?')) throw new Error('Add the CCW expiry date, then save.');
        const ph = await applyPhoto('roster', p.photo_path, photo);
        const row = { ...v, profile_id: v.profile_id || null, ccw_expires_on: v.ccw_expires_on || null, photo_path: ph.path };
        if ('team_id' in v) row.team_id = v.team_id || null;
        let savedId = p.id;
        try {
          savedId = await saveRow('roster', p.id, row);
        } catch (e) {
          if (ph.path && ph.path !== p.photo_path) removePhoto(ph.path);
          if (/roster_profile_id_key|duplicate key/i.test(e.message || '')) throw new Error('That app account is already linked to another roster entry.');
          throw e;
        }
        removePhoto(ph.oldToRemove);
        await saveFilters('r', savedId, filterIds);
        if (row.profile_id && row.profile_id !== p.profile_id) notifyServer(); // welcome post
        await afterSave('roster', isNew ? 'Team member added' : 'Saved');
        refreshTable('posts');
        if (teamsOn()) { await refreshTable('teams'); render(); }
      },
      onDelete: isNew ? null : async () => {
        await deleteRow('roster', p.id);
        removePhoto(p.photo_path);
        await afterSave('roster', 'Removed from roster');
      },
      deleteConfirm: 'Remove this person from the roster permanently? Their scheduled posts become open. (Unchecking "Active" hides them instead.)'
    });
  }

  // ------------------------------------------------------------------
  // Teams (Alpha, Bravo, Charlie, Delta…): members, one Team Lead, a Rally
  // Point and the team's emergency procedure (an SOP).
  //   #/teams        admins: edit teams, assign people
  //   #/activation   full team activation (admins start/end it)
  // ------------------------------------------------------------------
  // App settings (More → App settings). Teams off hides Teams everywhere;
  // nothing is deleted, and switching it back on brings it all back.
  const appSettings = () => state.data.app_settings[0] || {};
  const teamsEnabled = () => appSettings().teams_enabled !== false;
  const teamWideRally = () => String(appSettings().rally_point || '').trim();
  const teamsOn = () => teamsEnabled() && state.data.teams.length > 0;
  const teamsSorted = () => state.data.teams.slice().sort((a, b) => (a.sort_order - b.sort_order) || a.name.localeCompare(b.name));
  const teamById = (id) => id && state.data.teams.find((t) => t.id === id);
  const teamOfPerson = (r) => (teamsOn() && r && teamById(r.team_id)) || null;
  const rosterById = (id) => id && state.data.roster.find((r) => r.id === id);
  const leadOf = (t) => t && rosterById(t.lead_roster_id);
  const isLead = (r) => !!(teamsOn() && r && state.data.teams.some((t) => t.lead_roster_id === r.id));
  const sopById = (id) => id && state.data.sops.find((s) => s.id === id);
  const myTeam = () => teamOfPerson(myRoster());
  const teamChip = (t, extra) => t ? h('span', { class: `badge team-badge tc-${t.color}` }, t.name + (extra || '')) : null;
  const leadBadge = () => h('span', { class: 'badge lead-badge', title: 'Team Lead' }, '★ Lead');
  const callLink = (r) => r && r.phone ? h('div', { class: 'cbtns' }, callBtn(r.phone, false, r.name), textBtn(r.phone, r.name)) : null;

  // A team's details: lead, rally point, procedure. Used on the Team tab, More and the activation screen.
  function teamDetails(t, { showMembers = false } = {}) {
    const lead = leadOf(t);
    const sop = sopById(t.sop_id);
    const members = state.data.roster.filter((r) => r.team_id === t.id && r.active);
    return h('div', { class: 'team-details' },
      h('div', { class: 'td-line' }, h('span', { class: 'td-label' }, 'Team Lead'),
        lead ? h('span', { class: 'td-value' }, lead.name, callLink(lead)) : h('span', { class: 'td-value muted' }, 'Not set')),
      h('div', { class: 'td-line' }, h('span', { class: 'td-label' }, 'Rally Point'),
        h('span', { class: 'td-value' + (t.rally_point ? '' : ' muted') }, t.rally_point || 'Not set')),
      h('div', { class: 'td-line' }, h('span', { class: 'td-label' }, 'Procedure'),
        sop ? h('a', { class: 'td-value', href: '#/sops/' + encodeURIComponent(sop.id) }, sop.title) : h('span', { class: 'td-value muted' }, 'Not set')),
      showMembers ? h('div', { class: 'td-line' }, h('span', { class: 'td-label' }, 'Members'), h('span', { class: 'td-value' }, members.length ? members.map((r) => r.name).join(', ') : 'Nobody yet')) : null);
  }

  // Team tab, "By team": one section per team, lead first.


  // Admins: #/teams
  function teamsAdminView() {
    const content = [];
    content.push(h('p', { class: 'muted small' }, 'Each team has one Team Lead, a Rally Point where it gathers when the security team is activated, and its emergency procedure (an SOP, usually in the Emergency tab).'));
    for (const t of teamsSorted()) {
      content.push(h('div', { class: `card team-admin tc-${t.color}` },
        h('div', { class: 'row' }, h('h3', { class: 'grow' }, `${t.name} Team`), h('button', { class: 'btn small', onclick: () => editTeam(t) }, 'Edit')),
        teamDetails(t, { showMembers: true })));
    }
    content.push(h('div', { class: 'actions' }, h('button', { class: 'btn small', onclick: () => editTeam() }, '+ Add team')));

    content.push(h('div', { class: 'section-title' }, 'Assign people'));
    const people = state.data.roster.filter((r) => r.active).sort((a, b) => a.name.localeCompare(b.name));
    content.push(h('div', { class: 'list' }, people.map((r) => {
      const sel = h('select', { class: 'small-select', 'aria-label': `Team for ${r.name}` },
        h('option', { value: '' }, 'No team'), teamsSorted().map((t) => h('option', { value: t.id }, `${t.name}`)));
      sel.value = r.team_id || '';
      sel.addEventListener('change', async () => {
        const was = teamOfPerson(r);
        if (was && was.lead_roster_id === r.id && !confirm(`${r.name} is the ${was.name} Team Lead. Moving them means ${was.name} has no lead until you pick one. Continue?`)) { sel.value = r.team_id || ''; return; }
        sel.disabled = true;
        try {
          await saveRow('roster', r.id, { team_id: sel.value || null });
          await Promise.all([refreshTable('roster'), refreshTable('teams')]);
          render();
          toast(sel.value ? `${r.name} → ${teamById(sel.value).name}` : `${r.name}: no team`);
        } catch (e) { toast(friendlyError(e)); sel.disabled = false; }
      });
      return h('div', { class: 'list-item assign-row' },
        h('div', { class: 'grow' }, h('div', { class: 'title' }, r.name, isLead(r) ? [' ', leadBadge()] : null), r.position ? h('div', { class: 'sub' }, r.position) : null),
        sel);
    })));
    return { title: 'Manage teams', back: '#/contacts', content };
  }

  function editTeam(t) {
    const isNew = !t;
    t = t || {};
    const people = state.data.roster.filter((r) => r.active).sort((a, b) => (a.team_id === t.id ? -1 : 0) - (b.team_id === t.id ? -1 : 0) || a.name.localeCompare(b.name));
    const sops = state.data.sops.slice().sort((a, b) => (a.category === 'Emergency' ? -1 : 0) - (b.category === 'Emergency' ? -1 : 0) || a.title.localeCompare(b.title));
    openForm({
      title: isNew ? 'Add team' : `Edit ${t.name} Team`,
      values: { name: t.name, color: t.color || 'gray', lead_roster_id: t.lead_roster_id || '', rally_point: t.rally_point, sop_id: t.sop_id || '', sort_order: t.sort_order != null ? t.sort_order : state.data.teams.length },
      fields: [
        { name: 'name', label: 'Team name', required: true, placeholder: 'e.g. Alpha' },
        { name: 'color', label: 'Color', type: 'select', options: SOP_COLORS },
        { name: 'lead_roster_id', label: 'Team Lead', type: 'select',
          options: [['', 'Not set'], ...people.map((r) => { const ot = teamOfPerson(r); return [r.id, r.name + (ot && ot.id !== t.id ? ` (now on ${ot.name})` : '')]; })],
          hint: 'The lead is put on this team automatically. A person can lead only one team.' },
        { name: 'rally_point', label: 'Rally Point', placeholder: 'e.g. Front entrance, by the welcome desk', hint: 'Where this team gathers when the security team is activated. It is in the activation notification.' },
        { name: 'sop_id', label: 'Emergency procedure', type: 'select', options: [['', 'Not set'], ...sops.map((s) => [s.id, `${s.title}${s.category ? ' · ' + s.category : ''}`])],
          hint: 'An SOP. Write or change it in the SOPs tab (Emergency).' },
        { name: 'sort_order', label: 'Order', type: 'number', inputmode: 'numeric', hint: 'Lower numbers come first. The first team is the coordinating team: people not on a team are sent to its Rally Point.' }
      ],
      onSubmit: async (v) => {
        const row = { name: v.name, color: v.color, lead_roster_id: v.lead_roster_id || null, rally_point: v.rally_point, sop_id: v.sop_id || null, sort_order: v.sort_order };
        try { await saveRow('teams', t.id, row); } catch (e) {
          if (/teams_name_key|duplicate key/i.test(e.message || '')) throw new Error('There is already a team with that name.');
          throw e;
        }
        await Promise.all([refreshTable('teams'), refreshTable('roster')]);
        render();
        toast(isNew ? 'Team added' : 'Team saved');
      },
      onDelete: isNew ? null : async () => {
        await deleteRow('teams', t.id);
        await Promise.all([refreshTable('teams'), refreshTable('roster')]);
        render();
        toast('Team removed');
      },
      deleteConfirm: `Remove the ${t.name || ''} Team? Its members stay on the roster with no team.`
    });
  }

  // More: "Your team"
  function myTeamCard() {
    if (!teamsOn() || !myRoster()) return null;
    const t = myTeam();
    if (!t) return h('div', { class: 'card' }, h('p', { class: 'body-text' }, "You're not on a team yet. An admin can add you under Team → Manage teams."));
    const me = myRoster();
    return h('div', { class: `card my-team tc-${t.color}` },
      h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { class: 'muted small' }, "You're on"), h('h3', {}, `${t.name} Team`)),
        t.lead_roster_id === me.id ? leadBadge() : null),
      teamDetails(t));
  }

  // ---- Full team activation ----
  const activeActivation = () => state.data.team_activations.find((a) => !a.ended_at);
  // Where to go on an activation (same rules as the notification, push.mjs):
  //   Teams off → the Security Team Rally Location (More → App settings).
  //   Teams on  → your team's Rally Point; not on a team → the Security Team
  //               Rally Location, or the first team's if that isn't set.
  function myRally() {
    const wide = teamWideRally();
    if (!teamsOn()) return { team: null, where: wide || 'the Security Team Rally Location', everyone: true };
    const t = myTeam();
    const first = teamsSorted()[0];
    if (t) return { team: t, where: t.rally_point || `your ${t.name} Team rally point` };
    if (wide) return { team: null, where: wide, unassigned: true };
    return { team: first || null, where: first && first.rally_point ? `${first.rally_point} (${first.name} Team)` : "your team's rally point", unassigned: true };
  }

  function activationBar() {
    const a = activeActivation();
    if (!a) return null;
    const r = myRally();
    return h('a', { class: 'activation-bar', href: '#/activation' },
      h('div', { class: 'ab-title' }, (a.drill ? 'DRILL · ' : '') + '🚨 SECURITY TEAM ACTIVATED'),
      h('div', { class: 'ab-where' }, 'Go to: ', h('strong', {}, r.where)),
      h('div', { class: 'ab-more' }, teamsOn() ? 'Tap for your team, lead and procedure' : 'Tap for details'));
  }

  function activationView() {
    const a = activeActivation();
    const content = [];
    if (!a) {
      const last = state.data.team_activations.slice().sort((x, y) => new Date(y.created_at) - new Date(x.created_at))[0];
      content.push(h('div', { class: 'card' },
        h('h3', {}, 'No activation in progress'),
        h('p', { class: 'body-text' }, teamsOn()
          ? 'When an admin activates the security team, everyone gets an urgent notification telling them to go to their team\'s Rally Point, and this screen shows each team\'s lead and procedure.'
          : 'When an admin activates the security team, everyone gets an urgent notification telling them to go to the Security Team Rally Location.'),
        h('div', { class: 'ac-go' }, teamsOn() ? 'Not on a team? Go to ' : 'Rally Location: ', h('strong', {}, teamWideRally() || (teamsOn() ? 'the first team\'s Rally Point' : 'not set yet')),
          isAdmin() && !teamWideRally() ? h('div', { class: 'small' }, 'Set it under More → App settings.') : null),
        last ? h('div', { class: 'meta' }, `Last ${last.drill ? 'drill' : 'activation'}: ${fmtDateTime(last.created_at)} by ${nameOf(last.created_by) || 'an admin'}, ended ${last.ended_at ? fmtDateTime(last.ended_at) : ''}`) : null,
        isAdmin() ? h('div', { class: 'actions' }, h('button', { class: 'btn activate-btn block', onclick: activateTeam }, '🚨 Activate Security Team')) : null));
    } else {
      const r = myRally();
      content.push(h('div', { class: 'card activation-card' },
        h('div', { class: 'ac-title' }, (a.drill ? 'DRILL · ' : '') + 'SECURITY TEAM ACTIVATED'),
        h('div', { class: 'meta' }, `${fmtDateTime(a.created_at)} by ${nameOf(a.created_by) || 'an admin'}`),
        a.message ? h('p', { class: 'ac-message' }, a.message) : null,
        h('div', { class: 'ac-go' }, 'Go to ', h('strong', {}, r.where), r.unassigned ? h('div', { class: 'small' }, "You're not on a team: report to the coordinating team.") : null)));
      if (r.team) {
        const lead = leadOf(r.team);
        const sop = sopById(r.team.sop_id);
        content.push(h('div', { class: 'actions ac-actions' },
          sop ? h('a', { class: 'btn primary', href: '#/sops/' + encodeURIComponent(sop.id) }, `${r.unassigned ? r.team.name : 'Your'} team's procedure`) : null,
          lead && lead.phone ? h('a', { class: 'btn', href: telHref(lead.phone) }, `Call ${lead.name} (${r.team.name} Lead)`) : null));
      }
      if (isAdmin()) content.push(h('div', { class: 'actions' }, h('button', { class: 'btn danger', onclick: () => endActivation(a) }, a.drill ? 'End drill (stand down)' : 'End activation (stand down)')));
    }
    if (teamsOn()) {
      content.push(h('div', { class: 'section-title' }, 'All teams'));
      for (const t of teamsSorted()) content.push(h('div', { class: `card team-admin tc-${t.color}` }, h('h3', {}, `${t.name} Team`), teamDetails(t, { showMembers: true })));
    }
    return { title: a ? 'Team activated' : 'Team activation', back: '#/alerts', content };
  }

  function activateTeam() {
    openForm({
      title: 'Activate Security Team',
      intro: h('div', { class: 'notice urgent-notice' }, teamsOn()
        ? "This sends an urgent notification to every team member right now, telling each person to go to their team's Rally Point."
        : `This sends an urgent notification to every team member right now, telling everyone to go to ${teamWideRally() || 'the Security Team Rally Location (not set yet: More → App settings)'}.`),
      fields: [
        { name: 'drill', label: 'This is a drill', type: 'checkbox', hint: 'Notifications and the banner say DRILL.' },
        { name: 'message', label: "What's happening (optional)", type: 'textarea', rows: 3, placeholder: 'e.g. Suspicious person at the north entrance' }
      ],
      submitLabel: 'Activate now',
      submitClass: 'activate-btn',
      onSubmit: async (v) => {
        if (!confirm(v.drill ? 'Start a DRILL activation for the whole security team now?' : 'Activate the whole security team now? Everyone will be notified.')) throw new Error('Not activated.');
        const { error } = await sb.rpc('activate_team', { p_message: v.message || '', p_drill: !!v.drill });
        if (error) throw error;
        notifyServer();
        await refreshTable('team_activations');
        location.hash = '#/activation';
        render();
        toast(v.drill ? 'Drill started. Everyone has been notified.' : 'Security team activated. Everyone has been notified.', 5000);
      }
    });
  }

  async function endActivation(a) {
    if (!confirm(a.drill ? 'End the drill and tell everyone to stand down?' : 'End the activation and tell everyone to stand down?')) return;
    const { error } = await sb.rpc('end_activation', { p_id: a.id });
    if (error) { toast(friendlyError(error)); return; }
    notifyServer();
    await refreshTable('team_activations');
    render();
    toast('Stand down sent');
  }

  // ------------------------------------------------------------------
  // Schedule
  // ------------------------------------------------------------------
  const pad2 = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const hm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const fmtTime = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function timeRange(a, b) {
    const s = fmtTime(a), e = fmtTime(b);
    const ap = (x) => x.slice(-2);
    return /[AP]M$/.test(s) && ap(s) === ap(e) ? `${s.slice(0, -3)}–${e}` : `${s}–${e}`;
  }
  // Combine a date ("2026-09-27") and time ("08:15") in local time; end before start = next day.
  function localIso(date, time) { return new Date(`${date}T${time}`).toISOString(); }
  function endIso(date, start, end) {
    const s = new Date(`${date}T${start}`), e = new Date(`${date}T${end}`);
    if (e <= s) e.setDate(e.getDate() + 1);
    return e.toISOString();
  }

  const myRoster = () => state.profile && state.data.roster.find((r) => r.profile_id === state.profile.id && r.active);
  const rosterName = (id) => { const r = state.data.roster.find((x) => x.id === id); return r ? r.name : 'Unknown'; };
  const eventOf = (s) => state.data.events.find((e) => e.id === s.event_id);
  const shiftStart = (s, e) => new Date(s.starts_at || e.starts_at);
  const shiftEnd = (s, e) => new Date(s.ends_at || e.ends_at);
  const isUpcoming = (e) => new Date(e.ends_at).getTime() > Date.now();
  const shiftsOf = (e) => state.data.shifts.filter((s) => s.event_id === e.id)
    .sort((a, b) => (a.sort_order - b.sort_order) || (shiftStart(a, e) - shiftStart(b, e)) || (a.post || '').localeCompare(b.post || ''));
  const needsHelp = (s) => !s.roster_id || s.cover_requested;

  function coverCount() {
    const me = myRoster();
    const soon = Date.now() + 14 * 864e5;
    return state.data.shifts.filter((s) => {
      const e = eventOf(s);
      return e && isUpcoming(e) && new Date(e.starts_at).getTime() < soon && needsHelp(s) && (!me || s.roster_id !== me.id);
    }).length;
  }

  // Returns [{ event, shifts }] after applying the current filters.
  function scheduleRows() {
    const f = state.sched;
    const me = myRoster();
    const person = f.filter === 'mine' ? (me && me.id) : f.person;
    // The month grid is a calendar: it shows past days too (except on the Past filter, which is past-only anyway).
    const monthAll = f.view === 'month' && f.filter !== 'cover';
    let events = state.data.events.filter((e) => monthAll ? true : f.filter === 'past' ? !isUpcoming(e) : isUpcoming(e));
    events.sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
    if (f.filter === 'past') events.reverse();
    const rows = [];
    for (const e of events) {
      let shifts = shiftsOf(e);
      if (f.filter === 'mine' && !person) shifts = [];
      if (person) shifts = shifts.filter((s) => s.roster_id === person);
      if (f.filter === 'cover') shifts = shifts.filter(needsHelp);
      const filtered = person || f.filter === 'cover' || f.filter === 'mine';
      if (filtered && !shifts.length) continue;
      rows.push({ event: e, shifts });
    }
    return rows;
  }

  function scheduleView() {
    const v = scheduleViewInner();
    const banner = confirmBanner();
    if (banner) v.content = [banner, ...[].concat(v.content)];
    if (!state.myBgOk && myRoster()) v.content = [h('div', { class: 'notice' }, "You can see the schedule, but you can't volunteer, cover or be assigned until your background check is complete. The church office will mark it when it's done."), ...[].concat(v.content)];
    return v;
  }

  function scheduleViewInner() {
    const f = state.sched;
    const me = myRoster();
    const chip = (key, label) => h('button', { class: 'chip' + (f.filter === key ? ' on' : ''), onclick: () => { f.filter = key; render(); } }, label);
    const cc = coverCount();
    const content = [h('div', { class: 'chips' },
      chip('upcoming', 'Upcoming'), chip('mine', 'Mine'), chip('cover', cc ? `Needs cover (${cc})` : 'Needs cover'), chip('past', 'Past'))];

    const personSel = h('select', { class: 'input small-select', 'aria-label': 'Show schedule for' },
      h('option', { value: '' }, 'Everyone'),
      state.data.roster.filter((r) => r.active).map((r) => h('option', { value: r.id }, r.name)));
    personSel.value = f.person;
    personSel.addEventListener('change', () => { f.person = personSel.value; render(); });
    content.push(h('div', { class: 'sched-tools' },
      f.filter === 'mine' ? h('div', { class: 'grow muted small' }, me ? `Showing posts for ${me.name}` : '') : personSel,
      h('div', { class: 'seg' },
        h('button', { class: f.view === 'list' ? 'on' : '', onclick: () => { f.view = 'list'; render(); } }, 'List'),
        h('button', { class: f.view === 'month' ? 'on' : '', onclick: () => { f.view = 'month'; render(); } }, 'Month')),
      h('button', { class: 'btn small', onclick: openFeeds }, icon('calendar'), 'Subscribe')));
    if (isAdmin()) content.push(h('a', { class: 'btn block assign-link', href: '#/assignments' }, 'Update assignments (Sunday rotation)'));

    if (f.filter === 'mine' && !me) {
      content.push(h('div', { class: 'notice' }, 'Your sign-in is not linked to your name on the team roster yet, so the app can\'t show "My assignments". Ask an admin to open Team → your name → Edit and choose your account under "App account".'));
    }

    const rows = scheduleRows();
    if (f.view === 'month') content.push(monthView(rows));
    else if (!rows.length) {
      content.push(empty(f.filter === 'past' ? 'No past events in the last 90 days'
        : f.filter === 'cover' ? 'Every upcoming post is covered'
          : f.filter === 'mine' ? 'You have no upcoming assignments' : 'Nothing scheduled yet', 'calendar'));
    } else {
      let lastDay = '';
      for (const r of rows) {
        const day = ymd(new Date(r.event.starts_at));
        if (day !== lastDay) {
          content.push(h('div', { class: 'section-title' }, new Date(r.event.starts_at).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })));
          lastDay = day;
        }
        content.push(eventCard(r.event, r.shifts));
      }
    }
    return { title: 'Schedule', action: isAdmin() ? topAction('+ New', () => editEvent()) : null, content };
  }

  function monthView(rows) {
    const f = state.sched;
    const first = new Date(f.month.getFullYear(), f.month.getMonth(), 1);
    const byDay = new Map();
    for (const r of rows) {
      const k = ymd(new Date(r.event.starts_at));
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(r);
    }
    const me = myRoster();
    const today = ymd(new Date());
    if (!f.day) f.day = today;
    const grid = h('div', { class: 'month-grid' }, ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => h('div', { class: 'dow' }, d)));
    for (let i = 0; i < first.getDay(); i++) grid.append(h('div', {}));
    const daysIn = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    for (let d = 1; d <= daysIn; d++) {
      const k = ymd(new Date(first.getFullYear(), first.getMonth(), d));
      const dayRows = byDay.get(k) || [];
      const mine = me && dayRows.some((r) => r.shifts.some((s) => s.roster_id === me.id));
      const help = dayRows.some((r) => isUpcoming(r.event) && r.shifts.some(needsHelp));
      grid.append(h('button', {
        class: 'day' + (k === today ? ' today' : '') + (k === f.day ? ' sel' : '') + (dayRows.length ? ' has' : ''),
        onclick: () => { f.day = k; render(); }
      }, String(d), dayRows.length ? h('span', { class: 'dots' },
        h('span', { class: 'dot-ev' + (mine ? ' mine' : '') }), help ? h('span', { class: 'dot-ev help' }) : null) : null));
    }
    const dayRows = byDay.get(f.day) || [];
    return [
      h('div', { class: 'month-head' },
        h('button', { class: 'icon-btn', 'aria-label': 'Previous month', onclick: () => { f.month = new Date(first.getFullYear(), first.getMonth() - 1, 1); render(); } }, icon('back')),
        h('div', { class: 'grow center-text' }, first.toLocaleDateString([], { month: 'long', year: 'numeric' })),
        h('button', { class: 'icon-btn', 'aria-label': 'Next month', onclick: () => { f.month = new Date(first.getFullYear(), first.getMonth() + 1, 1); render(); } }, icon('chev'))),
      grid,
      h('div', { class: 'legend muted small' }, h('span', { class: 'dot-ev mine' }), ' my post ', h('span', { class: 'dot-ev' }), ' event ', h('span', { class: 'dot-ev help' }), ' needs cover'),
      h('div', { class: 'section-title' }, dateOnly(f.day).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })),
      dayRows.length ? dayRows.map((r) => eventCard(r.event, r.shifts)) : h('div', { class: 'card muted small' }, 'Nothing scheduled this day' + (state.sched.filter !== 'upcoming' ? ' (with the current filter)' : '') + '.')
    ];
  }

  // CCW valid on the date of an event (local date string).
  function ccwOkOn(r, iso) {
    if (!r || !r.ccw_qualified) return false;
    if (!r.ccw_expires_on) return true;
    return r.ccw_expires_on >= ymd(new Date(iso));
  }
  const seriesOf = (e) => e.series_id && state.data.event_series.find((s) => s.id === e.series_id);

  function repeatLabel(s) {
    if (!s) return '';
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const start = dateOnly(s.starts_on);
    let t;
    if (s.freq === 'daily') t = s.interval_n > 1 ? `Every ${s.interval_n} days` : 'Daily';
    else if (s.freq === 'weekly') {
      const wd = (s.by_weekday && s.by_weekday.length ? s.by_weekday : [start.getDay()]).map((d) => days[d]).join(', ');
      t = (s.interval_n === 2 ? 'Every 2 weeks on ' : s.interval_n > 1 ? `Every ${s.interval_n} weeks on ` : 'Weekly on ') + wd;
    } else {
      const nth = ['1st', '2nd', '3rd', '4th', '5th'][Math.ceil(start.getDate() / 7) - 1];
      t = s.monthly_mode === 'nth' ? `Monthly on the ${nth} ${days[start.getDay()]}`
        : s.monthly_mode === 'last' ? `Monthly on the last ${days[start.getDay()]}`
          : `Monthly on day ${start.getDate()}`;
    }
    return t + (s.until ? ` until ${fmtDay(s.until)}` : '');
  }

  function eventCard(e, shifts) {
    const me = myRoster();
    const start = new Date(e.starts_at), end = new Date(e.ends_at);
    const upcoming = isUpcoming(e);
    const allShifts = shiftsOf(e);
    const open = allShifts.filter((s) => !s.roster_id).length;
    const series = seriesOf(e);
    return h('article', { class: 'card event-card' + (upcoming ? '' : ' inactive') },
      h('div', { class: 'row' },
        h('div', { class: 'date-pill' },
          h('div', { class: 'dp-dow' }, start.toLocaleDateString([], { weekday: 'short' })),
          h('div', { class: 'dp-day' }, String(start.getDate()))),
        h('div', { class: 'grow' },
          h('h3', {}, e.title),
          h('div', { class: 'muted small' }, timeRange(start, end) + (e.location ? ' · ' + e.location : '')),
          series ? h('div', { class: 'muted tiny repeat-line' }, '↻ ' + repeatLabel(series) + (e.is_exception ? ' · changed for this date' : '')) : null,
          open && upcoming ? h('span', { class: 'badge caution' }, `${open} open post${open > 1 ? 's' : ''}`) : null,
          upcoming ? confirmSummary(allShifts) : null)),
      e.notes ? richText(e.notes, 'body-text small') : null,
      h('div', { class: 'shift-list' },
        shifts.length ? shifts.map((s) => shiftRow(s, e, me, upcoming))
          : h('div', { class: 'muted small shift-empty' }, isAdmin() ? 'No posts yet — add one below.' : 'No posts assigned yet.')),
      isAdmin() ? h('div', { class: 'actions' },
        h('button', { class: 'btn small', onclick: () => editShift(null, e) }, '+ Post'),
        h('button', { class: 'btn small', onclick: () => editEvent(e) }, 'Edit event'),
        series ? null : h('button', { class: 'btn small', onclick: () => duplicateEvent(e) }, 'Duplicate')) : null);
  }

  // Small round photo (or initials) that opens the person's team card.
  function avatar(r) {
    const url = r.photo_path && state.photoUrls[r.photo_path];
    return h('button', { type: 'button', class: 'avatar', 'aria-label': `View ${r.name}`, title: r.name, onclick: () => openPerson(r) },
      url ? h('img', { src: url, alt: '', loading: 'lazy' }) : initials(r.name));
  }

  // "CCW" with a red line through it: the person on a CCW-preferred post isn't CCW-qualified.
  const noCcwBadge = () => h('span', { class: 'badge no-ccw', title: 'Not CCW-qualified on this date', 'aria-label': 'Not CCW-qualified' }, 'CCW');

  function shiftRow(s, e, me, upcoming) {
    const mine = me && s.roster_id === me.id;
    const st = shiftStart(s, e), en = shiftEnd(s, e);
    const customTime = s.starts_at || s.ends_at;
    const assigned = s.roster_id && state.data.roster.find((r) => r.id === s.roster_id);
    // CCW is preferred, never required: anyone can take the post, but a mismatch is flagged.
    const notCcw = s.requires_ccw && s.roster_id && !ccwOkOn(assigned, e.starts_at);
    const iMiss = s.requires_ccw && !ccwOkOn(me, e.starts_at);
    const ccwNote = iMiss ? "\n\nThis post prefers a CCW-qualified person, and you aren't listed as CCW-qualified on this date. You can still take it; it will be flagged on the schedule." : '';
    const actions = [];
    const answerable = mine && upcoming && !s.cover_requested && (s.confirm_state === 'asked' || (s.confirm_state === 'none' && shiftStart(s, e) - Date.now() < 7 * 864e5));
    if (answerable) actions.push(h('button', { class: 'btn small primary', onclick: () => confirmMine(s) }, 'Confirm'));
    if (upcoming && me) {
      if (!state.myBgOk && (!s.roster_id || (s.cover_requested && !mine))) {
        // Background check not Complete: can't take posts (the schedule tab explains).
      } else if (!s.roster_id) {
        actions.push(h('button', { class: 'btn small primary', onclick: () => shiftAction('volunteer_shift', { p_shift: s.id }, `Volunteer for ${s.post || 'this post'} at ${e.title}?` + ccwNote, "You're on the schedule — thanks!") }, 'Volunteer'));
      // One way to ask for cover: a board post tied to this shift (this is a shortcut to it).
      } else if (mine && !s.cover_requested) actions.push(h('button', { class: 'btn small', onclick: () => newPost('swap', s.id) }, 'Need cover'));
      else if (mine && s.cover_requested) actions.push(h('button', { class: 'btn small', onclick: () => openCoverPost(s) }, 'View request'));
      else if (s.cover_requested) {
        actions.push(h('button', { class: 'btn small primary', onclick: () => shiftAction('cover_shift', { p_shift: s.id }, `Cover ${rosterName(s.roster_id)}'s ${s.post || 'post'} at ${e.title}?` + ccwNote, "You're covering — thanks!") }, "I'll cover"));
      }
    }
    if (isAdmin()) actions.push(h('button', { class: 'btn small', onclick: () => editShift(s, e) }, 'Edit'));
    return h('div', { class: 'shift' + (mine ? ' mine' : '') },
      h('div', { class: 'grow' },
        h('div', { class: 'shift-post' }, s.post || 'Post',
          s.requires_ccw ? h('span', { class: 'badge ccw inline', title: 'CCW-qualified person preferred' }, 'CCW preferred') : null,
          customTime ? h('span', { class: 'muted small' }, ' · ' + timeRange(st, en)) : null),
        h('div', { class: 'shift-person' },
          assigned ? avatar(assigned) : h('span', { class: 'avatar open', 'aria-hidden': 'true' }, '?'),
          s.roster_id ? h('span', { class: 'person-name' + (notCcw ? ' ccw-miss' : '') }, rosterName(s.roster_id) + (mine ? ' (you)' : '')) : h('span', { class: 'badge caution' }, 'Open'),
          notCcw ? noCcwBadge() : null,
          isAdmin() && assigned && !bgCleared(assigned) ? h('span', { class: 'badge urgent', title: "Assigned before their background check was marked Complete. Reassign, or ask the church office." }, 'Check ' + BG_LABELS[bgStatus(assigned)]) : null,
          s.cover_requested ? h('span', { class: 'badge urgent' }, 'Needs cover') : null,
          s.roster_id && !s.cover_requested && upcoming ? confirmBadge(s) : null,
          isAdmin() && upcoming && assigned && !assigned.profile_id && 'confirm_state' in s && shiftStart(s, e) - Date.now() < 4 * 864e5
            ? h('span', { class: 'badge muted-badge', title: "Not linked to an app account, so the app can't ask them to confirm" }, "No app, can't be asked") : null),
        s.note ? h('div', { class: 'muted small' }, s.note) : null,
        s.last_change ? h('div', { class: 'muted tiny' }, `${s.last_change} · ${relTime(s.updated_at)}`) : null),
      actions.length ? h('div', { class: 'shift-actions' }, actions) : null);
  }

  async function shiftAction(fn, args, confirmText, doneText) {
    if (confirmText && !confirm(confirmText)) return;
    const { error } = await sb.rpc(fn, args);
    if (error) { toast(friendlyError(error), 5000); await refreshTable('shifts'); render(); return; }
    await refreshTable('shifts');
    if (fn === 'request_cover' || fn === 'cover_shift') { notifyServer(); await Promise.all([refreshTable('posts'), refreshTable('post_replies')]); }
    render();
    toast(doneText);
  }

  // ---- Shift confirmations ("Are you still on for Sunday?") ----
  // Asked by netlify/functions/shift-reminders.mjs about 2½ days before.
  function myAskedShifts() {
    const me = myRoster();
    if (!me) return [];
    return state.data.shifts.filter((s) => s.roster_id === me.id && s.confirm_state === 'asked' && !s.cover_requested)
      .map((s) => ({ s, e: eventOf(s) })).filter((x) => x.e && isUpcoming(x.e))
      .sort((a, b) => shiftStart(a.s, a.e) - shiftStart(b.s, b.e));
  }
  function confirmBadge(s) {
    if (s.confirm_state === 'confirmed') return h('span', { class: 'badge ok-badge', title: s.confirmed_at ? 'Confirmed ' + fmtDateTime(s.confirmed_at) : 'Confirmed' }, '✓ Confirmed');
    if (s.confirm_state === 'asked') return h('span', { class: 'badge muted-badge', title: 'Asked ' + fmtDateTime(s.confirm_asked_at) }, 'Not confirmed yet');
    return null;
  }
  function confirmSummary(shifts) {
    const filled = shifts.filter((s) => s.roster_id && !s.cover_requested);
    if (!filled.length || !filled.some((s) => s.confirm_state === 'asked' || s.confirm_state === 'confirmed')) return null;
    const n = filled.filter((s) => s.confirm_state === 'confirmed').length;
    return h('span', { class: 'badge ' + (n === filled.length ? 'ok-badge' : 'muted-badge') }, `✓ ${n} of ${filled.length} confirmed`);
  }
  const shiftWhen = (s, e) => shiftStart(s, e).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  function confirmBanner() {
    const list = myAskedShifts();
    if (!list.length) return null;
    return h('div', { class: 'card confirm-banner' },
      h('div', { class: 'cb-title' }, list.length > 1 ? 'Please confirm your posts' : 'Please confirm your post'),
      list.map(({ s, e }) => h('div', { class: 'cb-row' },
        h('div', { class: 'grow' }, h('strong', {}, s.post || 'Post'), h('div', { class: 'muted small' }, `${e.title} · ${shiftWhen(s, e)}`)),
        h('div', { class: 'cb-actions' },
          h('button', { class: 'btn small primary', onclick: () => confirmMine(s) }, "Yes, I'll be there"),
          h('button', { class: 'btn small', onclick: () => declineShift(s) }, 'No, need cover')))));
  }

  async function confirmMine(s, btn) {
    if (btn) btn.disabled = true;
    const { error } = await sb.rpc('confirm_shift', { p_shift: s.id });
    await refreshTable('shifts');
    render();
    if (error) { toast(friendlyError(error), 6000); return; }
    toast("Thanks, you're confirmed");
  }

  // "No": a cover request for this post, already filled in. They only add why.
  function declineShift(s) {
    const e = eventOf(s);
    if (!e) return;
    const when = shiftWhen(s, e);
    openForm({
      title: 'Ask for cover',
      intro: h('div', { class: 'decline-intro' },
        h('div', { class: 'decline-shift' },
          h('strong', {}, s.post || 'Post'),
          h('div', {}, e.title),
          h('div', { class: 'muted small' }, when + (e.location ? ' · ' + e.location : ''))),
        h('p', { class: 'muted small' }, 'This posts on the team board and marks your post "Needs cover" on the schedule. You stay on it until someone taps I\'ll cover.')),
      fields: [{ name: 'why', label: 'Why do you need cover?', type: 'textarea', rich: true, rows: 4, required: true, placeholder: 'e.g. Out of town that weekend' }],
      submitLabel: 'Post to the team',
      onSubmit: async (v) => {
        const body = `Can anyone cover ${s.post || 'my post'} at ${e.title} on ${when}?\n\n${v.why}`;
        const { data: pid, error } = await sb.rpc('create_swap_post', { p_shift: s.id, p_body: body });
        if (error) throw error;
        notifyServer();
        await Promise.all([refreshTable('shifts'), refreshTable('posts'), refreshTable('post_replies')]);
        location.hash = pid ? '#/board/' + encodeURIComponent(pid) : '#/board';
        render();
        toast('Cover request posted. The team has been notified.', 5000);
      }
    });
  }

  // Opened from the notification: #/confirm/<shift id>  (…/no = they tapped No)
  function confirmView(id, sub) {
    const s = state.data.shifts.find((x) => x.id === id);
    const e = s && eventOf(s);
    const me = myRoster();
    const back = '#/schedule';
    if (!s || !e) return { title: 'Your post', back, content: [h('div', { class: 'card' }, h('p', { class: 'body-text' }, "This post isn't on the schedule any more."))] };
    const mine = me && s.roster_id === me.id;
    const st = shiftStart(s, e);
    const head = h('div', { class: 'row' },
      h('div', { class: 'date-pill' },
        h('div', { class: 'dp-dow' }, st.toLocaleDateString([], { weekday: 'short' })),
        h('div', { class: 'dp-day' }, String(st.getDate()))),
      h('div', { class: 'grow' },
        h('h2', { class: 'confirm-post' }, s.post || 'Post'),
        h('div', {}, e.title),
        h('div', { class: 'muted small' }, timeRange(st, shiftEnd(s, e)) + (e.location ? ' · ' + e.location : ''))));
    const body = [];
    if (!isUpcoming(e)) body.push(h('p', { class: 'body-text' }, 'This event is already over.'));
    else if (!mine) body.push(h('p', { class: 'body-text' }, s.roster_id ? `This post is now assigned to ${rosterName(s.roster_id)}, so there's nothing for you to do.` : 'This post is open now, so there\'s nothing for you to confirm.'));
    else if (s.cover_requested) body.push(h('p', { class: 'body-text' }, "You've asked for cover on this post. You stay on it until someone takes it."),
      h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => openCoverPost(s) }, 'View request')));
    else if (s.confirm_state === 'confirmed') body.push(h('p', { class: 'confirm-done' }, "✓ You're confirmed. Thanks!"),
      h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: () => declineShift(s) }, "Can't make it after all? Ask for cover")));
    else {
      body.push(h('p', { class: 'confirm-q' }, 'Are you still planning to cover this post?'),
        h('div', { class: 'confirm-btns' },
          h('button', { class: 'btn primary block', onclick: (ev) => confirmMine(s, ev.currentTarget) }, "Yes, I'll be there"),
          h('button', { class: 'btn block', onclick: () => declineShift(s) }, 'No, I need cover')));
      // Tapped "No" on the notification: go straight to the cover request (once).
      if (sub === 'no' && state.declineOpened !== s.id) {
        state.declineOpened = s.id;
        setTimeout(() => { if (!document.querySelector('dialog[open]')) declineShift(s); }, 0);
      }
    }
    return { title: 'Your post', back, content: [h('div', { class: 'card confirm-card' }, head, body)] };
  }

  function knownPosts() {
    return [...new Set([...state.data.shifts, ...state.data.series_posts].map((s) => s.post).filter(Boolean))].sort();
  }
  // Suggest the posts from a typical recent event (the fullest of the last 10).
  function lastEventPosts() {
    const recent = state.data.events.slice().sort((a, b) => new Date(b.starts_at) - new Date(a.starts_at)).slice(0, 10);
    let best = [];
    for (const e of recent) {
      const p = shiftsOf(e).filter((s) => s.post).map((s) => ({ post: s.post, requires_ccw: !!s.requires_ccw }));
      if (p.length > best.length) best = p;
    }
    return best;
  }

  // ---- Event create / edit (one-off or repeating, like a phone calendar) ----
  const REPEAT_OPTIONS = [
    ['none', 'Does not repeat'], ['daily', 'Every day'], ['weekly', 'Every week'], ['biweekly', 'Every 2 weeks'],
    ['monthly_day', 'Every month (same date)'], ['monthly_nth', 'Every month (same weekday, e.g. 2nd Sunday)'],
    ['monthly_last', 'Every month (last weekday, e.g. last Sunday)']
  ];
  function repeatValue(s) {
    if (!s) return 'none';
    if (s.freq === 'daily') return 'daily';
    if (s.freq === 'weekly') return s.interval_n === 2 ? 'biweekly' : 'weekly';
    return 'monthly_' + s.monthly_mode;
  }
  function repeatPayload(v, date) {
    const map = {
      none: { freq: 'none' }, daily: { freq: 'daily', interval_n: 1 }, weekly: { freq: 'weekly', interval_n: 1 },
      biweekly: { freq: 'weekly', interval_n: 2 }, monthly_day: { freq: 'monthly', monthly_mode: 'day' },
      monthly_nth: { freq: 'monthly', monthly_mode: 'nth' }, monthly_last: { freq: 'monthly', monthly_mode: 'last' }
    };
    const out = { ...map[v.repeat] };
    if (out.freq === 'weekly') out.by_weekday = v.weekdays && v.weekdays.length ? v.weekdays : [dateOnly(date).getDay()];
    return out;
  }

  function editEvent(e) {
    if (!e) return eventForm({ mode: 'new' });
    if (!e.series_id) return eventForm({ mode: 'oneoff', event: e });
    chooseScope('Edit repeating event', 'Which events do you want to change?', (scope) => {
      if (scope === 'one') eventForm({ mode: 'one', event: e });
      else eventForm({ mode: scope, event: e, series: seriesOf(e) });
    });
  }

  function chooseScope(title, question, cb) {
    openDialog({
      title,
      body: [h('p', {}, question)],
      buttons: (close) => [
        h('button', { class: 'btn', onclick: () => { close(); cb('one'); } }, 'This event only'),
        h('button', { class: 'btn', onclick: () => { close(); cb('future'); } }, 'This and following'),
        h('button', { class: 'btn', onclick: () => { close(); cb('all'); } }, 'All events')
      ]
    });
  }

  function eventForm({ mode, event: e, series: s }) {
    const isSeriesEdit = mode === 'future' || mode === 'all';
    const start = e ? new Date(e.starts_at) : null, end = e ? new Date(e.ends_at) : null;
    const nextSunday = new Date(); nextSunday.setDate(nextSunday.getDate() + ((7 - nextSunday.getDay()) % 7 || 7));
    const seriesPosts = s ? state.data.series_posts.filter((p) => p.series_id === s.id).sort((a, b) => a.sort_order - b.sort_order) : [];

    let values;
    if (mode === 'new') values = { date: ymd(nextSunday), start: '08:30', end: '10:30', repeat: 'none', weekdays: [0], posts: lastEventPosts() };
    else if (isSeriesEdit) values = {
      title: s.title, date: e.occurrence_date || ymd(start), start: s.start_time.slice(0, 5), end: s.end_time.slice(0, 5),
      location: s.location, notes: s.notes, repeat: repeatValue(s), weekdays: s.by_weekday && s.by_weekday.length ? s.by_weekday : [dateOnly(s.starts_on).getDay()],
      until: s.until || '', posts: seriesPosts.map((p) => ({ id: p.id, post: p.post, requires_ccw: p.requires_ccw, roster_id: p.roster_id }))
    };
    else values = { title: e.title, date: ymd(start), start: hm(start), end: hm(end), location: e.location, notes: e.notes, repeat: 'none', weekdays: [start.getDay()] };

    const showRepeat = mode !== 'one';
    const showPosts = mode === 'new' || isSeriesEdit;
    const repeats = (v) => v.repeat && v.repeat !== 'none';
    const fields = [
      { name: 'title', label: 'Service / event', required: true, placeholder: 'e.g. Sunday Worship', list: [...new Set(state.data.events.map((x) => x.title))] },
      ...(mode === 'all' ? [] : [{ name: 'date', label: mode === 'future' ? 'Date (changes start from here)' : 'Date', type: 'date', required: true }]),
      { name: 'start', label: 'Security starts', type: 'time', required: true },
      { name: 'end', label: 'Security ends', type: 'time', required: true, hint: 'An end time earlier than the start is treated as the next day.' },
      { name: 'location', label: 'Location', placeholder: 'Campus or building' },
      { name: 'notes', label: 'Notes for the team', type: 'textarea', rich: true, rows: 3 },
      ...(showRepeat ? [
        { name: 'repeat', label: 'Repeat', type: 'select', options: isSeriesEdit ? REPEAT_OPTIONS.slice(1) : REPEAT_OPTIONS },
        { name: 'weekdays', label: 'On these days', type: 'weekdays', visible: (v) => v.repeat === 'weekly' || v.repeat === 'biweekly' },
        { name: 'until', label: 'End repeat (optional)', type: 'date', hint: 'Leave blank to keep repeating. Dates are filled in 6 whole months ahead, and a new month is added on the 1st of each month.', visible: repeats }
      ] : []),
      ...(showPosts ? [{
        name: 'posts', label: 'Posts', type: 'posts',
        hint: mode === 'new'
          ? 'Each post can prefer a CCW-qualified person and have a default person. Repeating events copy these to every date.'
          : 'Changes here apply to the dates you chose. Swaps and one-off changes on specific dates are kept.'
      }] : [])
    ];

    const titles = { new: 'New event', oneoff: 'Edit event', one: 'Edit this event only', future: 'Edit this and following', all: 'Edit all events' };
    const intro = isSeriesEdit && s && s.use_rotation ? h('div', { class: 'notice' }, 'People for this service come from Update assignments (by week of the month), so the default person on each post is not used. New posts added here will show up there to fill in.')
      : mode === 'one' ? h('div', { class: 'notice' }, 'Changes apply only to this date. Future changes to the repeating event won\'t overwrite it.')
      : mode === 'oneoff' ? h('p', { class: 'muted small' }, 'To edit posts, use the Edit buttons on the event card. Choose a Repeat option to turn this into a repeating event (its current posts become the template).')
        : null;

    openForm({
      title: titles[mode],
      intro,
      values,
      fields,
      submitLabel: mode === 'new' ? 'Create' : 'Save',
      onSubmit: async (v) => {
        if (showPosts) {
          const posts = v.posts;
          const bad = posts.filter((p) => p.requires_ccw && p.roster_id).map((p) => state.data.roster.find((r) => r.id === p.roster_id))
            .filter((r) => r && !(r.ccw_qualified && (!r.ccw_expires_on || daysUntil(r.ccw_expires_on) >= 0)));
          if (bad.length) toast(`${bad.map((r) => r.name).join(', ')} ${bad.length > 1 ? 'aren\'t' : 'isn\'t'} CCW-qualified; those posts will be flagged.`, 5000);
        }
        // One date of a series, or a plain event staying plain
        if (mode === 'one' || (mode === 'oneoff' && v.repeat === 'none')) {
          const row = { title: v.title, starts_at: localIso(v.date, v.start), ends_at: endIso(v.date, v.start, v.end), location: v.location, notes: v.notes };
          if (mode === 'one') row.is_exception = true;
          await saveRow('events', e.id, row);
          await afterSaveSchedule('Event saved', row.ends_at);
          return;
        }
        const date = mode === 'all' ? s.starts_on : v.date;
        const p = {
          title: v.title, location: v.location, notes: v.notes, start_time: v.start, end_time: v.end,
          starts_on: date, until: v.until || null, ...repeatPayload(v, date)
        };
        if (mode === 'new') p.posts = v.posts;
        if (mode === 'oneoff') {
          p.convert_event_id = e.id;
          p.posts = shiftsOf(e).map((x) => ({ post: x.post, requires_ccw: !!x.requires_ccw, roster_id: x.roster_id }));
        }
        if (isSeriesEdit) { p.series_id = s.id; p.scope = mode; p.from_date = e.occurrence_date; p.posts = v.posts; }
        if (p.until && p.until < date) throw new Error('The end-repeat date is before the start date.');
        const { error } = await sb.rpc('save_event_series', { p });
        if (error) throw error;
        await afterSaveSchedule(mode === 'new' ? (p.freq === 'none' ? 'Event created' : 'Repeating event created') : 'Saved',
          p.freq === 'none' ? endIso(v.date, v.start, v.end) : null);
      },
      onDelete: mode === 'new' ? null : async () => {
        const scope = mode === 'oneoff' ? 'one' : mode;
        const { error } = await sb.rpc('delete_series_event', { p_event: e.id, p_scope: scope });
        if (error) throw error;
        await afterSaveSchedule('Deleted');
      },
      deleteConfirm: mode === 'one' ? 'Delete just this date? The rest of the repeating event stays.'
        : mode === 'future' ? 'Delete this date and every later one? Earlier dates stay.'
          : mode === 'all' ? 'Delete this repeating event? All upcoming dates are removed; past ones stay on record.'
            : 'Delete this event and all of its posts? It will disappear from everyone\'s calendars.'
    });
  }

  function duplicateEvent(e) {
    const s = new Date(e.starts_at);
    const next = new Date(s); next.setDate(next.getDate() + 7);
    openForm({
      title: 'Duplicate event',
      values: { date: ymd(next), keep: true },
      fields: [
        { name: 'date', label: 'New date', type: 'date', required: true },
        { name: 'keep', label: 'Keep the same people assigned', type: 'checkbox' }
      ],
      intro: h('p', { class: 'muted small' }, 'Tip: for services that happen regularly, use Edit event → Repeat instead.'),
      submitLabel: 'Duplicate',
      onSubmit: async (v) => {
        const delta = new Date(`${v.date}T${hm(s)}`) - s;
        const move = (iso) => iso ? new Date(new Date(iso).getTime() + delta).toISOString() : null;
        const { data, error } = await sb.from('events').insert({ title: e.title, starts_at: move(e.starts_at), ends_at: move(e.ends_at), location: e.location, notes: e.notes }).select('id').single();
        if (error) throw error;
        const rows = shiftsOf(e).map((x) => ({ event_id: data.id, post: x.post, requires_ccw: !!x.requires_ccw, starts_at: move(x.starts_at), ends_at: move(x.ends_at), roster_id: v.keep ? x.roster_id : null, note: x.note, sort_order: x.sort_order }));
        if (rows.length) { const { error: e2 } = await sb.from('shifts').insert(rows); if (e2) throw e2; }
        await afterSaveSchedule('Event duplicated');
      }
    });
  }

  function editShift(s, e) {
    const isNew = !s;
    s = s || {};
    const st = s.starts_at ? new Date(s.starts_at) : null, en = s.ends_at ? new Date(s.ends_at) : null;
    const people = state.data.roster.filter((r) => r.active || r.id === s.roster_id);
    openForm({
      title: isNew ? `Add post — ${e.title}` : `Edit post — ${e.title}`,
      intro: e.series_id ? h('p', { class: 'muted small' }, 'This changes the post for this date only. To change it on every date, use Edit event → This and following / All events.') : null,
      values: { post: s.post || '', requires_ccw: !!s.requires_ccw, roster_id: s.roster_id || '', start: st ? hm(st) : '', end: en ? hm(en) : '', note: s.note || '', cover_requested: !!s.cover_requested, sort_order: s.sort_order || 0 },
      fields: [
        { name: 'post', label: 'Post', required: true, placeholder: 'e.g. Parking lot', list: knownPosts() },
        { name: 'requires_ccw', label: 'CCW-qualified team member preferred', type: 'checkbox', hint: 'Anyone can still be assigned, volunteer or cover; someone without a current CCW is flagged in red.' },
        { name: 'roster_id', label: 'Assigned to', type: 'select', options: [['', 'Open — needs a volunteer'], ...people.map((r) => [r.id, r.name + (ccwOkOn(r, e.starts_at) ? ' · CCW' : '') + (bgCleared(r) ? '' : ` · check ${BG_LABELS[bgStatus(r)]}`)])] },
        { name: 'start', label: 'Start (optional)', type: 'time', hint: `Leave both times blank to use the event time (${timeRange(new Date(e.starts_at), new Date(e.ends_at))}).` },
        { name: 'end', label: 'End (optional)', type: 'time' },
        { name: 'note', label: 'Note', placeholder: 'e.g. Bring radio, meet at east door' },
        ...(isNew ? [] : [{ name: 'cover_requested', label: 'Needs cover', type: 'checkbox' }]),
        { name: 'sort_order', label: 'Sort order', type: 'number', inputmode: 'numeric' }
      ],
      onSubmit: async (v) => {
        if (!!v.start !== !!v.end) throw new Error('Enter both a start and end time, or leave both blank.');
        if (v.roster_id && v.roster_id !== s.roster_id) {
          const who = state.data.roster.find((x) => x.id === v.roster_id);
          if (who && !bgCleared(who)) throw new Error(`${who.name} can't be put on the schedule until their background check is Complete (it's ${BG_LABELS[bgStatus(who)]}).`);
        }
        if (v.requires_ccw && v.roster_id) {
          const r = state.data.roster.find((x) => x.id === v.roster_id);
          if (!ccwOkOn(r, e.starts_at)) toast(`${r.name} isn't CCW-qualified on this date; the post will be flagged.`, 5000);
        }
        const day = ymd(new Date(e.starts_at));
        const row = {
          post: v.post, requires_ccw: v.requires_ccw, roster_id: v.roster_id || null, note: v.note, sort_order: v.sort_order,
          starts_at: v.start ? localIso(day, v.start) : null,
          ends_at: v.start ? endIso(day, v.start, v.end) : null
        };
        if (!isNew) row.cover_requested = v.cover_requested;
        if (isNew) row.event_id = e.id;
        await saveRow('shifts', s.id, row);
        await afterSaveSchedule('Post saved');
      },
      onDelete: isNew ? null : async () => { await deleteRow('shifts', s.id); await afterSaveSchedule('Post removed'); },
      deleteConfirm: e.series_id ? 'Remove this post from this date only?' : undefined
    });
  }

  async function afterSaveSchedule(msg, endsAt) {
    await Promise.all(['events', 'shifts', 'event_series', 'series_posts'].map(refreshTable));
    render();
    if (endsAt && new Date(endsAt).getTime() < Date.now() && state.sched.filter !== 'past' && state.sched.view !== 'month') {
      toast(`${msg || 'Saved'} — it has already ended, so it's under Past`, 6000);
    } else if (msg) toast(msg);
  }

  // ------------------------------------------------------------------
  // Calendar subscription links
  // ------------------------------------------------------------------
  const feedUrl = (f) => `${location.origin}/cal/${f.token}.ics`;
  const webcalUrl = (f) => feedUrl(f).replace(/^https?:/, 'webcal:');

  function openFeeds() {
    const me = myRoster();
    const feeds = state.data.calendar_feeds;
    const body = [
      h('p', { class: 'small' }, 'Subscribe once and your security posts appear in your phone\'s calendar. When you volunteer, swap or cover, it updates on its own.'),
      h('p', { class: 'muted small' }, 'Calendar apps check for changes on their own schedule: iPhone every 15 minutes to an hour (Settings → Calendar → Accounts → Fetch), Google every few hours.')
    ];
    if (!feeds.length) body.push(h('div', { class: 'card muted small' }, 'You have no calendar links yet.'));
    for (const f of feeds) {
      const who = f.roster_id ? rosterName(f.roster_id) : 'Whole team';
      const input = h('input', { class: 'input small-input', readonly: true, value: feedUrl(f), 'aria-label': 'Calendar link' });
      body.push(h('div', { class: 'card feed' },
        h('div', { class: 'row' }, h('div', { class: 'grow' }, h('strong', {}, f.name), h('div', { class: 'muted small' }, 'Shows: ' + who))),
        h('div', { class: 'actions' },
          h('a', { class: 'btn small primary', href: webcalUrl(f) }, 'iPhone / Mac'),
          h('a', { class: 'btn small', href: 'https://calendar.google.com/calendar/render?cid=' + encodeURIComponent(webcalUrl(f)), target: '_blank', rel: 'noopener' }, 'Google'),
          h('a', { class: 'btn small', href: 'https://outlook.live.com/calendar/0/addfromweb?url=' + encodeURIComponent(feedUrl(f)) + '&name=' + encodeURIComponent(f.name), target: '_blank', rel: 'noopener' }, 'Outlook')),
        input,
        h('div', { class: 'actions' },
          h('button', {
            class: 'btn small', onclick: async () => {
              try { await navigator.clipboard.writeText(feedUrl(f)); toast('Link copied'); } catch { input.select(); toast('Select and copy the link'); }
            }
          }, 'Copy link'),
          h('button', {
            class: 'btn small danger', onclick: async () => {
              if (!confirm(`Turn off "${f.name}"? Calendars subscribed to it will stop updating.`)) return;
              const { error } = await sb.from('calendar_feeds').delete().eq('id', f.id);
              if (error) { toast(friendlyError(error)); return; }
              await refreshTable('calendar_feeds'); dlg.close(); openFeeds();
            }
          }, 'Turn off'))));
    }
    body.push(h('p', { class: 'muted small' }, 'Family calendar: open the link on the family calendar\'s account, or send it to family members to subscribe. Anyone with the link can see those assignments, so share it only with people you trust. "Turn off" stops a link at any time.'));
    const dlg = openDialog({
      title: 'Calendar subscriptions',
      body,
      buttons: (close) => [
        h('button', { class: 'btn', onclick: close }, 'Close'),
        h('button', { class: 'btn primary', onclick: () => { close(); newFeed(me); } }, '+ New calendar link')
      ]
    });
  }

  function newFeed(me) {
    const people = state.data.roster.filter((r) => r.active);
    openForm({
      title: 'New calendar link',
      values: { roster_id: me ? me.id : '', name: me ? 'Security – My assignments' : 'Security – Team schedule' },
      fields: [
        { name: 'roster_id', label: 'Whose posts?', type: 'select', options: [...(me ? [[me.id, `Mine (${me.name})`]] : []), ...people.filter((r) => !me || r.id !== me.id).map((r) => [r.id, r.name]), ['', 'Whole team (every post)']] },
        { name: 'name', label: 'Calendar name', required: true, hint: 'This is what the calendar is called in your calendar app.' }
      ],
      submitLabel: 'Create link',
      onSubmit: async (v) => {
        const { error } = await sb.from('calendar_feeds').insert({ name: v.name, roster_id: v.roster_id || null });
        if (error) throw error;
        await refreshTable('calendar_feeds');
        setTimeout(openFeeds, 0);
      }
    });
  }

  // ------------------------------------------------------------------
  // Team board: posts, replies, photos; cover/swap posts tied to the schedule.
  // Unpinned threads are deleted 90 days after their last activity.
  // ------------------------------------------------------------------
  const BOARD_DAYS = 90;
  const KIND_LABELS = { general: 'Post', swap: 'Cover / swap', intro: 'Welcome' };
  const repliesOf = (pid) => state.data.post_replies.filter((r) => r.post_id === pid).sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  const rosterOfProfile = (pid) => state.data.roster.find((r) => r.profile_id === pid);
  const authorName = (pid) => { const r = rosterOfProfile(pid); return (r && r.name) || nameOf(pid) || 'Former member'; };
  function authorAvatar(pid) {
    const r = rosterOfProfile(pid);
    if (r) return avatar(r);
    const p = state.data.profiles.find((x) => x.id === pid);
    const url = p && p.photo_path && state.photoUrls[p.photo_path];
    return h('span', { class: 'avatar' }, url ? h('img', { src: url, alt: '' }) : initials(authorName(pid)));
  }
  const canEditBoard = (row) => row.author_id === state.profile.id;
  const canDeleteBoard = (row) => row.author_id === state.profile.id || isAdmin();
  const purgeDate = (p) => { const d = new Date(p.last_activity_at); d.setDate(d.getDate() + BOARD_DAYS); return d; };

  function unseenBoard() {
    const me = state.profile && state.profile.id;
    const seen = state.lastSeenBoard || 0;
    const posts = state.data.posts.filter((p) => !p.resolved_at && p.author_id !== me && new Date(p.created_at).getTime() > seen).length;
    const live = new Set(state.data.posts.filter((p) => !p.resolved_at).map((p) => p.id));
    const replies = state.data.post_replies.filter((r) => live.has(r.post_id) && r.author_id !== me && new Date(r.created_at).getTime() > seen).length;
    return posts + replies;
  }

  // Tell the server to send notifications for anything new (fire and forget).
  function notifyServer() {
    if (!state.session) return;
    fetch('/api/push', { method: 'POST', headers: { Authorization: 'Bearer ' + state.session.access_token, 'Content-Type': 'application/json' }, body: '{}' })
      .catch(() => {});
  }

  async function uploadBoardPhoto(file) {
    const blob = await resizeImage(file, 1400);
    const path = `board/${state.profile.id}/${crypto.randomUUID()}.jpg`;
    const { error } = await sb.storage.from('photos').upload(path, blob, { contentType: 'image/jpeg', upsert: false });
    if (error) throw error;
    return path;
  }

  async function afterBoard(msg) {
    await Promise.all([refreshTable('posts'), refreshTable('post_replies')]);
    await resolvePhotos();
    render();
    if (msg) toast(msg);
  }

  // Remove old threads and settled cover requests (any member's app, at most hourly).
  async function purgeBoard() {
    if (!isMember() || Date.now() - (Number(cacheGet('boardPurgedAt')) || 0) < 3600 * 1000) return;
    cacheSet('boardPurgedAt', Date.now());
    const { data, error } = await sb.rpc('purge_board');
    if (error || !data || !data.length) return;
    await sb.storage.from('photos').remove(data).catch(() => {});
    await Promise.all([refreshTable('posts'), refreshTable('post_replies')]);
  }

  function boardView(id) {
    if (id) return threadView(id);
    state.lastSeenBoard = Date.now();
    cacheSet('lastSeenBoard', state.lastSeenBoard);
    const f = state.boardFilter || 'all';
    const chip = (key, label) => h('button', { class: 'chip' + (f === key ? ' on' : ''), onclick: () => { state.boardFilter = key; render(); } }, label);
    const all = state.data.posts.filter((p) => !p.resolved_at).sort((a, b) => (b.pinned - a.pinned) || (new Date(b.last_activity_at) - new Date(a.last_activity_at)));
    const openCover = all.filter((p) => p.kind === 'swap' && swapState(p).open).length;
    const shown = f === 'swap' ? all.filter((p) => p.kind === 'swap') : f === 'pinned' ? all.filter((p) => p.pinned) : all;
    const content = [h('div', { class: 'chips' }, chip('all', 'All'), chip('swap', openCover ? `Cover & swaps (${openCover})` : 'Cover & swaps'), chip('pinned', 'Pinned'))];
    const nudge = pushNudge();
    if (nudge) content.push(nudge);
    if (!shown.length) content.push(empty(f === 'swap' ? 'No cover or swap requests' : f === 'pinned' ? 'Nothing pinned' : 'No posts yet. Start the conversation!', 'msg'));
    for (const p of shown) content.push(postCard(p, false));
    content.push(h('p', { class: 'muted tiny center' }, `Posts are removed ${BOARD_DAYS} days after the last reply unless an admin pins them.`));
    return { title: 'Team board', action: topAction('+ New', () => newPost()), content };
  }

  // Cover/swap status, read live from the schedule.
  function swapState(p) {
    const s = p.shift_id && state.data.shifts.find((x) => x.id === p.shift_id);
    const e = s && eventOf(s);
    if (!s || !e) return { gone: true };
    const requester = rosterOfProfile(p.author_id);
    const upcoming = isUpcoming(e);
    if (s.cover_requested && upcoming) return { s, e, open: true };
    if (requester && s.roster_id === requester.id) return { s, e, withdrawn: true };
    return { s, e, coveredBy: s.roster_id };
  }

  function swapBox(p) {
    const st = swapState(p);
    if (st.gone) return h('div', { class: 'swap-box muted small' }, 'This post is no longer on the upcoming schedule.');
    const { s, e } = st;
    const me = myRoster();
    const when = new Date(s.starts_at || e.starts_at);
    const mineReq = p.author_id === state.profile.id;
    const actions = [];
    if (st.open && me && !mineReq && s.roster_id !== me.id && state.myBgOk) {
      const miss = s.requires_ccw && !ccwOkOn(me, e.starts_at);
      actions.push(h('button', { class: 'btn small primary', onclick: async () => {
        await shiftAction('cover_shift', { p_shift: s.id }, `Cover ${s.post || 'this post'} at ${e.title}?` + (miss ? "\n\nThis post prefers a CCW-qualified person, and you aren't listed as CCW-qualified on this date. You can still take it; it will be flagged." : ''), "You're covering — thanks! The schedule is updated.");
        if (location.hash.startsWith('#/board/')) location.hash = '#/board';
        await afterBoard();
      } }, "I'll cover"));
    }
    if (st.open && mineReq) actions.push(h('button', { class: 'btn small', onclick: async () => { await shiftAction('request_cover', { p_shift: s.id, p_on: false }, 'Withdraw your cover request?', 'Cover request withdrawn'); await afterBoard(); } }, 'Withdraw'));
    return h('div', { class: 'swap-box' + (st.open ? ' open' : '') },
      h('div', { class: 'grow' },
        h('div', { class: 'swap-what' }, `${s.post || 'Post'} · ${e.title}`, s.requires_ccw ? h('span', { class: 'badge ccw inline' }, 'CCW preferred') : null),
        h('div', { class: 'muted small' }, when.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ' · ' + fmtTime(when)),
        h('div', { class: 'swap-status' },
          st.open ? h('span', { class: 'badge urgent' }, 'Needs cover')
            : st.withdrawn ? h('span', { class: 'badge muted-badge' }, 'Request withdrawn')
              : h('span', { class: 'badge covered' }, 'Covered by ' + rosterName(st.coveredBy)))),
      actions.length ? h('div', { class: 'shift-actions' }, actions) : null);
  }

  function introBox(p) {
    const r = p.roster_id && state.data.roster.find((x) => x.id === p.roster_id);
    if (!r) return null;
    return h('button', { type: 'button', class: 'intro-box', onclick: () => openPerson(r) },
      personPhoto(r, 'intro-photo'),
      h('div', {}, h('div', { class: 'title' }, r.name), r.position ? h('div', { class: 'muted small' }, r.position) : null, h('div', { class: 'muted tiny' }, 'Tap to see their card')));
  }

  function photoBlock(path) {
    if (!path) return null;
    const url = state.photoUrls[path];
    return url ? h('img', { class: 'board-photo', src: url, alt: 'Photo', loading: 'lazy', onclick: () => viewPhoto(url) })
      : h('div', { class: 'muted small' }, 'Photo available when online');
  }

  function postCard(p, full) {
    const replies = repliesOf(p.id);
    const open = () => { location.hash = '#/board/' + encodeURIComponent(p.id); };
    const body = full || p.body.length <= 280 ? p.body : p.body.slice(0, 279) + '…';
    return h('article', { class: 'card post-card' + (p.pinned ? ' pinned' : '') + (full ? ' full' : ''), onclick: full ? null : (ev) => { if (!ev.target.closest('button, a, img')) open(); } },
      h('div', { class: 'post-head' },
        authorAvatar(p.author_id),
        h('div', { class: 'grow' },
          h('div', { class: 'title' }, authorName(p.author_id)),
          h('div', { class: 'muted tiny' }, relTime(p.created_at) + (p.edited_at ? ' · edited' : ''))),
        p.pinned ? h('span', { class: 'badge bolo' }, 'Pinned') : null,
        p.kind !== 'general' ? h('span', { class: 'badge' + (p.kind === 'swap' ? ' caution' : ' medical') }, KIND_LABELS[p.kind]) : null),
      body ? richText(body, 'body-text post-body') : null,
      p.kind === 'intro' ? introBox(p) : null,
      p.kind === 'swap' ? swapBox(p) : null,
      photoBlock(p.photo_path),
      full ? null : h('div', { class: 'post-foot' },
        h('button', { class: 'btn small', onclick: open }, icon('msg'), replies.length ? `${replies.length} repl${replies.length === 1 ? 'y' : 'ies'}` : 'Reply'),
        replies.length ? h('span', { class: 'muted tiny' }, 'Last reply ' + relTime(replies[replies.length - 1].created_at)) : null));
  }

  function threadView(id) {
    const p = state.data.posts.find((x) => x.id === id);
    if (!p) return { title: 'Team board', back: '#/board', content: [empty('This post was removed or has expired.', 'msg')] };
    state.lastSeenBoard = Date.now();
    cacheSet('lastSeenBoard', state.lastSeenBoard);
    const replies = repliesOf(p.id);
    const tools = [];
    if (canEditBoard(p) && p.kind !== 'swap') tools.push(h('button', { class: 'btn small', onclick: () => editPost(p) }, 'Edit'));
    if (isAdmin()) {
      tools.push(h('button', { class: 'btn small', onclick: () => setPinned(p, !p.pinned) }, p.pinned ? 'Unpin' : 'Pin (keep)'));
      tools.push(h('button', { class: 'btn small', onclick: () => postToSop(p) }, 'Make SOP'));
    }
    if (canDeleteBoard(p)) tools.push(h('button', { class: 'btn small danger', onclick: () => deletePost(p) }, 'Delete'));

    const content = [];
    if (p.resolved_at) content.push(h('div', { class: 'notice' }, 'This request is settled and the schedule is updated, so it has been taken off the board. It will be deleted shortly.'));
    content.push(postCard(p, true));
    if (tools.length) content.push(h('div', { class: 'actions thread-tools' }, tools));
    content.push(h('div', { class: 'section-title' }, replies.length ? `Replies (${replies.length})` : 'No replies yet'));
    content.push(h('div', { class: 'reply-list' }, replies.map((r) => h('div', { class: 'reply' },
      authorAvatar(r.author_id),
      h('div', { class: 'grow' },
        h('div', {}, h('strong', {}, authorName(r.author_id)), h('span', { class: 'muted tiny' }, ' · ' + relTime(r.created_at) + (r.edited_at ? ' · edited' : ''))),
        r.body ? richText(r.body, 'body-text post-body') : null,
        photoBlock(r.photo_path),
        canEditBoard(r) || canDeleteBoard(r) ? h('div', { class: 'reply-tools' },
          canEditBoard(r) ? h('button', { class: 'linkish', onclick: () => editReply(r) }, 'Edit') : null,
          canDeleteBoard(r) ? h('button', { class: 'linkish danger-text', onclick: () => deleteReply(r) }, 'Delete') : null) : null)))));
    if (!p.resolved_at) content.push(replyComposer(p));
    content.push(h('p', { class: 'muted tiny center' }, p.resolved_at ? '' : p.pinned ? 'Pinned by an admin: this thread is kept.' : `Removed on ${purgeDate(p).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })} unless someone replies or an admin pins it.`));
    return { title: KIND_LABELS[p.kind] === 'Post' ? 'Post' : KIND_LABELS[p.kind], back: '#/board', content };
  }

  // Reply box; its text and chosen photo survive live re-renders.
  function replyComposer(p) {
    const d = (state.replyDrafts = state.replyDrafts || {})[p.id] || (state.replyDrafts[p.id] = { text: '', file: null });
    const ta = h('textarea', { id: 'reply_' + p.id, class: 'input', rows: 3, placeholder: 'Write a reply…' });
    ta.value = d.text;
    ta.addEventListener('input', () => { d.text = ta.value; });
    const file = h('input', { type: 'file', accept: 'image/*', id: 'replyphoto_' + p.id, class: 'hidden' });
    const fileLabel = h('label', { for: 'replyphoto_' + p.id, class: 'btn small' }, d.file ? 'Photo: ' + d.file.name.slice(0, 18) : '+ Photo');
    file.addEventListener('change', () => { d.file = file.files && file.files[0] || null; render(); });
    const send = h('button', { class: 'btn primary small', onclick: async () => {
      const text = d.text.trim();
      if (!text && !d.file) { ta.focus(); return; }
      send.disabled = true; send.textContent = 'Sending…';
      let path = null;
      try {
        if (d.file) path = await uploadBoardPhoto(d.file);
        const { error } = await sb.from('post_replies').insert({ post_id: p.id, author_id: state.profile.id, body: text, photo_path: path });
        if (error) throw error;
        state.replyDrafts[p.id] = { text: '', file: null };
        notifyServer();
        await afterBoard();
      } catch (e) {
        removePhoto(path);
        send.disabled = false; send.textContent = 'Send';
        toast(friendlyError(e), 5000);
      }
    } }, 'Send');
    return h('div', { class: 'card reply-box' }, formatBar(ta), ta, file,
      h('div', { class: 'row' }, fileLabel, d.file ? h('button', { class: 'linkish', onclick: () => { d.file = null; render(); } }, 'Remove photo') : null, h('div', { class: 'grow' }), send));
  }

  function myCoverableShifts() {
    const me = myRoster();
    if (!me) return [];
    return state.data.shifts.filter((s) => s.roster_id === me.id && !s.cover_requested)
      .map((s) => ({ s, e: eventOf(s) })).filter((x) => x.e && isUpcoming(x.e))
      .sort((a, b) => new Date(a.e.starts_at) - new Date(b.e.starts_at));
  }

  // Opens the board thread for a shift's cover request (falls back to the board).
  function openCoverPost(s) {
    const p = state.data.posts.find((x) => x.kind === 'swap' && x.shift_id === s.id && !x.resolved_at);
    location.hash = p ? '#/board/' + encodeURIComponent(p.id) : '#/board';
  }

  function newPost(kind = 'general', shiftId = '') {
    const mine = myCoverableShifts();
    openForm({
      title: kind === 'swap' ? 'Ask for cover' : 'New post',
      intro: kind === 'swap' ? h('p', { class: 'muted small' }, "This posts your request on the team board and marks the post \"Needs cover\" on the schedule. You stay assigned until someone taps I'll cover.") : null,
      values: { kind, shift: shiftId || (mine[0] && mine[0].s.id) || '' },
      fields: [
        { name: 'kind', label: 'Type', type: 'select', options: [['general', 'General post'], ['swap', 'Ask for cover / offer a date to swap'], ['intro', 'Introduce someone / say hello']] },
        { name: 'shift', label: 'Which of your posts?', type: 'select', visible: (v) => v.kind === 'swap',
          options: mine.length ? mine.map(({ s, e }) => [s.id, `${new Date(s.starts_at || e.starts_at).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} · ${s.post || 'Post'} · ${e.title}`])
            : [['', myRoster() ? 'You have no upcoming posts to offer' : 'Your sign-in is not linked to the roster yet']],
          hint: 'The schedule marks it "Needs cover" and anyone who takes it is put on the schedule automatically.' },
        { name: 'body', label: 'Message', type: 'textarea', rich: true, rows: 5, placeholder: 'Write something to the team…' },
        { name: 'photo', label: 'Photo (optional)', type: 'photo', visible: (v) => v.kind !== 'swap' }
      ],
      submitLabel: 'Post',
      onSubmit: async (v, photo) => {
        let goTo = '#/board';
        if (v.kind === 'swap') {
          if (!v.shift) throw new Error('Pick one of your upcoming posts to offer.');
          const { data: pid, error } = await sb.rpc('create_swap_post', { p_shift: v.shift, p_body: v.body });
          if (error) throw error;
          await refreshTable('shifts');
          if (pid) goTo = '#/board/' + encodeURIComponent(pid);
        } else {
          if (!v.body && !photo.file) throw new Error('Write a message or add a photo.');
          const path = photo.file ? await uploadBoardPhoto(photo.file) : null;
          const { error } = await sb.from('posts').insert({ author_id: state.profile.id, kind: v.kind, body: v.body, photo_path: path });
          if (error) { removePhoto(path); throw error; }
        }
        notifyServer();
        location.hash = goTo;
        await afterBoard(v.kind === 'swap' ? 'Cover request posted — the team has been notified' : 'Posted');
      }
    });
  }

  function editPost(p) {
    openForm({
      title: 'Edit post',
      values: { body: p.body },
      fields: [
        { name: 'body', label: 'Message', type: 'textarea', rich: true, rows: 6 },
        { name: 'photo', label: 'Photo', type: 'photo', currentUrl: p.photo_path ? state.photoUrls[p.photo_path] : null }
      ],
      onSubmit: async (v, photo) => {
        let path = p.photo_path;
        if (photo.file) path = await uploadBoardPhoto(photo.file);
        else if (photo.remove) path = null;
        const { error } = await sb.from('posts').update({ body: v.body, photo_path: path }).eq('id', p.id);
        if (error) { if (path !== p.photo_path) removePhoto(path); throw error; }
        if (path !== p.photo_path) removePhoto(p.photo_path);
        await afterBoard('Saved');
      }
    });
  }

  function editReply(r) {
    openForm({
      title: 'Edit reply',
      values: { body: r.body },
      fields: [{ name: 'body', label: 'Reply', type: 'textarea', rich: true, rows: 4 }],
      onSubmit: async (v) => {
        const { error } = await sb.from('post_replies').update({ body: v.body }).eq('id', r.id);
        if (error) throw error;
        await afterBoard('Saved');
      }
    });
  }

  async function deletePost(p) {
    if (!confirm(p.kind === 'swap' ? 'Delete this post? (Your cover request stays on the schedule; withdraw it there if you no longer need cover.)' : 'Delete this post and all its replies?')) return;
    const paths = [p.photo_path, ...repliesOf(p.id).map((r) => r.photo_path)].filter(Boolean);
    const { error } = await sb.from('posts').delete().eq('id', p.id);
    if (error) { toast(friendlyError(error)); return; }
    if (paths.length) sb.storage.from('photos').remove(paths).catch(() => {});
    location.hash = '#/board';
    await afterBoard('Post deleted');
  }

  async function deleteReply(r) {
    if (!confirm('Delete this reply?')) return;
    const { error } = await sb.from('post_replies').delete().eq('id', r.id);
    if (error) { toast(friendlyError(error)); return; }
    removePhoto(r.photo_path);
    await afterBoard('Reply deleted');
  }

  async function setPinned(p, pinned) {
    const { error } = await sb.from('posts').update({ pinned }).eq('id', p.id);
    if (error) { toast(friendlyError(error)); return; }
    await afterBoard(pinned ? 'Pinned: this thread will be kept' : `Unpinned: removed ${BOARD_DAYS} days after the last activity`);
  }

  // Start a new SOP from a thread (post plus replies); the admin edits before saving.
  function postToSop(p) {
    const firstLine = (p.body.split('\n').find((l) => l.trim()) || 'New procedure').trim();
    const replies = repliesOf(p.id).filter((r) => r.body);
    const body = [p.body.trim(), ...replies.map((r) => `${authorName(r.author_id)}: ${r.body.trim()}`)].filter(Boolean).join('\n\n');
    editSop(null, { title: firstLine.length > 80 ? firstLine.slice(0, 79) + '…' : firstLine, category: currentSopTab().name, body }, true);
  }

  // ------------------------------------------------------------------
  // Push notifications (this device)
  // ------------------------------------------------------------------
  const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  function b64ToBytes(s) {
    const pad = '='.repeat((4 - (s.length % 4)) % 4);
    const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }
  async function currentPushSub() {
    if (!pushSupported()) return null;
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? reg.pushManager.getSubscription() : null;
  }
  // Works out what the More screen should offer.
  async function refreshPushStatus() {
    let status;
    if (!pushSupported()) status = isIOS() && !isStandalone() ? 'needs-install' : 'unsupported';
    else if (Notification.permission === 'denied') status = 'blocked';
    else status = (await currentPushSub().catch(() => null)) ? 'on' : 'off';
    if (state.pushStatus !== status) { state.pushStatus = status; render(); }
    return status;
  }
  async function saveSub(sub) {
    const j = sub.toJSON();
    const { error } = await sb.rpc('save_push_subscription', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_ua: navigator.userAgent });
    if (error) throw error;
  }
  async function enablePush() {
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { await refreshPushStatus(); toast(perm === 'denied' ? 'Notifications are blocked. Allow them in your phone settings.' : 'Notifications not turned on'); return; }
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(cfg.vapidPublicKey) });
      await saveSub(sub);
      await refreshPushStatus();
      toast('Notifications are on for this device');
    } catch (e) { toast(friendlyError(e), 5000); }
  }
  async function disablePush() {
    const sub = await currentPushSub();
    if (sub) {
      await sb.rpc('remove_push_subscription', { p_endpoint: sub.endpoint });
      await sub.unsubscribe().catch(() => {});
    }
    await refreshPushStatus();
    toast('Notifications are off for this device');
  }
  // Re-register on launch in case the browser renewed the subscription.
  async function syncPush() {
    try { const sub = await currentPushSub(); if (sub && Notification.permission === 'granted') await saveSub(sub); } catch { /* offline */ }
    refreshPushStatus();
  }
  async function testPush(btn) {
    btn.disabled = true;
    try {
      const res = await fetch('/api/push', { method: 'POST', headers: { Authorization: 'Bearer ' + state.session.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify({ test: true }) });
      const j = await res.json().catch(() => ({}));
      if (res.status === 501) toast('The server is not set up for notifications yet. Ask the app admin.', 6000);
      else if (!res.ok) toast(j.error || 'Could not send a test', 5000);
      else toast(j.sent ? 'Test sent. It should appear in a few seconds.' : 'No devices to send to. Turn notifications on first.', 5000);
    } catch { toast("Can't reach the server. Check your connection."); }
    btn.disabled = false;
  }
  async function setNotifyPref(key, val) {
    const args = { p_posts: null, p_replies: null, p_cover: null };
    args[{ notify_posts: 'p_posts', notify_replies: 'p_replies', notify_cover: 'p_cover' }[key]] = val;
    const { error } = await sb.rpc('update_my_notify', args);
    if (error) { toast(friendlyError(error)); render(); return; }
    state.profile[key] = val;
    cacheSet('profile', state.profile);
  }

  function notificationsCard() {
    const st = state.pushStatus;
    const p = state.profile;
    const parts = [];
    if (st === 'needs-install') parts.push(h('p', { class: 'body-text' }, 'To get notifications on iPhone, add this app to your Home Screen (Share → Add to Home Screen), open it from there, and come back here.'));
    else if (st === 'unsupported') parts.push(h('p', { class: 'body-text' }, "This browser can't receive notifications. Try Safari (iPhone, from the Home Screen app) or Chrome."));
    else if (st === 'blocked') parts.push(h('p', { class: 'body-text' }, 'Notifications are blocked for this app. Turn them on in your phone settings (Settings → Notifications → Koinos Security), then reopen the app.'));
    else if (st === 'off') parts.push(h('p', { class: 'body-text' }, 'Get a notification for new alerts, cover requests and board posts, even when the app is closed.'),
      h('button', { class: 'btn primary block', onclick: enablePush }, 'Turn on notifications'));
    else if (st === 'on') {
      const pref = (key, label, hint) => {
        const cb = h('input', { type: 'checkbox', id: 'pref_' + key });
        cb.checked = p[key] !== false;
        cb.addEventListener('change', () => setNotifyPref(key, cb.checked));
        return h('div', { class: 'field check' }, h('label', { for: 'pref_' + key }, cb, label), hint ? h('div', { class: 'hint' }, hint) : null);
      };
      parts.push(h('p', { class: 'body-text' }, 'Notifications are on for this device. Alerts and "are you still on?" shift checks always notify you.'),
        'notify_posts' in p ? [pref('notify_cover', 'Cover and swap requests'), pref('notify_posts', 'New board posts'), pref('notify_replies', 'Replies to threads you started or replied to')] : null,
        h('div', { class: 'actions' },
          h('button', { class: 'btn small', onclick: (e) => testPush(e.currentTarget) }, 'Send a test'),
          h('button', { class: 'btn small', onclick: disablePush }, 'Turn off on this device')));
    } else parts.push(h('p', { class: 'muted small' }, 'Checking…'));
    return h('div', { class: 'card' }, parts);
  }

  // Prompt on the Alerts and Board tabs until this device has notifications
  // on (shows again each time the app is opened, until they're on).
  function pushNudge() {
    const st = state.pushStatus;
    if (st !== 'off' && st !== 'needs-install' && st !== 'blocked') return null;
    if (state.pushNudgeHidden) return null;
    const text = st === 'off' ? "Notifications are off on this device, so you'll miss alerts and cover requests."
      : st === 'blocked' ? 'Notifications are blocked on this device, so you\'ll miss alerts and cover requests.'
        : 'Add the app to your Home Screen to get notifications.';
    return h('div', { class: 'notice row' },
      h('div', { class: 'grow' }, text),
      st === 'off' ? h('button', { class: 'btn small primary', onclick: enablePush }, 'Turn on') : h('a', { class: 'btn small', href: '#/more' }, 'How'),
      h('button', { class: 'icon-btn', 'aria-label': 'Dismiss', onclick: () => { state.pushNudgeHidden = true; render(); } }, icon('x')));
  }

  // ------------------------------------------------------------------
  // Update assignments: Sunday rotation by week of the month
  // ------------------------------------------------------------------
  const WEEK_LABELS = ['1st', '2nd', '3rd', '4th', '5th'];
  const weekOfMonth = (d) => Math.ceil(d.getDate() / 7);
  const onSunday = (s) => (s.by_weekday && s.by_weekday.length ? s.by_weekday : [dateOnly(s.starts_on).getDay()]).includes(0);
  // One entry per service name. A service edited "this and following" is two series
  // (before/after the change); both get the same grid, matched by post name.
  function sundayServices() {
    const today = ymd(new Date());
    const groups = new Map();
    state.data.event_series
      .filter((s) => s.freq === 'weekly' && s.interval_n === 1 && onSunday(s) && (!s.until || s.until >= today))
      .sort((a, b) => a.starts_on.localeCompare(b.starts_on))
      .forEach((s) => {
        const g = groups.get(s.title) || { title: s.title, series: [] };
        g.series.push(s);
        g.main = s; // the latest one defines the posts and time
        groups.set(s.title, g);
      });
    return [...groups.values()].map((g) => ({ ...g, id: g.main.id, start_time: g.main.start_time, use_rotation: g.series.some((x) => x.use_rotation) }))
      .sort((a, b) => a.start_time.localeCompare(b.start_time) || a.title.localeCompare(b.title));
  }
  const postsOfSeries = (sid) => state.data.series_posts.filter((p) => p.series_id === sid).sort((a, b) => a.sort_order - b.sort_order);
  // Grid cells are keyed by post id of the service's latest series.
  const slotKey = (postId, week) => postId + ':' + week;
  const NOT_USED = '__skip';   // the post isn't staffed that week (e.g. only two posts on 5th Sundays)

  // Working copy of the grid, kept across re-renders until applied or reset.
  function assignDraft(services) {
    const a = state.assign || (state.assign = { draft: {}, dirty: false, replace: false, result: null });
    for (const s of services) for (const p of postsOfSeries(s.id)) for (let w = 1; w <= 5; w++) {
      const k = slotKey(p.id, w);
      if (k in a.draft) continue;
      const slot = state.data.rotation_slots.find((r) => r.series_post_id === p.id && r.week_of_month === w);
      a.draft[k] = s.use_rotation ? (slot && slot.skip ? NOT_USED : (slot && slot.roster_id) || '') : p.roster_id || '';
    }
    return a;
  }

  // Upcoming Sundays in the next ~6 months that are the Nth Sunday of their month.
  function sundaysForWeek(w) {
    const out = [];
    const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + ((7 - d.getDay()) % 7));
    const end = new Date(); end.setMonth(end.getMonth() + 7, 0);   // end of the 6th whole month ahead (same as the database)
    for (; d <= end; d.setDate(d.getDate() + 7)) if (weekOfMonth(d) === w) out.push(new Date(d));
    return out;
  }
  const shortDate = (d) => d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  const svcLabel = (s) => { const t = new Date(`2000-01-01T${s.start_time}`); return `${s.title} · ${fmtTime(t)}`; };

  function assignmentsView() {
    const services = sundayServices();
    const content = [];
    if (!services.length) {
      content.push(h('div', { class: 'card' },
        h('p', { class: 'body-text' }, 'This fills Sunday posts from a rotation: who serves each post on the 1st, 2nd, 3rd, 4th and 5th Sunday of the month, for each service.'),
        h('p', { class: 'body-text' }, 'It needs your Sunday services set up as events that repeat every week. None were found yet.'),
        h('button', { class: 'btn primary block', onclick: setupSundayServices }, 'Set up Sunday services')));
      return { title: 'Update assignments', back: '#/schedule', content };
    }

    const a = assignDraft(services);
    const people = state.data.roster.filter((r) => r.active);
    const byId = (id) => state.data.roster.find((r) => r.id === id);
    const ccwOkForever = (r) => r && r.ccw_qualified && (!r.ccw_expires_on || daysUntil(r.ccw_expires_on) >= 0);

    content.push(h('p', { class: 'muted small' },
      'Pick who serves each post by week of the month, then apply. Every matching Sunday in the next 6 whole months is filled in. On the 1st of each month the next month is added automatically from this grid, so the latest grid always carries forward.'));
    content.push(h('div', { class: 'card positions-card' },
      h('h3', {}, 'Positions'),
      services.map((g) => h('div', { class: 'pos-line' },
        h('div', { class: 'grow' }, h('strong', {}, g.title), h('div', { class: 'muted small' }, postsOfSeries(g.main.id).map((p) => p.post + (p.requires_ccw ? ' (CCW pref.)' : '')).join(' · ') || 'No positions')),
        h('button', { class: 'btn small', onclick: () => editPositions(g) }, 'Edit positions'))),
      h('p', { class: 'hint' }, 'Add, remove, rename or reorder positions. Everyone\'s assignments on the other positions stay as they are.')));
    if (a.result) content.push(h('div', { class: 'card success-card' }, a.result));

    // Rows = post names across services, in template order.
    const postNames = [];
    for (const s of services) for (const p of postsOfSeries(s.id)) if (!postNames.includes(p.post)) postNames.push(p.post);
    const inactiveIds = new Set(state.data.roster.filter((r) => !r.active).map((r) => r.id));

    for (let w = 1; w <= 5; w++) {
      const dates = sundaysForWeek(w);
      const warnings = [];
      // Duplicates within a service, CCW problems, people on both services.
      const perService = services.map((s) => postsOfSeries(s.id).map((p) => ({ s, p, id: a.draft[slotKey(p.id, w)] })).filter((x) => x.id && x.id !== NOT_USED));
      const dupCells = new Set();
      perService.forEach((cells) => {
        const seen = {};
        for (const c of cells) (seen[c.id] = seen[c.id] || []).push(c);
        for (const [id, list] of Object.entries(seen)) if (list.length > 1) {
          list.forEach((c) => dupCells.add(slotKey(c.p.id, w)));
          warnings.push(`${rosterName(id)} is on ${list.length} posts in ${list[0].s.title}.`);
        }
      });
      const ccwCells = new Set();
      perService.flat().forEach((c) => {
        if (c.p.requires_ccw && !ccwOkForever(byId(c.id))) { ccwCells.add(slotKey(c.p.id, w)); warnings.push(`${c.p.post} (${c.s.title}) prefers a CCW-qualified person; ${rosterName(c.id)} isn't (allowed, but flagged).`); }
        if (inactiveIds.has(c.id)) warnings.push(`${rosterName(c.id)} is marked inactive on the roster.`);
      });
      const both = services.length > 1 ? [...new Set(perService[0].map((c) => c.id))].filter((id) => perService.slice(1).some((cells) => cells.some((c) => c.id === id))) : [];

      const table = h('table', { class: 'assign-grid' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Post'), services.map((s) => h('th', {}, s.title.replace(/^sunday\s*[-–—]?\s*/i, '') || s.title)))),
        h('tbody', {}, postNames.map((name) => h('tr', {},
          h('th', { scope: 'row' }, h('div', {}, name), services.some((s) => postsOfSeries(s.id).some((p) => p.post === name && p.requires_ccw)) ? h('span', { class: 'badge ccw inline', title: 'CCW preferred' }, 'CCW pref.') : null),
          services.map((s) => {
            const p = postsOfSeries(s.id).find((x) => x.post === name);
            if (!p) return h('td', { class: 'muted small' }, '—');
            const k = slotKey(p.id, w);
            const sel = h('select', { class: 'input assign-sel' + (dupCells.has(k) || ccwCells.has(k) ? ' warn' : '') + (a.draft[k] === NOT_USED ? ' not-used' : ''), 'aria-label': `${WEEK_LABELS[w - 1]} Sunday, ${s.title}, ${name}` },
              h('option', { value: '' }, '— Open —'),
              h('option', { value: NOT_USED }, '✕ Not used this week'),
              people.map((r) => h('option', { value: r.id, disabled: !bgCleared(r) && a.draft[k] !== r.id }, r.name + (ccwOkForever(r) ? ' · CCW' : '') + (bgCleared(r) ? '' : ` (check ${BG_LABELS[bgStatus(r)]})`))),
              a.draft[k] && !people.some((r) => r.id === a.draft[k]) ? h('option', { value: a.draft[k] }, rosterName(a.draft[k]) + ' (inactive)') : null);
            sel.value = a.draft[k] || '';
            sel.addEventListener('change', () => { a.draft[k] = sel.value; a.dirty = true; a.result = null; render(); });
            return h('td', {}, sel);
          })))));

      content.push(h('div', { class: 'card assign-week' },
        h('div', { class: 'row' },
          h('h3', { class: 'grow' }, `${WEEK_LABELS[w - 1]} Sunday`),
          w > 1 ? h('button', { class: 'btn small', onclick: () => copyWeek(services, w - 1, w) }, `Copy ${WEEK_LABELS[w - 2]}`) : null),
        h('div', { class: 'muted tiny' }, dates.length ? 'Next 6 months: ' + dates.map(shortDate).join(', ') : 'No months in the next 6 have a 5th Sunday.'),
        w === 5 ? h('div', { class: 'hint' }, 'Fewer posts on 5th Sundays? Pick "✕ Not used this week" for those posts: they won\'t appear on the schedule that day.') : null,
        h('div', { class: 'assign-scroll' }, table),
        warnings.length ? h('div', { class: 'notice small' }, [...new Set(warnings)].join(' ')) : null,
        both.length ? h('div', { class: 'muted tiny' }, 'On both services: ' + both.map(rosterName).join(', ')) : null));
    }

    const replace = h('input', { type: 'checkbox', id: 'assign_replace' });
    replace.checked = a.replace;
    replace.addEventListener('change', () => { a.replace = replace.checked; });
    content.push(h('div', { class: 'card assign-apply' },
      h('div', { class: 'field check' }, h('label', { for: 'assign_replace' }, replace, 'Also replace one-off changes'),
        h('div', { class: 'hint' }, 'Off (recommended): swaps, covers, volunteers and changes an admin made on a specific date are kept. On: every Sunday is reset to this grid.')),
      h('button', { class: 'btn primary block', onclick: (e) => applyRotation(services, e.currentTarget) }, 'Apply to next 6 months'),
      a.dirty ? h('button', { class: 'btn block', onclick: () => { state.assign = null; render(); } }, 'Discard changes') : null,
      h('p', { class: 'muted tiny' }, 'To change a service\'s times, edit the event on the Schedule tab (All events).')));

    return { title: 'Update assignments', back: '#/schedule', content };
  }

  // Admins: a service's positions, without redoing the rotation.
  function editPositions(g) {
    const rows = postsOfSeries(g.main.id).map((p) => ({ id: p.id, post: p.post, requires_ccw: !!p.requires_ccw, was: p.post, k: newKey() }));
    const list = h('div', { class: 'tab-editor' });
    const draw = () => list.replaceChildren(...rows.map((r, i) => {
      const name = h('input', { type: 'text', class: 'input', value: r.post, maxlength: 60, placeholder: 'Position (e.g. Parking Lot)', 'aria-label': 'Position name', id: 'pe_' + r.k });
      name.addEventListener('input', () => { r.post = name.value; });
      const ccw = h('input', { type: 'checkbox', id: 'pc_' + r.k });
      ccw.checked = r.requires_ccw;
      ccw.addEventListener('change', () => { r.requires_ccw = ccw.checked; });
      return h('div', { class: 'te-row' },
        h('div', { class: 'te-line' },
          h('span', { class: 'te-num' }, i + 1),
          name,
          h('button', { type: 'button', class: 'icon-btn mini', 'aria-label': 'Move up', disabled: i === 0 || null, onclick: () => { [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]; draw(); } }, '↑'),
          h('button', { type: 'button', class: 'icon-btn mini', 'aria-label': 'Move down', disabled: i === rows.length - 1 || null, onclick: () => { [rows[i + 1], rows[i]] = [rows[i], rows[i + 1]]; draw(); } }, '↓'),
          h('button', { type: 'button', class: 'icon-btn mini', 'aria-label': 'Remove position', onclick: () => {
            if (rows.length === 1) { toast('Keep at least one position.'); return; }
            if (r.id && !confirm(`Remove "${r.was}" from ${g.title}? It comes off every upcoming Sunday (including anyone covering it), and its rotation is cleared. The other positions keep their people.`)) return;
            rows.splice(i, 1); draw();
          } }, icon('x'))),
        h('label', { class: 'as-check', for: 'pc_' + r.k }, ccw, 'CCW preferred'));
    }));
    draw();
    openDialog({
      title: `Positions: ${g.title}`,
      body: [
        h('p', { class: 'muted small dlg-intro' }, 'Changes apply from today on. A new position starts Open on every Sunday: pick its people in the grid. Renaming keeps its people. For a post that isn\'t staffed on some weeks (like 5th Sundays), keep it here and choose "Not used this week" in the grid instead.'),
        list,
        h('button', { type: 'button', class: 'btn small', onclick: () => { const r = { id: null, post: '', requires_ccw: false, was: '', k: newKey() }; rows.push(r); draw(); const el = document.getElementById('pe_' + r.k); if (el) el.focus(); } }, '+ Add position')
      ],
      buttons: (close) => [
        h('button', { class: 'btn', onclick: close }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: async (e) => {
          const btn = e.currentTarget;
          const clean = rows.map((r) => ({ ...r, post: r.post.trim() }));
          if (clean.some((r) => !r.post)) { toast('Every position needs a name.'); return; }
          btn.disabled = true;
          try {
            // The service's current series by id; any other active series of the same service by name.
            for (const sr of g.series) {
              const own = postsOfSeries(sr.id);
              const posts = clean.map((r) => {
                const match = sr.id === g.main.id ? (r.id && own.find((p) => p.id === r.id)) : (r.was && own.find((p) => p.post === r.was));
                return { id: match ? match.id : null, post: r.post, requires_ccw: r.requires_ccw };
              });
              const { error } = await sb.rpc('save_series_positions', { p_series: sr.id, p_posts: posts });
              if (error) throw error;
            }
          } catch (ex) { toast(friendlyError(ex), 6000); btn.disabled = false; return; }
          close();
          await Promise.all(['events', 'shifts', 'series_posts', 'rotation_slots'].map(refreshTable));
          render();
          toast('Positions saved. Everyone else\'s assignments are unchanged.', 4500);
        } }, 'Save')
      ]
    });
  }

  function copyWeek(services, from, to) {
    const a = state.assign;
    for (const s of services) for (const p of postsOfSeries(s.id)) a.draft[slotKey(p.id, to)] = a.draft[slotKey(p.id, from)] || '';
    a.dirty = true; a.result = null;
    render();
    toast(`Copied the ${WEEK_LABELS[from - 1]} Sunday into the ${WEEK_LABELS[to - 1]}`);
  }

  async function applyRotation(services, btn) {
    const a = state.assign;
    const msg = a.replace
      ? 'Fill every Sunday in the next 6 months from this grid, replacing swaps, covers and other one-off changes?'
      : 'Fill every Sunday in the next 6 months from this grid? Swaps, covers and other one-off changes are kept.';
    if (!confirm(msg)) return;
    btn.disabled = true; btn.textContent = 'Applying…';
    const payload = {
      replace_changes: a.replace,
      series: services.flatMap((g) => {
        const mainPosts = postsOfSeries(g.main.id);
        return g.series.map((sr) => ({
          series_id: sr.id,
          slots: postsOfSeries(sr.id).flatMap((p) => {
            const mp = mainPosts.find((x) => x.post === p.post);
            return mp ? [1, 2, 3, 4, 5].map((w) => {
              const v = a.draft[slotKey(mp.id, w)];
              return v === NOT_USED ? { series_post_id: p.id, week: w, skip: true } : { series_post_id: p.id, week: w, roster_id: v || null };
            }) : [];
          })
        }));
      })
    };
    const { data, error } = await sb.rpc('save_rotation', { p: payload });
    if (error) { btn.disabled = false; btn.textContent = 'Apply to next 6 months'; toast(friendlyError(error), 5000); return; }
    await Promise.all(['events', 'shifts', 'event_series', 'series_posts', 'rotation_slots'].map(refreshTable));
    const r = data || {};
    state.assign = null;
    const st = assignDraft(sundayServices());
    st.result = `Done. ${r.updated || 0} post${r.updated === 1 ? '' : 's'} updated across ${r.sundays || 0} upcoming Sunday${r.sundays === 1 ? '' : 's'}` +
      (r.kept ? `; ${r.kept} one-off change${r.kept === 1 ? '' : 's'} kept.` : '.');
    render();
    window.scrollTo(0, 0);
    toast('Schedule updated');
  }

  function setupSundayServices() {
    const next = new Date(); next.setDate(next.getDate() + ((7 - next.getDay()) % 7 || 7));
    openForm({
      title: 'Set up Sunday services',
      intro: h('p', { class: 'muted small' }, 'Creates two services that repeat every Sunday, each with the posts below. You can change them later on the Schedule tab.'),
      values: { first_start: '08:15', first_end: '10:15', second_start: '10:45', second_end: '12:45', posts: 'Front Door, Mid Hallway, Back Hallway', starts_on: ymd(next) },
      fields: [
        { name: 'first_start', label: '1st Service: security starts', type: 'time', required: true },
        { name: 'first_end', label: '1st Service: security ends', type: 'time', required: true },
        { name: 'second_start', label: '2nd Service: security starts', type: 'time', required: true },
        { name: 'second_end', label: '2nd Service: security ends', type: 'time', required: true },
        { name: 'posts', label: 'Positions (comma-separated)', required: true },
        { name: 'starts_on', label: 'Starting Sunday', type: 'date', required: true },
        { name: 'location', label: 'Location (optional)' }
      ],
      submitLabel: 'Create',
      onSubmit: async (v) => {
        if (dateOnly(v.starts_on).getDay() !== 0) throw new Error('Pick a Sunday for the starting date.');
        const posts = v.posts.split(',').map((x) => x.trim()).filter(Boolean).map((post) => ({ post, requires_ccw: false, roster_id: null }));
        if (!posts.length) throw new Error('Enter at least one position.');
        for (const [title, st, en] of [['Sunday 1st Service', v.first_start, v.first_end], ['Sunday 2nd Service', v.second_start, v.second_end]]) {
          const { error } = await sb.rpc('save_event_series', { p: {
            title, start_time: st, end_time: en, location: v.location || '', notes: '', freq: 'weekly', interval_n: 1,
            by_weekday: [0], starts_on: v.starts_on, until: '', posts
          } });
          if (error) throw error;
        }
        state.assign = null;
        await afterSaveSchedule('Sunday services created');
      }
    });
  }

  // ------------------------------------------------------------------
  // Attendance count: the weekly "Worship Service Count", one per service,
  // emailed to the church secretary by netlify/functions/attendance-email.mjs.
  //   #/attendance                 list of Sundays
  //   #/attendance/<date>          that date's services: Start / Resume / Submitted
  //   #/attendance/<date>/<no>     the count form for one service
  //   #/attendance-setup           admins: sections, services, email, export
  // ------------------------------------------------------------------
  const DEFAULT_SERVICES = [{ no: 1, label: 'First Service', time: '09:00' }, { no: 2, label: 'Second Service', time: '10:45' }];
  function isoDay(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
  const parseDay = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const validDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && isoDay(parseDay(s)) === s;
  const todayIso = () => isoDay(new Date());
  const attDay = (s, opts) => parseDay(s).toLocaleDateString([], opts || { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });
  function fmtClock(t) {
    if (!/^\d{1,2}:\d{2}/.test(t || '')) return '';
    const [hh, mm] = t.split(':').map(Number);
    return `${(hh % 12) || 12}:${pad2(mm)} ${hh < 12 ? 'am' : 'pm'}`;
  }
  const letter = (i) => String.fromCharCode(65 + (i % 26));
  const attSettings = () => state.data.attendance_settings[0] || { services: DEFAULT_SERVICES, recipients: [], email_when: 'each', reply_to: '' };
  const attServices = () => { const s = attSettings().services; return Array.isArray(s) && s.length ? s : DEFAULT_SERVICES; };
  const attCount = (day, no) => state.data.attendance_counts.find((c) => c.service_date === day && c.service_no === no);
  const attCountById = (id) => state.data.attendance_counts.find((c) => c.id === id);
  const attValues = (countId) => state.data.attendance_values.filter((v) => v.count_id === countId).sort((a, b) => a.sort_order - b.sort_order);
  const openCountsCount = () => {
    const weekAgo = isoDay(new Date(Date.now() - 7 * 864e5));
    return state.data.attendance_counts.filter((c) => c.status === 'open' && c.service_date >= weekAgo).length;
  };
  const canDiscard = (c) => c.status === 'open' && (isAdmin() || c.started_by === state.profile.id);

  // The services shown for a date: the current list, plus any service already
  // counted on that date that has since been removed from the form.
  function servicesFor(day) {
    const list = attServices().map((s) => ({ ...s }));
    for (const c of state.data.attendance_counts) {
      if (c.service_date === day && !list.some((s) => s.no === c.service_no)) list.push({ no: c.service_no, label: c.service_label || `Service ${c.service_no}`, time: '' });
    }
    return list;
  }
  const serviceName = (day, no) => { const s = servicesFor(day).find((x) => x.no === no); return s ? s.label : `Service ${no}`; };

  // Recent Sundays (newest first) plus any other date that has a count.
  function attDates() {
    const today = parseDay(todayIso());
    const lastSunday = new Date(today);
    lastSunday.setDate(today.getDate() - today.getDay());
    const days = new Set();
    for (let i = 0; i < state.att.weeks; i++) {
      const d = new Date(lastSunday);
      d.setDate(lastSunday.getDate() - 7 * i);
      days.add(isoDay(d));
    }
    const oldest = [...days].sort()[0];
    for (const c of state.data.attendance_counts) if (c.service_date >= oldest) days.add(c.service_date);
    return [...days].sort().reverse();
  }

  function emailStatus(c) {
    const pendingFor = c.updated_at ? Date.now() - new Date(c.updated_at).getTime() : 0;
    switch (c.email_state) {
      case 'sent': return { text: `Emailed to the secretary ${relTime(c.emailed_at)}`, cls: 'ok' };
      case 'sending': return { text: 'Sending email…' };
      case 'pending': return pendingFor > 90000 ? { text: 'Email not sent yet', cls: 'bad', retry: 'send' } : { text: 'Sending email…' };
      case 'waiting': return { text: 'Complete. Goes to the secretary with the last service (Complete and send).', retry: isAdmin() ? 'now' : null };
      case 'failed': return { text: 'Email not sent: ' + (c.email_error || 'unknown problem'), cls: 'bad', retry: (isAdmin() || c.submitted_by === state.profile.id) ? 'resend' : null };
      default: return null;
    }
  }

  // ---- Views ----
  function attendanceView(id, sub) {
    if (state.attMissing) {
      return {
        title: 'Attendance Count',
        content: [h('div', { class: 'notice' }, 'Attendance needs a one-time database update. An admin needs to run supabase/schema.sql again in the Supabase SQL editor.')]
      };
    }
    if (id && validDay(id) && sub && /^\d+$/.test(sub)) return attendanceCountView(id, Number(sub));
    if (id && validDay(id)) return attendanceDayView(id);
    return attendanceListView();
  }

  function attendanceListView() {
    const content = [];
    const st = attSettings();
    if (isAdmin() && !(st.recipients || []).length) {
      content.push(h('a', { class: 'notice block-link', href: '#/attendance-setup' }, 'No email address is set for the secretary yet, so submitted counts won\'t be emailed. Tap to set it up.'));
    }
    const today = todayIso();
    content.push(h('div', { class: 'list' }, attDates().map((day) => {
      const d = parseDay(day);
      const parts = servicesFor(day).map((s) => {
        const c = attCount(day, s.no);
        const short = s.label.replace(/\s*service\s*/i, '') || s.label;
        if (!c) return null;
        return c.status === 'submitted' ? `${short}: ${c.total} ✓` : `${short}: in progress`;
      }).filter(Boolean);
      const done = servicesFor(day).every((s) => { const c = attCount(day, s.no); return c && c.status === 'submitted'; });
      const total = servicesFor(day).reduce((n, s) => { const c = attCount(day, s.no); return n + (c && c.status === 'submitted' ? c.total : 0); }, 0);
      return h('a', { class: 'list-item', href: '#/attendance/' + day },
        h('div', { class: 'date-pill' + (day === today ? ' today' : '') },
          h('div', { class: 'dp-dow' }, d.toLocaleDateString([], { weekday: 'short' })),
          h('div', { class: 'dp-day' }, d.getDate())),
        h('div', { class: 'grow' },
          h('div', { class: 'title' }, attDay(day, { month: 'long', day: 'numeric', year: 'numeric' }), day === today ? h('span', { class: 'badge inline' }, 'Today') : null),
          h('div', { class: 'sub' }, parts.length ? parts.join(' · ') : (day > today ? 'Upcoming' : 'Not started'))),
        done ? h('span', { class: 'badge ok-badge' }, total) : null,
        icon('chev'));
    })));
    content.push(h('div', { class: 'actions' },
      h('button', { class: 'btn small', onclick: () => { state.att.weeks += 8; render(); } }, 'Show older Sundays'),
      h('button', { class: 'btn small', onclick: pickOtherDate }, 'Count a different date')));
    return { title: 'Attendance Count', action: isAdmin() ? topAction('Set up', () => { location.hash = '#/attendance-setup'; }) : null, content };
  }

  function pickOtherDate() {
    openForm({
      title: 'Count a different date',
      intro: h('p', { class: 'body-text dlg-intro' }, 'For a special service on a day other than Sunday.'),
      fields: [{ name: 'day', label: 'Date', type: 'date', required: true, default: todayIso() }],
      submitLabel: 'Open',
      onSubmit: async (v) => {
        if (!validDay(v.day)) throw new Error('Pick a date.');
        if (v.day > todayIso()) throw new Error("That date hasn't happened yet.");
        location.hash = '#/attendance/' + v.day;
      }
    });
  }

  function attendanceDayView(day) {
    const content = [];
    const future = day > todayIso();
    let dayTotal = 0, submitted = 0;
    const services = servicesFor(day);
    if (future) content.push(h('div', { class: 'notice' }, 'This date hasn\'t happened yet. You can start the count on the day.'));
    for (const s of services) {
      const c = attCount(day, s.no);
      const go = () => { location.hash = `#/attendance/${day}/${s.no}`; };
      let badge, lines = [], btn;
      if (!c) {
        badge = h('span', { class: 'badge muted-badge' }, 'Not started');
        btn = future ? null : h('button', { class: 'btn primary block', onclick: (e) => startCount(day, s.no, e.currentTarget) }, 'Start Count');
      } else if (c.status === 'open') {
        const vals = attValues(c.id);
        badge = h('span', { class: 'badge caution' }, 'In progress');
        lines.push(`Started by ${nameOf(c.started_by) || 'someone'} ${relTime(c.started_at)}`);
        lines.push(`${vals.filter((v) => v.value != null).length} of ${vals.length} lines filled · total so far ${c.total}`);
        btn = h('button', { class: 'btn primary block', onclick: go }, 'Resume Count');
      } else {
        dayTotal += c.total;
        submitted++;
        badge = h('span', { class: 'badge ok-badge' }, doneWord());
        lines.push(`Total ${c.total} · ${doneBy().toLowerCase()} by ${nameOf(c.submitted_by) || 'someone'}, ${fmtDateTime(c.submitted_at)}`);
        if (c.corrections) lines.push(`Corrected by ${nameOf(c.corrected_by) || 'an admin'}, ${fmtDateTime(c.corrected_at)}`);
        const em = emailStatus(c);
        if (em) lines.push(h('span', { class: em.cls === 'bad' ? 'error-text' : em.cls === 'ok' ? 'ok-text' : '' }, em.text));
        btn = h('button', { class: 'btn block submitted-btn', onclick: go }, dailyEmail() ? '✓ Completed Count' : '✓ Submitted Count');
      }
      content.push(h('div', { class: 'card att-service' },
        h('div', { class: 'row' },
          h('div', { class: 'grow' }, h('h3', {}, s.label), s.time ? h('div', { class: 'muted small' }, fmtClock(s.time)) : null),
          badge),
        lines.length ? h('div', { class: 'att-lines' }, lines.map((l) => h('div', { class: 'meta' }, l))) : null,
        btn ? h('div', { class: 'actions' }, btn) : null));
    }
    if (submitted) {
      content.push(h('div', { class: 'card att-day-total' },
        h('div', { class: 'grow' }, 'Total count for this date', submitted < services.length ? h('div', { class: 'muted small' }, `${submitted} of ${services.length} services submitted`) : null),
        h('strong', {}, dayTotal)));
    }
    return { title: attDay(day, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }), back: '#/attendance', content };
  }

  async function startCount(day, no, btn) {
    if (btn) { btn.disabled = true; btn.textContent = 'Starting…'; }
    const { error } = await sb.rpc('attendance_save', { p_date: day, p_service: no, p_values: {}, p_notes: null, p_submit: false, p_email: true });
    await Promise.all([refreshTable('attendance_counts'), refreshTable('attendance_values')]);
    if (error) { toast(friendlyError(error), 5000); render(); return; }
    location.hash = `#/attendance/${day}/${no}`;
    render();
  }

  // The lines to show. Open counts follow the current form; a submitted count
  // shows exactly the lines it was counted with.
  function countGroups(c) {
    const stored = new Map(attValues(c.id).map((v) => [v.field_key, v]));
    if (c.status === 'open') {
      const groups = state.data.attendance_sections.slice().sort((a, b) => a.sort_order - b.sort_order).map((s) => ({
        title: s.title,
        fields: state.data.attendance_fields.filter((f) => f.section_id === s.id).sort((a, b) => a.sort_order - b.sort_order)
          .map((f) => ({ key: f.id, label: f.label, in_total: f.in_total, value: stored.has(f.id) ? stored.get(f.id).value : null }))
      })).filter((g) => g.fields.length);
      if (groups.length) return groups;
    }
    const groups = [];
    for (const v of stored.values()) {
      let g = groups[groups.length - 1];
      if (!g || g.title !== v.section_title) groups.push(g = { title: v.section_title, fields: [] });
      g.fields.push({ key: v.field_key, label: v.field_label, in_total: v.in_total, value: v.value });
    }
    return groups;
  }

  function draftFor(c) {
    let d = state.att.drafts[c.id];
    if (!d) {
      d = cacheGet('attDraft:' + c.id) || {};
      d = state.att.drafts[c.id] = { values: d.values || {}, notes: d.notesDirty ? d.notes : c.notes, notesDirty: !!d.notesDirty };
    }
    if (!d.notesDirty) d.notes = c.notes || '';
    return d;
  }
  const saveDraftCache = (id) => {
    const d = state.att.drafts[id];
    if (d && (Object.keys(d.values).length || d.notesDirty)) cacheSet('attDraft:' + id, d);
    else try { localStorage.removeItem(CP + 'attDraft:' + id); } catch { /* ignore */ }
  };
  const clearDraft = (id) => { delete state.att.drafts[id]; saveDraftCache(id); };
  const shownValue = (d, f) => (f.key in d.values ? d.values[f.key] : (f.value == null ? '' : String(f.value)));

  function computeTotals(c) {
    const d = draftFor(c);
    let total = 0, filled = 0, lines = 0;
    for (const g of countGroups(c)) for (const f of g.fields) {
      const v = shownValue(d, f);
      lines++;
      if (v !== '') filled++;
      if (f.in_total) total += Number(v) || 0;
    }
    return { total, filled, lines };
  }

  function setSaveStatus(text, bad) {
    const el = document.getElementById('att_status');
    state.att.status = { text, bad };
    if (el) { el.textContent = text; el.classList.toggle('bad', !!bad); }
  }
  function updateTotalsDom(c) {
    const t = computeTotals(c);
    const el = document.getElementById('att_total');
    if (el) el.textContent = t.total;
    const f = document.getElementById('att_filled');
    if (f) f.textContent = `${t.filled} of ${t.lines} lines filled`;
  }

  function attendanceCountView(day, no) {
    const back = `#/attendance/${day}`;
    const label = serviceName(day, no);
    const title = `${label} · ${attDay(day, { month: 'short', day: 'numeric' })}`;
    const c = attCount(day, no);
    if (!c) {
      const future = day > todayIso();
      return {
        title, back, content: [h('div', { class: 'card' },
          h('p', { class: 'body-text' }, future ? "This date hasn't happened yet." : 'Nobody has started this count yet.'),
          future ? null : h('div', { class: 'actions' }, h('button', { class: 'btn primary block', onclick: (e) => startCount(day, no, e.currentTarget) }, 'Start Count')))]
      };
    }
    const correcting = c.status === 'submitted' && isAdmin() && state.att.correcting === c.id;
    if (c.status === 'submitted' && !correcting) return { title, back, content: submittedCountView(c) };
    return { title, back, content: countForm(c, correcting) };
  }

  function countForm(c, correcting) {
    const d = draftFor(c);
    const groups = countGroups(c);
    const content = [];
    if (correcting) content.push(h('div', { class: 'notice' }, 'You are correcting a submitted count. Nothing changes until you tap Save correction.'));
    else content.push(h('p', { class: 'muted small att-intro' }, `Started by ${nameOf(c.started_by) || 'someone'}. Numbers save automatically, so anyone on the team can pick this up. Tap ${submitLabel(c)} when every area is counted.`));

    groups.forEach((g, gi) => {
      content.push(h('div', { class: 'card att-section' },
        h('h3', {}, `${letter(gi)}. ${g.title}`),
        g.fields.map((f, fi) => {
          const id = 'att_' + f.key;
          const input = h('input', {
            id, type: 'text', inputmode: 'numeric', pattern: '[0-9]*', autocomplete: 'off', class: 'att-input',
            value: shownValue(d, f), placeholder: '–', 'aria-label': `${g.title}: ${f.label}`,
            oninput: (e) => {
              const clean = e.target.value.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 6);
              if (clean !== e.target.value) e.target.value = clean;
              setVal(c, f.key, clean, correcting);
            }
          });
          const step = (n) => () => {
            const cur = Number(input.value) || 0;
            const next = Math.max(0, cur + n);
            input.value = String(next);
            setVal(c, f.key, input.value, correcting);
          };
          return h('div', { class: 'att-line' },
            h('label', { for: id, class: 'grow' }, g.fields.length > 1 ? `${fi + 1}. ${f.label}` : f.label,
              f.in_total ? null : h('span', { class: 'muted tiny' }, ' (not in total)')),
            h('div', { class: 'stepper' },
              h('button', { type: 'button', class: 'step', 'aria-label': `One less: ${f.label}`, onclick: step(-1) }, '−'),
              input,
              h('button', { type: 'button', class: 'step', 'aria-label': `One more: ${f.label}`, onclick: step(1) }, '+')));
        })));
    });

    const notes = h('textarea', { id: 'att_notes', rows: 3, placeholder: 'Anything the secretary should know (optional)' });
    notes.value = d.notes || '';
    notes.addEventListener('input', () => {
      d.notes = notes.value;
      d.notesDirty = true;
      saveDraftCache(c.id);
      if (!correcting) scheduleSave(c.id);
    });
    content.push(h('div', { class: 'field' }, h('label', { for: 'att_notes' }, 'Notes'), notes));

    if (!correcting && canDiscard(c)) {
      content.push(h('button', { class: 'btn small danger', onclick: () => discardCount(c) }, 'Discard this count'));
    }

    const t = computeTotals(c);
    const status = state.att.status && state.att.statusFor === c.id ? state.att.status : { text: Object.keys(d.values).length ? 'Not saved yet' : 'Saved' };
    state.att.statusFor = c.id;
    const emailBox = correcting ? h('input', { type: 'checkbox', id: 'att_email', checked: true }) : null;
    content.push(h('div', { class: 'att-bar' },
      h('div', { class: 'att-bar-in' + (correcting ? ' correcting' : '') },
        h('div', { class: 'grow' },
          h('div', { class: 'att-total-line' }, 'Service total ', h('strong', { id: 'att_total' }, t.total)),
          h('div', { class: 'muted tiny' }, h('span', { id: 'att_filled' }, `${t.filled} of ${t.lines} lines filled`),
            correcting ? null : [' · ', h('span', { id: 'att_status', class: status.bad ? 'bad' : '' }, status.text)])),
        correcting
          ? h('div', { class: 'att-bar-actions' },
            h('label', { class: 'att-email-check' }, emailBox, 'Email it'),
            h('button', { class: 'btn small', onclick: () => { state.att.correcting = null; clearDraft(c.id); render(); } }, 'Cancel'),
            h('button', { class: 'btn small primary', onclick: (e) => saveCorrection(c, emailBox.checked, e.currentTarget) }, 'Save correction'))
          : h('button', { class: 'btn primary', onclick: () => confirmSubmit(c) }, submitLabel(c)))));
    return content;
  }

  function setVal(c, key, value, correcting) {
    const d = draftFor(c);
    d.values[key] = value;
    saveDraftCache(c.id);
    updateTotalsDom(c);
    if (!correcting) { setSaveStatus('Not saved yet'); scheduleSave(c.id); }
  }

  function scheduleSave(countId) {
    clearTimeout(state.att.timer);
    state.att.timer = setTimeout(() => { flushSave(countId).catch(() => {}); }, 900);
  }

  // Sends this phone's changes. Only changed lines are sent, so two people
  // filling in different areas of the same count don't overwrite each other.
  async function flushSave(countId, { submit = false, email = true } = {}) {
    clearTimeout(state.att.timer);
    while (state.att.inflight) await state.att.inflight;
    const c = attCountById(countId);
    if (!c) throw new Error('This count was removed.');
    const d = draftFor(c);
    const sent = { ...d.values };
    const notes = d.notesDirty ? d.notes : null;
    if (!submit && !Object.keys(sent).length && notes == null) { setSaveStatus('Saved'); return c; }
    if (!navigator.onLine) { setSaveStatus('Offline — kept on this phone until you reconnect', true); throw new Error("You're offline. Your numbers are kept on this phone; try again when you're connected."); }
    setSaveStatus('Saving…');
    const payload = {};
    for (const [k, v] of Object.entries(sent)) payload[k] = v === '' ? null : Number(v);
    const job = (async () => {
      const { data, error } = await sb.rpc('attendance_save', {
        p_date: c.service_date, p_service: c.service_no, p_values: payload, p_notes: notes, p_submit: submit, p_email: email
      });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      if (row) state.data.attendance_counts = state.data.attendance_counts.map((x) => (x.id === row.id ? row : x));
      for (const v of state.data.attendance_values) if (v.count_id === countId && v.field_key in payload) v.value = payload[v.field_key];
      for (const [k, v] of Object.entries(sent)) if (d.values[k] === v) delete d.values[k];
      if (notes != null && d.notes === notes) d.notesDirty = false;
      saveDraftCache(countId);
      return row;
    })();
    state.att.inflight = job.then(() => {}, () => {}).finally(() => { state.att.inflight = null; });
    try {
      const row = await job;
      setSaveStatus('Saved');
      return row;
    } catch (e) {
      setSaveStatus('Not saved: ' + friendlyError(e), true);
      if (/already submitted|removed/i.test(e.message || '')) {
        // Someone else submitted (or discarded) it meanwhile: show what's there now.
        toast(friendlyError(e), 7000);
        clearDraft(countId);
        await Promise.all([refreshTable('attendance_counts'), refreshTable('attendance_values')]);
        render();
      }
      throw e;
    }
  }

  // "Once a day" email (Count → Set up → When): earlier services tap Complete
  // (and can still fix it until the email goes); the last service on the form
  // taps "Complete and send", which emails every service for the date at once.
  const dailyEmail = () => attSettings().email_when === 'day' && (attSettings().recipients || []).length > 0;
  const finalServiceNo = () => { const n = (attSettings().services || []).map((x) => Number(x.no)); return n.length ? Math.max(...n) : null; };
  const isFinalService = (c) => c.service_no === finalServiceNo();
  const dayEmailed = (date) => state.data.attendance_counts.some((x) => x.service_date === date && (x.email_state === 'sent' || x.email_state === 'sending'));
  const othersWaiting = (c) => (attSettings().services || []).filter((x) => Number(x.no) !== c.service_no
    && !state.data.attendance_counts.some((y) => y.service_date === c.service_date && y.service_no === Number(x.no) && y.status === 'submitted')).map((x) => x.label);
  const submitLabel = (c) => (!dailyEmail() ? 'Submit' : isFinalService(c) ? 'Complete and send' : dayEmailed(c.service_date) ? 'Complete and send update' : 'Complete');
  const doneWord = () => (dailyEmail() ? 'Complete' : 'Submitted');
  const doneBy = () => (dailyEmail() ? 'Completed' : 'Submitted');
  const canReopen = (c) => c.status === 'submitted' && !dayEmailed(c.service_date);

  function confirmSubmit(c) {
    const t = computeTotals(c);
    const blank = t.lines - t.filled;
    const st = attSettings();
    const daily = dailyEmail();
    const final = daily && isFinalService(c);
    const missing = final ? othersWaiting(c) : [];
    const label = submitLabel(c);
    const emailing = !(st.recipients || []).length ? 'No secretary email is set up yet, so it will be saved but not emailed.'
      : !daily ? 'It will be emailed to the secretary.'
        : final ? (missing.length ? null : 'This sends one email to the secretary with every service and the total for the day.')
          : dayEmailed(c.service_date) ? 'Today\'s email already went to the secretary without this service, so completing it sends an updated email.'
            : `Nothing is emailed yet. It goes to the secretary, together with the other services, when ${((st.services || []).find((x) => Number(x.no) === finalServiceNo()) || {}).label || 'the last service'} taps Complete and send. Until then you can still fix it.`;
    if (final && missing.length) {
      // The last service is sending, but an earlier one isn't marked Complete.
      openDialog({
        title: `${missing.join(' and ')} not completed`,
        body: [
          h('div', { class: 'notice urgent-notice' }, `${missing.join(' and ')} ${missing.length > 1 ? "haven't" : "hasn't"} been marked Complete, so ${missing.length > 1 ? 'those counts' : 'that count'} would be missing from the email to the secretary.`),
          h('div', { class: 'att-confirm-total' }, h('div', { class: 'muted small' }, `${serviceName(c.service_date, c.service_no)} total`), h('strong', {}, t.total)),
          blank ? h('p', { class: 'notice' }, `${blank} line${blank > 1 ? 's are' : ' is'} blank and will count as 0.`) : null,
          h('p', { class: 'body-text' }, `Cancel to have ${missing.join(' and ')} finish and tap Complete, then come back and tap Complete and send. Or send now without ${missing.length > 1 ? 'them' : 'it'}.`)
        ],
        buttons: (close) => [
          h('button', { class: 'btn', onclick: close }, 'Cancel'),
          h('button', { class: 'btn danger', onclick: async (e) => { e.currentTarget.disabled = true; close(); await submitCount(c); } }, `Send without ${missing.length > 1 ? 'them' : missing[0]}`)
        ]
      });
      return;
    }
    openDialog({
      title: `${label} ${serviceName(c.service_date, c.service_no)}?`,
      body: [
        h('div', { class: 'att-confirm-total' }, h('div', { class: 'muted small' }, 'Service total'), h('strong', {}, t.total)),
        blank ? h('p', { class: 'notice' }, `${blank} line${blank > 1 ? 's are' : ' is'} blank and will count as 0.`) : null,
        h('p', { class: 'body-text' }, emailing),
        h('p', { class: 'muted small' }, daily ? 'Once the email has gone to the secretary, only an admin can change it.' : 'After submitting, only an admin can change it.')
      ],
      buttons: (close) => [
        h('button', { class: 'btn', onclick: close }, 'Keep counting'),
        h('button', { class: 'btn primary', onclick: async (e) => { e.currentTarget.disabled = true; close(); await submitCount(c); } }, label)
      ]
    });
  }

  async function submitCount(c) {
    try {
      await flushSave(c.id, { submit: true });
    } catch (e) {
      toast(friendlyError(e), 6000);
      await Promise.all([refreshTable('attendance_counts'), refreshTable('attendance_values')]);
      render();
      return;
    }
    clearDraft(c.id);
    location.hash = '#/attendance/' + c.service_date;
    const willSend = !dailyEmail() || isFinalService(c) || dayEmailed(c.service_date);
    toast(willSend ? `${doneWord()}. Sending to the secretary…` : 'Complete. Saving…', 4000);
    const res = await attEmail(c.id);
    toast(emailToast(res), 6000);
  }

  function emailToast(res) {
    if (res.state === 'sent') return `${doneWord()} and emailed to the secretary`;
    if (res.state === 'waiting') return 'Complete. It goes to the secretary when the last service taps Complete and send.';
    if (res.state === 'no_recipients') return 'Submitted. No secretary email is set up yet, so nothing was emailed.';
    if (res.state === 'offline') return 'Submitted. The email will go out when the app is back online.';
    return 'Submitted, but the email didn\'t go out' + (res.error ? `: ${res.error}` : '') + '. An admin can resend it.';
  }

  async function attEmail(countId, sendNow) {
    let out;
    try {
      const res = await fetch('/api/attendance-email', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + state.session.access_token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ count_id: countId, send_now: !!sendNow })
      });
      out = await res.json().catch(() => ({}));
      if (!res.ok && !out.state) out = { state: 'failed', error: out.error || `server error ${res.status}` };
    } catch {
      out = { state: 'offline' };
    }
    await refreshTable('attendance_counts');
    render();
    return out;
  }

  // An email that never went out (phone lost signal right after submitting): try again on the next refresh.
  function retryAttendanceEmails() {
    if (!state.profile || !navigator.onLine) return;
    for (const c of state.data.attendance_counts) {
      if (c.status !== 'submitted' || c.email_state !== 'pending' || state.att.emailTried[c.id]) continue;
      if (Date.now() - new Date(c.updated_at).getTime() < 60000) continue;
      state.att.emailTried[c.id] = true;
      attEmail(c.id);
    }
  }

  async function discardCount(c) {
    if (!confirm('Discard this count? The numbers entered so far will be deleted.')) return;
    clearTimeout(state.att.timer);
    const { error } = await sb.from('attendance_counts').delete().eq('id', c.id);
    if (error) { toast(friendlyError(error)); return; }
    clearDraft(c.id);
    await Promise.all([refreshTable('attendance_counts'), refreshTable('attendance_values')]);
    location.hash = '#/attendance/' + c.service_date;
    toast('Count discarded');
  }

  async function saveCorrection(c, email, btn) {
    btn.disabled = true;
    try {
      await flushSave(c.id, { submit: true, email });
    } catch (e) { toast(friendlyError(e), 6000); btn.disabled = false; return; }
    state.att.correcting = null;
    clearDraft(c.id);
    await refreshTable('attendance_values');
    render();
    if (!email) { toast('Correction saved'); return; }
    toast('Correction saved. Sending…');
    const res = await attEmail(c.id, true);
    toast(res.state === 'sent' ? 'Correction saved and emailed' : emailToast(res).replace(/^Submitted/, 'Correction saved'), 6000);
  }

  function submittedCountView(c) {
    const groups = countGroups(c);
    const em = emailStatus(c);
    const content = [
      h('div', { class: 'card att-summary' },
        h('div', { class: 'row' },
          h('div', { class: 'grow' }, h('div', { class: 'muted small' }, 'Service total'), h('div', { class: 'att-big' }, c.total)),
          h('span', { class: 'badge ok-badge' }, doneWord())),
        h('div', { class: 'meta' }, `${doneBy()} by ${nameOf(c.submitted_by) || 'someone'}, ${fmtDateTime(c.submitted_at)}`),
        c.corrections ? h('div', { class: 'meta' }, `Corrected by ${nameOf(c.corrected_by) || 'an admin'}, ${fmtDateTime(c.corrected_at)}`) : null,
        em ? h('div', { class: 'meta ' + (em.cls === 'bad' ? 'error-text' : em.cls === 'ok' ? 'ok-text' : '') }, em.text) : null,
        em && em.retry ? h('div', { class: 'actions' }, h('button', { class: 'btn small', onclick: (e) => retryEmail(c, em.retry, e.currentTarget) }, em.retry === 'now' ? 'Send now' : 'Try again')) : null)
    ];
    groups.forEach((g, gi) => {
      content.push(h('div', { class: 'card att-section' },
        h('h3', {}, `${letter(gi)}. ${g.title}`),
        g.fields.map((f, fi) => h('div', { class: 'att-line' },
          h('div', { class: 'grow' }, g.fields.length > 1 ? `${fi + 1}. ${f.label}` : f.label, f.in_total ? null : h('span', { class: 'muted tiny' }, ' (not in total)')),
          h('strong', { class: 'att-value' }, f.value == null ? '–' : f.value)))));
    });
    if (c.notes) content.push(h('div', { class: 'card' }, h('div', { class: 'muted small' }, 'Notes'), h('p', { class: 'body-text' }, c.notes)));
    if (canReopen(c)) {
      content.push(h('div', { class: 'card' },
        h('p', { class: 'body-text' }, 'Spotted a mistake? You can reopen this count and fix it until it\'s emailed to the secretary. Tap Complete again when you\'re done.'),
        h('button', { class: 'btn', onclick: (e) => reopenCount(c, e.currentTarget) }, 'Reopen to fix')));
    }
    if (isAdmin()) {
      content.push(h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: () => { state.att.correcting = c.id; clearDraft(c.id); render(); } }, 'Correct count'),
        c.email_state === 'sent' ? h('button', { class: 'btn', onclick: (e) => retryEmail(c, 'resend', e.currentTarget) }, 'Resend email') : null,
        h('button', { class: 'btn danger', onclick: () => deleteCount(c) }, 'Delete')));
    }
    return content;
  }

  async function reopenCount(c, btn) {
    if (btn) btn.disabled = true;
    const { error } = await sb.rpc('attendance_reopen', { p_count: c.id });
    if (error) { toast(friendlyError(error), 6000); if (btn) btn.disabled = false; await refreshTable('attendance_counts'); render(); return; }
    await Promise.all([refreshTable('attendance_counts'), refreshTable('attendance_values')]);
    render();
    toast('Reopened. Fix it, then tap ' + submitLabel(c) + '.', 5000);
  }

  async function retryEmail(c, kind, btn) {
    if (btn) btn.disabled = true;
    if (kind === 'resend') {
      const { error } = await sb.rpc('attendance_resend', { p_count: c.id });
      if (error) { toast(friendlyError(error)); if (btn) btn.disabled = false; return; }
    }
    toast('Sending…');
    const res = await attEmail(c.id, kind !== 'send' || isAdmin());
    toast(res.state === 'sent' ? 'Emailed to the secretary' : emailToast(res).replace(/^Submitted[.,]?\s*/, ''), 6000);
  }

  async function deleteCount(c) {
    if (!confirm(`Delete the ${c.service_label || 'service'} count for ${attDay(c.service_date)}? This cannot be undone.`)) return;
    const { error } = await sb.from('attendance_counts').delete().eq('id', c.id);
    if (error) { toast(friendlyError(error)); return; }
    await Promise.all([refreshTable('attendance_counts'), refreshTable('attendance_values')]);
    location.hash = '#/attendance/' + c.service_date;
    toast('Count deleted');
  }

  // ---- Admin setup: email, services, sections, export ----
  const newKey = () => Math.random().toString(36).slice(2, 10);
  function setupDraft() {
    if (!state.att.setup) {
      const st = attSettings();
      state.att.setup = {
        recipients: (st.recipients || []).join(', '),
        email_when: st.email_when || 'each',
        reply_to: st.reply_to || '',
        services: attServices().map((s) => ({ k: newKey(), no: s.no, label: s.label, time: s.time })),
        sections: state.data.attendance_sections.slice().sort((a, b) => a.sort_order - b.sort_order).map((s) => ({
          k: newKey(), id: s.id, title: s.title,
          fields: state.data.attendance_fields.filter((f) => f.section_id === s.id).sort((a, b) => a.sort_order - b.sort_order)
            .map((f) => ({ k: newKey(), id: f.id, label: f.label, in_total: f.in_total }))
        }))
      };
      state.att.setupDirty = false;
    }
    return state.att.setup;
  }
  const markDirty = () => {
    if (state.att.setupDirty) return;
    state.att.setupDirty = true;
    const n = document.getElementById('as_dirty');
    if (n) n.classList.remove('hidden');
  };
  function move(list, i, dir) {
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    markDirty();
    render();
  }
  const textIn = (id, value, onChange, attrs = {}) => {
    const el = h('input', { id, type: 'text', class: 'input', autocomplete: 'off', ...attrs });
    el.value = value || '';
    el.addEventListener('input', () => { onChange(el.value); markDirty(); });
    return el;
  };
  const tinyBtn = (label, aria, fn, disabled) => h('button', { type: 'button', class: 'icon-btn mini', 'aria-label': aria, title: aria, disabled: disabled || null, onclick: fn }, label);

  function attendanceSetupView() {
    if (state.attMissing) return attendanceView();
    const m = setupDraft();
    const content = [];
    content.push(h('div', { id: 'as_dirty', class: 'notice' + (state.att.setupDirty ? '' : ' hidden') }, 'You have unsaved changes. Tap Save at the bottom.'));

    // Email
    content.push(h('div', { class: 'section-title' }, 'Email to the secretary'));
    const when = h('select', { id: 'as_when', class: 'input' },
      h('option', { value: 'each' }, 'After each service'),
      h('option', { value: 'day' }, 'Once a day: earlier services tap Complete, the last one taps Complete and send'));
    when.value = m.email_when;
    when.addEventListener('change', () => { m.email_when = when.value; markDirty(); });
    content.push(h('div', { class: 'card' },
      h('div', { class: 'field' }, h('label', { for: 'as_rcpt' }, 'Send to'),
        textIn('as_rcpt', m.recipients, (v) => { m.recipients = v; }, { type: 'email', inputmode: 'email', placeholder: 'secretary@example.org', multiple: true }),
        h('div', { class: 'hint' }, 'Separate more than one address with commas.')),
      h('div', { class: 'field' }, h('label', { for: 'as_when' }, 'When'), when,
        h('div', { class: 'hint' }, 'Each email shows every service for that date, plus the day total. In once-a-day mode, a completed count can be reopened and fixed until the email goes; if an earlier service isn\'t complete when the last one sends, the app warns first.')),
      h('div', { class: 'field' }, h('label', { for: 'as_reply' }, 'Replies go to (optional)'),
        textIn('as_reply', m.reply_to, (v) => { m.reply_to = v; }, { type: 'email', inputmode: 'email', placeholder: 'Blank = whoever submitted the count' }))));

    // Services
    content.push(h('div', { class: 'section-title' }, 'Services'));
    content.push(h('div', { class: 'card' },
      m.services.map((s, i) => h('div', { class: 'as-row' },
        textIn('as_svc_' + s.k, s.label, (v) => { s.label = v; }, { placeholder: 'e.g. First Service', 'aria-label': 'Service name' }),
        (() => {
          const t = h('input', { type: 'time', id: 'as_svct_' + s.k, class: 'input as-time', 'aria-label': 'Start time' });
          t.value = s.time || '';
          t.addEventListener('input', () => { s.time = t.value; markDirty(); });
          return t;
        })(),
        tinyBtn(icon('x'), 'Remove service', () => {
          if (m.services.length === 1) { toast('Keep at least one service.'); return; }
          if (!confirm(`Remove "${s.label || 'this service'}"? Counts already taken for it are kept.`)) return;
          m.services.splice(i, 1); markDirty(); render();
        }))),
      h('div', { class: 'hint' }, 'Listed in time order. The count screen shows one section per service.'),
      h('button', { type: 'button', class: 'btn small', onclick: () => {
        const no = Math.max(0, ...m.services.map((s) => s.no)) + 1;
        m.services.push({ k: newKey(), no, label: '', time: '' }); markDirty(); render();
        const el = document.getElementById('as_svc_' + m.services[m.services.length - 1].k); if (el) el.focus();
      } }, '+ Add service')));

    // Sections
    content.push(h('div', { class: 'section-title' }, 'Form sections'));
    content.push(h('p', { class: 'muted small' }, 'Changes apply to counts that aren\'t submitted yet. Submitted counts keep the names they were counted with.'));
    m.sections.forEach((s, si) => {
      content.push(h('div', { class: 'card as-section' },
        h('div', { class: 'as-row' },
          h('span', { class: 'as-letter' }, letter(si) + '.'),
          textIn('as_sec_' + s.k, s.title, (v) => { s.title = v; }, { placeholder: 'Section name (e.g. Nursery)', 'aria-label': 'Section name' }),
          tinyBtn('↑', 'Move section up', () => move(m.sections, si, -1), si === 0),
          tinyBtn('↓', 'Move section down', () => move(m.sections, si, 1), si === m.sections.length - 1),
          tinyBtn(icon('x'), 'Remove section', () => {
            if (s.id && !confirm(`Remove the "${s.title}" section and its lines from the form?`)) return;
            m.sections.splice(si, 1); markDirty(); render();
          })),
        h('div', { class: 'as-fields' }, s.fields.map((f, fi) => {
          const inTotal = h('input', { type: 'checkbox', id: 'as_tot_' + f.k });
          inTotal.checked = f.in_total !== false;
          inTotal.addEventListener('change', () => { f.in_total = inTotal.checked; markDirty(); });
          return h('div', { class: 'as-field' },
            h('div', { class: 'as-row' },
              h('span', { class: 'as-num' }, (fi + 1) + '.'),
              textIn('as_fld_' + f.k, f.label, (v) => { f.label = v; }, { placeholder: 'Line (e.g. Children)', 'aria-label': 'Line name' }),
              tinyBtn('↑', 'Move line up', () => move(s.fields, fi, -1), fi === 0),
              tinyBtn('↓', 'Move line down', () => move(s.fields, fi, 1), fi === s.fields.length - 1),
              tinyBtn(icon('x'), 'Remove line', () => { s.fields.splice(fi, 1); markDirty(); render(); })),
            h('label', { class: 'as-check', for: 'as_tot_' + f.k }, inTotal, 'Counts toward the service total'));
        })),
        h('button', { type: 'button', class: 'btn small', onclick: () => {
          s.fields.push({ k: newKey(), label: '', in_total: true }); markDirty(); render();
          const el = document.getElementById('as_fld_' + s.fields[s.fields.length - 1].k); if (el) el.focus();
        } }, '+ Add line')));
    });
    content.push(h('button', { type: 'button', class: 'btn', onclick: () => {
      const s = { k: newKey(), title: '', fields: [{ k: newKey(), label: 'Children', in_total: true }, { k: newKey(), label: 'Adults', in_total: true }] };
      m.sections.push(s); markDirty(); render();
      const el = document.getElementById('as_sec_' + s.k); if (el) el.focus();
    } }, '+ Add section'));

    const saveBtn = h('button', { class: 'btn primary', onclick: (e) => saveSetup(e.currentTarget) }, 'Save');
    content.push(h('div', { class: 'actions as-save' },
      h('button', { class: 'btn', onclick: () => { state.att.setup = null; render(); } }, 'Undo changes'),
      saveBtn));

    // Export
    content.push(h('div', { class: 'section-title' }, 'Export submitted counts'));
    content.push(h('div', { class: 'card' },
      h('p', { class: 'body-text', style: null }, 'Spreadsheet files (CSV) of every submitted count.'),
      h('div', { class: 'actions' },
        h('button', { class: 'btn small', onclick: (e) => exportCsv('totals', e.currentTarget) }, 'Totals per service'),
        h('button', { class: 'btn small', onclick: (e) => exportCsv('lines', e.currentTarget) }, 'Every line'))));

    return { title: 'Attendance form', back: '#/attendance', content };
  }

  async function saveSetup(btn) {
    const m = setupDraft();
    const recipients = m.recipients.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
    const bad = recipients.find((x) => !validEmail(x));
    if (bad) { toast(`"${bad}" is not an email address.`, 5000); return; }
    if (m.reply_to.trim() && !validEmail(m.reply_to.trim())) { toast('Replies-to must be an email address (or blank).', 5000); return; }
    for (const s of m.services) if (!s.label.trim() || !s.time) { toast('Give every service a name and a start time.', 5000); return; }
    for (const s of m.sections) {
      if (!s.title.trim()) { toast('Every section needs a name.', 5000); return; }
      if (!s.fields.length) { toast(`"${s.title}" needs at least one line.`, 5000); return; }
      if (s.fields.some((f) => !f.label.trim())) { toast(`Every line in "${s.title}" needs a name.`, 5000); return; }
    }
    if (!m.sections.length) { toast('The form needs at least one section.', 5000); return; }
    btn.disabled = true;
    btn.textContent = 'Saving…';
    const { error } = await sb.rpc('attendance_save_setup', {
      p: {
        recipients, email_when: m.email_when, reply_to: m.reply_to.trim(),
        services: m.services.map((s) => ({ no: s.no, label: s.label.trim(), time: s.time })),
        sections: m.sections.map((s) => ({ id: s.id || null, title: s.title.trim(), fields: s.fields.map((f) => ({ id: f.id || null, label: f.label.trim(), in_total: f.in_total !== false })) }))
      }
    });
    if (error) { toast(friendlyError(error), 6000); btn.disabled = false; btn.textContent = 'Save'; return; }
    await Promise.all(['attendance_settings', 'attendance_sections', 'attendance_fields'].map(refreshTable));
    state.att.setup = null;
    render();
    toast('Attendance form saved');
  }

  async function fetchAllRows(build) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await build().range(from, from + 999);
      if (error) throw error;
      out.push(...data);
      if (data.length < 1000) return out;
    }
  }
  const csvCell = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  async function exportCsv(kind, btn) {
    btn.disabled = true;
    try {
      let rows;
      if (kind === 'totals') {
        const data = await fetchAllRows(() => sb.from('attendance_counts').select('service_date,service_no,service_label,total').eq('status', 'submitted').order('service_date').order('service_no'));
        rows = [['Date', 'Service', 'Total'], ...data.map((r) => [r.service_date, r.service_label || `Service ${r.service_no}`, r.total])];
      } else {
        const data = await fetchAllRows(() => sb.from('attendance_report').select('*').eq('status', 'submitted').order('service_date').order('service_no').order('sort_order'));
        rows = [['Date', 'Service', 'Section', 'Line', 'Count', 'In total'],
          ...data.map((r) => [r.service_date, r.service_label || `Service ${r.service_no}`, r.section_title, r.field_label, r.value == null ? '' : r.value, r.field_label === 'Total' && !r.section_title ? '' : (r.in_total ? 'yes' : 'no')])];
      }
      const csv = '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const a = h('a', { href: url, download: `attendance-${kind}-${todayIso()}.csv` });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast(rows.length > 1 ? 'Downloaded' : 'No submitted counts yet');
    } catch (e) {
      toast(friendlyError(e));
    } finally {
      btn.disabled = false;
    }
  }

  // ------------------------------------------------------------------
  // More / account / users
  // ------------------------------------------------------------------
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  function setViewAsMember(on) {
    state.viewAsMember = !!on;
    location.hash = on ? '#/alerts' : '#/more';
    render();
    toast(on ? 'Viewing as a member. Admin tools are hidden on this device.' : 'Back to your admin view');
  }
  function viewAsBar() {
    if (!state.viewAsMember || !realAdmin()) return null;
    return h('div', { class: 'view-as-bar', role: 'status' },
      h('div', { class: 'grow' }, h('strong', {}, 'Viewing as a member'), h('div', { class: 'small' }, 'Admin tools are hidden on this device.')),
      h('button', { class: 'btn small', onclick: () => setViewAsMember(false) }, 'Switch back'));
  }

  function editAppSettings() {
    const missing = !state.data.app_settings.length;
    openForm({
      title: 'App settings',
      intro: missing ? h('div', { class: 'notice' }, 'The database needs updating first: run supabase/schema.sql in the Supabase SQL editor.') : null,
      values: { teams_enabled: teamsEnabled(), rally_point: teamWideRally() },
      fields: [
        { name: 'teams_enabled', label: 'Enable Teams (Alpha, Bravo, Charlie, Delta)', type: 'checkbox',
          hint: 'Off hides Teams for everyone: team badges, By team, Manage teams, Your team, and the teams\' procedures in SOPs. Nothing is deleted; turning it back on brings it all back.' },
        { name: 'rally_point', label: 'Security Team Rally Location', placeholder: 'e.g. Main lobby, by the welcome desk',
          hint: 'Where everyone goes when the team is activated. With Teams on, people go to their own team\'s Rally Point and this is for anyone not on a team.' }
      ],
      onSubmit: async (v) => {
        if (missing) throw new Error('Run the latest supabase/schema.sql first.');
        const { error } = await sb.rpc('save_app_settings', { p_teams_enabled: !!v.teams_enabled, p_rally_point: v.rally_point || '' });
        if (error) throw error;
        await afterSave('app_settings', 'Settings saved');
      }
    });
  }

  // ------------------------------------------------------------------
  // Site map (the Map tab): the aerial photo and the traced floorplan in
  // layers (parking, areas we can't use, team zones, exit routes, exits,
  // equipment, utilities). The map itself (one file, ~600 KB) is loaded by an
  // admin with "Import map file" and kept in the database, never in this
  // public repo; each phone downloads it once and keeps a copy for offline.
  // Admins rename areas, set their team, mark "not our space", merge areas
  // that are really one space, and place equipment/utility markers.
  //   #/map
  // ------------------------------------------------------------------
  const MAP_CACHE = 'koinos-map';
  const MAP_KEY = '/__site-map';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const TEAM_HEX = { red: '#e03131', orange: '#f08c00', yellow: '#f2b705', green: '#2f9e44', teal: '#0c8599', blue: '#1c7ed6', purple: '#9c36b5', pink: '#d6336c', gray: '#868e96' };
  const EXIT_RED = '#e03131';
  const MAP_ICONS = {
    fire: "<path d=\"M0 -10.5 L11 9.5 L-11 9.5 Z\" fill=\"#fff\" stroke=\"#d62828\" stroke-width=\"2\" stroke-linejoin=\"round\" stroke-linecap=\"round\"/> <path d=\"M0.6 -3.2c2.6 2.4 4.3 4.6 4.3 7.2c0 2.6-2.2 4.3-4.9 4.3s-4.9-1.7-4.9-4.3c0-1.7 0.9-3 2-4c0.2 1.4 0.8 2.3 1.7 2.7c-0.3-2.4 0.4-4.3 1.8-5.9z\" fill=\"#d62828\"/> <path d=\"M0 2.2c1.1 1 1.8 1.9 1.8 3c0 1.1-0.8 1.9-1.8 1.9s-1.8-0.8-1.8-1.9c0-0.9 0.7-1.8 1.8-3z\" fill=\"#ffb703\"/>",
    medical: "<rect x=\"-10\" y=\"-10\" width=\"20\" height=\"20\" rx=\"3.5\" fill=\"#fff\" stroke=\"#d62828\" stroke-width=\"2\"/> <path d=\"M-2.4 -6.5h4.8v4.1h4.1v4.8h-4.1v4.1h-4.8v-4.1h-4.1v-4.8h4.1z\" fill=\"#d62828\"/>",
    electrical: "<rect x=\"-10\" y=\"-10\" width=\"20\" height=\"20\" rx=\"3.5\" fill=\"#fff\" stroke=\"#1971c2\" stroke-width=\"2\"/> <path d=\"M1.8 -7.5 L-5 1.2 H-0.6 L-2 7.5 L5 -1.4 H0.5 Z\" fill=\"#1971c2\" stroke-linejoin=\"round\" stroke-linecap=\"round\" stroke=\"#1971c2\" stroke-width=\"0.8\"/>",
    thermostat: "<path d=\"M-11 -9.5 H11 L0 10.5 Z\" fill=\"#fff\" stroke=\"#343a40\" stroke-width=\"2\" stroke-linejoin=\"round\"/> <path d=\"M-5 -6.4 H5 M0 -6.4 V2.6\" stroke=\"#343a40\" stroke-width=\"2.8\" stroke-linecap=\"round\"/>",
    water: "<circle r=\"10.5\" fill=\"#fff\" stroke=\"#1c7ed6\" stroke-width=\"2\"/> <path d=\"M0 -7 C3 -3 5 -0.5 5 2.4 A5 5 0 0 1 -5 2.4 C-5 -0.5 -3 -3 0 -7 Z\" fill=\"#1c7ed6\"/> <path d=\"M-2.2 2.2 A2.3 2.3 0 0 0 0 4.6\" fill=\"none\" stroke=\"#fff\" stroke-width=\"1.3\" stroke-linecap=\"round\"/>",
    gas: "<circle r=\"10.5\" fill=\"#fff\" stroke=\"#495057\" stroke-width=\"2\"/> <text x=\"0\" y=\"0.4\" font-family=\"Arial Black, Arial, sans-serif\" font-weight=\"900\" font-size=\"7.6\" letter-spacing=\"-0.2\" fill=\"#343a40\" text-anchor=\"middle\" dominant-baseline=\"central\">GAS</text>",
    cleaning: "<rect x=\"-10\" y=\"-10\" width=\"20\" height=\"20\" rx=\"4\" fill=\"#2b8a3e\"/> <path d=\"M5.8 -7.2 L-0.6 2.2\" stroke=\"#fff\" stroke-width=\"1.8\" stroke-linecap=\"round\"/> <path d=\"M-1.2 0.6 L1.6 2.6 L-1.4 8 L-8 5.6 Z\" fill=\"#fff\"/> <path d=\"M-3 7.3 L-1.6 4.4 M-5.3 6.5 L-3.6 3.5\" stroke=\"#2b8a3e\" stroke-width=\"0.9\" stroke-linecap=\"round\"/>",
    office: "<rect x=\"-10\" y=\"-10\" width=\"20\" height=\"20\" rx=\"4\" fill=\"#7048e8\"/> <rect x=\"-7.5\" y=\"4\" width=\"15\" height=\"2.6\" rx=\"1.2\" fill=\"#fff\"/> <path d=\"M-6.6 1.6 L-6.6 -0.4 Q-6.6 -3.6 -3.2 -3.8 L6 -4.6 Q7.8 -4.6 7.6 -2.8 L7.2 -1 Q7 0.4 5.6 0.5 L-4 1.6 Z\" fill=\"#fff\"/> <circle cx=\"-5.2\" cy=\"2.6\" r=\"1.5\" fill=\"#7048e8\" stroke=\"#fff\" stroke-width=\"1.1\"/> <path d=\"M5.4 0.6 V4\" stroke=\"#fff\" stroke-width=\"1.4\"/>",
    building: "<rect x=\"-10\" y=\"-10\" width=\"20\" height=\"20\" rx=\"4\" fill=\"#c2255c\"/> <path d=\"M-6.2 6.6 L2.2 -1.8\" stroke=\"#fff\" stroke-width=\"2.2\" stroke-linecap=\"round\"/> <path d=\"M-1.4 -4.4 L3.2 -8.4 L5.4 -6.6 L4.4 -5.4 L7.6 -2.2 L5.6 -0.2 L2.4 -3.4 L1.2 -2.2 Z\" fill=\"#fff\" stroke=\"#fff\" stroke-width=\"0.6\" stroke-linejoin=\"round\"/>",
    misc: "<rect x=\"-10\" y=\"-10\" width=\"20\" height=\"20\" rx=\"4\" fill=\"#868e96\"/> <path d=\"M0 -6.8 L6.8 -3.4 V4 L0 7.4 L-6.8 4 V-3.4 Z\" fill=\"#fff\" stroke=\"#fff\" stroke-width=\"1.2\" stroke-linejoin=\"round\"/> <path d=\"M-6.8 -3.4 L0 0 L6.8 -3.4 M0 0 V7.4\" fill=\"none\" stroke=\"#868e96\" stroke-width=\"1.2\" stroke-linejoin=\"round\"/>"
  };
  const MAP_ICON_NAMES = { fire: 'Fire (red flame)', medical: 'Medical (red cross)', electrical: 'Electrical (blue bolt)', thermostat: 'Thermostat (T)', water: 'Water (blue drop)', gas: 'Gas (GAS)', cleaning: 'Cleaning (green broom)', office: 'Office (purple stapler)', building: 'Building (pink hammer)', misc: 'Miscellaneous (gray box)' };
  const MAP_LOCK = "<g transform=\"translate(8 8)\"><circle r=\"5.2\" fill=\"#212529\" stroke=\"#fff\" stroke-width=\"1.2\"/> <path d=\"M-1.7 -0.6 V-1.9 A1.7 1.7 0 0 1 1.7 -1.9 V-0.6\" fill=\"none\" stroke=\"#fff\" stroke-width=\"1.1\"/> <rect x=\"-2.5\" y=\"-0.7\" width=\"5\" height=\"3.6\" rx=\"0.6\" fill=\"#fff\"/></g>";
  const MARKER_GROUPS = [['emergency', 'Emergency equipment'], ['facilities', 'Facilities'], ['supplies', 'Supplies']];
  const MARKER_PX = 20;   // markers stay this size on screen at any zoom
  const MAP_LAYERS = [
    ['aerial', 'Aerial photo'], ['parking', 'Parking'], ['plan', 'Floorplan'], ['unavail', "Areas we can't use"],
    ['rooms', 'Room names'], ['zones', 'Team zones'], ['streets', 'Street names'],
    ['paths', 'Exit routes'], ['altpaths', 'Alternate exit routes'], ['exits', 'Exits & Gathering'],
    ...MARKER_GROUPS
  ];
  const mapState = () => state.map || (state.map = {
    data: null, version: 0, checked: false, loading: false, error: '', vb: null,
    layers: Object.assign(Object.fromEntries(MAP_LAYERS.map(([k]) => [k, k !== 'altpaths'])), cacheGet('mapLayers') || {}),
    sel: null, selMarker: null, mode: null, pathTeam: '', query: '',
    add: { cat: '', title: '', note: '', locked: false },   // the "Add a marker" form
    cats: null,         // marker categories to show (null = all), set by a saved view or the layer list
    activeView: null,   // the saved view last opened
    routeId: undefined, pendingFit: null
  });
  // Everything that decides what a drawing of the map shows.
  const viewOpts = () => { const m = mapState(); return { layers: m.layers, pathTeam: m.pathTeam, sel: m.sel, selMarker: m.selMarker, mode: m.mode, vb: m.vb, cats: m.cats }; };
  const mapViewById = (id) => id && state.data.map_views.find((v) => v.id === id);

  async function readMapCache() {
    const c = await openCache(MAP_CACHE);
    if (!c) return null;
    try { const r = await c.match(MAP_KEY); return r ? await r.json() : null; } catch { return null; }
  }
  async function writeMapCache(v) {
    const c = await openCache(MAP_CACHE);
    if (c) try { await c.put(MAP_KEY, new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json' } })); } catch { /* storage full */ }
  }
  // Load the saved copy, then download the map only if the server has a newer one.
  async function ensureSiteMap(force) {
    const m = mapState();
    if (m.loading || (m.checked && !force)) return;
    m.loading = true;
    try {
      if (!m.data) { const saved = await readMapCache(); if (saved && saved.data) { m.data = saved.data; m.version = saved.version; m.style = saved.style || {}; render(); } }
      let { data: row, error } = await sb.from('site_map').select('version,style').eq('id', 1).maybeSingle();
      if (error && /style/i.test(error.message || '')) ({ data: row, error } = await sb.from('site_map').select('version').eq('id', 1).maybeSingle());   // database not updated for zone colors yet
      if (error) { m.error = /does not exist|schema cache|could not find/i.test(error.message || '') ? 'missing' : ''; return; }
      m.error = '';
      m.checked = true;
      const v = (row && row.version) || 0;
      if (row && row.style) m.style = row.style;
      if (!v) { m.data = null; m.version = 0; return; }
      if (v !== m.version || !m.data) {
        const { data: full, error: e2 } = await sb.from('site_map').select('version,data').eq('id', 1).single();
        if (e2) throw e2;
        m.data = full.data; m.version = full.version; m.vb = null;
        await writeMapCache({ version: full.version, data: full.data, style: m.style });
      } else if (row && row.style) {
        await writeMapCache({ version: m.version, data: m.data, style: m.style });
      }
    } catch { /* offline: keep the saved copy */ } finally {
      m.loading = false;
      if (['map', 'sops'].includes(route()[0])) render();
    }
  }
  async function forgetSiteMap() {
    state.map = null;
    try { if (window.caches) await caches.delete(MAP_CACHE); } catch { /* ignore */ }
  }

  // Areas: the map file's rooms, with the names/teams/merges admins set (map_areas).
  const areaRow = (id) => state.data.map_areas.find((r) => r.id === id) || null;
  function mapAreas() {
    const m = mapState();
    return ((m.data && m.data.areas) || []).map((a) => {
      const r = areaRow(a.id);
      return Object.assign({}, a, r ? { name: r.name || a.name, team_id: r.team_id, out: r.not_ours, group: r.group_id || null, labelAt: r.label_x != null && r.label_y != null ? [r.label_x, r.label_y] : null } : { team_id: null, out: a.team === 'out', group: a.group || null });
    });
  }
  const gidOf = (a) => a.group || a.id;

  // ---- Room names: placed at the roomiest point of each space, sized (and if
  // need be wrapped onto two lines, or turned sideways in narrow spaces) so they
  // fit inside it; a name that would still overlap a bigger room's name is left
  // off (tap the room to see it). Admins can move a name (Move label).
  const LABEL_FONT = '"Arial Narrow", "Roboto Condensed", -apple-system, sans-serif';
  let measureCtx = null;
  const textW = (str, size) => {
    if (!measureCtx) { measureCtx = document.createElement('canvas').getContext('2d'); measureCtx.font = '600 100px ' + LABEL_FONT; }
    return measureCtx.measureText(str).width * size / 100;
  };
  function inPoly(x, y, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function edgeDist(x, y, poly) {
    let best = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [ax, ay] = poly[j], [bx, by] = poly[i];
      const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L)) : 0;
      best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
    }
    return best;
  }
  const roomiestCache = new Map();
  function roomiest(poly, key) {
    if (roomiestCache.has(key)) return roomiestCache.get(key);
    const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    let best = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, d: -1 };
    const scan = (ax, bx, ay, by, step) => {
      for (let x = ax; x <= bx; x += step) for (let y = ay; y <= by; y += step) {
        if (!inPoly(x, y, poly)) continue;
        const d = edgeDist(x, y, poly);
        if (d > best.d) best = { x, y, d };
      }
    };
    const step = Math.max(x1 - x0, y1 - y0) / 24 || 1;
    scan(x0, x1, y0, y1, step);
    scan(best.x - step, best.x + step, best.y - step, best.y + step, step / 5);
    roomiestCache.set(key, best);
    return best;
  }
  const boxInside = (poly, cx, cy, w, h) => [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, -1], [0, 1], [-1, 0], [1, 0]]
    .every(([kx, ky]) => inPoly(cx + kx * w / 2, cy + ky * h / 2, poly));
  function splitTwo(name) {
    const words = name.split(/\s+/);
    if (words.length < 2) return null;
    let best = null;
    for (let i = 1; i < words.length; i++) {
      const a = words.slice(0, i).join(' '), b = words.slice(i).join(' ');
      const score = Math.abs(a.length - b.length);
      if (!best || score < best.score) best = { lines: [a, b], score };
    }
    return best.lines;
  }
  const isGenericName0 = (n) => /^Room \d+$/.test(n || '');
  function layoutLabels(areas) {
    const out = [];
    areas.filter((a) => !a.group && !a.out && a.name && !isGenericName0(a.name)).forEach((a) => {
      const parts = areas.filter((x) => gidOf(x) === a.id);
      const main = parts.reduce((x, y) => (y.a > x.a ? y : x), a);
      const poly = main.poly;
      const spot = a.labelAt ? { x: a.labelAt[0], y: a.labelAt[1] } : roomiest(poly, main.id);
      const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
      const tall = (Math.max(...ys) - Math.min(...ys)) > 1.8 * (Math.max(...xs) - Math.min(...xs));
      const options = [[a.name]];
      const two = splitTwo(a.name); if (two) options.push(two);
      let pick = null;
      const maxSize = Math.max(3.6, Math.min(8.3, 3.4 + Math.sqrt(a.a) * 0.013));
      for (let size = maxSize; size >= 2.6 && !pick; size *= 0.92) {
        for (const lines of options) {
          const w = Math.max(...lines.map((l) => textW(l, size))) * 1.06 + size * 0.3, h = lines.length * size * 1.12;
          for (const rot of tall ? [false, true] : [false]) {
            const bw = rot ? h : w, bh = rot ? w : h;
            if (a.labelAt || boxInside(poly, spot.x, spot.y, bw, bh)) { pick = { size, lines, rot, bw, bh }; break; }
          }
          if (pick) break;
        }
      }
      if (!pick) {   // doesn't fit even small: smallest size, two lines if that helps
        const lines = two || [a.name], size = 2.6;
        const w = Math.max(...lines.map((l) => textW(l, size))) * 1.06, h = lines.length * size * 1.12;
        pick = { size, lines, rot: false, bw: w, bh: h, tight: true };
      }
      out.push(Object.assign({ id: a.id, x: spot.x, y: spot.y, big: main.a, moved: !!a.labelAt }, pick));
    });
    // Keep the names of bigger rooms (and names an admin placed); drop smaller ones that would overlap.
    out.sort((p, q) => (q.moved - p.moved) || (q.big - p.big));
    const placed = [];
    for (const L of out) {
      const box = [L.x - L.bw / 2, L.y - L.bh / 2, L.x + L.bw / 2, L.y + L.bh / 2];
      L.hidden = placed.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1]);
      if (!L.hidden) placed.push(box);
    }
    return out;
  }
  function drawLabel(L, g) {
    const t = sv('text', { class: 'm-room', x: L.x, y: L.y, 'font-size': L.size.toFixed(2), transform: L.rot ? `rotate(-90 ${L.x} ${L.y})` : null }, g);
    if (L.lines.length === 1) { t.textContent = L.lines[0]; return; }
    L.lines.forEach((line, i) => { const ts = sv('tspan', { x: L.x, dy: i === 0 ? (-0.56 * L.size).toFixed(2) : (1.12 * L.size).toFixed(2) }, t); ts.textContent = line; });
  }
  const showZones = () => teamsEnabled() || isAdmin();   // Teams off: members don't see team zones
  const teamHex = (t) => (t && TEAM_HEX[t.color]) || TEAM_HEX.gray;
  // Zone colors (admins, Map tab → Zone colors): any color per team zone and for
  // "Not our space", and how strong the shading is. A zone without its own color
  // uses its team's color from Manage teams.
  const HEX = /^#[0-9a-f]{6}$/i;
  const NOT_OURS_HEX = '#9aa4ae';
  const mapStyle = () => mapState().style || {};
  const zoneHex = (t) => { const z = (mapStyle().zones || {})[t && t.id]; return HEX.test(z || '') ? z : teamHex(t); };
  const notOursHex = () => (HEX.test(mapStyle().notOurs || '') ? mapStyle().notOurs : NOT_OURS_HEX);
  const zoneOpacity = () => { const v = Number(mapStyle().opacity); return v >= 0.1 && v <= 0.8 ? v : 0.36; };
  const darker = (hex, k = 0.55) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');
  const isGenericName = (n) => /^Room \d+$/.test(n || '');

  // Exit routes. The file has every area's route to every exit; the rules pick
  // which ones show: by team (matched by name), with per-area exceptions.
  function areaPaths(prim, areas) {
    const P = (mapState().data.paths) || {};
    const ids = areas.filter((x) => gidOf(x) === prim.id).map((x) => x.id);
    const ex = {};
    ids.forEach((id) => { const p = P[id]; if (!p) return; for (const k in p.ex) if (!ex[k] || p.ex[k].c < ex[k].c) ex[k] = p.ex[k]; });
    const b = P[prim.id] || P[ids.find((id) => P[id])];
    return b ? { south: b.south, cnorth: b.cnorth, ex } : null;
  }
  function routesFor(a, areas) {
    if (a.out) return null;
    const rules = mapState().data.rules || {};
    const P = areaPaths(a, areas); if (!P) return null;
    const by = (ids) => ids.filter((k) => P.ex[k]).sort((x, y) => P.ex[x].c - P.ex[y].c);
    const t = teamById(a.team_id);
    let rule = t && (rules.teams || {})[t.name.toLowerCase()];
    if (rule && rule.north && P.cnorth) rule = rule.north;
    const own = (rules.areas || {})[a.id];
    if (own) rule = own;
    if (!rule) { const all = by(Object.keys(P.ex)); return { prims: all.slice(0, 1), alts: all.slice(1, 2), P }; }
    const prims = rule.pAll ? rule.pAll.filter((k) => P.ex[k]) : by(rule.p || []).slice(0, 1);
    const alts = [];
    ((P.south && !own) ? (rules.southAlt || []) : (rule.a || [])).forEach((x) => {
      const k = Array.isArray(x) ? by(x.filter((y) => !prims.includes(y)))[0] : x;
      if (k && !prims.includes(k) && P.ex[k] && !alts.includes(k)) alts.push(k);
    });
    return { prims, alts, P };
  }
  const exitName = (k) => ((mapState().data.rules || {}).exitNames || {})[k] || ('Exit ' + k);

  function sv(tag, attrs, parent) {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null) n.setAttribute(k, String(v));
    if (parent) parent.append(n);
    return n;
  }
  const pts = (a) => a.map((p) => p[0] + ',' + p[1]).join(' ');

  function drawMapPaths(gP, gA, areas, o) {
    const m = mapState();
    const keep = (m.data.rules || {}).keepOwnLine || [];
    const list = [];
    areas.filter((a) => !a.group).forEach((a) => {
      if (o.pathTeam && a.team_id !== o.pathTeam) return;
      const R = routesFor(a, areas);
      if (R && R.prims.length) list.push([a, R]);
    });
    // A space another route to the same exit already runs through gets no extra line of its own.
    const thruP = {}, thruA = {};
    const mark = (mm, ids, k) => (ids || []).forEach((id) => { (mm[id] = mm[id] || new Set()).add(k); });
    list.forEach(([, R]) => { R.prims.forEach((k) => mark(thruP, R.P.ex[k].thru, k)); R.alts.forEach((k) => mark(thruA, R.P.ex[k].thru, k)); });
    const covered = (mm, id, k) => !!(mm[id] && mm[id].has(k) && !keep.includes(id));
    const links = sv('g', { opacity: 0.9 }, gP), trunks = sv('g', { opacity: 0.9 }, gP);
    const altCase = sv('g', { opacity: 0.8 }, gA), altCore = sv('g', {}, gA);
    const line = (g, p, w, extra) => sv('polyline', Object.assign({ points: pts(p), fill: 'none', stroke: EXIT_RED, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, extra || {}), g);
    list.forEach(([a, R]) => {
      const on = o.sel === a.id;
      R.alts.forEach((k) => {
        const e = R.P.ex[k];
        const p = (covered(thruA, a.id, k) || covered(thruP, a.id, k)) ? e.trunk : e.link.concat(e.trunk);
        if (p.length < 2) return;
        line(altCase, p, on ? 3.2 : 2.3, { 'marker-end': 'url(#map-arrow-alt)' });
        line(altCore, p, on ? 1.6 : 1, { stroke: '#ffffff' });
      });
      R.prims.forEach((k) => {
        const e = R.P.ex[k];
        if (e.trunk.length > 1) line(trunks, e.trunk, on ? 3.4 : 2.4, { 'marker-end': 'url(#map-arrow)' });
        if (!covered(thruP, a.id, k) && e.link.length > 1) line(links, e.link, on ? 1.8 : 0.9);
      });
    });
  }

  // Marker categories (admins manage them on the Map tab): a name, a group and
  // an icon: one of the built-in ones, or a picture an admin uploaded.
  const catsSorted = () => state.data.map_categories.slice().sort((a, b) => MARKER_GROUPS.findIndex(([g]) => g === a.grp) - MARKER_GROUPS.findIndex(([g]) => g === b.grp) || (a.sort_order - b.sort_order) || a.name.localeCompare(b.name));
  const catById = (id) => id && state.data.map_categories.find((c) => c.id === id);
  const catVisible = (c, o) => !!c && !!o.layers[c.grp] && (!o.cats || o.cats.includes(c.id));
  // The icon, centered on 0,0, about 24 units across.
  function markerIcon(c, parent, locked) {
    const g = sv('g', {}, parent);
    const url = c && c.icon_path && state.photoUrls[c.icon_path];
    if (url) {
      sv('rect', { x: -11, y: -11, width: 22, height: 22, rx: 4, fill: '#fff', stroke: '#868e96', 'stroke-width': 1 }, g);
      sv('image', { href: url, x: -10, y: -10, width: 20, height: 20, preserveAspectRatio: 'xMidYMid meet' }, g);
    } else {
      g.innerHTML = MAP_ICONS[(c && c.icon) || 'misc'] || MAP_ICONS.misc;   // built-in icons are fixed text in this file
    }
    if (locked) { const l = sv('g', {}, g); l.innerHTML = MAP_LOCK; }
    return g;
  }
  function iconSvg(c, px, locked) {
    const s = sv('svg', { viewBox: '-12.5 -12.5 25 25', width: px, height: px, class: 'map-icon', 'aria-hidden': 'true', overflow: 'visible' });
    markerIcon(c, s, locked);
    return s;
  }
  // unitsPerPx: map units per screen pixel (markers stay MARKER_PX on screen).
  function drawMarkers(svg, unitsPerPx, o) {
    o = o || viewOpts();
    if (!unitsPerPx) { const ctm = svg.getScreenCTM(); unitsPerPx = 1 / ((ctm && ctm.a) || 1); }
    const k = MARKER_PX * unitsPerPx / 25;
    for (const [G] of MARKER_GROUPS) {
      const g = svg.querySelector('#ml-' + G + '-markers');
      if (!g) continue;
      g.replaceChildren();
      state.data.map_markers.forEach((mk) => {
        const c = catById(mk.category_id);
        if (!c || c.grp !== G || !catVisible(c, o)) return;
        const mg = sv('g', { class: 'm-mk' + (o.selMarker === mk.id ? ' on' : ''), 'data-marker': mk.id, transform: `translate(${mk.x} ${mk.y}) scale(${k})` }, g);
        sv('title', {}, mg).textContent = (mk.title || c.name) + (mk.locked ? ' (locked)' : '');
        if (o.selMarker === mk.id) sv('circle', { r: 16, fill: 'rgba(255,212,59,.35)', stroke: '#f59f00', 'stroke-width': 2.5 }, mg);
        sv('circle', { r: 13, fill: 'transparent' }, mg);   // easier to tap
        markerIcon(c, mg, mk.locked);
      });
    }
  }

  function buildMapSvg(o) {
    const m = mapState(), D = m.data, areas = mapAreas();
    o = o || viewOpts();
    const svg = sv('svg', { class: 'site-map' + (o.mode ? ' adding' : ''), role: 'img', 'aria-label': 'Site map' });
    const defs = sv('defs', {}, svg);
    const arrow = (id, size, ref) => { const mk = sv('marker', { id, viewBox: '0 0 10 10', refX: ref, refY: 5, markerWidth: size, markerHeight: size, orient: 'auto' }, defs); sv('path', { d: 'M0 0L10 5L0 10z', fill: EXIT_RED }, mk); };
    arrow('map-arrow', 3.2, 6); arrow('map-arrow-alt', 3, 5); arrow('map-arrow-out', 4, 7);
    const pat = sv('pattern', { id: 'map-hatch', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, defs);
    sv('rect', { width: 6, height: 6, fill: notOursHex(), 'fill-opacity': 0.55 }, pat);
    sv('line', { x1: 0, y1: 0, x2: 0, y2: 6, stroke: darker(notOursHex()), 'stroke-width': 1.2 }, pat);
    const layer = (id) => { const g = sv('g', { id: 'ml-' + id }, svg); if (!o.layers[id]) g.setAttribute('display', 'none'); return g; };

    sv('image', { href: D.aerial, x: 0, y: 0, width: D.frame.w, height: D.frame.h }, layer('aerial'));
    const gPark = layer('parking');
    (D.lots || []).forEach((l) => {
      const c = l.kind === 'reserved' ? '#f08c00' : '#2f9e44';
      sv('polygon', { points: pts(l.pts), fill: c, 'fill-opacity': 0.32, stroke: c, 'stroke-width': 3, 'stroke-linejoin': 'round' }, gPark);
      const cx = l.pts.reduce((s, p) => s + p[0], 0) / l.pts.length, cy = l.pts.reduce((s, p) => s + p[1], 0) / l.pts.length;
      const t = sv('text', { class: 'm-lot', x: cx, y: cy }, gPark);
      t.textContent = l.kind === 'reserved' ? 'RESERVED PARKING' : 'PARKING';
      if (l.sub) { const s = sv('tspan', { class: 'm-lotsub', x: cx, dy: 16 }, t); s.textContent = l.sub; }
    });
    const gBg = sv('g', {}, svg); if (!o.layers.plan) gBg.setAttribute('display', 'none');
    sv('polygon', { points: pts(D.outline), class: 'm-planbg' }, gBg);
    // Areas are always tappable; the Team zones layer only decides whether they're colored.
    const gZ = sv('g', { id: 'ml-zones' }, svg);
    const zonesOn = o.layers.zones && showZones();
    areas.forEach((a) => {
      const prim = areas.find((x) => x.id === gidOf(a)) || a;
      const t = zonesOn ? teamById(prim.team_id) : null;
      const on = o.sel === gidOf(a);
      const fill = prim.out ? 'url(#map-hatch)' : t ? zoneHex(t) : '#ffffff';
      sv('polygon', { points: pts(a.poly), 'data-area': a.id, class: 'm-area', fill, 'fill-opacity': prim.out ? 1 : t ? zoneOpacity() : on ? 0.5 : 0.01, stroke: on ? '#111' : 'none', 'stroke-width': on ? 1.6 : 0, 'stroke-linejoin': 'round' }, gZ);
    });
    const plan = sv('g', { id: 'ml-plan' }, svg); if (!o.layers.plan) plan.setAttribute('display', 'none');
    sv('path', { d: D.plan.d, fill: '#1b232c', 'fill-rule': 'evenodd', transform: `translate(${D.plan.t.tx} ${D.plan.t.ty}) scale(${D.plan.t.sx} ${D.plan.t.sy})` }, plan);
    const gU = layer('unavail');
    (D.unavail || []).forEach((p) => sv('polygon', { points: pts(p), fill: 'url(#map-hatch)' }, gU));
    const gA = layer('altpaths'), gP = layer('paths');
    drawMapPaths(gP, gA, areas, o);
    const gR = layer('rooms');
    const labels = layoutLabels(areas);
    labels.filter((L) => !L.hidden).forEach((L) => drawLabel(L, gR));
    if (zonesOn) teamsSorted().forEach((t) => {
      const rs = areas.filter((a) => !a.group && !a.out && a.team_id === t.id);
      if (!rs.length) return;
      const big = rs.reduce((x, y) => (y.a > x.a ? y : x));
      const L = labels.find((x) => x.id === big.id && !x.hidden && !x.rot);
      const spot = L ? { x: L.x, y: L.y + L.bh / 2 + 4.5 } : roomiest(big.poly, big.id);
      sv('text', { class: 'm-zone', x: spot.x, y: spot.y, fill: zoneHex(t) }, gZ).textContent = t.name.toUpperCase();
    });
    const gS = layer('streets');
    (D.streets || []).forEach((s) => { sv('text', { class: 'm-street', x: s.x, y: s.y }, gS).textContent = s.text; });
    const gE = layer('exits');
    (D.routes || []).forEach((r) => sv('polyline', { points: pts(r), fill: 'none', stroke: EXIT_RED, 'stroke-width': 3, 'stroke-dasharray': '9 6', 'stroke-linecap': 'round', 'marker-end': 'url(#map-arrow-out)' }, gE));
    const G = D.gather;
    if (G) {
      sv('circle', { cx: G.x, cy: G.y, r: G.r, fill: EXIT_RED, 'fill-opacity': 0.28, stroke: EXIT_RED, 'stroke-width': 3.5 }, gE);
      sv('text', { class: 'm-lot', x: G.x, y: G.y - 4 }, gE).textContent = 'EMERGENCY';
      sv('text', { class: 'm-lot', x: G.x, y: G.y + 16 }, gE).textContent = 'GATHERING LOCATION';
    }
    (D.doors || []).forEach((d) => {
      const g = sv('g', { transform: `translate(${d.x} ${d.y})` }, gE);
      sv('title', {}, g).textContent = d.note;
      sv('circle', { r: 7.5, fill: '#fff', stroke: EXIT_RED, 'stroke-width': 2.2 }, g);
      sv('text', { class: 'm-door' }, g).textContent = d.n;
    });
    if (D.lincoln) {
      const g = sv('g', { transform: `translate(${D.lincoln[0]} ${D.lincoln[1] - 34})` }, gE);
      sv('rect', { x: -38, y: -13, width: 76, height: 26, rx: 4, fill: '#fff', stroke: EXIT_RED, 'stroke-width': 2 }, g);
      sv('text', { class: 'm-exitnote', y: -3 }, g).textContent = 'EMERGENCY EXIT ONLY';
      sv('text', { class: 'm-exitnote sub', y: 7 }, g).textContent = 'through neighboring business';
    }
    for (const [G] of MARKER_GROUPS) sv('g', { id: 'ml-' + G + '-markers' }, layer(G));
    return svg;
  }

  // Pan (drag), zoom (pinch, wheel, + / −) and taps. Moving the map changes the
  // view box in place; only taps that change what's selected re-render.
  function mapViewBox(svg, vb) {
    const m = mapState();
    m.vb = vb;
    svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
    // Room names only when they'd be big enough to read (about 1 screen pixel per map unit).
    const r = svg.getBoundingClientRect();
    svg.classList.toggle('far', r.width ? Math.min(r.width / vb.w, r.height / vb.h) < 0.95 : vb.w > 650);
    drawMarkers(svg);
  }
  function fitMap(svg, rect) {
    const pad = Math.max(rect.w, rect.h) * 0.04;
    const vb = { x: rect.x - pad, y: rect.y - pad, w: rect.w + 2 * pad, h: rect.h + 2 * pad };
    const r = svg.getBoundingClientRect();
    if (r.width && r.height) {
      const ar = r.width / r.height;
      if (vb.w / vb.h < ar) { const nw = vb.h * ar; vb.x -= (nw - vb.w) / 2; vb.w = nw; } else { const nh = vb.w / ar; vb.y -= (nh - vb.h) / 2; vb.h = nh; }
    }
    mapViewBox(svg, vb);
  }
  function toMapPoint(svg, cx, cy) { const p = svg.createSVGPoint(); p.x = cx; p.y = cy; return p.matrixTransform(svg.getScreenCTM().inverse()); }
  function zoomMap(svg, f, cx, cy) {
    const vb = Object.assign({}, mapState().vb);
    const nw = Math.min(1600, Math.max(50, vb.w * f)); f = nw / vb.w;
    const p = toMapPoint(svg, cx, cy);
    mapViewBox(svg, { x: p.x - (p.x - vb.x) * f, y: p.y - (p.y - vb.y) * f, w: vb.w * f, h: vb.h * f });
  }
  function mapGestures(svg, onTap) {
    const ptrs = new Map(); let moved = 0, pinch0 = null;
    svg.addEventListener('wheel', (e) => { e.preventDefault(); zoomMap(svg, Math.exp(e.deltaY * 0.0015), e.clientX, e.clientY); }, { passive: false });
    svg.addEventListener('pointerdown', (e) => {
      svg.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = 0;
      if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch0 = Math.hypot(a.x - b.x, a.y - b.y); }
      svg.classList.add('dragging');
    });
    svg.addEventListener('pointermove', (e) => {
      if (!ptrs.has(e.pointerId)) return;
      const prev = ptrs.get(e.pointerId), cur = { x: e.clientX, y: e.clientY };
      ptrs.set(e.pointerId, cur);
      if (ptrs.size === 1) {
        const k = svg.getScreenCTM().a, dx = cur.x - prev.x, dy = cur.y - prev.y;
        moved += Math.abs(dx) + Math.abs(dy);
        const vb = mapState().vb;
        mapViewBox(svg, { x: vb.x - dx / k, y: vb.y - dy / k, w: vb.w, h: vb.h });
      } else if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch0) zoomMap(svg, pinch0 / d, (a.x + b.x) / 2, (a.y + b.y) / 2);
        pinch0 = d; moved += 10;
      }
    });
    const up = (e) => {
      const tap = ptrs.size === 1 && moved < 6 && e.type === 'pointerup';
      ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch0 = null;
      svg.classList.remove('dragging');
      if (tap) onTap(e);
    };
    svg.addEventListener('pointerup', up);
    svg.addEventListener('pointercancel', up);
  }

  async function saveAreas(ids, patch) {
    const { error } = await sb.from('map_areas').update(patch).in('id', ids);
    if (error) { toast(friendlyError(error)); return false; }
    await refreshTable('map_areas');
    render();
    return true;
  }
  async function mapTap(svg, e) {
    const m = mapState();
    const t = document.elementFromPoint(e.clientX, e.clientY);
    const mk = t && t.closest ? t.closest('[data-marker]') : null;
    const ar = t && t.closest ? t.closest('[data-area]') : null;
    if (m.mode === 'add' || m.mode === 'move') {
      const p = toMapPoint(svg, e.clientX, e.clientY);
      const at = { x: +p.x.toFixed(1), y: +p.y.toFixed(1) };
      const mode = m.mode;
      m.mode = null;
      const a = m.add, c = catById(a.cat);
      const res = mode === 'move'
        ? await sb.from('map_markers').update(at).eq('id', m.selMarker).select().single()
        : await sb.from('map_markers').insert(Object.assign({ category_id: a.cat, title: a.title.trim(), note: a.note.trim(), locked: !!a.locked }, at)).select().single();
      if (res.error) { toast(friendlyError(res.error)); render(); return; }
      if (mode === 'add') {
        m.add = { cat: a.cat, title: '', note: '', locked: false };
        if (c) { m.layers[c.grp] = true; cacheSet('mapLayers', m.layers); if (m.cats && !m.cats.includes(c.id)) m.cats.push(c.id); }
      }
      await refreshTable('map_markers');
      m.selMarker = res.data.id; m.sel = null;
      toast(mode === 'move' ? 'Moved' : (res.data.title || 'Marker') + ' placed');
      render();
      return;
    }
    if (m.mode === 'label') {
      m.mode = null;
      const p = toMapPoint(svg, e.clientX, e.clientY);
      if (await saveAreas([m.sel], { label_x: +p.x.toFixed(1), label_y: +p.y.toFixed(1) })) toast('Label moved');
      return;
    }
    if (m.mode === 'merge') {
      m.mode = null;
      const areas = mapAreas();
      const target = ar && areas.find((a) => a.id === ar.dataset.area);
      const prim = areas.find((a) => a.id === m.sel);
      if (target && prim && gidOf(target) !== prim.id) {
        const ids = areas.filter((a) => gidOf(a) === gidOf(target)).map((a) => a.id);
        if (await saveAreas(ids, { group_id: prim.id, team_id: prim.team_id || null, not_ours: !!prim.out })) toast('Merged into ' + prim.name);
      } else render();
      return;
    }
    if (mk) { m.selMarker = mk.dataset.marker; m.sel = null; }
    else if (ar) { const a = mapAreas().find((x) => x.id === ar.dataset.area); m.sel = a ? gidOf(a) : null; m.selMarker = null; }
    else { m.sel = null; m.selMarker = null; }
    render();
  }

  // Placing a marker or merging happens on the map, so bring it into view.
  function startMapMode(mode) {
    const m = mapState();
    m.mode = mode;
    if (mode === 'add') {
      if (!m.add.cat || !catById(m.add.cat)) { toast('Pick a category first.'); m.mode = null; return; }
      if (!m.add.title.trim()) { toast('Give it a title, e.g. Plungers.'); m.mode = null; return; }
      m.sel = null; m.selMarker = null;
    }
    render();
    requestAnimationFrame(() => { const b = document.querySelector('.map-box'); if (b) b.scrollIntoView({ block: 'center', behavior: 'smooth' }); });
  }
  function mapAreaPanel(areas) {
    const m = mapState();
    const a = areas.find((x) => x.id === m.sel);
    if (!a) return null;
    const t = teamById(a.team_id);
    const R = routesFor(a, areas);
    const members = areas.filter((x) => x.group === a.id);
    const ids = [a.id, ...members.map((x) => x.id)];
    const exits = R && R.prims.length ? (R.prims.length > 1 ? 'Primary exits: ' : 'Primary exit: ') + R.prims.map(exitName).join(', ') + (R.alts.length ? ' · Alternates: ' + R.alts.map(exitName).join(', ') : '') : '';
    const body = [
      h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('strong', {}, a.name || 'Unnamed area'),
          h('div', { class: 'muted small' }, a.out ? 'Not our space' : showZones() ? (t ? t.name + (teamsEnabled() ? '' : ' (Teams off: members don\'t see zones)') : 'No team') : '')),
        h('button', { class: 'btn small', onclick: () => { m.sel = null; render(); } }, 'Done')),
      exits ? h('p', { class: 'hint' }, exits) : null
    ];
    if (isAdmin()) {
      body.push(h('div', { class: 'field' }, h('label', { for: 'map-area-name' }, 'Name'),
        h('input', { type: 'text', id: 'map-area-name', value: a.name, maxlength: 60, onchange: (e) => saveAreas([a.id], { name: e.target.value.trim() }) })));
      body.push(h('div', { class: 'small muted map-label' }, 'Team'));
      body.push(h('div', { class: 'chips' },
        teamsSorted().map((tm) => h('button', { class: 'chip map-team-chip tc-' + tm.color + (a.team_id === tm.id && !a.out ? ' on' : ''), onclick: () => saveAreas(ids, { team_id: tm.id, not_ours: false }) }, tm.name)),
        h('button', { class: 'chip' + (!a.team_id && !a.out ? ' on' : ''), onclick: () => saveAreas(ids, { team_id: null, not_ours: false }) }, 'None'),
        h('button', { class: 'chip' + (a.out ? ' on' : ''), onclick: () => saveAreas(ids, { team_id: null, not_ours: true }) }, 'Not our space')));
      body.push(h('div', { class: 'actions' },
        h('button', { class: 'btn small', onclick: () => startMapMode('merge') }, 'Merge with another area'),
        h('button', { class: 'btn small', onclick: () => startMapMode('label') }, 'Move label'),
        a.labelAt ? h('button', { class: 'btn small', onclick: () => saveAreas([a.id], { label_x: null, label_y: null }) }, 'Reset label') : null,
        members.length ? h('button', { class: 'btn small', onclick: () => saveAreas(members.map((x) => x.id), { group_id: null }) }, 'Separate merged areas') : null));
    }
    return h('div', { class: 'card' }, body);
  }
  function editMarker(mk) {
    openForm({
      title: 'Edit marker',
      fields: [
        { name: 'category_id', type: 'select', label: 'Category', options: catsSorted().map((c) => [c.id, MARKER_GROUPS.find(([g]) => g === c.grp)[1] + ' · ' + c.name]) },
        { name: 'title', label: 'Title', placeholder: 'e.g. Plungers' },
        { name: 'note', label: 'Note (optional)', placeholder: 'e.g. Top shelf, left. Key is in the office.' },
        { name: 'locked', type: 'checkbox', label: 'Locked / needs a key', hint: 'Shows a small lock on the icon.' }
      ],
      values: { category_id: mk.category_id, title: mk.title, note: mk.note, locked: mk.locked },
      onSubmit: async (v) => {
        if (!v.title) throw new Error('Give it a title.');
        const { error } = await sb.from('map_markers').update({ category_id: v.category_id, title: v.title.slice(0, 80), note: (v.note || '').slice(0, 200), locked: !!v.locked }).eq('id', mk.id);
        if (error) throw error;
        await refreshTable('map_markers'); toast('Saved'); render();
      },
      onDelete: async () => {
        const { error } = await sb.from('map_markers').delete().eq('id', mk.id);
        if (error) throw error;
        mapState().selMarker = null; await refreshTable('map_markers'); toast('Marker deleted'); render();
      },
      deleteConfirm: 'Delete this marker?'
    });
  }
  function mapMarkerPanel() {
    const m = mapState();
    const mk = state.data.map_markers.find((x) => x.id === m.selMarker);
    if (!mk) return null;
    const c = catById(mk.category_id);
    return h('div', { class: 'card' },
      h('div', { class: 'row' },
        iconSvg(c, 34, mk.locked),
        h('div', { class: 'grow' }, h('strong', {}, mk.title || (c ? c.name : 'Marker')),
          h('div', { class: 'muted small' }, (c ? c.name : '') + (mk.locked ? ' · Locked / needs a key' : '')),
          mk.note ? h('div', { class: 'small' }, mk.note) : null),
        h('button', { class: 'btn small', onclick: () => { m.selMarker = null; render(); } }, 'Done')),
      isAdmin() ? h('div', { class: 'actions' },
        h('button', { class: 'btn small', onclick: () => editMarker(mk) }, 'Edit'),
        h('button', { class: 'btn small', onclick: () => startMapMode('move') }, 'Move')) : null);
  }
  // Layers: the map's own layers, then each marker group with its categories (each can be turned off).
  function mapLayersCard() {
    const m = mapState();
    const setCat = (id, on) => {
      const all = state.data.map_categories.map((c) => c.id);
      let cur = m.cats ? m.cats.slice() : all.slice();
      cur = on ? [...new Set([...cur, id])] : cur.filter((x) => x !== id);
      m.cats = cur.length === all.length ? null : cur;
      render();
    };
    return h('div', { class: 'list map-layers' }, MAP_LAYERS.filter(([k]) => k !== 'zones' || showZones()).map(([k, label]) => {
      const isGroup = MARKER_GROUPS.some(([g]) => g === k);
      const cats = isGroup ? catsSorted().filter((c) => c.grp === k) : [];
      const n = isGroup ? state.data.map_markers.filter((x) => cats.some((c) => c.id === x.category_id)).length : 0;
      return h('div', {},
        h('label', { class: 'list-item map-layer' },
          h('input', { type: 'checkbox', id: 'map-layer-' + k, checked: m.layers[k] ? true : null, onchange: (e) => { m.layers[k] = e.target.checked; cacheSet('mapLayers', m.layers); render(); } }),
          h('span', { class: 'map-sw sw-' + k }),
          h('span', { class: 'grow' }, label),
          n ? h('span', { class: 'muted small' }, n) : null),
        isGroup && cats.length ? h('div', { class: 'map-cats' }, cats.map((c) => {
          const cn = state.data.map_markers.filter((x) => x.category_id === c.id).length;
          return h('label', { class: 'map-cat' + (m.layers[k] ? '' : ' off') },
            h('input', { type: 'checkbox', id: 'map-cat-' + c.id, checked: !m.cats || m.cats.includes(c.id) ? true : null, onchange: (e) => setCat(c.id, e.target.checked) }),
            iconSvg(c, 20), h('span', { class: 'grow' }, c.name), cn ? h('span', { class: 'muted small' }, cn) : null);
        })) : null);
    }));
  }
  // Admins: the category list (name, group, icon). An uploaded icon replaces the built-in one.
  async function iconPng(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      const N = 96, cv = document.createElement('canvas'); cv.width = N; cv.height = N;
      const k = Math.min(N / img.naturalWidth, N / img.naturalHeight);
      const w = img.naturalWidth * k, hh = img.naturalHeight * k;
      cv.getContext('2d').drawImage(img, (N - w) / 2, (N - hh) / 2, w, hh);
      return await new Promise((res) => cv.toBlob(res, 'image/png'));
    } finally { URL.revokeObjectURL(url); }
  }
  function editCategory(c) {
    const count = c ? state.data.map_markers.filter((x) => x.category_id === c.id).length : 0;
    openForm({
      title: c ? 'Edit category' : 'New category',
      intro: c ? (count ? `${count} marker${count === 1 ? '' : 's'} use this category; changes show on all of them.` : null) : 'Markers in this category show its icon. Each marker gets its own title (e.g. Plungers, Spare keys).',
      fields: [
        { name: 'name', label: 'Name', placeholder: 'e.g. Cleaning' },
        { name: 'grp', type: 'select', label: 'Group', options: MARKER_GROUPS },
        { name: 'icon', type: 'select', label: 'Icon', options: Object.entries(MAP_ICON_NAMES) },
        { name: 'photo', type: 'photo', label: 'Or upload your own icon', currentUrl: c && c.icon_path ? state.photoUrls[c.icon_path] : null,
          hint: 'A simple square picture (PNG, JPG or WebP). It replaces the icon above; remove it to go back.' }
      ],
      values: { name: c ? c.name : '', grp: c ? c.grp : 'supplies', icon: c ? c.icon || 'misc' : 'misc' },
      onSubmit: async (v, photo) => {
        const name = String(v.name || '').trim().slice(0, 40);
        if (!name) throw new Error('Give the category a name.');
        let icon_path = c ? c.icon_path : null, old = null;
        if (photo && photo.file) {
          const blob = await iconPng(photo.file);
          const path = `mapicons/${crypto.randomUUID()}.png`;
          const { error } = await sb.storage.from('photos').upload(path, blob, { contentType: 'image/png', upsert: false });
          if (error) throw error;
          state.photoUrls[path] = URL.createObjectURL(blob);
          old = icon_path; icon_path = path;
        } else if (photo && photo.remove) { old = icon_path; icon_path = null; }
        const row = { name, grp: v.grp, icon: v.icon, icon_path };
        const res = c ? await sb.from('map_categories').update(row).eq('id', c.id) : await sb.from('map_categories').insert(Object.assign(row, { sort_order: state.data.map_categories.length }));
        if (res.error) throw res.error;
        if (old) removePhoto(old);
        await refreshTable('map_categories'); await resolvePhotos();
        toast(c ? 'Category saved' : 'Category added'); render();
      },
      onDelete: c ? async () => {
        if (count) throw new Error(`Move or delete its ${count} marker${count === 1 ? '' : 's'} first.`);
        const { error } = await sb.from('map_categories').delete().eq('id', c.id);
        if (error) throw error;
        if (c.icon_path) removePhoto(c.icon_path);
        await refreshTable('map_categories'); toast('Category deleted'); render();
      } : null,
      deleteConfirm: c ? `Delete the category "${c.name}"?` : null
    });
  }
  function categoriesCard() {
    return h('div', { class: 'card' },
      MARKER_GROUPS.map(([g, label]) => {
        const cats = catsSorted().filter((c) => c.grp === g);
        return h('div', { class: 'map-catgroup' }, h('div', { class: 'small muted map-label' }, label),
          cats.length ? cats.map((c) => h('button', { type: 'button', class: 'map-catrow', onclick: () => editCategory(c) },
            iconSvg(c, 24), h('span', { class: 'grow' }, c.name),
            h('span', { class: 'muted small' }, state.data.map_markers.filter((x) => x.category_id === c.id).length + ' on map'), icon('chev')))
            : h('div', { class: 'muted small' }, 'None yet'));
      }),
      h('div', { class: 'actions' }, h('button', { class: 'btn small', onclick: () => editCategory(null) }, '+ New category')));
  }
  async function saveMapStyle(patch) {
    const m = mapState();
    const next = Object.assign({}, m.style || {}, patch);
    next.zones = Object.assign({}, (m.style || {}).zones || {}, patch.zones || {});
    for (const k of Object.keys(next.zones)) if (!HEX.test(next.zones[k] || '')) delete next.zones[k];
    if (!HEX.test(next.notOurs || '')) delete next.notOurs;
    const prev = m.style;
    m.style = next;
    render();
    const { error } = await sb.rpc('save_map_style', { p: next });
    if (error) { m.style = prev; render(); toast(friendlyError(error)); return; }
    if (m.data) writeMapCache({ version: m.version, data: m.data, style: next });
  }
  function zoneColorsCard() {
    const st = mapStyle();
    const row = (id, label, value, isSet, onPick, onReset) => h('div', { class: 'zone-color-row' },
      h('input', { type: 'color', id, value, 'aria-label': label + ' color', onchange: (e) => onPick(e.target.value) }),
      h('span', { class: 'grow' }, label),
      isSet ? h('button', { type: 'button', class: 'btn small', onclick: onReset }, 'Reset') : h('span', { class: 'muted small' }, 'default'));
    return h('div', { class: 'card' },
      h('p', { class: 'hint zone-hint' }, 'Colors for the team zones on the map (the team badges elsewhere keep their Manage teams color). Everyone sees these.'),
      teamsSorted().map((t) => row('zc-' + t.id, t.name, zoneHex(t), !!(st.zones || {})[t.id],
        (v) => saveMapStyle({ zones: { [t.id]: v } }),
        () => saveMapStyle({ zones: { [t.id]: null } }))),   // a blank color is dropped = back to the team's color
      row('zc-notours', 'Not our space', notOursHex(), !!st.notOurs, (v) => saveMapStyle({ notOurs: v }), () => saveMapStyle({ notOurs: null })),
      h('div', { class: 'field zone-shade' }, h('label', { for: 'zc-shade' }, 'Shading strength'),
        h('input', { type: 'range', id: 'zc-shade', min: 10, max: 80, step: 2, value: Math.round(zoneOpacity() * 100), onchange: (e) => saveMapStyle({ opacity: Number(e.target.value) / 100 }) }),
        h('div', { class: 'hint' }, 'Lighter lets the floorplan show through; stronger makes the zones stand out.')));
  }
  // Find an item: search marker titles, notes and categories.
  function mapSearchCard() {
    const m = mapState();
    const q = m.query.trim().toLowerCase();
    const hits = q ? state.data.map_markers.filter((mk) => { const c = catById(mk.category_id); return `${mk.title} ${mk.note} ${c ? c.name : ''}`.toLowerCase().includes(q); }) : [];
    const input = h('input', { class: 'search', type: 'search', id: 'map-search', placeholder: 'Find an item, e.g. plunger', value: m.query, 'aria-label': 'Find an item on the map',
      oninput: (e) => { m.query = e.target.value; render(); } });
    return h('div', { class: 'card map-search' }, input,
      q ? (hits.length ? h('div', { class: 'map-hits' }, hits.map((mk) => {
        const c = catById(mk.category_id);
        return h('button', { type: 'button', class: 'map-catrow', onclick: () => showMarker(mk) },
          iconSvg(c, 24, mk.locked), h('span', { class: 'grow' }, h('strong', {}, mk.title || (c && c.name)), mk.note ? h('span', { class: 'muted small' }, ' · ' + mk.note) : null));
      })) : h('div', { class: 'muted small' }, 'Nothing on the map matches.')) : null);
  }
  function showMarker(mk) {
    const m = mapState();
    const c = catById(mk.category_id);
    if (c) { m.layers[c.grp] = true; if (m.cats && !m.cats.includes(c.id)) m.cats.push(c.id); }
    m.selMarker = mk.id; m.sel = null;
    m.pendingFit = { x: mk.x - 70, y: mk.y - 50, w: 140, h: 100 };
    m.query = '';
    render();
    requestAnimationFrame(() => { const b = document.querySelector('.map-box'); if (b) b.scrollIntoView({ block: 'start', behavior: 'smooth' }); });
  }
  async function importMapFile(input) {
    const f = input.files && input.files[0];
    if (!f) return;
    let p;
    try { p = JSON.parse(await f.text()); } catch { toast("That file isn't a site map."); return; }
    if (!p || p.format !== 'koinos-site-map') { toast("That file isn't a Koinos site map."); return; }
    const m = mapState();
    const reset = !m.data || confirm('Replace the map. Keep the area names, teams and merges already set on it?\n\nOK = keep them · Cancel = use the ones in the file') === false;
    toast('Uploading the map…', 8000);
    const { error } = await sb.rpc('import_site_map', { p, p_reset_areas: !!reset && !!m.data });
    if (error) { toast(friendlyError(error)); return; }
    await refreshTable('map_areas');
    m.checked = false; m.vb = null;
    await ensureSiteMap(true);
    toast('Site map loaded');
  }
  function importCard() {
    return h('div', { class: 'card' },
      h('strong', {}, mapState().data ? 'Replace the map file' : 'Load the site map'),
      h('p', { class: 'hint' }, 'Pick the site map file (koinos-site-map.json). It goes into the database for approved team members only. Never post it anywhere public.'),
      h('input', { type: 'file', accept: '.json,application/json', onchange: (e) => importMapFile(e.target) }));
  }

  // ---- Saved views: a named set-up of the map (zoom, layers, whose exit routes,
  // which markers) that admins save and SOPs show. #/map/<view id> opens one.
  function applyMapView(v) {
    const m = mapState(), st = v.settings || {};
    m.layers = Object.assign(Object.fromEntries(MAP_LAYERS.map(([k]) => [k, k !== 'altpaths'])), st.layers || {});
    m.pathTeam = st.pathTeam || '';
    m.cats = Array.isArray(st.cats) ? st.cats.filter((id) => catById(id)) : null;
    m.sel = null; m.selMarker = null; m.mode = null;
    m.activeView = v.id;
    m.pendingFit = st.vb || null;
  }
  const currentViewSettings = (cats) => { const m = mapState(); return { vb: m.vb, layers: Object.assign({}, m.layers), pathTeam: m.pathTeam || null, cats: cats || null }; };
  // The marker categories a saved view shows: those in the groups that are on.
  function catsField(current) {
    const m = mapState();
    return catsSorted().filter((c) => m.layers[c.grp]).map((c) => ({ name: 'c_' + c.id, type: 'checkbox', label: c.name, default: !current || current.includes(c.id) }));
  }
  const catsFrom = (vals) => {
    const all = Object.keys(vals).filter((k) => k.startsWith('c_'));
    const picked = all.filter((k) => vals[k]).map((k) => k.slice(2));
    return picked.length === all.length ? null : picked;
  };
  function saveMapView(existing) {
    const m = mapState();
    const kf = catsField(existing ? (existing.settings || {}).cats : m.cats);
    openForm({
      title: existing ? 'Update saved view' : 'Save this view',
      intro: existing ? 'Saves the map as it is on screen now (zoom, layers and exit routes) under this view. SOPs showing it update too.'
        : 'Saves the map as it is on screen now: the zoom, the layers that are on, and whose exit routes. Use it in an SOP with the editor\'s Map view button.',
      fields: [{ name: 'name', label: 'Name', placeholder: 'e.g. Fire: extinguishers & exits' },
        ...(kf.length ? [{ name: 'k_hint', type: 'custom', label: 'Markers to show', build: () => ({ get: () => null }) }] : []), ...kf],
      values: { name: existing ? existing.name : '' },
      onSubmit: async (v) => {
        const name = String(v.name || '').trim().slice(0, 80);
        if (!name) throw new Error('Give the view a name.');
        delete v.k_hint;
        const settings = currentViewSettings(catsFrom(v));
        const res = existing
          ? await sb.from('map_views').update({ name, settings }).eq('id', existing.id).select().single()
          : await sb.from('map_views').insert({ name, settings, sort_order: state.data.map_views.length }).select().single();
        if (res.error) throw res.error;
        await refreshTable('map_views');
        m.activeView = res.data.id;
        m.cats = settings.cats;
        toast(existing ? 'View updated' : 'View saved');
        render();
      }
    });
  }
  async function deleteMapView(v) {
    if (!confirm(`Delete the saved view "${v.name}"? SOPs that show it will show nothing there (admins see a note).`)) return;
    const { error } = await sb.from('map_views').delete().eq('id', v.id);
    if (error) { toast(friendlyError(error)); return; }
    const m = mapState(); if (m.activeView === v.id) m.activeView = null;
    await refreshTable('map_views');
    if (route()[1] === v.id) location.hash = '#/map'; else render();
  }
  const mapViewsSorted = () => state.data.map_views.slice().sort((a, b) => (a.sort_order - b.sort_order) || a.name.localeCompare(b.name));
  function mapViewsCard() {
    const m = mapState();
    const views = mapViewsSorted();
    const active = mapViewById(m.activeView);
    if (!views.length && !isAdmin()) return null;
    return h('div', { class: 'card' },
      views.length ? h('select', { class: 'search', 'aria-label': 'Open a saved view', onchange: (e) => { const id = e.target.value; e.target.value = ''; if (id) location.hash = '#/map/' + id; } },
        h('option', { value: '' }, 'Open a saved view…'), views.map((v) => h('option', { value: v.id }, v.name))) : null,
      active ? h('div', { class: 'row map-active-view' },
        h('div', { class: 'grow' }, h('div', { class: 'muted small' }, 'Showing saved view'), h('strong', {}, active.name)),
        isAdmin() ? h('button', { class: 'btn small', onclick: () => saveMapView(active) }, 'Update') : null,
        isAdmin() ? h('button', { class: 'btn small danger', onclick: () => deleteMapView(active) }, 'Delete') : null) : null,
      m.cats ? h('div', { class: 'row map-active-view' },
        h('div', { class: 'grow muted small' }, 'Only some markers are shown: ' + (m.cats.map((id) => (catById(id) || {}).name).filter(Boolean).join(', ') || 'none')),
        h('button', { class: 'btn small', onclick: () => { m.cats = null; render(); } }, 'Show all')) : null,
      isAdmin() ? h('div', { class: 'actions' },
        h('button', { class: 'btn small primary', onclick: () => saveMapView(null) }, 'Save this view'),
        h('span', { class: 'muted small' }, 'Saved views can be shown in SOPs.')) : null);
  }
  // Pick a saved view to show in an SOP (from the SOP editor).
  function pickMapViewDialog() {
    return new Promise((resolve) => {
      let result = null;
      const dlg = h('dialog', { class: 'sop-picker' });
      const choose = (r) => { result = r; dlg.close(); };
      const views = mapViewsSorted();
      append(dlg, [
        h('div', { class: 'dlg-head' }, h('h2', {}, 'Show a map view'),
          h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('x'))),
        h('div', { class: 'dlg-body' },
          h('p', { class: 'muted small' }, 'Readers see this view of the site map in the SOP and tap it to open the Map tab on it, with Return to SOP. Changing the view on the Map tab (Update) changes it here too.'),
          views.length ? h('div', { class: 'sop-picker-list' }, views.map((v) => h('button', { type: 'button', class: 'sop-picker-item tc-red', onclick: () => choose({ id: v.id, title: v.name }) }, h('span', { class: 'grow' }, v.name))))
            : h('div', { class: 'sop-empty' }, 'No saved views yet. On the Map tab, set the map up the way you want it, then tap Save this view.')),
        h('div', { class: 'dlg-foot' }, h('div', { class: 'spacer' }), h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'))
      ]);
      dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
      document.body.append(dlg);
      dlg.showModal();
    });
  }
  // A saved view inside an SOP: a picture of the map; tap to open it on the Map tab.
  function sopMapFigure(id) {
    const v = mapViewById(id);
    if (!v) return isAdmin() ? h('div', { class: 'rt-img missing' }, 'A map view was here (it was deleted). Edit the SOP to remove or replace it.') : null;
    const m = mapState();
    if (!m.data) {
      ensureSiteMap();
      return h('div', { class: 'rt-img missing' }, m.checked && !m.loading ? 'The site map hasn\'t been loaded yet.' : 'Loading map…');
    }
    const st = v.settings || {};
    const vb = st.vb || m.data.views.ours;
    const o = { layers: Object.assign(Object.fromEntries(MAP_LAYERS.map(([k]) => [k, k !== 'altpaths'])), st.layers || {}), pathTeam: st.pathTeam || '', cats: Array.isArray(st.cats) ? st.cats : null, sel: null, selMarker: null, mode: null, vb };
    const svg = buildMapSvg(o);
    svg.setAttribute('viewBox', `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
    svg.setAttribute('width', Math.round(vb.w)); svg.setAttribute('height', Math.round(vb.h));
    svg.classList.add('static');
    drawMarkers(svg, vb.w / 560, o);
    return h('a', { class: 'rt-map', href: '#/map/' + v.id, 'aria-label': v.name + '. Open it on the Map tab' }, svg,
      h('span', { class: 'rt-map-cap' }, h('strong', {}, v.name), h('span', {}, 'Tap to open the map')));
  }

  function mapView(id) {
    const m = mapState();
    ensureSiteMap();
    // Opening #/map/<view id> sets the map up as that saved view (once per visit).
    if (id !== m.routeId && m.data) {
      m.routeId = id;
      const v = mapViewById(id);
      if (v) applyMapView(v); else if (!id) m.activeView = m.activeView || null;
    }
    if (m.error === 'missing') return { title: 'Site map', content: [h('div', { class: 'notice' }, 'The database needs updating for the site map (run supabase/schema.sql).')] };
    if (!m.data) {
      return { title: 'Site map', content: [
        m.loading || !m.checked ? h('div', { class: 'empty' }, h('div', { class: 'spinner' })) : empty("The site map hasn't been set up yet." + (isAdmin() ? '' : ' An admin loads it from this screen.'), 'shield'),
        isAdmin() && m.checked ? importCard() : null] };
    }
    const D = m.data, areas = mapAreas();
    const svg = buildMapSvg();
    const go = (rect) => { fitMap(svg, rect); };
    const teamBox = (id) => {
      const ps = areas.filter((a) => a.team_id === id && !a.out).flatMap((a) => a.poly);
      if (!ps.length) return D.views.ours;
      const xs = ps.map((p) => p[0]), ys = ps.map((p) => p[1]);
      return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    };
    mapGestures(svg, (e) => mapTap(svg, e));
    const zoomBtn = (label, f) => h('button', { type: 'button', 'aria-label': label === '+' ? 'Zoom in' : 'Zoom out', onclick: () => { const r = svg.getBoundingClientRect(); zoomMap(svg, f, r.left + r.width / 2, r.top + r.height / 2); } }, label);
    const box = h('div', { class: 'map-box' }, svg,
      h('div', { class: 'map-hud' },
        h('div', { class: 'map-compass', 'aria-label': 'North is to the ' + (D.north || 'top') }, 'N →'),
        zoomBtn('+', 0.7), zoomBtn('−', 1 / 0.7)),
      m.mode ? h('div', { class: 'map-banner' }, m.mode === 'add' ? 'Tap the map where it goes' : m.mode === 'move' ? 'Tap the new spot' : m.mode === 'label' ? 'Tap where the name should go' : 'Tap the area to merge in',
        h('button', { type: 'button', onclick: () => { m.mode = null; render(); } }, 'Cancel')) : null);
    // Set the view once the map is on screen (it needs its size), then draw markers at the right size.
    requestAnimationFrame(() => {
      if (!svg.isConnected) return;
      if (m.pendingFit) { const f = m.pendingFit; m.pendingFit = null; fitMap(svg, f); }
      else if (m.vb) mapViewBox(svg, m.vb); else go(D.views.ours);
    });

    const zoneOpts = [h('option', { value: '' }, 'Zoom to a zone or area…')];
    if (showZones()) zoneOpts.push(h('optgroup', { label: 'Team zones' }, teamsSorted().map((t) => h('option', { value: 'team:' + t.id }, t.name + ' zone'))));
    zoneOpts.push(h('optgroup', { label: 'Areas' }, (D.views.areas || []).map((v) => h('option', { value: 'area:' + v.id }, v.name))));
    const controls = h('div', { class: 'card map-controls' },
      h('div', { class: 'chips' },
        h('button', { class: 'chip', onclick: () => go(D.views.site) }, 'Whole site'),
        h('button', { class: 'chip', onclick: () => go(D.views.building) }, 'Building'),
        h('button', { class: 'chip', onclick: () => go(D.views.ours) }, 'Our space')),
      h('select', { class: 'search', 'aria-label': 'Zoom to a zone or area', onchange: (e) => {
        const v = e.target.value; e.target.value = '';
        if (v.startsWith('team:')) go(teamBox(v.slice(5)));
        else if (v.startsWith('area:')) { const a = (D.views.areas || []).find((x) => x.id === v.slice(5)); if (a) go(a.b); }
      } }, zoneOpts),
      showZones() ? h('select', { class: 'search', 'aria-label': 'Show exit routes for', onchange: (e) => { m.pathTeam = e.target.value; render(); } },
        h('option', { value: '' }, 'Exit routes for everyone'),
        teamsSorted().map((t) => h('option', { value: t.id, selected: m.pathTeam === t.id ? true : null }, 'Exit routes for ' + t.name))) : null,
      h('p', { class: 'hint' }, 'Drag to move, pinch or use + / − to zoom. Tap a room to see its exits.' + (isAdmin() ? ' Admins: tap a room to rename it, set its team or merge it.' : '')));

    const ret = state.returnTo;
    const back = ret ? h('button', { type: 'button', class: 'return-bar', onclick: () => returnToSop() },
      h('span', { class: 'rb-arrow', 'aria-hidden': 'true' }, '‹'), h('span', { class: 'grow' }, h('span', { class: 'small' }, 'Return to SOP'), h('strong', {}, ret.title))) : null;
    const content = [back, box, mapAreaPanel(areas), mapMarkerPanel(), mapSearchCard(), mapViewsCard(), controls];
    if (isAdmin()) {
      const a = m.add;
      if (!a.cat || !catById(a.cat)) a.cat = (catsSorted()[0] || {}).id || '';
      content.push(h('div', { class: 'section-title' }, 'Add a marker'),
        h('div', { class: 'card' },
          h('select', { class: 'search', id: 'map-add-cat', 'aria-label': 'Category', onchange: (e) => { a.cat = e.target.value; render(); } },
            MARKER_GROUPS.map(([g, label]) => h('optgroup', { label }, catsSorted().filter((c) => c.grp === g).map((c) => h('option', { value: c.id, selected: a.cat === c.id ? true : null }, c.name))))),
          h('input', { class: 'search', id: 'map-add-title', placeholder: 'Title, e.g. Plungers', value: a.title, maxlength: 80, oninput: (e) => { a.title = e.target.value; } }),
          h('input', { class: 'search', id: 'map-add-note', placeholder: 'Note (optional), e.g. Top shelf, left', value: a.note, maxlength: 200, oninput: (e) => { a.note = e.target.value; } }),
          h('label', { class: 'map-lock-check' }, h('input', { type: 'checkbox', id: 'map-add-locked', checked: a.locked ? true : null, onchange: (e) => { a.locked = e.target.checked; } }),
            iconSvg(catById(a.cat), 22, true), 'Locked / needs a key'),
          h('button', { class: 'btn primary block', onclick: () => startMapMode('add') }, 'Place on map')),
        h('div', { class: 'section-title' }, 'Marker categories'), categoriesCard());
      if (showZones()) content.push(h('div', { class: 'section-title' }, 'Zone colors'), zoneColorsCard());
    }
    content.push(h('div', { class: 'section-title' }, 'Layers'), mapLayersCard());
    if (isAdmin()) content.push(h('div', { class: 'section-title' }, 'Map file'), importCard());
    return { title: 'Site map', content };
  }

  function moreView() {
    const p = state.profile;
    const content = [
      h('div', { class: 'card' },
        h('div', { class: 'row' },
          h('div', { class: 'grow' },
            h('div', { class: 'title' }, h('strong', {}, p.full_name)),
            h('div', { class: 'muted small' }, p.email),
            myContact().phone ? h('div', { class: 'muted small' }, fmtPhone(myContact().phone)) : null,
            h('span', { class: 'badge' + (isAdmin() ? ' bolo' : '') }, ROLE_LABELS[role()] + (state.viewAsMember ? ' (preview)' : ''))),
          h('button', { class: 'btn small', onclick: () => editMyProfile() }, 'Edit profile')),
        profileIncomplete() ? h('p', { class: 'hint' }, 'Add your ' + missingParts().join(' and ') + ' so the team can reach and recognize you.') : null)
    ];

    if (isAdmin()) {
      const n = pendingCount();
      content.push(h('div', { class: 'list' },
        h('a', { class: 'list-item', href: '#/users' },
          h('div', { class: 'grow' }, h('div', { class: 'title' }, 'Manage users'),
            h('div', { class: 'sub' }, n ? `${n} waiting for approval` : 'Approve sign-ups and manage access')),
          n ? h('span', { class: 'badge urgent' }, n) : null,
          icon('chev')),
        h('a', { class: 'list-item', href: '#/assignments' },
          h('div', { class: 'grow' }, h('div', { class: 'title' }, 'Update assignments'),
            h('div', { class: 'sub' }, 'Fill Sunday posts by week of the month')),
          icon('chev')),
        h('a', { class: 'list-item', href: '#/attendance-setup' },
          h('div', { class: 'grow' }, h('div', { class: 'title' }, 'Attendance form'),
            h('div', { class: 'sub' }, 'Sections, services, secretary email, export')),
          icon('chev')),
        h('button', { class: 'list-item', onclick: editAppSettings },
          h('div', { class: 'grow' }, h('div', { class: 'title' }, 'App settings'),
            h('div', { class: 'sub' }, `Teams ${teamsEnabled() ? 'on' : 'off'} · Rally Location: ${teamWideRally() || 'not set'}`)),
          icon('chev')),
        teamsEnabled() ? h('a', { class: 'list-item', href: '#/teams' },
          h('div', { class: 'grow' }, h('div', { class: 'title' }, 'Manage teams'),
            h('div', { class: 'sub' }, 'Alpha, Bravo… leads, rally points, members')),
          icon('chev')) : null,
        h('a', { class: 'list-item', href: '#/activation' },
          h('div', { class: 'grow' }, h('div', { class: 'title' }, 'Team activation'),
            h('div', { class: 'sub' }, 'Activate the whole security team')),
          icon('chev'))));
    }
    if (isOfficeAdmin() || isAdmin()) {
      const n = bgFeature() ? state.data.roster.filter((r) => r.active && bgStatus(r) !== 'complete').length : 0;
      content.push(h('div', { class: 'list' + (isAdmin() ? ' list-tight' : '') },
        h('a', { class: 'list-item', href: '#/background' },
          h('div', { class: 'grow' }, h('div', { class: 'title' }, 'Background checks'),
            h('div', { class: 'sub' }, n ? `${n} not Complete yet` : 'Everyone on the team is Complete')),
          n && isOfficeAdmin() ? h('span', { class: 'badge caution' }, n) : null,
          icon('chev'))));
    }
    if (realAdmin()) {
      content.push(h('div', { class: 'card view-as-card' },
        h('div', { class: 'row' },
          h('div', { class: 'grow' }, h('strong', {}, 'View as member'),
            h('div', { class: 'muted small' }, state.viewAsMember ? 'On: you\'re seeing the app the way members do.' : 'See the app the way members do (this device only). Admin tools come back when you switch it off.')),
          h('button', { class: 'btn small' + (state.viewAsMember ? ' primary' : ''), onclick: () => setViewAsMember(!state.viewAsMember) }, state.viewAsMember ? 'Switch back' : 'Turn on'))));
    }

    if (!isStandalone()) {
      content.push(h('div', { class: 'section-title' }, 'Install on your phone'));
      content.push(h('div', { class: 'card' },
        state.installPrompt
          ? h('button', { class: 'btn primary block', onclick: async () => { const pr = state.installPrompt; state.installPrompt = null; pr.prompt(); await pr.userChoice; render(); } }, 'Install app')
          : isIOS()
            ? h('p', { class: 'body-text' }, 'In Safari, tap the Share button, then "Add to Home Screen".')
            : h('p', { class: 'body-text' }, 'Open your browser menu (⋮) and choose "Install app" or "Add to Home screen".')));
    }

    const mtc = myTeamCard();
    if (mtc) content.push(h('div', { class: 'section-title' }, 'Your team'), mtc);
    content.push(h('div', { class: 'section-title' }, 'Notifications'), notificationsCard());
    content.push(h('div', { class: 'section-title' }, 'App'));
    content.push(h('div', { class: 'list' },
      h('button', { class: 'list-item', onclick: changeMyPassword }, h('div', { class: 'grow title' }, 'Change password')),
      h('button', { class: 'list-item', onclick: () => refreshAll(true) }, h('div', { class: 'grow title' }, 'Refresh data')),
      h('button', { class: 'list-item', onclick: () => { if (confirm('Sign out of Koinos Security on this device?')) signOut(); } }, h('div', { class: 'grow title' }, 'Sign out'))));
    content.push(h('div', { class: 'section-title' }, 'App version'));
    content.push(h('div', { class: 'card' },
      h('div', { class: 'row' },
        h('div', { class: 'grow' }, h('strong', {}, `Version ${cfg.appVersion}`),
          h('div', { class: 'muted small' }, state.updateAvailable ? `Version ${state.updateAvailable} is available.` : state.updateCheckedAt ? 'Up to date (checked ' + relTime(new Date(state.updateCheckedAt).toISOString()) + ')' : '')),
        state.updateAvailable
          ? h('button', { class: 'btn small primary', onclick: (e) => applyUpdate(e.currentTarget) }, 'Update now')
          : h('button', { class: 'btn small', onclick: (e) => checkForUpdate({ manual: true, btn: e.currentTarget }) }, 'Check for updates')),
      h('p', { class: 'hint' }, 'Updates install by themselves. If the app still looks out of date, use Reset app: it clears the saved copy of the app on this device and reloads it. You stay signed in.'),
      h('button', { class: 'btn small', onclick: resetApp }, 'Reset app')));
    return { title: 'More', content };
  }

  function changeMyPassword() {
    openForm({
      title: 'Change password',
      fields: [
        { name: 'pw', label: 'New password', type: 'password', required: true, autocomplete: 'new-password', hint: `At least ${MIN_PASSWORD} characters.` },
        { name: 'pw2', label: 'Confirm new password', type: 'password', required: true, autocomplete: 'new-password' }
      ],
      onSubmit: async (v) => {
        if (v.pw.length < MIN_PASSWORD) throw new Error(`Password must be at least ${MIN_PASSWORD} characters.`);
        if (v.pw !== v.pw2) throw new Error("Passwords don't match.");
        const { error } = await sb.auth.updateUser({ password: v.pw });
        if (error) throw error;
        toast('Password changed');
      }
    });
  }

  // My phone and photo live on my roster entry once I'm linked, on my account until then.
  function myContact() {
    const r = myRoster();
    const p = state.profile || {};
    return r ? { phone: r.phone || '', photo_path: r.photo_path || null }
      : { phone: p.phone || '', photo_path: p.photo_path || null };
  }
  const profileFeature = () => !!state.profile && 'phone' in state.profile; // database updated?
  function missingParts() {
    const c = myContact();
    return [!c.phone && 'phone number', !c.photo_path && 'photo'].filter(Boolean);
  }
  const profileIncomplete = () => isMember() && profileFeature() && missingParts().length > 0;

  // Once per app launch or sign-in, until the profile is complete. Skippable.
  function maybePromptProfile() {
    if (state.profilePrompted || !profileIncomplete() || document.querySelector('dialog[open]')) return;
    state.profilePrompted = true;
    editMyProfile({ prompt: true });
  }

  function editMyProfile({ prompt = false } = {}) {
    const c = myContact();
    const canPhoto = profileFeature();
    const canDeclare = declFeature(state.profile);
    openForm({
      title: prompt ? 'Complete your profile' : 'Your profile',
      intro: prompt ? h('p', { class: 'body-text dlg-intro' }, 'Add your phone number and a photo so the team can reach you and recognize you. You can skip this for now and do it later under More → Edit profile.') : null,
      submitLabel: 'Save',
      cancelLabel: prompt ? 'Skip for now' : 'Cancel',
      values: { full_name: state.profile.full_name, phone: c.phone,
        ccw_declared: !!state.profile.ccw_declared, ccw_received_on: state.profile.ccw_received_on || '',
        medical_declared: !!state.profile.medical_declared, medical_quals: state.profile.medical_quals || '' },
      fields: [
        { name: 'full_name', label: 'Name', required: true, autocomplete: 'name' },
        canPhoto ? { name: 'phone', label: 'Phone', type: 'tel', inputmode: 'tel', autocomplete: 'tel', placeholder: '(555) 555-5555' } : null,
        canPhoto ? { name: 'photo', label: 'Photo', type: 'photo', currentUrl: c.photo_path ? state.photoUrls[c.photo_path] : null, hint: 'A clear photo of your face works best.' } : null,
        ...(canDeclare ? [
          { name: 'ccw_declared', label: 'I have a CCW qualification', type: 'checkbox', hint: prompt ? null : 'A team admin confirms this before it shows on the roster.' },
          { name: 'ccw_received_on', label: 'Date received (if known)', type: 'date', visible: (x) => x.ccw_declared },
          { name: 'medical_declared', label: 'I have medical training and can be a first responder for medical emergencies', type: 'checkbox' },
          { name: 'medical_quals', label: 'Qualifications / certifications', placeholder: 'e.g. RN, EMT, Nurse Practitioner, MD, CPR/AED', visible: (x) => x.medical_declared }
        ] : [])
      ].filter(Boolean),
      onSubmit: async (v, photo) => {
        if (v.full_name !== state.profile.full_name) {
          const { error } = await sb.rpc('update_my_name', { new_name: v.full_name });
          if (error) throw error;
          state.profile.full_name = v.full_name;
        }
        if (canPhoto) {
          let newPath = null;
          const setPhoto = !!(photo.file || photo.remove);
          if (photo.file) {
            const blob = await resizeImage(photo.file, 800);
            newPath = `self/${state.profile.id}/${crypto.randomUUID()}.jpg`;
            const { error } = await sb.storage.from('photos').upload(newPath, blob, { contentType: 'image/jpeg', upsert: false });
            if (error) throw error;
          }
          const { data: oldPath, error } = await sb.rpc('update_my_profile', { p_phone: v.phone || '', p_set_photo: setPhoto, p_photo_path: newPath });
          if (error) { removePhoto(newPath); throw error; }
          removePhoto(oldPath);
          state.profile.phone = v.phone || '';
          if (setPhoto) state.profile.photo_path = newPath;
        }
        if (canDeclare) {
          const pr = state.profile;
          const next = { ccw_declared: !!v.ccw_declared, ccw_received_on: v.ccw_declared ? (v.ccw_received_on || null) : null,
            medical_declared: !!v.medical_declared, medical_quals: v.medical_declared ? (v.medical_quals || '') : '' };
          if (next.medical_declared && !next.medical_quals) throw new Error('List your medical qualifications (e.g. RN, EMT), or untick the medical box.');
          if (next.ccw_declared !== !!pr.ccw_declared || (next.ccw_received_on || null) !== (pr.ccw_received_on || null)
              || next.medical_declared !== !!pr.medical_declared || next.medical_quals !== (pr.medical_quals || '')) {
            const { error } = await sb.rpc('update_my_qualifications', { p_ccw: next.ccw_declared, p_ccw_received_on: next.ccw_received_on, p_medical: next.medical_declared, p_medical_quals: next.medical_quals });
            if (error) throw error;
            Object.assign(pr, next);
          }
        }
        cacheSet('profile', state.profile);
        await Promise.all([refreshTable('roster'), refreshTable('profiles')]);
        await resolvePhotos();
        render();
        toast(profileIncomplete() ? 'Saved' : 'Profile complete — thanks!');
      }
    });
  }

  // What someone said about themselves (sign-up / Edit profile), for admins.
  const declFeature = (p) => !!p && 'ccw_declared' in p;
  function declaredBits(p) {
    if (!declFeature(p)) return [];
    const out = [];
    if (p.ccw_declared) out.push('CCW' + (p.ccw_received_on ? ` (received ${fmtDay(p.ccw_received_on)})` : ''));
    if (p.medical_declared) out.push('Medical' + (p.medical_quals ? `: ${p.medical_quals}` : ''));
    return out;
  }
  function declaredLine(p) {
    const bits = declaredBits(p);
    if (!bits.length) return null;
    const r = state.data.roster.find((x) => x.profile_id === p.id);
    return h('div', { class: 'declared small' }, h('span', { class: 'muted' }, 'Says: '), bits.join(' · '),
      r ? h('span', { class: 'muted' }, ` (on roster: ${[r.ccw_qualified ? 'CCW' : null, r.is_medical ? 'Medical' : null].filter(Boolean).join(', ') || 'neither yet'})`) : h('span', { class: 'muted' }, ' (not on the roster yet)'));
  }

  // Who has notifications on (admins; needs the 2.4.0 database update, and
  // shows nothing until it's run). Loaded each time Manage users opens.
  async function loadPushDevices() {
    const { data, error } = await sb.rpc('push_devices_summary');
    state.pushDevices = error ? null : new Map((data || []).map((r) => [r.profile_id, r]));
    render();
  }
  function pushLine(p) {
    if (!state.pushDevices || p.role === 'pending') return null;
    const d = state.pushDevices.get(p.id);
    return d
      ? h('div', { class: 'muted small' }, `🔔 Notifications on (${d.kinds.join(', ')}${d.devices > d.kinds.length ? `, ${d.devices} devices` : ''})`)
      : h('div', { class: 'small danger-text' }, '🔕 Notifications off: not getting alerts');
  }

  function usersView() {
    const me = state.profile.id;
    if (!state.pushDevicesAsked) { state.pushDevicesAsked = true; loadPushDevices(); }
    const groups = [
      ['pending', 'Waiting for approval'],
      ['member', 'Members'],
      ['admin', 'Admins'],
      ['superuser', 'Superusers']
    ];
    const content = [h('p', { class: 'muted small' },
      isSuper()
        ? 'As a superuser you can approve members and grant or remove admin access.'
        : 'As an admin you can approve new sign-ups and remove member access. Only a superuser can grant admin.')];

    for (const [r, label] of groups) {
      const people = state.data.profiles.filter((p) => p.role === r);
      if (!people.length && r !== 'pending') continue;
      content.push(h('div', { class: 'section-title' }, `${label} (${people.length})`));
      if (!people.length) { content.push(h('div', { class: 'card muted small' }, 'Nobody waiting.')); continue; }
      content.push(h('div', { class: 'list' }, people.map((p) => {
        const actions = [];
        if (p.id !== me && p.role !== 'superuser') {
          if (p.role === 'pending') actions.push(roleBtn(p, 'member', 'Approve', 'primary'));
          if (p.role === 'member') {
            if (isSuper()) actions.push(roleBtn(p, 'admin', 'Make admin'));
            actions.push(roleBtn(p, 'pending', 'Remove access', 'danger', `Remove ${p.full_name || p.email}'s access? They will no longer see any team information.`));
          }
          if (p.role === 'admin' && isSuper()) actions.push(roleBtn(p, 'member', 'Remove admin', 'danger', `Remove admin from ${p.full_name || p.email}? They will stay a member.`));
        }
        if (isSuper() && 'is_office_admin' in p && p.role !== 'pending') {
          actions.push(h('button', { class: 'btn small' + (p.is_office_admin ? ' danger' : ''), onclick: async (e) => {
            const on = !p.is_office_admin;
            if (!confirm(on ? `Make ${p.full_name || p.email} an Office Admin? They'll be able to see and set background checks.` : `Remove Office Admin from ${p.full_name || p.email}?`)) return;
            e.currentTarget.disabled = true;
            const { error } = await sb.rpc('set_office_admin', { target: p.id, p_on: on });
            if (error) { toast(friendlyError(error)); e.currentTarget.disabled = false; return; }
            if (p.id === state.profile.id) { state.profile.is_office_admin = on; cacheSet('profile', state.profile); await refreshTable('background_checks'); }
            await afterSave('profiles', `${p.full_name || p.email}: ${on ? 'Office Admin' : 'no longer Office Admin'}`);
          } }, p.is_office_admin ? 'Remove Office Admin' : 'Make Office Admin'));
        }
        return h('div', { class: 'user-row' },
          h('div', { class: 'who' },
            h('div', { class: 'title' }, h('strong', {}, p.full_name || '(no name yet)'), p.id === me ? ' (you)' : '',
              p.is_office_admin ? h('span', { class: 'badge inline info-badge' }, 'Office Admin') : null),
            h('div', { class: 'muted small' }, p.email),
            h('div', { class: 'muted small' }, 'Joined ' + relTime(p.created_at)),
            pushLine(p),
            declaredLine(p)),
          actions);
      })));
    }
    return { title: 'Manage users', back: '#/more', content };
  }

  function roleBtn(p, newRole, label, kind, confirmText) {
    return h('button', {
      class: 'btn small' + (kind ? ' ' + kind : ''),
      onclick: async (e) => {
        if (confirmText && !confirm(confirmText)) return;
        e.currentTarget.disabled = true;
        const { error } = await sb.rpc('set_user_role', { target: p.id, new_role: newRole });
        if (error) { toast(friendlyError(error)); e.currentTarget.disabled = false; return; }
        if (p.role === 'pending') { notifyServer(); refreshTable('roster'); refreshTable('posts'); } // approval may auto-link + welcome
        await afterSave('profiles', `${p.full_name || p.email}: ${ROLE_LABELS[newRole]}`);
      }
    }, label);
  }

  // ------------------------------------------------------------------
  // App updates. The app checks the server's version when it starts, when
  // it comes back to the screen, every 30 minutes and on "Check for
  // updates", and shows a banner with an Update button when it's newer.
  // ------------------------------------------------------------------
  async function serverVersion() {
    const res = await fetch('/config.js?check=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw new Error('Could not reach the server');
    const m = /appVersion\s*:\s*["']([^"']+)["']/.exec(await res.text());
    if (!m) throw new Error('Could not read the version');
    return m[1];
  }
  async function checkForUpdate({ manual = false, btn = null } = {}) {
    if (!navigator.onLine) { if (manual) toast("You're offline. Try again when you're connected."); return; }
    if (!manual && Date.now() - (state.updateCheckedAt || 0) < 60000) return;
    if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
    try {
      const v = await serverVersion();
      state.updateCheckedAt = Date.now();
      const newer = v !== cfg.appVersion ? v : null;
      if (newer !== (state.updateAvailable || null)) { state.updateAvailable = newer; render(); }
      else if (manual) render();
      if (manual) toast(newer ? `Version ${newer} is available. Tap Update now.` : `You're on the latest version (${cfg.appVersion}).`);
      // Let the browser fetch the new offline helper too.
      if (newer && 'serviceWorker' in navigator) navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => {});
    } catch (e) {
      if (manual) { toast(friendlyError(e)); if (btn) { btn.disabled = false; btn.textContent = 'Check for updates'; } }
    }
  }

  function updateBar() {
    if (!state.updateAvailable) return null;
    return h('div', { class: 'update-bar', role: 'status' },
      h('div', { class: 'grow' }, h('strong', {}, 'A new version of the app is available'), h('div', { class: 'small' }, `Version ${state.updateAvailable} (you have ${cfg.appVersion})`)),
      h('button', { class: 'btn small', onclick: (e) => applyUpdate(e.currentTarget) }, 'Update now'));
  }

  // Clears this device's saved copy of the app and loads the new one.
  // Sign-in, notifications and the offline data are kept.
  async function clearAppCache() {
    try {
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) {
          await reg.update().catch(() => {});
          const waiting = reg.waiting || reg.installing;
          if (waiting) waiting.postMessage({ type: 'skip-waiting' });
        }
      }
    } catch { /* keep going */ }
    try { if (window.caches) await Promise.all((await caches.keys()).map((k) => caches.delete(k))); } catch { /* keep going */ }
  }
  function reloadFresh() {
    sessionStorage.setItem('koinos:updatingFrom', cfg.appVersion);
    location.replace('/?v=' + Date.now() + location.hash);   // a new address, so nothing old can be reused
  }
  async function applyUpdate(btn) {
    if (document.querySelector('dialog[open]') && !confirm('Update now? Anything you haven\'t saved in the open window will be lost.')) return;
    if (btn) { btn.disabled = true; btn.textContent = 'Updating…'; }
    await clearAppCache();
    reloadFresh();
  }
  async function resetApp() {
    if (!confirm('Reset the app on this device? It reloads a fresh copy of the app. You stay signed in, and nothing on the server changes.')) return;
    toast('Resetting…');
    await clearAppCache();
    // The offline copy of team data is re-downloaded on the next start.
    try { Object.keys(localStorage).filter((k) => k.startsWith(CP + 'data:')).forEach((k) => localStorage.removeItem(k)); } catch { /* ignore */ }
    reloadFresh();
  }
  // After an update: tidy the address bar, and say whether it worked.
  function afterUpdateLoad() {
    let from = null;
    try { from = sessionStorage.getItem('koinos:updatingFrom'); sessionStorage.removeItem('koinos:updatingFrom'); } catch { /* ignore */ }
    if (/[?&]v=\d+/.test(location.search)) history.replaceState(null, '', '/' + location.hash);
    if (from && from !== cfg.appVersion) setTimeout(() => toast(`Updated to version ${cfg.appVersion}`), 600);
    else if (from) setTimeout(() => checkForUpdate({}), 1500);
  }

  // ------------------------------------------------------------------
  // Render
  // ------------------------------------------------------------------
  function render() {
    const app = document.getElementById('app');
    let view;
    if (state.booting) return;
    if (!state.session) view = signInView();
    else if (state.profileError) view = errorView();
    else if (!state.profile) view = h('div', { class: 'splash' }, h('div', { class: 'spinner' }));
    else if (!state.profile.full_name) view = nameView();
    else if (!isMember()) view = pendingView();
    else view = mainView();
    if (view.className !== 'shell' && state.updateAvailable) view = h('div', {}, updateBar(), view);
    const act = document.activeElement;
    const keep = act && act.id && app.contains(act) ? { id: act.id, a: act.selectionStart, b: act.selectionEnd } : null;
    app.replaceChildren(view);
    if (keep) {
      const el = document.getElementById(keep.id);
      if (el) { el.focus({ preventScroll: true }); try { if (keep.a != null) el.setSelectionRange(keep.a, keep.b); } catch { /* not a text field */ } }
    }
  }

  // ------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------
  async function onSignedIn(session) {
    state.session = session;
    state.profile = null;
    state.profileError = null;
    render();
    await loadProfile();
    await enterApp();
  }

  async function boot() {
    state.lastSeenAlerts = Number(cacheGet('lastSeenAlerts')) || 0;
    state.lastSeenBoard = Number(cacheGet('lastSeenBoard')) || 0;
    state.sopTab = cacheGet('sopTab');
    if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'open' && e.data.hash) location.hash = e.data.hash;
      // The offline helper asks which version is running (old versions can't answer and get reloaded).
      if (e.data && e.data.type === 'version?' && e.ports && e.ports[0]) e.ports[0].postMessage({ version: cfg.appVersion });
    });
    afterUpdateLoad();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); state.installPrompt = e; });
    window.addEventListener('hashchange', () => {
      window.scrollTo(0, 0);
      render();
      if (state.pendingScroll != null) { const y = state.pendingScroll; state.pendingScroll = null; requestAnimationFrame(() => window.scrollTo(0, y)); }
    });
    window.addEventListener('online', () => { render(); if (isMember()) refreshAll(); checkForUpdate({}); });
    setTimeout(() => checkForUpdate({}), 4000);
    setInterval(() => checkForUpdate({}), 30 * 60000);
    window.addEventListener('offline', render);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') state.iconBadge = null;   // notifications may have changed it while away
      if (document.visibilityState === 'visible' && isMember()) { refreshAll(); setIconBadge(unseenAlerts() + unseenBoard() + myAskedShifts().length); }
      if (document.visibilityState === 'visible') checkForUpdate({});
    });

    const { data } = await sb.auth.getSession();
    state.booting = false;

    sb.auth.onAuthStateChange((event, session) => {
      // Defer: calling Supabase inside this callback can deadlock the client.
      setTimeout(() => {
        if (event === 'SIGNED_OUT') {
          if (state.session) signOut();
        } else if (session && (!state.session || state.session.user.id !== session.user.id)) {
          onSignedIn(session);
        } else if (session) {
          state.session = session;
        }
      }, 0);
    });

    if (data && data.session) await onSignedIn(data.session);
    else render();
  }

  boot();
})();
