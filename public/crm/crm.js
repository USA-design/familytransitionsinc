/* Family Transitions staff CRM (static page; all data comes from the AWS API after sign-in).
   Lead data is only ever inserted as text (never as HTML), so form input can't inject code. */
(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var DEMO = new URLSearchParams(location.search).has("demo");
  var REDIRECT = location.origin + location.pathname;
  var IDLE_MS = 30 * 60 * 1000; // automatic sign-out after 30 idle minutes
  var cfg = {}, conf = null, state = { pipe: "client", leads: [], view: "today", open: null, thread: null };
  var PIPE_NAMES = { client: "Clients & referrals", provider: "Providers", applicant: "Applicants" };
  var WON = { client: "Enrolled", provider: "Approved", applicant: "Hired" };
  var PARTNER_TYPES = ["School", "Social worker / DSS", "Probation / court", "Doctor / clinic", "Community services board", "Hospital", "Faith community", "Other agency", "Other"];

  // ---------- tiny DOM helper (text only) ----------
  function h(tag, attrs) {
    var el = document.createElement(tag);
    for (var k in attrs || {}) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "text") el.textContent = v;
      else if (k === "class") el.className = v;
      else if (k === "value") el.value = v;
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (var i = 2; i < arguments.length; i++) {
      [].concat(arguments[i]).forEach(function (c) { if (c != null && c !== false) el.appendChild(typeof c === "object" ? c : document.createTextNode(String(c))); });
    }
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
  function fmtPhone(p) { var d = String(p || "").replace(/\D/g, "").slice(-10); return d.length === 10 ? "(" + d.slice(0, 3) + ") " + d.slice(3, 6) + "-" + d.slice(6) : p || ""; }
  function ago(iso) {
    var m = (Date.now() - new Date(iso)) / 6e4;
    if (m < 60) return Math.max(1, Math.round(m)) + "m ago";
    if (m < 1440) return Math.round(m / 60) + "h ago";
    var d = Math.round(m / 1440); return d < 30 ? d + "d ago" : new Date(iso).toLocaleDateString();
  }
  function when(iso) { return new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); }
  function banner(text) { var b = $("#banner"); b.textContent = text || ""; b.hidden = !text; if (text) setTimeout(function () { if (b.textContent === text && !/set up yet|Demo/.test(text)) b.hidden = true; }, 8000); }
  function pipes() { return Object.keys(conf.pipelines); }

  // ---------- sign-in (Cognito hosted page, PKCE) ----------
  var tok = JSON.parse(sessionStorage.getItem("fti_tok") || "null");
  function b64url(buf) { return btoa(String.fromCharCode.apply(null, new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
  function rand() { var a = new Uint8Array(32); crypto.getRandomValues(a); return b64url(a); }
  function signIn() {
    var verifier = rand(), st = rand();
    sessionStorage.setItem("fti_pkce", JSON.stringify({ v: verifier, s: st, hash: location.hash }));
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)).then(function (d) {
      location.href = cfg.signInDomain + "/oauth2/authorize?" + new URLSearchParams({ response_type: "code", client_id: cfg.userPoolClientId,
        redirect_uri: REDIRECT, scope: "openid email", code_challenge_method: "S256", code_challenge: b64url(d), state: st });
    });
  }
  function tokenCall(params) {
    return fetch(cfg.signInDomain + "/oauth2/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(Object.assign({ client_id: cfg.userPoolClientId }, params)) })
      .then(function (r) { if (!r.ok) throw new Error("Sign-in failed. Please try again."); return r.json(); })
      .then(function (t) {
        tok = { id: t.id_token, refresh: t.refresh_token || (tok && tok.refresh), exp: Date.now() + (t.expires_in - 60) * 1000 };
        sessionStorage.setItem("fti_tok", JSON.stringify(tok)); return tok;
      });
  }
  function freshToken() {
    if (tok && tok.exp > Date.now()) return Promise.resolve(tok.id);
    if (tok && tok.refresh) return tokenCall({ grant_type: "refresh_token", refresh_token: tok.refresh }).then(function (t) { return t.id; }).catch(function () { signOut(true); throw new Error("Session expired."); });
    signOut(true); return Promise.reject(new Error("Not signed in."));
  }
  function signOut(local) {
    sessionStorage.removeItem("fti_tok"); tok = null;
    if (DEMO) { location.href = REDIRECT; return; }
    if (local) { showGate(); return; }
    location.href = cfg.signInDomain + "/logout?" + new URLSearchParams({ client_id: cfg.userPoolClientId, logout_uri: REDIRECT });
  }
  var idleT; function idle() { clearTimeout(idleT); idleT = setTimeout(function () { if (tok || DEMO) signOut(); }, IDLE_MS); }
  ["click", "keydown", "mousemove", "touchstart"].forEach(function (e) { document.addEventListener(e, idle, { passive: true }); });

  // ---------- API ----------
  function api(method, path, body) {
    if (DEMO) return demo(method, path, body);
    return freshToken().then(function (t) {
      return fetch(cfg.apiUrl + path, { method: method, headers: { authorization: "Bearer " + t, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (o) { if (!r.ok) throw new Error(o.error || o.message || "Request failed (" + r.status + ")"); return o; });
    });
  }
  function fail(el) { return function (e) { if (el) clear(el).appendChild(h("p", { class: "err", text: e.message })); else banner(e.message); }; }

  // ---------- navigation ----------
  function showGate(msg) {
    $$(".view").forEach(function (v) { v.hidden = true; });
    $(".tabs").hidden = true; $(".me").hidden = true; $("#gate").hidden = false;
    if (msg) $("#gate-msg").textContent = msg;
  }
  var LOADERS = { today: loadToday, leads: loadLeads, inbox: loadInbox, partners: loadPartners, reports: loadReports, website: loadWebsite, campaigns: setupCampaigns, team: loadTeam };
  function go(view, keepHash) {
    if (!LOADERS[view]) view = "today";
    state.view = view;
    $$(".tab").forEach(function (t) { t.classList.toggle("on", t.dataset.view === view); });
    $$(".view").forEach(function (v) { v.hidden = v.id !== "view-" + view; });
    if (!keepHash && !state.open) history.replaceState(null, "", location.pathname + location.search + "#" + view);
    LOADERS[view]();
  }
  function leadRow(l, right) {
    return h("button", { class: "rowlink", onclick: function () { openLead(l.id); } },
      h("span", {}, h("b", {}, l.name || "(no name)"), h("small", {}, [PIPE_NAMES[l.pipeline], l.service, l.leadSource].filter(Boolean).join(" · "))), right);
  }

  // ---------- today ----------
  function loadToday() {
    var root = clear($("#today")); root.appendChild(h("p", { class: "muted", text: "Loading…" }));
    api("GET", "/today" + ($("#mine").checked ? "?mine=1" : "")).then(function (t) {
      clear(root);
      $("#today-date").textContent = new Date().toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
      var card = function (title, list, cls, right, empty) {
        return h("div", { class: "tcard " + (list.length ? cls || "" : "") }, h("h3", {}, title, h("span", {}, String(list.length))),
          list.length ? list.slice(0, 25).map(function (l) { return leadRow(l, right(l)); }) : h("p", { class: "muted small", text: empty }));
      };
      root.append(
        card("New, not contacted yet", t.waiting, "hot", function (l) {
          var mins = (Date.now() - new Date(l.createdAt)) / 6e4; return h("span", { class: "age" + (mins > 60 ? " late" : "") }, ago(l.createdAt));
        }, "Everyone new has been contacted."),
        card("Follow-ups due", t.due, "", function (l) { return h("span", { class: "age" + (l.nextFollowUp < t.today ? " late" : "") }, l.nextFollowUp === t.today ? "Today" : new Date(l.nextFollowUp + "T12:00").toLocaleDateString([], { month: "short", day: "numeric" })); }, "No follow-ups due."),
        card("Unread texts", t.unread, "", function (l) { return h("span", { class: "age" }, l.lastSmsAt ? ago(l.lastSmsAt) : ""); }, "No unread texts."),
        card("Going quiet (no activity in 14+ days, no follow-up set)", t.stale, "", function (l) { return h("span", { class: "age" }, ago(l.updatedAt || l.createdAt)); }, "Nothing has gone quiet."));
      setUnread(t.unread.length);
    }).catch(fail(root));
  }
  function setUnread(n) { var b = $("#unread-n"); b.textContent = String(n); b.hidden = !n; }

  // ---------- leads board ----------
  function renderPipes() {
    var seg = clear($("#pipes"));
    if (pipes().indexOf(state.pipe) < 0) state.pipe = pipes()[0];
    pipes().forEach(function (p) {
      seg.appendChild(h("button", { role: "tab", class: p === state.pipe ? "on" : "", "aria-selected": p === state.pipe ? "true" : "false",
        onclick: function () { state.pipe = p; renderPipes(); loadLeads(); } }, PIPE_NAMES[p]));
    });
  }
  function loadLeads() {
    renderPipes();
    clear($("#board")).appendChild(h("p", { class: "muted", text: "Loading…" }));
    api("GET", "/leads?pipeline=" + state.pipe).then(function (o) { state.leads = o.leads; renderSources(); renderBoard(); }).catch(fail($("#board")));
  }
  function renderSources() {
    var sel = $("#src"), cur = sel.value, seen = {};
    state.leads.forEach(function (l) { if (l.leadSource) seen[l.leadSource] = 1; });
    clear(sel).appendChild(h("option", { value: "" }, "All sources"));
    Object.keys(seen).sort().forEach(function (s) { sel.appendChild(h("option", { value: s, selected: s === cur }, s)); });
  }
  function matches(l) {
    var q = $("#q").value.trim().toLowerCase(), src = $("#src").value;
    if (src && l.leadSource !== src) return false;
    if (!q) return true;
    var digits = q.replace(/\D/g, "");
    if (digits.length >= 3 && String(l.phone || "").replace(/\D/g, "").indexOf(digits) >= 0) return true;
    return [l.name, l.contactName, l.email, l.organization, l.service].join(" ").toLowerCase().indexOf(q) >= 0;
  }
  function renderBoard() {
    if (!conf.pipelines[state.pipe]) return;
    var board = clear($("#board")), statuses = conf.pipelines[state.pipe];
    statuses.forEach(function (st) {
      var items = state.leads.filter(function (l) { return l.status === st && matches(l); });
      var col = h("div", { class: "col", "data-status": st,
        ondragover: function (e) { e.preventDefault(); col.classList.add("over"); },
        ondragleave: function () { col.classList.remove("over"); },
        ondrop: function (e) { e.preventDefault(); col.classList.remove("over"); moveLead(e.dataTransfer.getData("text/plain"), st); } },
        h("div", { class: "col-h" }, st, h("span", {}, String(items.length))));
      if (!items.length) col.appendChild(h("div", { class: "empty", text: "No leads" }));
      items.forEach(function (l) {
        col.appendChild(h("button", { class: "card", draggable: "true", ondragstart: function (e) { e.dataTransfer.setData("text/plain", l.id); },
          onclick: function () { openLead(l.id); } },
          h("span", { class: "nm" }, l.unread ? h("span", { class: "dot", title: "New text reply" }) : null, l.name || "(no name)"),
          h("span", { class: "meta" }, [l.service, l.contactName && "via " + l.contactName].filter(Boolean).join(" · ")),
          h("span", { class: "meta" }, (l.leadSource || "Unknown source") + " · " + ago(l.createdAt) + (l.owner ? " · " + l.owner.split("@")[0] : ""))));
      });
      board.appendChild(col);
    });
  }
  function moveLead(id, status) {
    var l = state.leads.find(function (x) { return x.id === id; });
    if (!l || l.status === status) return;
    var old = l.status; l.status = status; renderBoard();
    api("PATCH", "/leads/" + id, { status: status }).catch(function (e) { l.status = old; renderBoard(); banner(e.message); });
  }

  // ---------- drawer ----------
  function openDrawer(title) { $("#drawer").hidden = false; $("#d-name").textContent = title; return clear($("#d-body")); }
  function closeDrawer() {
    $("#drawer").hidden = true; state.open = null;
    history.replaceState(null, "", location.pathname + location.search + "#" + state.view);
  }

  // ---------- lead detail ----------
  function openLead(id) {
    state.open = id; history.replaceState(null, "", location.pathname + location.search + "#lead/" + id);
    var body = openDrawer("Loading…");
    api("GET", "/leads/" + id).then(renderLead).catch(function (e) { $("#d-name").textContent = "Lead"; body.appendChild(h("p", { class: "err", text: e.message })); });
  }
  function afterLeadChange() { if (state.view === "leads") renderBoard(); if (state.view === "today") loadToday(); }

  function renderLead(o) {
    var l = o.lead, body = clear($("#d-body")), statuses = (conf.pipelines[l.pipeline] || [l.status]);
    $("#d-name").textContent = l.name || "(no name)";
    if (l.unread) api("PATCH", "/leads/" + l.id, { unread: false }).then(function () { l.unread = false; afterLeadChange(); }).catch(function () {});
    var refresh = function () { return api("GET", "/leads/" + l.id).then(renderLead); };
    var save = function (patch) {
      return api("PATCH", "/leads/" + l.id, patch).then(function (r) {
        Object.assign(l, r.lead); var i = state.leads.findIndex(function (x) { return x.id === l.id; });
        if (i >= 0) state.leads[i] = Object.assign(state.leads[i], r.lead); afterLeadChange(); return refresh();
      }).catch(function (e) { banner(e.message); });
    };

    body.appendChild(h("div", { class: "contact" },
      l.phone ? h("a", { href: "tel:" + l.phone }, "📞 " + fmtPhone(l.phone)) : null,
      l.email ? h("a", { href: "mailto:" + l.email }, "✉ " + l.email) : null,
      l.lastSmsAt ? h("a", { href: "#inbox", onclick: function (e) { e.preventDefault(); state.thread = l.id; closeDrawer(); go("inbox"); } }, "💬 Texts") : null));
    body.appendChild(h("div", {},
      h("span", { class: "tag " + (l.smsConsent ? "ok" : "no") }, l.smsConsent ? "Texts OK" : "No text consent"),
      o.smsOptedOut ? h("span", { class: "tag no" }, "Replied STOP") : null,
      h("span", { class: "tag " + (l.marketingConsent ? "ok" : "") }, l.marketingConsent ? "Marketing opt-in" : "No marketing"),
      h("span", { class: "tag" }, PIPE_NAMES[l.pipeline] + " · " + l.formLabel)));

    var status = h("select", { onchange: function () { save({ status: status.value }); } }, statuses.map(function (s) { return h("option", { selected: s === l.status }, s); }));
    var owner = h("input", { value: l.owner || "", placeholder: "Who's following up?", onchange: function () { save({ owner: owner.value.trim() }); } });
    var loc = h("select", { onchange: function () { save({ location: loc.value }); } },
      [["", "Not set"], ["north-chesterfield", "North Chesterfield"], ["petersburg", "Petersburg"]].map(function (x) { return h("option", { value: x[0], selected: (l.location || "") === x[0] }, x[1]); }));
    var fup = h("input", { type: "date", value: l.nextFollowUp || "", onchange: function () { save({ nextFollowUp: fup.value }); } });
    var mine = h("button", { class: "link dark", type: "button", onclick: function () { save({ owner: conf.me.email }); } }, "Assign to me");
    body.appendChild(h("div", { class: "grid2" }, h("label", {}, h("span", {}, "Stage"), status), h("label", {}, h("span", {}, "Owner ", l.owner === conf.me.email ? null : mine), owner),
      h("label", {}, "Office", loc), h("label", {}, "Next follow-up", fup)));
    if (l.pipeline === "client") {
      var org = h("input", { value: l.organization || "", placeholder: "School, agency, practice…", onchange: function () { save({ organization: org.value.trim() }); } });
      body.appendChild(h("label", {}, "Referring organization (partner)", org));
    }

    var kv = h("dl", { class: "kv" });
    var add = function (k, v) { if (v != null && v !== "" && !(Array.isArray(v) && !v.length)) { kv.appendChild(h("dt", {}, k)); kv.appendChild(h("dd", {}, Array.isArray(v) ? v.join(", ") : v === true ? "Yes" : v === false ? "No" : String(v))); } };
    add("Service", l.service); add("Referred by", l.contactName && [l.contactName, l.contactRole].filter(Boolean).join(", "));
    add("Heard about us", l.leadSource); add("Tracked channel", l.channel); add("Landing page", l.attribution && l.attribution.landing);
    add("Campaign", l.attribution && l.attribution.utm_campaign); add("Received", when(l.createdAt));
    add("First contact", l.lastContactAt && when(l.lastContactAt));
    var LABELS = { for_whom: "Quiz: who needs help", need: "Quiz: what would help", best_time: "Best time to call", own_rent: "Own or rent", household: "People in home", bedroom: "Private bedroom",
      license: "Driver's license", bg_ok: "Background check OK", experience: "Experience", why: "Why interested", days: "Tour days", time: "Tour time", availability: "Availability", credentials: "Credentials", city: "City", zip: "ZIP", position: "Position" };
    Object.keys(LABELS).forEach(function (k) { if (l.fields) add(LABELS[k], l.fields[k]); });
    body.appendChild(h("div", { class: "box" }, h("h3", {}, "Details"), kv,
      l.resumeKey ? h("button", { class: "btn line", onclick: function () { api("GET", "/leads/" + l.id + "/resume").then(function (r) { location.href = r.url; }).catch(fail()); } }, "Download resume") : null));

    // sequences
    var seqBox = h("div", { class: "box" }, h("h3", {}, "Sequences"));
    (o.enrollments || []).forEach(function (en) {
      seqBox.appendChild(h("div", { class: "actions" }, h("span", { class: "grow" }, en.seqName + " · ",
        h("span", { class: "tag " + (en.status === "active" ? "ok" : "") }, en.status === "active" ? "step " + (en.step + 1) + ", next " + when(en.nextAt) : en.status + (en.stopReason ? ": " + en.stopReason : ""))),
        en.status === "active" ? h("button", { class: "btn line", onclick: function () { api("POST", "/leads/" + l.id + "/sequence", { seqId: en.seqId, stop: true }).then(refresh).catch(fail()); } }, "Stop") : null));
    });
    var avail = (conf.sequences || []).filter(function (s) { return s.pipeline === l.pipeline && s.active; });
    if (avail.length) {
      var pick = h("select", {}, avail.map(function (s) { return h("option", { value: s.id }, s.name + (s.kind === "marketing" ? " (marketing)" : "")); }));
      seqBox.appendChild(h("div", { class: "actions" }, pick, h("button", { class: "btn", onclick: function () { api("POST", "/leads/" + l.id + "/sequence", { seqId: pick.value }).then(refresh).catch(fail()); } }, "Start")));
    } else seqBox.appendChild(h("p", { class: "muted small", text: "No active sequences for " + PIPE_NAMES[l.pipeline] + ". Admins can turn some on under Campaigns." }));
    body.appendChild(seqBox);

    // actions
    var panel = h("div", {}), tabs = h("div", { class: "acts" });
    var modes = { note: "Note", sms: "Text", email: "Email", review: "Ask for review" };
    var setMode = function (m) {
      Array.prototype.forEach.call(tabs.children, function (b) { b.classList.toggle("on", b.dataset.m === m); });
      clear(panel);
      var err = h("p", { class: "err" });
      if (m === "note") {
        var t = h("textarea", { rows: "3", placeholder: "Call notes, next steps…" });
        panel.append(t, h("div", { class: "actions" }, h("span", { class: "grow" }), h("button", { class: "btn", onclick: function () {
          api("POST", "/leads/" + l.id + "/notes", { text: t.value }).then(refresh).catch(function (e) { err.textContent = e.message; }); } }, "Save note")), err);
      } else if (m === "sms") {
        if (!conf.smsReady) { panel.append(h("p", { class: "muted", text: "Texting turns on once the Twilio account is connected." })); return; }
        var st = h("textarea", { rows: "3", maxlength: "640", placeholder: "Message" });
        var tpl = h("select", { onchange: function () { st.value = tpl.value; } }, h("option", { value: "" }, "Templates…"), conf.templates.sms.map(function (x) { return h("option", { value: x.text }, x.name); }));
        panel.append(tpl, st, h("p", { class: "muted small", text: "Don't include diagnoses or other health details in texts." }),
          h("div", { class: "actions" }, h("span", { class: "grow" }), h("button", { class: "btn", disabled: !l.phone || !l.smsConsent || o.smsOptedOut, onclick: function (e) {
            e.target.disabled = true; api("POST", "/leads/" + l.id + "/sms", { text: st.value }).then(refresh).catch(function (x) { err.textContent = x.message; e.target.disabled = false; }); } }, "Send text")), err);
      } else if (m === "email") {
        var sub = h("input", { placeholder: "Subject" }), em = h("textarea", { rows: "6", placeholder: "Hi {first_name}," });
        panel.append(sub, em, h("p", { class: "muted small", text: "Regular email isn't encrypted end to end: keep health details out of it." }),
          h("div", { class: "actions" }, h("span", { class: "grow" }), h("button", { class: "btn", disabled: !l.email, onclick: function (e) {
            e.target.disabled = true; api("POST", "/leads/" + l.id + "/email", { subject: sub.value, text: em.value }).then(refresh).catch(function (x) { err.textContent = x.message; e.target.disabled = false; }); } }, "Send email")), err);
      } else {
        panel.append(h("p", { class: "muted", text: "Sends a short thank-you with the Google review link for this lead's office" + (l.reviewRequestedAt ? ". Last asked " + when(l.reviewRequestedAt) + "." : ".") }),
          h("div", { class: "actions" }, h("span", { class: "grow" }),
            h("button", { class: "btn line", disabled: !l.email, onclick: function () { api("POST", "/leads/" + l.id + "/review", { channel: "email" }).then(refresh).catch(function (x) { err.textContent = x.message; }); } }, "By email"),
            h("button", { class: "btn", disabled: !l.phone || !l.smsConsent || !conf.smsReady, onclick: function () { api("POST", "/leads/" + l.id + "/review", { channel: "sms" }).then(refresh).catch(function (x) { err.textContent = x.message; }); } }, "By text")), err);
      }
    };
    Object.keys(modes).forEach(function (m) { tabs.appendChild(h("button", { "data-m": m, onclick: function () { setMode(m); } }, modes[m])); });
    body.appendChild(h("div", { class: "box" }, tabs, panel)); setMode("note");

    var KIND = { created: "Lead created", note: "Note", status: "Stage changed", owner: "Assigned", sms_out: "Text sent", sms_in: "Text received", email_out: "Email sent",
      review: "Review request", campaign: "Campaign", unsubscribe: "Unsubscribed", sequence: "Sequence", missed_call: "Missed call" };
    body.appendChild(h("div", { class: "box" }, h("h3", {}, "Activity"), h("ul", { class: "timeline" }, o.activity.map(function (a) {
      return h("li", { class: a.kind }, h("div", { class: "when" }, (KIND[a.kind] || a.kind) + " · " + a.by + " · " + when(a.at)), h("div", { class: "txt" }, a.text));
    }))));
  }

  // ---------- inbox ----------
  function loadInbox() {
    var list = clear($("#threads")); list.appendChild(h("p", { class: "muted pad", text: "Loading…" }));
    api("GET", "/inbox").then(function (o) {
      clear(list);
      setUnread(o.threads.filter(function (t) { return t.unread; }).length);
      if (!o.threads.length) list.appendChild(h("p", { class: "muted pad", text: "No text conversations yet." }));
      if (!state.thread && o.threads[0]) state.thread = o.threads[0].id;
      o.threads.forEach(function (t) {
        list.appendChild(h("button", { class: "th" + (t.unread ? " unread" : "") + (state.thread === t.id ? " on" : ""), onclick: function () { state.thread = t.id; loadInbox(); } },
          h("div", { class: "top1" }, h("b", {}, t.unread ? "● " : "", t.name || fmtPhone(t.phone)), h("span", { class: "when" }, ago(t.lastSmsAt))),
          h("div", { class: "pv" }, (t.lastSmsDir === "out" ? "You: " : "") + (t.lastSmsText || ""))));
      });
      if (state.thread) openThread(state.thread);
    }).catch(fail(list));
  }
  function openThread(id) {
    var pane = clear($("#thread"));
    api("GET", "/leads/" + id).then(function (o) {
      var l = o.lead;
      if (l.unread) api("PATCH", "/leads/" + id, { unread: false }).then(function () { var el = $(".th.on"); if (el) el.classList.remove("unread"); }).catch(function () {});
      pane.appendChild(h("div", { class: "thread-h" }, h("div", {}, h("b", {}, l.name), h("div", { class: "muted small" }, fmtPhone(l.phone) + " · " + PIPE_NAMES[l.pipeline] + " · " + l.status)),
        h("button", { class: "btn line", onclick: function () { openLead(id); } }, "Open lead")));
      var msgs = h("div", { class: "msgs" });
      o.activity.slice().reverse().forEach(function (a) {
        if (a.kind === "sms_in") msgs.appendChild(h("div", { class: "msg in" }, a.text, h("span", { class: "t" }, when(a.at))));
        else if (a.kind === "sms_out" || (a.sid && /campaign|sequence|review/.test(a.kind))) msgs.appendChild(h("div", { class: "msg out" }, a.text, h("span", { class: "t" }, a.by + " · " + when(a.at))));
        else if (a.kind === "missed_call") msgs.appendChild(h("div", { class: "msg sys" }, "📞 Missed call · " + when(a.at)));
      });
      pane.appendChild(msgs);
      var err = h("p", { class: "err pad" });
      if (!conf.smsReady) pane.appendChild(h("p", { class: "muted pad", text: "Texting turns on once the Twilio account is connected." }));
      else if (o.smsOptedOut) pane.appendChild(h("p", { class: "muted pad", text: "This number replied STOP. They need to text START before you can text them again." }));
      else if (!l.smsConsent) pane.appendChild(h("p", { class: "muted pad", text: "No text consent yet (missed call). Call them back, or wait for them to reply to the automatic text." }));
      else {
        var ta = h("textarea", { rows: "2", maxlength: "640", placeholder: "Reply… (no health details)" });
        var send = function () { if (!ta.value.trim()) return; ta.disabled = true;
          api("POST", "/leads/" + id + "/sms", { text: ta.value }).then(function () { loadInbox(); }).catch(function (e) { err.textContent = e.message; ta.disabled = false; }); };
        ta.addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
        pane.append(h("div", { class: "reply" }, ta, h("button", { class: "btn", onclick: send }, "Send")), err);
        setTimeout(function () { ta.focus(); }, 0);
      }
      msgs.scrollTop = msgs.scrollHeight;
    }).catch(fail(pane));
  }

  // ---------- partners ----------
  var partnerCache = [];
  function loadPartners() {
    var root = clear($("#partners")); root.appendChild(h("p", { class: "muted", text: "Loading…" }));
    api("GET", "/partners").then(function (o) { partnerCache = o.partners; renderPartners(); }).catch(fail(root));
  }
  function renderPartners() {
    var root = clear($("#partners")), q = $("#pq").value.trim().toLowerCase();
    var list = partnerCache.filter(function (p) { return !q || (p.name + " " + (p.type || "") + " " + p.contacts.map(function (c) { return c.name; }).join(" ")).toLowerCase().indexOf(q) >= 0; });
    if (!list.length) { root.appendChild(h("p", { class: "muted", text: partnerCache.length ? "No matches." : "No partners yet. They appear automatically when a referral names an organization, or add one for outreach." })); return; }
    root.appendChild(h("table", { class: "t" }, h("thead", {}, h("tr", {}, h("th", {}, "Partner"), h("th", {}, "Type"), h("th", { class: "n" }, "Referrals"), h("th", { class: "n" }, "Enrolled"), h("th", {}, "Last referral"), h("th", {}, "Contacts"))),
      h("tbody", {}, list.map(function (p) {
        return h("tr", { class: "click", onclick: function () { openPartner(p.key); } }, h("td", {}, h("b", {}, p.name)), h("td", {}, p.type || "—"), h("td", { class: "n" }, String(p.referrals)),
          h("td", { class: "n" }, String(p.enrolled)), h("td", {}, p.lastReferralAt ? ago(p.lastReferralAt) : "—"), h("td", {}, p.contacts.map(function (c) { return c.name; }).join(", ") || "—"));
      }))));
  }
  function openPartner(key) {
    var body = openDrawer("Loading…");
    var p0 = partnerCache.find(function (x) { return x.key === key; }) || { contacts: [] };
    var load = key === "new" ? Promise.resolve({ partner: { key: "new", name: "" }, leads: [] }) : api("GET", "/partners/" + encodeURIComponent(key));
    load.then(function (o) {
      var p = o.partner; $("#d-name").textContent = p.name || "New partner";
      var f = { name: h("input", { value: p.name || "" }), type: h("select", {}, h("option", { value: "" }, "Choose…"), PARTNER_TYPES.map(function (t) { return h("option", { selected: t === p.type }, t); })),
        phone: h("input", { value: p.phone ? fmtPhone(p.phone) : "", type: "tel" }), email: h("input", { value: p.email || "", type: "email" }),
        owner: h("input", { value: p.owner || "", placeholder: "Who keeps in touch?" }), notes: h("textarea", { rows: "4", placeholder: "Relationship notes, best contact, last visit…" }) };
      f.notes.value = p.notes || "";
      var err = h("p", { class: "err" });
      body.append(h("div", { class: "box" }, h("label", {}, "Name", f.name), h("div", { class: "grid2" }, h("label", {}, "Type", f.type), h("label", {}, "Relationship owner", f.owner),
        h("label", {}, "Main phone", f.phone), h("label", {}, "Main email", f.email)), h("label", {}, "Notes", f.notes),
        h("div", { class: "actions" }, h("span", { class: "grow" }), h("button", { class: "btn", onclick: function () {
          api("PUT", "/partners/" + encodeURIComponent(key), { name: f.name.value, type: f.type.value, phone: f.phone.value, email: f.email.value, owner: f.owner.value, notes: f.notes.value })
            .then(function (r) { closeDrawer(); loadPartners(); banner("Saved " + r.partner.name + "."); }).catch(function (e) { err.textContent = e.message; }); } }, "Save")), err));
      if (p0.contacts.length) body.appendChild(h("div", { class: "box" }, h("h3", {}, "People who referred"), h("ul", { class: "timeline" }, p0.contacts.map(function (c) {
        return h("li", {}, h("b", {}, c.name), c.role ? " · " + c.role : "", h("div", { class: "muted small" }, [c.phone && fmtPhone(c.phone), c.email].filter(Boolean).join(" · ")));
      }))));
      if (o.leads.length) body.appendChild(h("div", { class: "box" }, h("h3", {}, "Referrals (" + o.leads.length + ")"), o.leads.map(function (l) { return leadRow(l, h("span", { class: "tag " + (l.status === "Enrolled" ? "ok" : "") }, l.status)); })));
    }).catch(fail(body));
  }

  // ---------- reports ----------
  function loadReports() {
    var root = clear($("#reports")); root.appendChild(h("p", { class: "muted", text: "Loading…" }));
    api("GET", "/reports?days=" + $("#days").value).then(function (r) {
      clear(root);
      var m = r.medianMinutesToContact;
      root.appendChild(h("div", { class: "kpis" },
        h("div", { class: "kpi" }, h("b", {}, String(r.total)), h("span", {}, "New leads")),
        h("div", { class: "kpi" }, h("b", {}, m == null ? "—" : m < 60 ? m + "m" : Math.round(m / 60) + "h"), h("span", {}, "Median time to first contact")),
        Object.keys(r.statusByPipeline).map(function (p) {
          var sp = r.statusByPipeline[p] || {}, n = r.byPipeline[p] || 0;
          return h("div", { class: "kpi" }, h("b", {}, String(n)), h("span", {}, PIPE_NAMES[p] + " · " + (sp[WON[p]] || 0) + " " + WON[p].toLowerCase()));
        })));
      var weeks = Object.keys(r.byWeek).sort(), max = Math.max.apply(null, weeks.map(function (w) { return r.byWeek[w]; }).concat(1));
      var chart = h("div", { class: "chart", role: "img", "aria-label": "Leads per week" });
      weeks.forEach(function (w) {
        var b = h("div", { class: "b", tabindex: "0" }, h("span", { class: "tip" }, "Week of " + new Date(w + "T12:00").toLocaleDateString([], { month: "short", day: "numeric" }) + ": " + r.byWeek[w] + " leads"));
        b.style.height = (r.byWeek[w] / max * 100) + "%"; chart.appendChild(b);
      });
      var axis = h("div", { class: "axis" }, h("span", {}, weeks[0] ? new Date(weeks[0] + "T12:00").toLocaleDateString() : ""), h("span", {}, "peak " + max + "/week"), h("span", {}, weeks.length ? new Date(weeks[weeks.length - 1] + "T12:00").toLocaleDateString() : ""));
      var srcRows = Object.keys(r.bySource).sort(function (a, b) { return r.bySource[b].leads - r.bySource[a].leads; });
      var smax = Math.max.apply(null, srcRows.map(function (s) { return r.bySource[s].leads; }).concat(1));
      var srcTable = h("table", { class: "t" }, h("thead", {}, h("tr", {}, h("th", {}, "How they heard about us"), h("th", { class: "n" }, "Leads"), h("th", {}, ""), h("th", { class: "n" }, "Converted"), h("th", { class: "n" }, "Rate"))),
        h("tbody", {}, srcRows.map(function (s) {
          var x = r.bySource[s], mt = h("i"); mt.style.width = (x.leads / smax * 100) + "%";
          return h("tr", {}, h("td", {}, s), h("td", { class: "n" }, String(x.leads)), h("td", {}, h("div", { class: "meter" }, mt)), h("td", { class: "n" }, String(x.won)), h("td", { class: "n" }, Math.round(x.won / x.leads * 100) + "%"));
        })));
      var table = function (title, obj) {
        var keys = Object.keys(obj).sort(function (a, b) { return obj[b] - obj[a]; });
        return h("div", { class: "panel" }, h("h3", {}, title), h("table", { class: "t" }, h("tbody", {}, keys.map(function (k) { return h("tr", {}, h("td", {}, k), h("td", { class: "n" }, String(obj[k]))); }))));
      };
      root.appendChild(h("div", { class: "rgrid" },
        h("div", { class: "panel" }, h("h3", {}, "Leads per week"), chart, axis),
        h("div", { class: "panel" }, h("h3", {}, "Lead sources"), srcTable),
        table("Tracked channel (website visits)", r.byChannel), table("By form", r.byForm),
        Object.keys(r.statusByPipeline).map(function (p) { return table(PIPE_NAMES[p] + " by stage", r.statusByPipeline[p]); })));
    }).catch(fail(root));
  }


  // ---------- website (Google Search Console) ----------
  var wdays = 28;
  function fmtN(n) { return n >= 10000 ? (n / 1000).toFixed(n >= 100000 ? 0 : 1) + "k" : Math.round(n).toLocaleString(); }
  function pct(x) { return (x * 100).toFixed(1) + "%"; }
  function change(cur, prev, lowerIsBetter, asPoints) {
    if (prev == null || cur == null || (!prev && !asPoints)) return h("span", { class: "chg flat" }, "no earlier data");
    var d = asPoints ? cur - prev : (cur - prev) / prev, good = lowerIsBetter ? d < 0 : d > 0;
    if (Math.abs(d) < (asPoints ? 0.05 : 0.005)) return h("span", { class: "chg flat" }, "about the same");
    var txt = asPoints ? (d > 0 ? "▲ " : "▼ ") + Math.abs(d).toFixed(1) : (d > 0 ? "▲ " : "▼ ") + Math.round(Math.abs(d) * 100) + "%";
    return h("span", { class: "chg " + (good ? "up" : "down") }, txt + " vs previous " + wdays + " days");
  }
  function loadWebsite() {
    var root = clear($("#website")); root.appendChild(h("p", { class: "muted", text: "Loading Google data…" }));
    $$("#wdays button").forEach(function (b) { b.classList.toggle("on", Number(b.dataset.d) === wdays); });
    api("GET", "/website?days=" + wdays).then(function (w) {
      clear(root);
      if (!w.connected) { root.appendChild(websiteSetup(w)); return; }
      var fmtD = function (s) { return new Date(s + "T12:00").toLocaleDateString([], { month: "short", day: "numeric" }); };
      var bars = function (label, rows, val, tip) {
        var max = Math.max.apply(null, rows.map(val).concat(1)), chart = h("div", { class: "chart", role: "img", "aria-label": label });
        rows.forEach(function (d) { var b = h("div", { class: "b", tabindex: "0" }, h("span", { class: "tip" }, tip(d))); b.style.height = (val(d) / max * 100) + "%"; chart.appendChild(b); });
        return h("div", { class: "panel wide" }, h("h3", {}, label), chart, h("div", { class: "axis" }, h("span", {}, rows[0] ? fmtD(rows[0].date) : ""), h("span", {}, "peak " + fmtN(max) + "/day"), h("span", {}, rows.length ? fmtD(rows[rows.length - 1].date) : "")));
      };
      var section = function (title, sub) { return h("div", { class: "bar wsec" }, h("h2", {}, title), h("span", { class: "muted small" }, sub)); };
      var problem = function (msg) { return h("div", { class: "panel narrow" }, h("p", { class: "err", text: msg }), h("p", { class: "muted small", text: "The CRM's Google account: " + w.serviceAccount })); };

      // Visitors (Google Analytics)
      root.appendChild(section("Visitors", "Google Analytics · every visit, from any source"));
      if (w.analytics.problem) root.appendChild(problem(w.analytics.problem));
      else {
        var a = w.analytics.data, T = a.totals || { sessions: 0, users: 0, engagementRate: 0, avgSeconds: 0 }, P = a.previousTotals;
        var conv = T.sessions ? w.leads.total / T.sessions : 0;
        root.appendChild(h("div", { class: "kpis" },
          h("div", { class: "kpi" }, h("b", {}, fmtN(T.sessions)), h("span", {}, "Visits"), change(T.sessions, P && P.sessions)),
          h("div", { class: "kpi" }, h("b", {}, fmtN(T.users)), h("span", {}, "Visitors"), change(T.users, P && P.users)),
          h("div", { class: "kpi" }, h("b", {}, String(w.leads.total)), h("span", {}, "Website leads (CRM)")),
          h("div", { class: "kpi" }, h("b", {}, pct(conv)), h("span", {}, "Visits that became leads")),
          h("div", { class: "kpi" }, h("b", {}, pct(T.engagementRate)), h("span", {}, "Engaged visits"), change(T.engagementRate * 100, P ? P.engagementRate * 100 : null, false, true)),
          h("div", { class: "kpi" }, h("b", {}, fmtN(a.aiSessions)), h("span", {}, "Visits from AI assistants"))));
        var landTbl = h("table", { class: "t" }, h("thead", {}, h("tr", {}, h("th", {}, "Landing page"), h("th", { class: "n" }, "Visits"), h("th", { class: "n" }, "Engaged"), h("th", { class: "n" }, "Leads"), h("th", { class: "n" }, "Lead rate"))),
          h("tbody", {}, a.landing.map(function (x) { var n = w.leads.byLanding[x.key] || 0; return h("tr", {}, h("td", { class: "q" }, x.key || "(not set)"), h("td", { class: "n" }, fmtN(x.sessions)), h("td", { class: "n" }, pct(x.engagementRate)), h("td", { class: "n" }, String(n)), h("td", { class: "n" }, x.sessions ? pct(n / x.sessions) : "—")); })));
        var simple = function (title, rows, label, f) { return h("div", { class: "panel" }, h("h3", {}, title), rows.length ? h("table", { class: "t" }, h("thead", {}, h("tr", {}, h("th", {}, label), h("th", { class: "n" }, "Visits"))),
          h("tbody", {}, rows.map(function (x) { return h("tr", {}, h("td", {}, f ? f(x.key) : x.key), h("td", { class: "n" }, fmtN(x.sessions))); }))) : h("p", { class: "muted", text: "No data." })); };
        var cap = function (k) { return k.charAt(0).toUpperCase() + k.slice(1); };
        root.appendChild(h("div", { class: "rgrid" },
          bars("Visits per day", a.daily, function (d) { return d.sessions; }, function (d) { return fmtD(d.date) + ": " + d.sessions + " visits, " + d.users + " visitors"; }),
          h("div", { class: "panel wide" }, h("h3", {}, "Top landing pages and the leads they brought in"), landTbl),
          simple("Where visits came from", a.channels, "Channel"),
          simple("AI assistants", a.aiSources, "Source"),
          simple("Devices", a.devices, "Device", cap)));
        root.appendChild(h("p", { class: "muted small", text: "Google Analytics " + fmtD(a.range.startDate) + " – " + fmtD(a.range.endDate) + ", compared with " + fmtD(a.previous.startDate) + " – " + fmtD(a.previous.endDate) + ". Leads are matched to the first page each person landed on. Refreshed every 6 hours; last " + when(a.cachedAt) + "." }));
      }

      // Google Search (Search Console)
      root.appendChild(section("Google Search", "Search Console · how FTI shows up in Google"));
      if (w.search.problem) root.appendChild(problem(w.search.problem));
      else {
        var r = w.search.data, S = r.totals, SP = r.previousTotals;
        root.appendChild(h("div", { class: "kpis" },
          h("div", { class: "kpi" }, h("b", {}, fmtN(S.clicks)), h("span", {}, "Clicks from Google"), change(S.clicks, SP.clicks)),
          h("div", { class: "kpi" }, h("b", {}, fmtN(S.impressions)), h("span", {}, "Times shown in Google"), change(S.impressions, SP.impressions)),
          h("div", { class: "kpi" }, h("b", {}, pct(S.ctr)), h("span", {}, "Click-through rate"), change(S.ctr * 100, SP.impressions ? SP.ctr * 100 : null, false, true)),
          h("div", { class: "kpi" }, h("b", {}, S.position ? S.position.toFixed(1) : "—"), h("span", {}, "Average position (lower is better)"), change(S.position, SP.position, true, true)),
          h("div", { class: "kpi" }, h("b", {}, String(w.leads.google)), h("span", {}, "Leads from Google search")),
          h("div", { class: "kpi" }, h("b", {}, String(w.leads.ai)), h("span", {}, "Leads from AI assistants"))));
        var tbl = function (title, rows, label, fmtKey) {
          return h("div", { class: "panel" }, h("h3", {}, title), rows.length ? h("table", { class: "t" },
            h("thead", {}, h("tr", {}, h("th", {}, label), h("th", { class: "n" }, "Clicks"), h("th", { class: "n" }, "Shown"), h("th", { class: "n" }, "CTR"), h("th", { class: "n" }, "Position"))),
            h("tbody", {}, rows.map(function (x) { return h("tr", {}, h("td", { class: "q" }, fmtKey(x.key)), h("td", { class: "n" }, fmtN(x.clicks)), h("td", { class: "n" }, fmtN(x.impressions)), h("td", { class: "n" }, pct(x.ctr)), h("td", { class: "n" }, x.position.toFixed(1))); })))
            : h("p", { class: "muted", text: "No data for this period." }));
        };
        var path = function (u) { try { return new URL(u).pathname; } catch (e) { return u; } };
        var dev = { MOBILE: "Phone", DESKTOP: "Computer", TABLET: "Tablet" };
        root.appendChild(h("div", { class: "rgrid" },
          bars("Clicks from Google per day", r.daily, function (d) { return d.clicks; }, function (d) { return fmtD(d.date) + ": " + d.clicks + " clicks, " + fmtN(d.impressions) + " impressions"; }),
          tbl("Top searches", r.queries, "What people searched", function (k) { return k; }),
          tbl("Top pages in Google", r.pages, "Page", path),
          tbl("Devices", r.devices, "Device", function (k) { return dev[k] || k; })));
        root.appendChild(h("p", { class: "muted small", text: "Search Console " + fmtD(r.range.startDate) + " – " + fmtD(r.range.endDate) + " (Google runs about 3 days behind), compared with " + fmtD(r.previous.startDate) + " – " + fmtD(r.previous.endDate) + ". Some searches are hidden by Google for privacy, so the top lists don't add up to the totals. Last refreshed " + when(r.cachedAt) + "." }));
      }
    }).catch(fail(root));
  }
  function websiteSetup(w) {
    var code = function (t) { return h("code", {}, t); };
    return h("div", { class: "panel narrow setup" }, h("h3", {}, "Connect Google Analytics and Search Console"),
      h("p", { class: "muted", text: "One-time setup. The CRM reads both with its own read-only Google account, so nobody has to share a password." }),
      h("ol", {},
        h("li", {}, "In Google Cloud (console.cloud.google.com), create a project named ", code("FTI CRM"), " and turn on the ", h("b", {}, "Google Search Console API"), " and the ", h("b", {}, "Google Analytics Data API"), "."),
        h("li", {}, "Under IAM & Admin → Service Accounts, create one named ", code("fti-crm-search"), " (no roles needed). Open it → Keys → Add key → JSON. A key file downloads."),
        h("li", {}, "In AWS Secrets Manager (" + ({ "us-east-1": "N. Virginia", "us-east-2": "Ohio" }[cfg.region] || cfg.region || "your CRM region") + "), open ", code("fti-crm-dev/google"), " → Retrieve secret value → Edit → Plaintext, and paste the whole key file. Then delete the downloaded file."),
        h("li", {}, "In Search Console for ", code(w.site), ": Settings → Users and permissions → Add user → the service account's email (ends in .iam.gserviceaccount.com), ", h("b", {}, "Restricted"), "."),
        h("li", {}, "In Google Analytics (property ", code(w.property), "): Admin → Property access management → + → the same email, role ", h("b", {}, "Viewer"), "."),
        h("li", {}, "Refresh this page.")));
  }

  // ---------- campaigns: sequences + one-time ----------
  var camp = { confirm: false, ready: false };
  function setupCampaigns() {
    if (!camp.ready) {
      camp.ready = true;
      $$("#campseg button").forEach(function (b) { b.addEventListener("click", function () {
        $$("#campseg button").forEach(function (x) { x.classList.toggle("on", x === b); });
        $("#camp-seqs").hidden = b.dataset.c !== "seqs"; $("#camp-once").hidden = b.dataset.c !== "once"; $("#camp-designs").hidden = b.dataset.c !== "designs";
      }); });
      var pipe = $("#c-pipe");
      [["client", "Referral partners (opted in)"], ["provider", "Provider prospects (opted in)"], ["applicant", "Job applicants (opted in)"]].forEach(function (x) { pipe.appendChild(h("option", { value: x[0] }, x[1])); });
      pipe.addEventListener("change", function () { renderStatuses(); resetSend(); });
      var syncContent = function () {
        var sms = $("#c-channel").value === "sms", design = !sms && !!$("#c-content").value;
        $("#c-subject-wrap").hidden = sms; $("#c-content-wrap").hidden = sms; $("#c-text-wrap").hidden = design;
        $("#c-subject").placeholder = design ? "Leave blank to use the design's subject" : ""; resetSend();
      };
      $("#c-channel").addEventListener("change", syncContent); $("#c-content").addEventListener("change", syncContent);
      $("#newemail").addEventListener("click", pickStarter);
      $("#c-send").addEventListener("click", sendCampaign);
      ["#c-text", "#c-subject"].forEach(function (s) { $(s).addEventListener("input", resetSend); });
      $("#newseq").addEventListener("click", function () { editSequence(null); });
      $("#starters").addEventListener("click", function () { api("POST", "/sequences", { starters: true }).then(function () { loadSequences(); banner("Added 2 starter sequences (turned off). Review and turn them on."); }).catch(fail()); });
      renderStatuses();
    }
    loadSequences(); loadDesigns();
  }
  function loadSequences() {
    var root = clear($("#seqs")); root.appendChild(h("p", { class: "muted", text: "Loading…" }));
    api("GET", "/sequences").then(function (o) {
      clear(root);
      conf.sequences = o.sequences.map(function (s) { return { id: s.id, name: s.name, pipeline: s.pipeline, active: s.active, kind: s.kind }; });
      if (!o.sequences.length) root.appendChild(h("p", { class: "muted", text: "No sequences yet. Start with the starter sequences or create your own." }));
      o.sequences.forEach(function (s) {
        root.appendChild(h("div", { class: "seq" },
          h("div", { class: "actions" }, h("h3", { class: "grow" }, s.name), h("span", { class: "tag " + (s.active ? "ok" : "") }, s.active ? "On" : "Off")),
          h("div", { class: "muted small" }, PIPE_NAMES[s.pipeline] + " · " + (s.kind === "marketing" ? "Marketing (opt-in only)" : "Follow-up") + (s.autoForms.length ? " · starts automatically on new " + s.autoForms.map(function (f) { return FORM_NAMES[f] || f; }).join(", ") + " leads" : " · started by staff")),
          h("ol", {}, s.steps.map(function (st) { var dn = st.emailId && (conf.emails || []).find(function (x) { return x.id === st.emailId; }); return h("li", {}, "Day " + st.day + " · " + (st.channel === "sms" ? "Text" : st.emailId ? "Email design: " + (dn ? dn.name : "(deleted)") : "Email: " + st.subject)); })),
          h("div", { class: "actions" }, h("span", { class: "grow" }),
            h("button", { class: "btn line", onclick: function () { api("PUT", "/sequences/" + s.id, Object.assign({}, s, { active: !s.active })).then(loadSequences).catch(fail()); } }, s.active ? "Turn off" : "Turn on"),
            h("button", { class: "btn", onclick: function () { editSequence(s); } }, "Edit"))));
      });
    }).catch(fail(root));
  }
  var FORM_NAMES = { consult: "Consultation", referral: "Referral", tour: "DD tour", quiz: "Service quiz", provider: "Provider interest", careers: "Job application" };
  var FORM_PIPE = { consult: "client", referral: "client", tour: "client", quiz: "client", provider: "provider", careers: "applicant" };
  function editSequence(s) {
    s = s || { name: "", pipeline: "provider", kind: "follow-up", autoForms: [], active: false, steps: [{ day: 0, channel: "email", subject: "", text: "" }] };
    var body = openDrawer(s.id ? "Edit sequence" : "New sequence"), err = h("p", { class: "err" });
    var name = h("input", { value: s.name }), pipe = h("select", {}, Object.keys(PIPE_NAMES).map(function (p) { return h("option", { value: p, selected: p === s.pipeline }, PIPE_NAMES[p]); }));
    var kind = h("select", {}, h("option", { value: "follow-up", selected: s.kind !== "marketing" }, "Follow-up (about their own inquiry)"), h("option", { value: "marketing", selected: s.kind === "marketing" }, "Marketing (opt-in only, unsubscribe link)"));
    var autos = h("div", { class: "checks" }), steps = h("div", { class: "box" }, h("h3", {}, "Steps"));
    var drawAutos = function () { clear(autos); Object.keys(FORM_NAMES).filter(function (f) { return FORM_PIPE[f] === pipe.value; }).forEach(function (f) {
      autos.appendChild(h("label", { class: "check" }, h("input", { type: "checkbox", value: f, checked: s.autoForms.indexOf(f) >= 0 }), FORM_NAMES[f])); }); };
    pipe.addEventListener("change", drawAutos); drawAutos();
    var rows = [];
    var addBtn = h("button", { class: "btn line", type: "button", onclick: function () { addStep({ day: rows.length ? Number(rows[rows.length - 1].get().day) + 3 : 0, channel: "email" }); } }, "+ Add step");
    var addStep = function (st) {
      var mode = st.channel === "sms" ? "sms" : st.emailId ? "design" : "email";
      var day = h("input", { type: "number", min: "0", max: "365", value: String(st.day) }), ch = h("select", {}, h("option", { value: "email", selected: mode === "email" }, "Email (plain)"),
        h("option", { value: "design", selected: mode === "design" }, "Email design"), h("option", { value: "sms", selected: mode === "sms" }, "Text"));
      var subj = h("input", { value: st.subject || "", placeholder: "Email subject" }), text = h("textarea", { rows: "4", placeholder: "Hi {first_name}," }); text.value = st.text || "";
      var pick = h("select", { class: "design-pick", "data-v": st.emailId || "" }, (conf.emails || []).map(function (d) { return h("option", { value: d.id, selected: d.id === st.emailId }, d.name); }));
      var pickWrap = h("label", {}, "Email design", pick, (conf.emails || []).length ? null : h("span", { class: "muted small" }, "No designs yet. Make one under Campaigns → Email designs."));
      var subjWrap = h("label", {}, "Subject", subj);
      var row = h("div", { class: "step" }, h("div", { class: "row3" }, h("label", {}, "Day", day), h("label", {}, "Send by", ch), subjWrap), pickWrap, text,
        h("div", { class: "actions" }, h("span", { class: "grow" }), h("button", { class: "link dark", type: "button", onclick: function () { row.remove(); rows = rows.filter(function (r) { return r.row !== row; }); } }, "Remove step")));
      var sync = function () { subjWrap.hidden = ch.value === "sms"; pickWrap.hidden = ch.value !== "design"; text.hidden = ch.value === "design"; subj.placeholder = ch.value === "design" ? "Blank = the design's subject" : "Email subject"; };
      ch.addEventListener("change", sync); sync();
      rows.push({ row: row, get: function () { return ch.value === "design" ? { day: day.value, channel: "email", subject: subj.value, text: "", emailId: pick.value }
        : { day: day.value, channel: ch.value, subject: subj.value, text: text.value }; } });
      steps.insertBefore(row, addBtn);
    };
    steps.appendChild(addBtn); s.steps.forEach(addStep);
    var active = h("input", { type: "checkbox", checked: s.active });
    body.append(h("div", { class: "box" }, h("label", {}, "Name", name), h("div", { class: "grid2" }, h("label", {}, "Pipeline", pipe), h("label", {}, "Type", kind)),
      h("fieldset", {}, h("legend", {}, "Start automatically when these forms come in"), autos), h("label", { class: "check" }, active, "Sequence is on")),
      h("p", { class: "muted small", text: "Personalize with {first_name}. Texts get \"Reply STOP to opt out.\" added. It stops on its own when the person replies, their stage changes, or they opt out. Keep health details out of messages." }),
      steps, err,
      h("div", { class: "actions" }, s.id ? h("button", { class: "btn line", onclick: function () { api("DELETE", "/sequences/" + s.id).then(function () { closeDrawer(); loadSequences(); }).catch(function (e) { err.textContent = e.message; }); } }, "Delete") : null,
        h("span", { class: "grow" }), h("button", { class: "btn", onclick: function () {
          var payload = { name: name.value, pipeline: pipe.value, kind: kind.value, active: active.checked,
            autoForms: Array.prototype.map.call(autos.querySelectorAll("input:checked"), function (i) { return i.value; }), steps: rows.map(function (r) { return r.get(); }) };
          (s.id ? api("PUT", "/sequences/" + s.id, payload) : api("POST", "/sequences", payload)).then(function () { closeDrawer(); loadSequences(); }).catch(function (e) { err.textContent = e.message; });
        } }, "Save sequence")));
  }
  function renderStatuses() {
    var box = clear($("#c-statuses"));
    (conf.pipelines[$("#c-pipe").value] || []).forEach(function (s) {
      box.appendChild(h("label", { class: "check" }, h("input", { type: "checkbox", value: s, checked: s !== "Not a fit", onchange: resetSend }), s));
    });
  }
  function resetSend() { camp.confirm = false; $("#c-send").textContent = "Check recipients"; $("#c-send").classList.remove("danger"); $("#c-count").textContent = ""; }
  function campBody(dry) {
    return { channel: $("#c-channel").value, pipeline: $("#c-pipe").value, subject: $("#c-subject").value, text: $("#c-text").value, dryRun: dry,
      emailId: $("#c-channel").value === "email" ? $("#c-content").value || undefined : undefined,
      statuses: $$("#c-statuses input:checked").map(function (i) { return i.value; }) };
  }
  function sendCampaign() {
    var btn = $("#c-send"); btn.disabled = true; $("#c-result").textContent = "";
    if (!camp.confirm) {
      api("POST", "/campaigns", campBody(true)).then(function (r) {
        $("#c-count").textContent = r.recipients + " recipient" + (r.recipients === 1 ? "" : "s");
        if (r.recipients) { camp.confirm = true; btn.textContent = "Send to " + r.recipients + " now"; btn.classList.add("danger"); }
      }).catch(function (e) { $("#c-result").textContent = e.message; }).then(function () { btn.disabled = false; });
      return;
    }
    api("POST", "/campaigns", campBody(false)).then(function (r) {
      $("#c-result").textContent = "Sent to " + r.sent + "." + (r.failed.length ? " " + r.failed.length + " failed." : ""); resetSend();
    }).catch(function (e) { $("#c-result").textContent = e.message; }).then(function () { btn.disabled = false; });
  }

  // ---------- email designs: list + block editor ----------
  var E = window.FTIEmail;
  var BLOCK_NAMES = { logo: "Logo", heading: "Heading", text: "Text", image: "Image", button: "Button", video: "Video", imagetext: "Image + text", divider: "Divider", spacer: "Spacer", social: "Social links" };
  var ICON_PATHS = {
    logo: "M4 20V9l8-5 8 5v11H4z M9 20v-6h6v6", heading: "M6 4v16 M18 4v16 M6 12h12", text: "M4 6h16 M4 10h16 M4 14h10 M4 18h13",
    image: "M3 5h18v14H3z M3 16l5-5 4 4 3-3 6 6 M15.5 9.5a1.5 1.5 0 1 0 0-.1", button: "M3 8h18v8H3z M8 12h8", video: "M3 6h18v12H3z M10 9l5 3-5 3z",
    imagetext: "M3 6h8v12H3z M14 8h7 M14 12h7 M14 16h5", divider: "M3 12h18 M8 7h8 M8 17h8", spacer: "M12 3v18 M8 7l4-4 4 4 M8 17l4 4 4-4", social: "M7 12a3 3 0 1 0 0-.1 M17 6a3 3 0 1 0 0-.1 M17 18a3 3 0 1 0 0-.1 M9.6 10.6l4.8-3 M9.6 13.4l4.8 3",
  };
  function icon(name) {
    var NS = "http://www.w3.org/2000/svg", s = document.createElementNS(NS, "svg"), p = document.createElementNS(NS, "path");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("width", "22"); s.setAttribute("height", "22"); s.setAttribute("aria-hidden", "true");
    p.setAttribute("d", ICON_PATHS[name] || ""); p.setAttribute("fill", "none"); p.setAttribute("stroke", "currentColor"); p.setAttribute("stroke-width", "1.6"); p.setAttribute("stroke-linecap", "round"); p.setAttribute("stroke-linejoin", "round");
    s.appendChild(p); return s;
  }
  var SAMPLE = { first_name: "Alex", name: "Alex Morgan", phone: "(804) 745-5101", review_link: "https://g.page/r/your-review-link" };
  var ORG_LINE = "Family Transitions, Inc. · 620 Moorefield Park Dr, Suite 218, North Chesterfield, VA 23236 · (804) 745-5101";
  function newBlock(type) {
    var site = (conf && conf.siteUrl) || "https://familytransitionsinc.com";
    return {
      logo: { type: "logo", src: site + "/assets/email/fti-logo.png", width: 180, align: "center", href: site + "/" },
      heading: { type: "heading", text: "A clear, friendly headline", level: "1", align: "left" },
      text: { type: "text", html: "<p>Hi {first_name},</p><p>Write your message here.</p>", align: "left" },
      image: { type: "image", src: "", alt: "", width: 100, align: "center", round: true },
      button: { type: "button", label: "Learn more", href: site + "/", align: "center", color: "", textColor: "#FFFFFF" },
      video: { type: "video", url: "", caption: "Watch the video" },
      imagetext: { type: "imagetext", src: "", alt: "", side: "left", html: "<p><strong>A short title</strong></p><p>A sentence or two about it.</p>" },
      divider: { type: "divider", color: "#E2E8F0", thickness: 1 }, spacer: { type: "spacer", height: 24 },
      social: { type: "social", facebook: "https://www.facebook.com/", instagram: "", linkedin: "", youtube: "", x: "", align: "center" },
    }[type];
  }

  function loadDesigns() {
    var root = clear($("#designs")); root.appendChild(h("p", { class: "muted", text: "Loading…" }));
    return api("GET", "/emails").then(function (o) {
      clear(root); conf.emails = o.emails; conf.starters = o.starters; fillDesignPickers();
      if (!o.emails.length) root.appendChild(h("div", { class: "empty" }, h("p", { class: "muted", text: "No email designs yet." }), h("button", { class: "btn", onclick: pickStarter }, "Create your first email")));
      o.emails.forEach(function (d) {
        root.appendChild(h("div", { class: "seq dcard" },
          h("h3", {}, d.name), h("div", { class: "muted small" }, d.subject ? "Subject: " + d.subject : "No subject yet"),
          h("div", { class: "muted small" }, d.blocks + " blocks · edited " + ago(d.updatedAt) + (d.updatedBy ? " by " + d.updatedBy.split("@")[0] : "")),
          h("div", { class: "actions" }, h("span", { class: "grow" }),
            h("button", { class: "link dark", onclick: function () { if (confirm('Delete "' + d.name + '"?')) api("DELETE", "/emails/" + d.id).then(loadDesigns).catch(fail()); } }, "Delete"),
            h("button", { class: "btn line", onclick: function () { api("POST", "/emails", { copyOf: d.id }).then(function () { loadDesigns(); banner("Copy made."); }).catch(fail()); } }, "Duplicate"),
            h("button", { class: "btn", onclick: function () { api("GET", "/emails/" + d.id).then(function (r) { openEditor(r.email); }).catch(fail()); } }, "Edit"))));
      });
    }).catch(fail(root));
  }
  function fillDesignPickers() {
    $$("select.design-pick").forEach(function (sel) {
      var v = sel.value || sel.getAttribute("data-v") || ""; clear(sel);
      if (sel.id === "c-content") sel.appendChild(h("option", { value: "" }, "Plain message"));
      (conf.emails || []).forEach(function (d) { sel.appendChild(h("option", { value: d.id, selected: d.id === v }, d.name)); });
      if (sel.id === "c-content") sel.value = v; sel.dispatchEvent(new Event("change"));
    });
  }
  function pickStarter() {
    var body = openDrawer("New email");
    body.appendChild(h("p", { class: "muted", text: "Start from a layout. You can change everything." }));
    var grid = h("div", { class: "starters" }); body.appendChild(grid);
    (conf.starters || []).forEach(function (s) {
      grid.appendChild(h("button", { class: "starter", onclick: function () {
        api("POST", "/emails", { starter: s.id }).then(function (r) { closeDrawer(); loadDesigns(); openEditor(r.email); }).catch(fail());
      } }, h("strong", {}, s.label), h("span", { class: "muted small" }, s.description)));
    });
  }

  var ED = null;
  function openEditor(design) {
    if (ED) return;
    ED = { d: JSON.parse(JSON.stringify(E.cleanDesign(design))), id: design.id, sel: -1, hist: [], fut: [], dirty: false, lastPush: 0, tab: "add", mobile: false };
    var frame = h("iframe", { src: "/email-preview/", title: "Email preview", class: "edframe" });
    var name = h("input", { class: "edname", value: ED.d.name, "aria-label": "Email name", oninput: function () { change(function (d) { d.name = name.value; }, true); } });
    var subj = h("input", { value: ED.d.subject, maxlength: "150", oninput: function () { change(function (d) { d.subject = subj.value; }, true); } });
    var pre = h("input", { value: ED.d.preheader, maxlength: "200", placeholder: "Shows next to the subject in the inbox", oninput: function () { change(function (d) { d.preheader = pre.value; }, true); } });
    var status = h("span", { class: "edstatus muted small" });
    var undoB = h("button", { class: "btn line", title: "Undo", onclick: undo }, "Undo"), redoB = h("button", { class: "btn line", title: "Redo", onclick: redo }, "Redo");
    var view = h("div", { class: "seg" }, h("button", { class: "on", onclick: function (e) { setMobile(false, e.currentTarget); } }, "Desktop"), h("button", { onclick: function (e) { setMobile(true, e.currentTarget); } }, "Mobile"));
    var tabs = h("div", { class: "seg edtabs" }, ["add", "edit", "style"].map(function (t) { return h("button", { "data-t": t, onclick: function () { showTab(t); } }, { add: "Add", edit: "Edit", style: "Style" }[t]); }));
    var panel = h("div", { class: "edpanel-body" });
    var wrap = h("div", { class: "edcanvas" }, frame);
    var root = h("div", { class: "ed", role: "dialog", "aria-label": "Email editor" },
      h("div", { class: "edtop" }, h("button", { class: "btn line", onclick: closeEditor }, "← Back"), name, h("span", { class: "grow" }), status, undoB, redoB, view,
        h("button", { class: "btn line", onclick: sendTest }, "Send test"), h("button", { class: "btn", onclick: save }, "Save")),
      h("div", { class: "edmeta" }, h("label", {}, "Subject line", subj), h("label", {}, "Preview text", pre),
        h("p", { class: "muted small" }, "Personalize with {first_name}. Every email gets FTI's address at the bottom; marketing sends add an unsubscribe link.")),
      h("div", { class: "edbody" }, h("div", { class: "edpanel" }, tabs, panel), wrap));
    document.body.appendChild(root); document.body.classList.add("noscroll");
    ED.root = root; ED.frame = frame; ED.panel = panel; ED.tabs = tabs; ED.status = status; ED.undoB = undoB; ED.redoB = redoB; ED.view = view; ED.wrap = wrap;
    ED.onMsg = function (e) {
      if (!ED || e.source !== frame.contentWindow || e.origin !== location.origin) return;
      var m = e.data || {};
      if (m.type === "ready") paint();
      if (m.type === "select") { ED.sel = typeof m.i === "number" ? m.i : -1; showTab(ED.sel >= 0 ? "edit" : ED.tab === "edit" ? "add" : ED.tab); paint(); }
    };
    window.addEventListener("message", ED.onMsg);
    ED.beforeUnload = function (e) { if (ED && ED.dirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", ED.beforeUnload);
    showTab("add"); syncButtons();
  }
  function closeEditor() {
    if (ED.dirty && !confirm("You have unsaved changes. Leave without saving?")) return;
    window.removeEventListener("message", ED.onMsg); window.removeEventListener("beforeunload", ED.beforeUnload);
    ED.root.remove(); document.body.classList.remove("noscroll"); ED = null; loadDesigns();
  }
  function setMobile(on, btn) { ED.mobile = on; ED.wrap.classList.toggle("mobile", on); $$(".ed .edtop .seg button").forEach(function (b) { b.classList.toggle("on", b === btn); }); }
  var paintT;
  function paint() {
    clearTimeout(paintT);
    paintT = setTimeout(function () {
      if (!ED || !ED.frame.contentWindow) return;
      var r = E.render(ED.d, { vars: SAMPLE, footer: { org: ORG_LINE, reason: "You're receiving this because you asked for updates from Family Transitions.", unsubUrl: "https://example.org/unsubscribe" }, edit: true });
      ED.frame.contentWindow.postMessage({ type: "render", html: r.html, sel: ED.sel }, location.origin);
    }, 80);
  }
  // Every edit goes through change(): snapshot for undo (typing is grouped), mark unsaved, repaint the preview.
  function change(fn, quiet) {
    var t = Date.now();
    if (t - ED.lastPush > 900) { ED.hist.push(JSON.stringify({ d: ED.d, sel: ED.sel })); if (ED.hist.length > 80) ED.hist.shift(); ED.fut = []; }
    ED.lastPush = t; fn(ED.d); ED.dirty = true; ED.status.textContent = "Unsaved changes"; syncButtons(); paint();
    if (!quiet) renderPanel();
  }
  function undo() { if (!ED.hist.length) return; ED.fut.push(JSON.stringify({ d: ED.d, sel: ED.sel })); var s = JSON.parse(ED.hist.pop()); ED.d = s.d; ED.sel = s.sel; ED.lastPush = 0; afterJump(); }
  function redo() { if (!ED.fut.length) return; ED.hist.push(JSON.stringify({ d: ED.d, sel: ED.sel })); var s = JSON.parse(ED.fut.pop()); ED.d = s.d; ED.sel = s.sel; ED.lastPush = 0; afterJump(); }
  function afterJump() {
    ED.dirty = true; ED.status.textContent = "Unsaved changes";
    var top = ED.root.querySelector(".edtop .edname"); top.value = ED.d.name;
    var meta = ED.root.querySelectorAll(".edmeta input"); meta[0].value = ED.d.subject; meta[1].value = ED.d.preheader;
    syncButtons(); paint(); renderPanel();
  }
  function syncButtons() { ED.undoB.disabled = !ED.hist.length; ED.redoB.disabled = !ED.fut.length; }
  function showTab(t) { ED.tab = t; $$(".edtabs button").forEach(function (b) { b.classList.toggle("on", b.getAttribute("data-t") === t); }); renderPanel(); }
  function select(i) { ED.sel = i; showTab(i >= 0 ? "edit" : "add"); paint(); }
  function save() {
    var d = Object.assign({}, ED.d);
    ED.status.textContent = "Saving…";
    (ED.id ? api("PUT", "/emails/" + ED.id, d) : api("POST", "/emails", d)).then(function (r) {
      if (!ED) return; ED.id = r.email.id; ED.dirty = false; ED.status.textContent = "Saved " + new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    }).catch(function (e) { if (ED) ED.status.textContent = e.message; });
  }
  function sendTest() {
    ED.status.textContent = "Sending test…";
    api("POST", "/emails/test", { design: ED.d }).then(function (r) { if (ED) ED.status.textContent = "Test sent to " + r.sentTo; }).catch(function (e) { if (ED) ED.status.textContent = e.message; });
  }

  function renderPanel() {
    var p = clear(ED.panel);
    if (ED.tab === "add") return addPanel(p);
    if (ED.tab === "style") return stylePanel(p);
    var b = ED.d.blocks[ED.sel];
    if (!b) { p.appendChild(h("p", { class: "muted", text: "Click a block in the email to edit it, or add one from the Add tab." })); return; }
    var i = ED.sel, n = ED.d.blocks.length;
    p.appendChild(h("div", { class: "edhead" }, icon(b.type), h("strong", { class: "grow" }, BLOCK_NAMES[b.type]),
      h("button", { class: "iconbtn", title: "Move up", "aria-label": "Move up", disabled: i === 0, onclick: function () { move(i, -1); } }, "↑"),
      h("button", { class: "iconbtn", title: "Move down", "aria-label": "Move down", disabled: i === n - 1, onclick: function () { move(i, 1); } }, "↓"),
      h("button", { class: "iconbtn", title: "Duplicate", "aria-label": "Duplicate", onclick: function () { change(function (d) { d.blocks.splice(i + 1, 0, JSON.parse(JSON.stringify(b))); }); select(i + 1); } }, "⧉"),
      h("button", { class: "iconbtn danger", title: "Delete", "aria-label": "Delete block", onclick: function () { change(function (d) { d.blocks.splice(i, 1); }); select(-1); } }, "✕")));
    var F = fields(b);
    ({
      logo: function () { F.image("Logo picture", "src"); F.range("Width", "width", 60, 400, "px"); F.align(); F.url("Link", "href"); },
      heading: function () { F.text("Headline", "text"); F.select("Size", "level", [["1", "Large"], ["2", "Medium"]]); F.align(); },
      text: function () { F.rich("html"); F.align(); },
      image: function () { F.image("Picture", "src"); F.text("Description for screen readers", "alt"); F.range("Width", "width", 20, 100, "%"); F.align(); F.check("Rounded corners", "round"); F.url("Link (optional)", "href"); },
      button: function () { F.text("Button text", "label"); F.url("Link", "href"); F.color("Button color", "color", ED.d.style.accent); F.color("Text color", "textColor", "#FFFFFF"); F.align(); F.check("Full width", "full"); },
      video: function () { F.text("YouTube link", "url", "https://www.youtube.com/watch?v=…"); F.text("Button text", "caption"); p.appendChild(h("p", { class: "muted small", text: "Email apps can't play video, so this shows the video's thumbnail and a play button that opens YouTube." })); },
      imagetext: function () { F.image("Picture", "src"); F.text("Description for screen readers", "alt"); F.select("Picture side", "side", [["left", "Left"], ["right", "Right"]]); F.rich("html"); F.url("Picture link (optional)", "href"); },
      divider: function () { F.color("Color", "color", "#E2E8F0"); F.range("Thickness", "thickness", 1, 6, "px"); },
      spacer: function () { F.range("Height", "height", 8, 120, "px"); },
      social: function () { E.SOCIAL.forEach(function (s) { F.url(s[1], s[0]); }); F.align(); },
    })[b.type]();
    function move(at, dir) { change(function (d) { var x = d.blocks.splice(at, 1)[0]; d.blocks.splice(at + dir, 0, x); }); select(at + dir); }
  }
  function fields(b) {
    var p = ED.panel, set = function (k, v, quiet) { change(function () { b[k] = v; }, quiet); };
    return {
      text: function (label, k, ph) { var i = h("input", { value: b[k] || "", placeholder: ph || "", oninput: function () { set(k, i.value, true); } }); p.appendChild(h("label", {}, label, i)); },
      url: function (label, k) {
        var i = h("input", { value: b[k] || "", placeholder: "https://…", oninput: function () { var ok = !i.value || E.safeUrl(i.value); hint.hidden = !!ok; if (ok) set(k, i.value.trim(), true); } });
        var hint = h("span", { class: "err small", hidden: true }, "Use a full link starting with https://, mailto: or tel:");
        p.appendChild(h("label", {}, label, i, hint));
      },
      select: function (label, k, opts) { var s = h("select", { onchange: function () { set(k, s.value); } }, opts.map(function (o) { return h("option", { value: o[0], selected: String(b[k]) === o[0] }, o[1]); })); p.appendChild(h("label", {}, label, s)); },
      align: function () { this.select("Alignment", "align", [["left", "Left"], ["center", "Center"], ["right", "Right"]]); },
      check: function (label, k) { p.appendChild(h("label", { class: "check" }, h("input", { type: "checkbox", checked: !!b[k], onchange: function (e) { set(k, e.target.checked); } }), label)); },
      range: function (label, k, lo, hi, unit) {
        var out = h("span", { class: "muted" }, b[k] + unit), r = h("input", { type: "range", min: String(lo), max: String(hi), value: String(b[k]), oninput: function () { out.textContent = r.value + unit; set(k, Number(r.value), true); } });
        p.appendChild(h("label", {}, h("span", { class: "rowlabel" }, label, out), r));
      },
      color: function (label, k, dflt) {
        var c = h("input", { type: "color", value: b[k] || dflt, oninput: function () { set(k, c.value, true); } });
        p.appendChild(h("label", {}, label, h("div", { class: "colorrow" }, c, b[k] !== undefined && k === "color" ? h("button", { class: "link dark small", type: "button", onclick: function () { set(k, ""); } }, "Use theme color") : null)));
      },
      image: function (label, k) {
        var thumb = b[k] ? h("img", { src: b[k], alt: "", class: "thumb" }) : h("div", { class: "thumb empty" }, "No picture");
        var file = h("input", { type: "file", accept: "image/png,image/jpeg,image/gif", hidden: true, onchange: function () { upload(file.files[0], function (url) { set(k, url); }); } });
        var url = h("input", { value: b[k] || "", placeholder: "https://… picture link", oninput: function () { if (!url.value || E.safeImg(url.value)) set(k, url.value.trim(), true); } });
        p.appendChild(h("div", { class: "imgfield" }, h("span", { class: "flabel" }, label), thumb,
          h("div", { class: "actions" }, h("button", { class: "btn line", type: "button", onclick: function () { file.click(); } }, "Upload"),
            h("button", { class: "btn line", type: "button", onclick: function () { library(function (u) { set(k, u); }); } }, "Choose from library")), file,
          h("label", {}, "Or paste a picture link", url)));
      },
      rich: function (k) { p.appendChild(richEditor(b[k] || "", function (html) { set(k, html, true); })); },
    };
  }
  function upload(f, done) {
    if (!f) return;
    if (!/^image\/(png|jpeg|gif)$/.test(f.type)) return banner("Use a PNG, JPG or GIF picture.");
    if (f.size > 5 * 1024 * 1024) return banner("Pictures must be under 5 MB. Try a smaller copy.");
    if (DEMO) return banner("Demo mode: uploads work once you're signed in. Paste a picture link or use the library.");
    ED.status.textContent = "Uploading picture…";
    api("POST", "/email-images", { type: f.type, size: f.size }).then(function (r) {
      return fetch(r.uploadUrl, { method: "PUT", headers: { "content-type": f.type }, body: f }).then(function (res) { if (!res.ok) throw new Error("Upload failed."); done(r.url); ED.status.textContent = "Picture uploaded"; });
    }).catch(function (e) { if (ED) ED.status.textContent = e.message; });
  }
  function library(done) {
    var dlg = h("dialog", { class: "dlg lib" }), grid = h("div", { class: "libgrid" }, h("p", { class: "muted", text: "Loading…" }));
    dlg.append(h("h2", {}, "Picture library"), h("p", { class: "muted small", text: "Pictures uploaded for emails, plus FTI's standard email photos." }), grid,
      h("div", { class: "actions" }, h("span", { class: "grow" }), h("button", { class: "btn line", onclick: function () { dlg.close(); } }, "Close")));
    dlg.addEventListener("close", function () { dlg.remove(); });
    document.body.appendChild(dlg); dlg.showModal();
    var site = (conf.siteUrl || "https://familytransitionsinc.com") + "/assets/email/";
    var std = ["photo-home.jpg", "photo-residential.jpg", "photo-residential-sq.jpg", "photo-day-support-sq.jpg", "photo-referrals-sq.jpg", "fti-logo.png"].map(function (f) { return { url: site + f }; });
    api("GET", "/email-images").then(function (o) {
      clear(grid); o.images.concat(std).forEach(function (im) {
        grid.appendChild(h("button", { class: "libitem", type: "button", onclick: function () { done(im.url); dlg.close(); } }, h("img", { src: im.url, alt: "" })));
      });
    }).catch(fail(grid));
  }
  // Rich text box: bold, italic, underline, links, lists and personalization. Output is cleaned by the shared sanitizer.
  function richEditor(html, onChange) {
    var area = h("div", { class: "rich", contenteditable: "true", role: "textbox", "aria-multiline": "true", "aria-label": "Text" });
    area.innerHTML = E.sanitizeRich(html); // sanitized: only p, br, strong, em, u, a[href], ul, ol, li survive
    var emit = function () { onChange(E.sanitizeRich(area.innerHTML)); };
    area.addEventListener("input", emit);
    area.addEventListener("paste", function (e) { e.preventDefault(); document.execCommand("insertText", false, (e.clipboardData || window.clipboardData).getData("text/plain")); });
    var cmd = function (c, v) { return function (e) { e.preventDefault(); area.focus(); document.execCommand(c, false, v); emit(); }; };
    var tb = function (label, title, fn) { return h("button", { type: "button", class: "tbtn", title: title, "aria-label": title, onmousedown: fn }, label); };
    var tok = h("select", { "aria-label": "Insert personalization", onchange: function () { if (!tok.value) return; area.focus(); document.execCommand("insertText", false, "{" + tok.value + "}"); tok.value = ""; emit(); } },
      h("option", { value: "" }, "Personalize…"), Object.keys(E.TOKENS).map(function (k) { return h("option", { value: k }, E.TOKENS[k]); }));
    var bar = h("div", { class: "richbar" }, tb("B", "Bold", cmd("bold")), tb("I", "Italic", cmd("italic")), tb("U", "Underline", cmd("underline")),
      tb("Link", "Add link", function (e) { e.preventDefault(); var u = prompt("Link address (https://…, mailto: or tel:)", "https://"); if (u && E.safeUrl(u)) { area.focus(); document.execCommand("createLink", false, u); emit(); } else if (u) banner("That link isn't valid. Use https://, mailto: or tel:."); }),
      tb("• List", "Bulleted list", cmd("insertUnorderedList")), tb("1. List", "Numbered list", cmd("insertOrderedList")), tb("Clear", "Remove formatting", function (e) { e.preventDefault(); area.focus(); document.execCommand("removeFormat"); document.execCommand("unlink"); emit(); }), tok);
    return h("div", { class: "richwrap" }, bar, area);
  }
  function addPanel(p) {
    p.appendChild(h("p", { class: "muted small", text: ED.sel >= 0 ? "New blocks go below the selected block." : "New blocks go at the end. Click a block in the email first to add below it." }));
    p.appendChild(h("div", { class: "tiles" }, Object.keys(BLOCK_NAMES).map(function (t) {
      return h("button", { class: "tile", type: "button", onclick: function () {
        if (ED.d.blocks.length >= E.MAX_BLOCKS) return banner("An email can have up to " + E.MAX_BLOCKS + " blocks.");
        var at = ED.sel >= 0 ? ED.sel + 1 : ED.d.blocks.length;
        change(function (d) { d.blocks.splice(at, 0, newBlock(t)); }, true); select(at);
      } }, icon(t), h("span", {}, BLOCK_NAMES[t]));
    })));
    p.appendChild(h("h3", { class: "edsub" }, "Blocks in this email"));
    var list = h("ol", { class: "layers" }), drag = -1;
    ED.d.blocks.forEach(function (b, i) {
      var sum = b.type === "heading" ? b.text : b.type === "button" ? b.label : b.type === "text" || b.type === "imagetext" ? (b.html || "").replace(/<[^>]+>/g, " ").replace(/&\w+;/g, " ") : "";
      list.appendChild(h("li", { draggable: "true", class: i === ED.sel ? "on" : "",
        ondragstart: function (e) { drag = i; e.dataTransfer.effectAllowed = "move"; }, ondragover: function (e) { e.preventDefault(); },
        ondrop: function (e) { e.preventDefault(); if (drag < 0 || drag === i) return; var from = drag; change(function (d) { var x = d.blocks.splice(from, 1)[0]; d.blocks.splice(i, 0, x); }, true); select(i); } },
        h("span", { class: "grip", "aria-hidden": "true" }, "⋮⋮"), icon(b.type), h("button", { type: "button", class: "layerbtn", onclick: function () { select(i); } }, h("strong", {}, BLOCK_NAMES[b.type]), h("span", { class: "muted small" }, String(sum).trim().slice(0, 40)))));
    });
    if (!ED.d.blocks.length) list.appendChild(h("li", { class: "muted small" }, "No blocks yet."));
    p.appendChild(list);
    p.appendChild(h("p", { class: "muted small", text: "Drag to reorder." }));
  }
  function stylePanel(p) {
    var st = ED.d.style, set = function (k, v, quiet) { change(function (d) { d.style[k] = v; }, quiet); };
    p.appendChild(h("p", { class: "muted small", text: "These apply to the whole email." }));
    [["bg", "Background"], ["card", "Email body"], ["heading", "Headings"], ["text", "Text"], ["accent", "Buttons and social links"], ["link", "Links"]].forEach(function (x) {
      var c = h("input", { type: "color", value: st[x[0]], oninput: function () { set(x[0], c.value, true); } });
      p.appendChild(h("label", {}, x[1], c));
    });
    var font = h("select", { onchange: function () { set("font", font.value); } }, [["arial", "Arial"], ["georgia", "Georgia"], ["verdana", "Verdana"], ["trebuchet", "Trebuchet"], ["tahoma", "Tahoma"]].map(function (f) { return h("option", { value: f[0], selected: st.font === f[0] }, f[1]); }));
    p.appendChild(h("label", {}, "Font", font));
    var out = h("span", { class: "muted" }, st.size + "px"), size = h("input", { type: "range", min: "13", max: "20", value: String(st.size), oninput: function () { out.textContent = size.value + "px"; set("size", Number(size.value), true); } });
    p.appendChild(h("label", {}, h("span", { class: "rowlabel" }, "Text size", out), size));
    p.appendChild(h("button", { class: "btn line", type: "button", onclick: function () { change(function (d) { d.style = Object.assign({}, E.DEFAULT_STYLE); }); } }, "Reset to FTI colors"));
  }

  // ---------- team, import, audit ----------
  function loadTeam() {
    var root = clear($("#team")); root.appendChild(h("p", { class: "muted", text: "Loading…" }));
    api("GET", "/team").then(function (o) {
      clear(root);
      root.appendChild(h("table", { class: "t" }, h("thead", {}, h("tr", {}, h("th", {}, "Person"), h("th", {}, "Role"), h("th", {}, "Status"), h("th", {}, ""))),
        h("tbody", {}, o.users.map(function (x) {
          var always = o.admins.indexOf(String(x.email).toLowerCase()) >= 0;
          var role = h("select", { disabled: always, onchange: function () { api("PATCH", "/team/" + encodeURIComponent(x.username), { role: role.value }).then(function () { banner("Role updated. It applies at their next sign-in."); }).catch(fail()); } },
            h("option", { value: "" }, "No access"), Object.keys(conf.roles).map(function (r) { return h("option", { value: r, selected: always ? r === "admin" : x.groups.indexOf(r) >= 0 }, conf.roles[r].label); }));
          return h("tr", {}, h("td", {}, x.email, always ? h("div", { class: "muted small" }, "Always admin (deploy setting)") : null), h("td", {}, role),
            h("td", {}, x.enabled ? (x.status === "FORCE_CHANGE_PASSWORD" ? "Invited" : "Active") : "Disabled"),
            h("td", {}, x.email === conf.me.email ? null : h("button", { class: "link dark", onclick: function () { api("PATCH", "/team/" + encodeURIComponent(x.username), { enabled: !x.enabled }).then(loadTeam).catch(fail()); } }, x.enabled ? "Disable" : "Enable")));
        }))));
    }).catch(fail(root));
    if (!$("#aud-date").value) $("#aud-date").value = new Date().toISOString().slice(0, 10);
    loadAudit();
  }
  function loadAudit() {
    var root = clear($("#audit"));
    api("GET", "/audit?date=" + $("#aud-date").value).then(function (o) {
      if (!o.entries.length) { root.appendChild(h("p", { class: "muted", text: "No activity that day." })); return; }
      root.appendChild(h("table", { class: "t" }, h("thead", {}, h("tr", {}, h("th", {}, "Time"), h("th", {}, "Who"), h("th", {}, "Action"), h("th", {}, "Record"), h("th", {}, "Detail"))),
        h("tbody", {}, o.entries.slice(0, 300).map(function (a) {
          return h("tr", {}, h("td", {}, new Date(a.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })), h("td", {}, a.user), h("td", {}, a.action),
            h("td", {}, a.leadId ? h("a", { href: "#lead/" + a.leadId, onclick: function (e) { e.preventDefault(); openLead(a.leadId); } }, a.leadId) : "—"), h("td", {}, a.detail || ""));
        }))));
    }).catch(fail(root));
  }
  // CSV import (HubSpot export columns are mapped automatically)
  var importRows = [];
  function parseCSV(text) {
    var rows = [], row = [], cell = "", q = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
      else if (c === '"') q = true; else if (c === ",") { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
      else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(function (r) { return r.some(function (x) { return x.trim(); }); });
  }
  function mapRows(rows) {
    var head = rows[0].map(function (x) { return x.replace(/^﻿/, "").trim().toLowerCase(); });
    var col = function () { for (var i = 0; i < arguments.length; i++) { var j = head.indexOf(arguments[i]); if (j >= 0) return j; } return -1; };
    var c = { first: col("first name", "firstname"), last: col("last name", "lastname"), name: col("name", "full name", "contact name"), email: col("email", "email address"),
      phone: col("phone number", "mobile phone number", "phone", "mobile"), source: col("original source", "lead source", "source"), created: col("create date", "created", "createdate"),
      org: col("company name", "company", "organization"), notes: col("notes", "message"), service: col("service", "service of interest") };
    return rows.slice(1).map(function (r) {
      var g = function (i) { return i >= 0 ? String(r[i] || "").trim() : ""; };
      return { name: g(c.name) || [g(c.first), g(c.last)].filter(Boolean).join(" "), email: g(c.email), phone: g(c.phone), leadSource: g(c.source) || "HubSpot",
        createdAt: g(c.created), organization: g(c.org), notes: g(c.notes), service: g(c.service) };
    });
  }

  // ---------- wiring ----------
  $("#signin").addEventListener("click", signIn);
  $("#signout").addEventListener("click", function () { signOut(false); });
  $("#d-close").addEventListener("click", closeDrawer);
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !$("#drawer").hidden) closeDrawer(); });
  $$(".tab").forEach(function (t) { t.addEventListener("click", function () { go(t.dataset.view); }); });
  $("#q").addEventListener("input", renderBoard); $("#src").addEventListener("change", renderBoard);
  $("#pq").addEventListener("input", renderPartners);
  $("#addpartner").addEventListener("click", function () { openPartner("new"); });
  $("#mine").addEventListener("change", loadToday);
  $("#days").addEventListener("change", loadReports);
  $$("#wdays button").forEach(function (b) { b.addEventListener("click", function () { wdays = Number(b.dataset.d); loadWebsite(); }); });
  $("#aud-date").addEventListener("change", loadAudit);
  $("#export").addEventListener("click", function () {
    api("GET", "/export?pipeline=" + state.pipe).then(function (r) {
      var a = h("a", { href: URL.createObjectURL(new Blob([r.csv], { type: "text/csv" })), download: "fti-" + state.pipe + "-leads.csv" }); document.body.appendChild(a); a.click(); a.remove();
    }).catch(fail());
  });
  $("#add").addEventListener("click", function () {
    var sel = clear($("#add-pipe")); pipes().forEach(function (p) { sel.appendChild(h("option", { value: p }, PIPE_NAMES[p])); });
    $("#addform").reset(); sel.value = state.pipe; $("#addlg").showModal();
  });
  $("#addlg").addEventListener("close", function () {
    if ($("#addlg").returnValue !== "ok") return;
    var f = new FormData($("#addform")), b = {}; f.forEach(function (v, k) { b[k] = v; }); b.smsConsent = !!b.smsConsent;
    api("POST", "/leads", b).then(function (r) { state.pipe = r.lead.pipeline; go("leads"); openLead(r.lead.id); }).catch(fail());
  });
  $("#invite").addEventListener("submit", function (e) {
    e.preventDefault(); var f = new FormData(e.target);
    api("POST", "/team", { email: f.get("email"), role: f.get("role") }).then(function () { e.target.reset(); banner("Invitation sent."); loadTeam(); }).catch(fail());
  });
  $("#csv").addEventListener("change", function () {
    var file = $("#csv").files[0]; importRows = []; $("#imp-go").disabled = true;
    if (!file) return;
    file.text().then(function (t) {
      var rows = parseCSV(t); if (rows.length < 2) throw new Error("That file has no rows.");
      importRows = mapRows(rows).filter(function (r) { return r.name; });
      var usable = importRows.filter(function (r) { return r.phone || r.email; }).length;
      $("#imp-preview").textContent = importRows.length + " contacts found, " + usable + " with a phone or email. First: " + (importRows[0] ? importRows[0].name : "—");
      $("#imp-go").disabled = !usable;
    }).catch(function (e) { $("#imp-preview").textContent = e.message; });
  });
  $("#imp-go").addEventListener("click", function () {
    var total = { created: 0, skipped: 0 }, rows = importRows.slice(), mkt = $("#imp-mkt").checked;
    $("#imp-go").disabled = true;
    (function next() {
      if (!rows.length) { $("#imp-preview").textContent = "Done: " + total.created + " imported, " + total.skipped + " skipped (duplicates or no contact info)."; return; }
      var batch = rows.splice(0, 100).map(function (r) { return Object.assign({}, r, { marketingConsent: mkt }); });
      $("#imp-preview").textContent = "Importing… " + total.created + " so far";
      api("POST", "/import", { pipeline: $("#imp-pipe").value, label: "HubSpot import", rows: batch })
        .then(function (r) { total.created += r.created; total.skipped += r.skipped; next(); }).catch(function (e) { $("#imp-preview").textContent = e.message; });
    })();
  });
  window.addEventListener("hashchange", function () {
    var m = location.hash.match(/^#lead\/(\w+)/);
    if (m) { if (state.open !== m[1]) openLead(m[1]); return; }
    var v = location.hash.replace("#", "");
    if (LOADERS[v] && v !== state.view) go(v, true);
  });

  function start() {
    $("#gate").hidden = true; $(".tabs").hidden = false; $(".me").hidden = false;
    api("GET", "/config").then(function (c) {
      conf = c;
      $("#who").textContent = DEMO ? "Demo (sample data)" : c.me.email;
      if (!c.me.pipelines.length) { showGate("Your account doesn't have a role yet. Ask an admin to give you access on the Team page."); $("#signin").hidden = true; return; }
      $$("[data-admin]").forEach(function (el) { el.hidden = !c.me.isAdmin; });
      $$("[data-needs]").forEach(function (el) { el.hidden = c.me.pipelines.indexOf(el.dataset.needs) < 0; });
      if (DEMO) banner("Demo mode: sample data only, nothing is saved or sent.");
      else if (!c.smsReady || !c.emailReady) banner([!c.emailReady && "Email sending isn't set up yet.", !c.smsReady && "Texting isn't set up yet (Twilio)."].filter(Boolean).join(" "));
      var m = location.hash.match(/^#lead\/(\w+)/), v = location.hash.replace("#", "");
      go(LOADERS[v] ? v : "today", true); idle();
      if (m) openLead(m[1]);
    }).catch(function (e) { showGate(e.message); });
  }

  fetch("/crm/config.json", { cache: "no-store" }).then(function (r) { return r.json(); }).catch(function () { return {}; }).then(function (c) {
    cfg = c || {};
    if (DEMO) return start();
    if (!cfg.apiUrl) { showGate("The CRM isn't connected to its secure database yet. Once the AWS setup is finished, staff will sign in here."); $("#signin").hidden = true; return; }
    var q = new URLSearchParams(location.search);
    if (q.get("code")) {
      var pk = JSON.parse(sessionStorage.getItem("fti_pkce") || "{}"); sessionStorage.removeItem("fti_pkce");
      history.replaceState(null, "", location.pathname + (pk.hash || ""));
      if (q.get("state") !== pk.s) return showGate("Sign-in check failed. Please try again.");
      return tokenCall({ grant_type: "authorization_code", code: q.get("code"), redirect_uri: REDIRECT, code_verifier: pk.v }).then(start).catch(function (e) { showGate(e.message); });
    }
    if (tok) return start();
    showGate();
  });

  // ---------- demo data (only with ?demo=1) ----------
  var D;
  function demo(method, path, body) {
    var P = { client: ["New", "Contacted", "Intake scheduled", "Enrolled", "Not a fit"], provider: ["New", "Contacted", "Training", "Home study", "Approved", "Not a fit"], applicant: ["New", "Screening", "Interview", "Offer", "Hired", "Not a fit"] };
    var t = function (d, hrs) { return new Date(Date.now() - (d * 24 + (hrs || 0)) * 36e5).toISOString(); };
    if (!D) {
      var day = function (n) { return new Date(Date.now() + n * 864e5).toISOString().slice(0, 10); };
      var mk = function (id, pipeline, status, name, extra, d, hrs) {
        return Object.assign({ id: id, pipeline: pipeline, status: status, name: name, createdAt: t(d, hrs == null ? 3 : hrs), updatedAt: t(d), smsConsent: true, contactConsent: true, phone: "+1804555" + String(1000 + d * 37 + id.charCodeAt(1)).slice(-4),
          formLabel: pipeline === "client" ? "Consultation request" : pipeline === "provider" ? "Sponsored Residential provider" : "Job application", fields: {}, attribution: { landing: "/" } }, extra);
      };
      D = { leads: [
        mk("a1", "client", "New", "Jane S.", { service: "Outpatient Therapy", leadSource: "Google (organic)", channel: "Google (organic)" }, 0, 2),
        mk("a2", "client", "New", "Sam T.", { formLabel: "Referral", service: "Intensive In-Home", leadSource: "School", channel: "Direct", contactName: "Ms. Lee", contactRole: "School", organization: "Chesterfield County Public Schools", partnerKey: "chesterfield-county-public-schools", marketingConsent: true, email: "lee@example.org", unread: true, lastSmsAt: t(0, 1), lastSmsText: "Afternoons after 3 work best, thanks!", lastSmsDir: "in", fields: { best_time: "Afternoon" } }, 1),
        mk("a3", "client", "Contacted", "Maria R.", { service: "Mental Health Skill Building", leadSource: "Social worker", channel: "Direct", owner: "tanya@familytransitionsinc.com", lastContactAt: t(3, 1), nextFollowUp: day(0) }, 3),
        mk("a4", "client", "Intake scheduled", "Devon W.", { formLabel: "DD Day Support tour", service: "DD Day Support", leadSource: "Word of mouth", channel: "Social", fields: { days: ["Tuesday", "Thursday"], time: "Morning (9–11 AM)" }, location: "petersburg", nextFollowUp: day(-1), lastContactAt: t(5) }, 6),
        mk("a5", "client", "Enrolled", "Ken P.", { service: "Outpatient Therapy", leadSource: "Doctor or clinician", channel: "AI assistant", owner: "franko", lastContactAt: t(19) }, 20),
        mk("a6", "client", "New", "Caller (804) 555-2211", { formLabel: "Missed call", form: "call", leadSource: "Phone call", channel: "Phone call (missed)", smsConsent: false, unread: true, lastSmsAt: t(0, 0.2), lastSmsText: "Hi, this is Family Transitions. Sorry we missed your call!", lastSmsDir: "out" }, 0, 0.3),
        mk("a7", "client", "Contacted", "Lia M.", { formLabel: "Referral", service: "Intensive In-Home", leadSource: "Probation officer", contactName: "Officer Diaz", contactRole: "Probation officer", organization: "Chesterfield Juvenile Probation", partnerKey: "chesterfield-juvenile-probation", lastContactAt: t(20) }, 21),
        mk("a8", "client", "Enrolled", "Ty B.", { formLabel: "Referral", service: "Intensive In-Home", leadSource: "Probation officer", contactName: "Officer Diaz", contactRole: "Probation officer", organization: "Chesterfield Juvenile Probation", partnerKey: "chesterfield-juvenile-probation", lastContactAt: t(40) }, 41),
        mk("b1", "provider", "New", "Lisa Grant", { service: "Sponsored Residential provider", leadSource: "Radio", channel: "Direct", marketingConsent: true, email: "lisa@example.org", fields: { city: "Petersburg", own_rent: "Own", household: "2", bedroom: "Yes", license: "Yes", bg_ok: "Yes", why: "I cared for my brother for years." } }, 2),
        mk("b2", "provider", "Training", "Robert Hill", { service: "Sponsored Residential provider", leadSource: "Google (organic)", channel: "Google (organic)", lastContactAt: t(10) }, 25),
        mk("c1", "applicant", "Screening", "Alicia Brown", { service: "QMHP-C Counselor", leadSource: "Direct", channel: "Direct", email: "alicia@example.org", resumeKey: "resumes/c1/resume.pdf", fields: { availability: "Full time", credentials: "QMHP-C, CPR" }, lastContactAt: t(3) }, 4),
        mk("c2", "applicant", "Interview", "Marcus Lee", { service: "Direct Support Professional", leadSource: "Indeed", channel: "Referral site: indeed.com", lastContactAt: t(8) }, 9),
      ], acts: {}, enr: {}, partners: { "chesterfield-county-public-schools": { name: "Chesterfield County Public Schools", type: "School", owner: "Franko", notes: "Counselor team at Manchester HS." } },
        seqs: [{ id: "s1", name: "Provider recruitment follow-up", pipeline: "provider", kind: "follow-up", autoForms: ["provider"], active: true, steps: [
          { day: 0, channel: "email", subject: "Thanks for your interest in Sponsored Residential", text: "Hi {first_name}, …" }, { day: 3, channel: "sms", text: "Hi {first_name}, is now a good week for a quick call?" },
          { day: 7, channel: "email", subject: "What a day as a provider looks like", text: "Hi {first_name}, …" }, { day: 14, channel: "sms", text: "Still interested? Reply YES." }] },
          { id: "s2", name: "Referral partner updates", pipeline: "client", kind: "marketing", autoForms: [], active: false, steps: [{ day: 0, channel: "email", subject: "Thank you for referring to Family Transitions", text: "Hi {first_name}, …" }, { day: 30, channel: "email", subject: "Updates from Family Transitions", text: "Hi {first_name}, …" }] }] };
      D.leads.forEach(function (l) { D.acts[l.id] = [{ kind: "created", by: "website", text: l.formLabel + " submitted", at: l.createdAt }]; });
      D.acts.a2.push({ kind: "sms_out", by: "tanya@familytransitionsinc.com", text: "Hi Ms. Lee, thanks for the referral for Sam. When is a good time to talk?", at: t(0, 2), sid: "x" }, { kind: "sms_in", by: "text reply", text: "Afternoons after 3 work best, thanks!", at: t(0, 1) });
      D.acts.a6.push({ kind: "missed_call", by: "phone", text: "Missed call (no-answer)", at: t(0, 0.25) }, { kind: "sms_out", by: "missed-call text-back", text: "Hi, this is Family Transitions. Sorry we missed your call! How can we help? Reply here, or we'll call you back soon. Reply STOP to opt out.", at: t(0, 0.2), sid: "x" });
      Object.keys(D.acts).forEach(function (k) { D.acts[k].sort(function (a, b) { return b.at.localeCompare(a.at); }); });
      D.enr.b1 = [{ seqId: "s1", seqName: "Provider recruitment follow-up", status: "active", step: 1, nextAt: new Date(Date.now() + 2 * 864e5).toISOString(), startedAt: t(1) }];
    }
    var ok = function (x) { return new Promise(function (r) { setTimeout(function () { r(JSON.parse(JSON.stringify(x))); }, 120); }); };
    var no = function (msg) { return Promise.reject(new Error(msg)); };
    var today = new Date().toISOString().slice(0, 10), q = path.split("?")[1] || "", base = path.split("?")[0];
    var m = base.match(/^\/leads\/(\w+)(?:\/(\w+))?/), id = m && m[1], sub = m && m[2], lead = id && D.leads.find(function (l) { return l.id === id; });
    var log = function (kind, text, extra) { var a = Object.assign({ kind: kind, by: "demo", text: text, at: new Date().toISOString() }, extra); D.acts[id].unshift(a); return { activity: a }; };
    var CLOSED = /Not a fit|Enrolled|Approved|Hired/;
    if (base === "/config") return ok({ me: { email: "demo@familytransitionsinc.com", isAdmin: true, groups: ["admin"], pipelines: ["client", "provider", "applicant"] },
      roles: { admin: { label: "Admin" }, intake: { label: "Intake" }, hr: { label: "HR" } }, pipelines: P, smsReady: true, emailReady: true, siteUrl: location.origin, imagesReady: false,
      sequences: D.seqs.map(function (s) { return { id: s.id, name: s.name, pipeline: s.pipeline, active: s.active, kind: s.kind }; }),
      templates: { sms: [{ name: "Missed you", text: "Hi {first_name}, this is Family Transitions. We tried to reach you about your request. Call or text us back at (804) 745-5101 when it's a good time." }] } });
    if (base === "/today") return ok({ today: today, waiting: D.leads.filter(function (l) { return l.status === P[l.pipeline][0] && !l.lastContactAt; }),
      due: D.leads.filter(function (l) { return l.nextFollowUp && l.nextFollowUp <= today && !CLOSED.test(l.status); }), unread: D.leads.filter(function (l) { return l.unread; }),
      stale: D.leads.filter(function (l) { return l.id === "b2"; }) });
    if (base === "/leads" && method === "GET") { var p = q.split("=")[1]; return ok({ leads: D.leads.filter(function (l) { return l.pipeline === p; }) }); }
    if (base === "/leads" && method === "POST") { var nl = { id: "n" + Date.now().toString(36).slice(-6), pipeline: body.pipeline, status: P[body.pipeline][0], name: body.name, phone: body.phone, email: body.email, service: body.service, leadSource: body.leadSource || "Phone call", channel: "Phone / walk-in", formLabel: "Added by staff", smsConsent: body.smsConsent, createdAt: new Date().toISOString(), fields: {} }; D.leads.push(nl); D.acts[nl.id] = [{ kind: "created", by: "demo", text: "Added by staff", at: nl.createdAt }]; return ok({ lead: nl }); }
    if (lead && !sub && method === "GET") return ok({ lead: lead, activity: D.acts[id], enrollments: D.enr[id] || [], smsOptedOut: false });
    if (lead && !sub && method === "PATCH") { if (body.status && body.status !== lead.status) { log("status", lead.status + " → " + body.status); lead.lastContactAt = lead.lastContactAt || new Date().toISOString(); } Object.assign(lead, body); return ok({ lead: lead }); }
    if (sub === "notes") { if (!body.text.trim()) return no("Note is empty."); lead.lastContactAt = new Date().toISOString(); return ok(log("note", body.text)); }
    if (sub === "sms") { if (!body.text.trim()) return no("Message is empty."); var tx = body.text.replace(/\{first_name\}/g, lead.name.split(" ")[0]); Object.assign(lead, { lastSmsAt: new Date().toISOString(), lastSmsText: tx, lastSmsDir: "out", unread: false, lastContactAt: new Date().toISOString() }); return ok(log("sms_out", tx, { sid: "x" })); }
    if (sub === "email") return body.subject && body.text ? ok(log("email_out", body.subject + "\n\n" + body.text)) : no("Subject and message are required.");
    if (sub === "review") return ok(log("review", "Hi " + lead.name.split(" ")[0] + ", thank you for choosing Family Transitions. Would you share a quick review? https://g.page/r/…"));
    if (sub === "resume") return no("Demo mode: no real files.");
    if (sub === "sequence") {
      var s = D.seqs.find(function (x) { return x.id === body.seqId; }); D.enr[id] = D.enr[id] || [];
      var en = D.enr[id].find(function (x) { return x.seqId === body.seqId; });
      if (body.stop) { if (en) { en.status = "stopped"; en.stopReason = "Stopped by staff"; } return ok({ enrollment: en }); }
      if (!en) { en = { seqId: s.id, seqName: s.name, status: "active", step: 0, nextAt: new Date().toISOString(), startedAt: new Date().toISOString() }; D.enr[id].push(en); log("sequence", 'Started sequence "' + s.name + '"'); }
      return ok({ enrollment: en });
    }
    if (base === "/inbox") return ok({ threads: D.leads.filter(function (l) { return l.lastSmsAt; }).sort(function (a, b) { return b.lastSmsAt.localeCompare(a.lastSmsAt); }) });
    if (base === "/partners" && method === "GET") {
      var map = {};
      Object.keys(D.partners).forEach(function (k) { map[k] = Object.assign({ key: k, referrals: 0, enrolled: 0, contacts: [] }, D.partners[k]); });
      D.leads.forEach(function (l) { if (!l.partnerKey) return; var pp = (map[l.partnerKey] = map[l.partnerKey] || { key: l.partnerKey, name: l.organization, referrals: 0, enrolled: 0, contacts: [] });
        pp.referrals++; if (l.status === "Enrolled") pp.enrolled++; if (!pp.lastReferralAt || l.createdAt > pp.lastReferralAt) pp.lastReferralAt = l.createdAt;
        if (l.contactName && !pp.contacts.some(function (c) { return c.name === l.contactName; })) pp.contacts.push({ name: l.contactName, role: l.contactRole, email: l.email, phone: l.phone }); });
      return ok({ partners: Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return b.referrals - a.referrals; }) });
    }
    var pm = base.match(/^\/partners\/(.+)$/);
    if (pm && method === "GET") { var k = decodeURIComponent(pm[1]); return ok({ partner: Object.assign({ key: k }, D.partners[k] || { name: (D.leads.find(function (l) { return l.partnerKey === k; }) || {}).organization }), leads: D.leads.filter(function (l) { return l.partnerKey === k; }) }); }
    if (pm && method === "PUT") { if (!body.name) return no("Partner name is required."); var k2 = decodeURIComponent(pm[1]); if (k2 === "new") k2 = body.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"); D.partners[k2] = body; return ok({ partner: Object.assign({ key: k2 }, body) }); }
    if (base === "/reports") {
      var r = { total: 0, byPipeline: { client: 71, provider: 14, applicant: 6 }, byForm: { "Consultation request": 40, Referral: 22, "Service quiz": 9, "DD Day Support tour": 5, "Sponsored Residential provider": 14, "Job application": 6, "Missed call": 4 }, byChannel: { "Google (organic)": 38, Direct: 33, "AI assistant": 7, Social: 8, "Phone call (missed)": 4 }, bySource: {}, byWeek: {}, statusByPipeline: {}, medianMinutesToContact: 42 };
      for (var w = 12; w >= 0; w--) { var d = new Date(Date.now() - w * 7 * 864e5); d.setDate(d.getDate() - d.getDay()); r.byWeek[d.toISOString().slice(0, 10)] = [3, 5, 4, 6, 8, 5, 7, 9, 6, 10, 8, 11, 9][12 - w]; }
      r.total = Object.keys(r.byWeek).reduce(function (s2, k3) { return s2 + r.byWeek[k3]; }, 0);
      r.bySource = { "Google (organic)": { leads: 31, won: 9 }, School: { leads: 14, won: 6 }, "Social worker": { leads: 12, won: 7 }, "Word of mouth": { leads: 11, won: 5 }, "Doctor or clinician": { leads: 9, won: 4 }, Radio: { leads: 6, won: 1 }, "AI assistant": { leads: 5, won: 2 }, "Probation officer": { leads: 3, won: 1 } };
      Object.keys(P).forEach(function (p2) { r.statusByPipeline[p2] = {}; P[p2].forEach(function (s3, i) { r.statusByPipeline[p2][s3] = [9, 6, 4, 3, 1, 1][i] * (p2 === "client" ? 3 : 1); }); });
      return ok(r);
    }
    if (base === "/website") {
      var nd = Number(q.split("=")[1]) || 28, daily = [], gdaily = [], end = new Date(Date.now() - 3 * 864e5), gend = new Date(Date.now() - 864e5);
      for (var di = nd - 1; di >= 0; di--) {
        var dd = new Date(end - di * 864e5), wk = dd.getDay() % 6 ? 1 : 0.6;
        daily.push({ date: dd.toISOString().slice(0, 10), clicks: Math.round((9 + 6 * Math.sin(di / 3) + (nd - di) / 6) * wk), impressions: Math.round(420 + 90 * Math.cos(di / 4) + (nd - di) * 2) });
        var gd = new Date(gend - di * 864e5), gw = gd.getDay() % 6 ? 1 : 0.55; var ss = Math.round((38 + 9 * Math.sin(di / 2.5) + (nd - di) / 5) * gw);
        gdaily.push({ date: gd.toISOString().slice(0, 10), sessions: ss, users: Math.round(ss * 0.82) });
      }
      var tc = daily.reduce(function (a, x) { return a + x.clicks; }, 0), ti = daily.reduce(function (a, x) { return a + x.impressions; }, 0), ts = gdaily.reduce(function (a, x) { return a + x.sessions; }, 0);
      var qrow = function (k, c, i, pos) { return { key: k, clicks: c, impressions: i, ctr: c / i, position: pos }; };
      var srow = function (k, n, er) { return { key: k, sessions: n, engagementRate: er }; };
      var prevR = function (n) { return { startDate: new Date(Date.now() - (2 * n + 2) * 864e5).toISOString().slice(0, 10), endDate: new Date(Date.now() - (n + 2) * 864e5).toISOString().slice(0, 10) }; };
      return ok({ connected: true, site: "sc-domain:familytransitionsinc.com", property: "368599167", serviceAccount: "fti-crm-search@fti-crm.iam.gserviceaccount.com", days: nd,
        leads: { total: Math.round(ts * 0.024), google: Math.round(nd / 4), ai: Math.max(1, Math.round(nd / 14)), byLanding: { "/": Math.round(nd / 5), "/services/intensive-in-home/": Math.round(nd / 9), "/become-a-provider/": Math.round(nd / 10), "/referrals/": Math.round(nd / 8), "/which-service/": Math.round(nd / 12) } },
        analytics: { data: { range: { startDate: gdaily[0].date, endDate: gdaily[gdaily.length - 1].date }, previous: prevR(nd), daily: gdaily, cachedAt: new Date().toISOString(),
          totals: { sessions: ts, users: Math.round(ts * 0.82), engagementRate: 0.58, avgSeconds: 96 }, previousTotals: { sessions: Math.round(ts * 0.87), users: Math.round(ts * 0.72), engagementRate: 0.54, avgSeconds: 88 },
          channels: [srow("Organic Search", Math.round(ts * 0.47), .61), srow("Direct", Math.round(ts * 0.31), .52), srow("Referral", Math.round(ts * 0.09), .66), srow("Organic Social", Math.round(ts * 0.06), .41), srow("Unassigned", Math.round(ts * 0.03), .3)],
          aiSessions: Math.round(ts * 0.04), aiSources: [srow("chatgpt.com", Math.round(ts * 0.03)), srow("perplexity.ai", Math.round(ts * 0.007)), srow("gemini.google.com", Math.round(ts * 0.003))],
          landing: [srow("/", Math.round(ts * 0.38), .55), srow("/services/intensive-in-home/", Math.round(ts * 0.12), .68), srow("/become-a-provider/", Math.round(ts * 0.09), .7), srow("/careers/", Math.round(ts * 0.08), .62), srow("/referrals/", Math.round(ts * 0.05), .74), srow("/which-service/", Math.round(ts * 0.04), .81), srow("/locations/petersburg/", Math.round(ts * 0.04), .49)],
          devices: [srow("mobile", Math.round(ts * 0.63)), srow("desktop", Math.round(ts * 0.34)), srow("tablet", Math.round(ts * 0.03))] } },
        search: { data: { range: { startDate: daily[0].date, endDate: daily[daily.length - 1].date }, previous: prevR(nd + 2), daily: daily, cachedAt: new Date().toISOString(),
          totals: { clicks: tc, impressions: ti, ctr: tc / ti, position: 14.2 }, previousTotals: { clicks: Math.round(tc * 0.82), impressions: Math.round(ti * 0.9), ctr: tc * 0.82 / (ti * 0.9), position: 16.8 },
          queries: [qrow("family transitions inc", 61, 140, 1.2), qrow("intensive in home services richmond va", 18, 610, 7.4), qrow("sponsored residential provider virginia", 11, 380, 9.1), qrow("dd day support petersburg va", 9, 150, 4.3), qrow("mental health skill building chesterfield", 6, 290, 11.6), qrow("family therapy north chesterfield", 4, 520, 18.2)],
          pages: [qrow("https://familytransitionsinc.com/", 88, 2100, 6.1), qrow("https://familytransitionsinc.com/services/intensive-in-home/", 24, 1300, 9.8), qrow("https://familytransitionsinc.com/become-a-provider/", 15, 700, 10.4), qrow("https://familytransitionsinc.com/services/dd-day-support/", 11, 260, 5.2)],
          devices: [qrow("MOBILE", Math.round(tc * 0.64), Math.round(ti * 0.6), 13.1), qrow("DESKTOP", Math.round(tc * 0.32), Math.round(ti * 0.36), 15.6), qrow("TABLET", Math.round(tc * 0.04), Math.round(ti * 0.04), 14.9)] } } });
    }
    if (!D.emails) D.emails = [Object.assign(window.FTIEmail.cleanDesign(window.FTIEmail.starters(location.origin)[1].design), { id: "e1", updatedAt: t(2) })];
    if (base === "/emails" && method === "GET") return ok({ emails: D.emails.map(function (d) { return { id: d.id, name: d.name, subject: d.subject, updatedAt: d.updatedAt, updatedBy: "demo@familytransitionsinc.com", blocks: d.blocks.length }; }),
      starters: window.FTIEmail.starters(location.origin).map(function (x) { return { id: x.id, label: x.label, description: x.description }; }) });
    if (base === "/emails" && method === "POST") {
      var src = body.starter ? window.FTIEmail.starters(location.origin).find(function (x) { return x.id === body.starter; }).design : body.copyOf ? Object.assign({}, D.emails.find(function (x) { return x.id === body.copyOf; })) : body;
      if (body.copyOf) src.name += " (copy)";
      var nd2 = Object.assign(window.FTIEmail.cleanDesign(src), { id: "e" + Date.now(), updatedAt: new Date().toISOString() }); D.emails.unshift(nd2); return ok({ email: nd2 });
    }
    if (base === "/emails/test") return ok({ sentTo: "demo@familytransitionsinc.com (demo: nothing was sent)" });
    var em = base.match(/^\/emails\/(\w+)$/);
    if (em && method === "GET") return ok({ email: D.emails.find(function (x) { return x.id === em[1]; }) });
    if (em && method === "PUT") { var ei = D.emails.findIndex(function (x) { return x.id === em[1]; }); D.emails[ei] = Object.assign(window.FTIEmail.cleanDesign(body), { id: em[1], updatedAt: new Date().toISOString() }); return ok({ email: D.emails[ei] }); }
    if (em && method === "DELETE") { D.emails = D.emails.filter(function (x) { return x.id !== em[1]; }); return ok({ ok: true }); }
    if (base === "/email-images") return method === "GET" ? ok({ images: [] }) : no("Demo mode: uploads work once you're signed in.");
    if (base === "/sequences" && method === "GET") return ok({ sequences: D.seqs });
    if (base === "/sequences" && method === "POST") { if (body.starters) return ok({ sequences: D.seqs }); if (!body.name) return no("Give the sequence a name."); var ns = Object.assign({ id: "s" + Date.now() }, body); ns.steps = ns.steps.map(function (st) { return Object.assign({}, st, { day: Number(st.day) }); }); D.seqs.push(ns); return ok({ sequence: ns }); }
    var sm = base.match(/^\/sequences\/(\w+)$/);
    if (sm && method === "PUT") { var ix = D.seqs.findIndex(function (x) { return x.id === sm[1]; }); D.seqs[ix] = Object.assign({}, D.seqs[ix], body, { id: sm[1] }); return ok({ sequence: D.seqs[ix] }); }
    if (sm && method === "DELETE") { D.seqs = D.seqs.filter(function (x) { return x.id !== sm[1]; }); return ok({ ok: true }); }
    if (base === "/campaigns") { var n = D.leads.filter(function (l) { return l.pipeline === body.pipeline && l.marketingConsent; }).length; return body.dryRun ? ok({ recipients: n }) : ok({ sent: n, failed: [] }); }
    if (base === "/export") return ok({ csv: "id,name,status\n" + D.leads.filter(function (l) { return l.pipeline === state.pipe; }).map(function (l) { return [l.id, l.name, l.status].join(","); }).join("\n") });
    if (base === "/team" && method === "GET") return ok({ admins: ["demo@familytransitionsinc.com"], users: [
      { username: "u1", email: "demo@familytransitionsinc.com", status: "CONFIRMED", enabled: true, groups: ["admin"] },
      { username: "u2", email: "tanya@familytransitionsinc.com", status: "CONFIRMED", enabled: true, groups: ["intake"] },
      { username: "u3", email: "hr@familytransitionsinc.com", status: "FORCE_CHANGE_PASSWORD", enabled: true, groups: ["hr"] }] });
    if (base === "/team" || /^\/team\//.test(base)) return ok({ ok: true });
    if (base === "/audit") return ok({ date: today, entries: [{ at: new Date().toISOString(), user: "tanya@familytransitionsinc.com", action: "view", leadId: "a2" }, { at: t(0, 1), user: "demo@familytransitionsinc.com", action: "export", detail: "client" }] });
    if (base === "/import") return ok({ created: body.rows.filter(function (r2) { return r2.phone || r2.email; }).length, skipped: body.rows.filter(function (r2) { return !r2.phone && !r2.email; }).length });
    return no("Not available in demo.");
  }
})();
