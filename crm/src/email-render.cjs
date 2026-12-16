/* FTI email designs: one renderer shared by the CRM editor (browser) and the sender (AWS Lambda).
   A design is plain data: { name, subject, preheader, style, blocks: [...] }. This file turns it into
   email-safe HTML (tables + inline styles, 600px, stacks on phones) and a plain-text version.
   Everything people type is escaped; rich text keeps only a short list of safe tags.
   The canonical copy is crm/src/email-render.cjs; public/crm/email-render.js must stay identical (a test checks). */
(function (root) {
  "use strict";

  var FONTS = {
    arial: "Arial, Helvetica, sans-serif", georgia: "Georgia, 'Times New Roman', serif", verdana: "Verdana, Geneva, sans-serif",
    trebuchet: "'Trebuchet MS', Helvetica, sans-serif", tahoma: "Tahoma, Verdana, sans-serif",
  };
  var DEFAULT_STYLE = { bg: "#F1F5F9", card: "#FFFFFF", text: "#1E2A3A", heading: "#083A66", accent: "#0B4F8A", link: "#0B4F8A", font: "arial", size: 16 };
  var TOKENS = { first_name: "First name", name: "Full name", phone: "FTI phone", review_link: "Google review link" };
  var SOCIAL = [["facebook", "Facebook"], ["instagram", "Instagram"], ["linkedin", "LinkedIn"], ["youtube", "YouTube"], ["x", "X"]];
  var MAX_BLOCKS = 40;

  // ---------- helpers ----------
  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
  function str(v, max) { return String(v == null ? "" : v).slice(0, max || 500); }
  function color(v, d) { return /^#[0-9a-f]{6}$/i.test(String(v || "")) ? String(v) : d; }
  function num(v, lo, hi, d) { var n = Math.round(Number(v)); return isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; }
  function pick(v, list, d) { return list.indexOf(v) >= 0 ? v : d; }
  // Links: web, email, phone, or a personalization token like {review_link}. Anything else is dropped.
  function safeUrl(u) {
    u = String(u || "").trim();
    if (/^\{(review_link)\}$/.test(u)) return u;
    if (/^https?:\/\/[^\s"'<>]+$/i.test(u) || /^mailto:[^\s"'<>]+$/i.test(u) || /^tel:[+\d\-(). ]+$/i.test(u)) return u;
    return "";
  }
  function safeImg(u) { u = String(u || "").trim(); return /^https:\/\/[^\s"'<>]+$/i.test(u) ? u : ""; }
  function youtubeId(u) { var m = String(u || "").match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/))([\w-]{11})/); return m ? m[1] : ""; }

  // ---------- rich text: keep only safe tags ----------
  var KEEP = { p: 1, br: 1, strong: 1, b: 1, em: 1, i: 1, u: 1, a: 1, ul: 1, ol: 1, li: 1 };
  function sanitizeRich(html) {
    html = String(html || "").slice(0, 20000).replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|head|title|iframe|object|svg|math)[\s\S]*?<\/\1\s*>/gi, "");
    var out = "", stack = [], re = /<[^>]*>/g, last = 0, m;
    function text(t) { out += t.replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/&(?!(?:[a-z]+|#\d+|#x[0-9a-f]+);)/gi, "&amp;"); }
    while ((m = re.exec(html))) {
      text(html.slice(last, m.index)); last = re.lastIndex;
      var t = m[0].match(/^<(\/?)([a-z][a-z0-9]*)\b([^>]*)>$/i); if (!t) { text(m[0]); continue; }
      var close = !!t[1], name = t[2].toLowerCase(); if (name === "div") name = "p"; if (name === "b") name = "strong"; if (name === "i") name = "em";
      if (!KEEP[name]) continue;
      if (name === "br") { out += "<br>"; continue; }
      if (close) { var at = stack.lastIndexOf(name); if (at < 0) continue; while (stack.length > at) out += "</" + stack.pop() + ">"; continue; }
      if (name === "li" && stack[stack.length - 1] === "li") out += "</" + stack.pop() + ">";
      if (name === "p" && stack.indexOf("p") >= 0) { var pi = stack.lastIndexOf("p"); while (stack.length > pi) out += "</" + stack.pop() + ">"; }
      var attrs = "";
      if (name === "a") { var hm = t[3].match(/href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i); var href = safeUrl(hm ? (hm[2] || hm[3] || hm[4] || "").replace(/&amp;/g, "&") : ""); if (!href) continue; attrs = ' href="' + esc(href) + '"'; }
      out += "<" + name + attrs + ">"; stack.push(name);
    }
    text(html.slice(last));
    while (stack.length) out += "</" + stack.pop() + ">";
    return out.replace(/<p><\/p>/g, "").replace(/(<p><br><\/p>)+$/g, "").trim();
  }
  function richToText(html) {
    return String(html || "").replace(/<a href="([^"]*)">([\s\S]*?)<\/a>/g, function (_, h, t) { t = t.replace(/<[^>]+>/g, ""); h = h.replace(/&amp;/g, "&"); return t === h ? h : t + " (" + h + ")"; })
      .replace(/<li>/g, "\n- ").replace(/<br>/g, "\n").replace(/<\/p>/g, "\n\n").replace(/<[^>]+>/g, "")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
      .replace(/\n{3,}/g, "\n\n").trim();
  }

  // ---------- design cleanup (server and editor run the same rules) ----------
  var BLOCKS = {
    logo: function (b) { return { src: safeImg(b.src), width: num(b.width, 60, 400, 180), align: pick(b.align, ["left", "center", "right"], "center"), href: safeUrl(b.href) }; },
    heading: function (b) { return { text: str(b.text, 200), level: pick(String(b.level), ["1", "2"], "1"), align: pick(b.align, ["left", "center", "right"], "left") }; },
    text: function (b) { return { html: sanitizeRich(b.html), align: pick(b.align, ["left", "center", "right"], "left") }; },
    image: function (b) { return { src: safeImg(b.src), alt: str(b.alt, 200), width: num(b.width, 20, 100, 100), href: safeUrl(b.href), align: pick(b.align, ["left", "center", "right"], "center"), round: !!b.round }; },
    button: function (b) { return { label: str(b.label, 60) || "Learn more", href: safeUrl(b.href), align: pick(b.align, ["left", "center", "right"], "center"), color: color(b.color, ""), textColor: color(b.textColor, "#FFFFFF"), full: !!b.full }; },
    video: function (b) { return { url: str(b.url, 300), caption: str(b.caption, 120) }; },
    imagetext: function (b) { return { src: safeImg(b.src), alt: str(b.alt, 200), href: safeUrl(b.href), html: sanitizeRich(b.html), side: pick(b.side, ["left", "right"], "left") }; },
    divider: function (b) { return { color: color(b.color, "#E2E8F0"), thickness: num(b.thickness, 1, 6, 1) }; },
    spacer: function (b) { return { height: num(b.height, 8, 120, 24) }; },
    social: function (b) { var o = { align: pick(b.align, ["left", "center", "right"], "center") }; SOCIAL.forEach(function (s) { o[s[0]] = safeUrl(b[s[0]]); }); return o; },
  };
  function cleanStyle(s) {
    s = s || {};
    return { bg: color(s.bg, DEFAULT_STYLE.bg), card: color(s.card, DEFAULT_STYLE.card), text: color(s.text, DEFAULT_STYLE.text), heading: color(s.heading, DEFAULT_STYLE.heading),
      accent: color(s.accent, DEFAULT_STYLE.accent), link: color(s.link, DEFAULT_STYLE.link), font: FONTS[s.font] ? s.font : DEFAULT_STYLE.font, size: num(s.size, 13, 20, DEFAULT_STYLE.size) };
  }
  function cleanDesign(d) {
    d = d || {};
    var blocks = (Array.isArray(d.blocks) ? d.blocks : []).filter(function (b) { return b && BLOCKS[b.type]; }).slice(0, MAX_BLOCKS)
      .map(function (b) { var o = BLOCKS[b.type](b); o.type = b.type; return o; });
    return { name: str(d.name, 80).trim() || "Untitled email", subject: str(d.subject, 150), preheader: str(d.preheader, 200), style: cleanStyle(d.style), blocks: blocks };
  }

  // ---------- rendering ----------
  // vars: values for {first_name} etc. Every value is escaped before it lands in the HTML.
  function fill(s, vars, forHref) {
    return String(s).replace(/\{(first_name|name|phone|review_link)\}/g, function (_, k) { var v = vars && vars[k] != null ? String(vars[k]) : ""; return forHref ? encodeURI(v).replace(/%25/g, "%") : esc(v); });
  }
  function fillText(s, vars) { return String(s).replace(/\{(first_name|name|phone|review_link)\}/g, function (_, k) { return vars && vars[k] != null ? String(vars[k]) : ""; }); }
  function href(u, vars) { return esc(fill(u, vars, true)); }
  function richStyled(html, st, vars, align) {
    var p = 'style="margin:0 0 14px;text-align:' + align + '"';
    return fill(html, vars).replace(/<p>/g, "<p " + p + ">").replace(/<ul>/g, '<ul style="margin:0 0 14px;padding-left:22px">').replace(/<ol>/g, '<ol style="margin:0 0 14px;padding-left:22px">')
      .replace(/<li>/g, '<li style="margin:0 0 6px">').replace(/<a href="/g, '<a style="color:' + st.link + ';text-decoration:underline" href="')
      .replace(/<a style="([^"]*)" href="([^"]*)"/g, function (_, s2, h) { return '<a style="' + s2 + '" href="' + esc(fill(h.replace(/&amp;/g, "&"), vars, true)) + '"'; });
  }

  function renderBlock(b, st, vars) {
    var F = FONTS[st.font], pad = "padding:12px 32px;";
    switch (b.type) {
      case "logo":
        if (!b.src) return { pad: pad + "text-align:" + b.align, html: '<span style="font:bold 20px ' + F + ';color:' + st.heading + '">Family Transitions, Inc.</span>' };
        var img = '<img src="' + esc(b.src) + '" width="' + b.width + '" alt="Family Transitions, Inc." style="display:inline-block;width:' + b.width + 'px;max-width:100%;height:auto;border:0">';
        return { pad: "padding:24px 32px 12px;text-align:" + b.align, html: b.href ? '<a href="' + href(b.href, vars) + '">' + img + "</a>" : img };
      case "heading":
        var fs = b.level === "1" ? 28 : 21;
        return { pad: pad + "text-align:" + b.align, html: '<h' + b.level + ' style="margin:0;font:bold ' + fs + "px/1.25 " + F + ";color:" + st.heading + '">' + fill(esc(b.text), vars) + "</h" + b.level + ">" };
      case "text":
        return { pad: "padding:8px 32px 0;text-align:" + b.align, html: '<div style="font:' + st.size + "px/1.6 " + F + ";color:" + st.text + '">' + (richStyled(b.html, st, vars, b.align) || "&nbsp;") + "</div>" };
      case "image":
        if (!b.src) return { pad: pad, html: '<div style="background:#E2E8F0;color:#64748B;font:14px ' + F + ';text-align:center;padding:48px 12px;border-radius:8px">Image: upload or choose a picture</div>' };
        var w = Math.round(536 * b.width / 100);
        var im = '<img class="fluid" src="' + esc(b.src) + '" width="' + w + '" alt="' + esc(b.alt) + '" style="display:inline-block;width:' + w + "px;max-width:100%;height:auto;border:0" + (b.round ? ";border-radius:12px" : "") + '">';
        return { pad: pad + "text-align:" + b.align, html: b.href ? '<a href="' + href(b.href, vars) + '">' + im + "</a>" : im };
      case "button":
        var bg = b.color || st.accent;
        var a = '<a href="' + href(b.href || "#", vars) + '" style="display:' + (b.full ? "block" : "inline-block") + ";background:" + bg + ";color:" + b.textColor + ";font:bold 16px " + F + ';text-decoration:none;padding:14px 28px;border-radius:8px;text-align:center">' + esc(b.label) + "</a>";
        return { pad: "padding:16px 32px;text-align:" + b.align, html: a };
      case "video":
        var id = youtubeId(b.url), link = id ? "https://www.youtube.com/watch?v=" + id : safeUrl(b.url);
        var thumb = id ? '<img class="fluid" src="https://img.youtube.com/vi/' + id + '/hqdefault.jpg" width="536" alt="' + esc(b.caption || "Watch the video") + '" style="display:block;width:536px;max-width:100%;height:auto;border:0;border-radius:12px">'
          : '<div style="background:#0F172A;color:#fff;font:15px ' + F + ';text-align:center;padding:60px 12px;border-radius:12px">Paste a YouTube link</div>';
        return { pad: pad + "text-align:center", html: (link ? '<a href="' + esc(link) + '">' + thumb + "</a>" : thumb) +
          '<div style="padding-top:10px"><a href="' + esc(link || "#") + '" style="display:inline-block;background:#DC2626;color:#fff;font:bold 15px ' + F + ';text-decoration:none;padding:10px 20px;border-radius:999px">&#9654; ' + esc(b.caption || "Watch the video") + "</a></div>" };
      case "imagetext":
        var pic = b.src ? '<img class="fluid" src="' + esc(b.src) + '" width="248" alt="' + esc(b.alt) + '" style="display:block;width:248px;max-width:100%;height:auto;border:0;border-radius:10px">'
          : '<div style="background:#E2E8F0;color:#64748B;font:13px ' + F + ';text-align:center;padding:60px 8px;border-radius:10px">Image</div>';
        if (b.href && b.src) pic = '<a href="' + href(b.href, vars) + '">' + pic + "</a>";
        var txt = '<div style="font:' + st.size + "px/1.6 " + F + ";color:" + st.text + '">' + (richStyled(b.html, st, vars, "left") || "&nbsp;") + "</div>";
        var c1 = '<td class="col" width="248" valign="top" style="width:248px;padding:0 ' + (b.side === "left" ? "20px 0 0" : "0 0 20px") + '">', c2 = '<td class="col" valign="top">';
        var cells = b.side === "left" ? c1 + pic + "</td>" + c2 + txt + "</td>" : c2 + txt + "</td>" + c1.replace("0 0 20px", "0 0 0 20px") + pic + "</td>";
        return { pad: pad, html: '<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>' + cells + "</tr></table>" };
      case "divider":
        return { pad: "padding:12px 32px", html: '<div style="border-top:' + b.thickness + "px solid " + b.color + ';font-size:0;line-height:0">&nbsp;</div>' };
      case "spacer":
        return { pad: "padding:0", html: '<div style="height:' + b.height + "px;font-size:0;line-height:0\">&nbsp;</div>" };
      case "social":
        var links = SOCIAL.filter(function (s) { return b[s[0]]; }).map(function (s) {
          return '<a href="' + esc(b[s[0]]) + '" style="display:inline-block;margin:4px;padding:8px 14px;border-radius:999px;background:' + st.accent + ';color:#fff;font:bold 13px ' + F + ';text-decoration:none">' + s[1] + "</a>";
        }).join("");
        return { pad: pad + "text-align:" + b.align, html: links || '<span style="font:13px ' + F + ';color:#64748B">Add your social media links</span>' };
    }
    return { pad: pad, html: "" };
  }

  // opts: { vars, footer: { org, reason, unsubUrl }, edit: bool (adds data-b for the editor) }
  function render(design, opts) {
    opts = opts || {};
    var d = cleanDesign(design), st = d.style, F = FONTS[st.font], vars = opts.vars || {};
    var rows = d.blocks.map(function (b, i) {
      var r = renderBlock(b, st, vars);
      return '<tr><td' + (opts.edit ? ' data-b="' + i + '"' : "") + ' style="' + r.pad + '">' + r.html + "</td></tr>";
    }).join("\n");
    if (opts.edit && !d.blocks.length) rows = '<tr><td style="padding:60px 32px;text-align:center;font:15px ' + F + ';color:#64748B">Add a block from the left to start.</td></tr>';
    var ft = opts.footer || {};
    var footer = '<tr><td style="padding:20px 32px 28px;text-align:center;font:12px/1.6 ' + F + ';color:#64748B">' +
      esc(ft.org || "Family Transitions, Inc.") + (ft.reason ? "<br>" + esc(ft.reason) : "") +
      (ft.unsubUrl ? '<br><a href="' + esc(ft.unsubUrl) + '" style="color:#64748B;text-decoration:underline">Unsubscribe</a>' : "") + "</td></tr>";
    var pre = d.preheader ? '<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">' + fill(esc(d.preheader), vars) + "&#8203;&nbsp;".repeat(30) + "</div>" : "";
    var html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<meta name="x-apple-disable-message-reformatting"><title>' + fill(esc(d.subject), vars) + "</title>" +
      "<style>@media (max-width:620px){.c{width:100%!important}.col{display:block!important;width:100%!important;padding:0 0 14px!important}img.fluid{width:100%!important;height:auto!important}h1{font-size:24px!important}}</style></head>" +
      '<body style="margin:0;padding:0;background:' + st.bg + '">' + pre +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:' + st.bg + '"><tr><td align="center" style="padding:24px 12px">' +
      '<table role="presentation" class="c" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:600px;background:' + st.card + ';border-radius:12px">\n' + rows + "\n</table>" +
      '<table role="presentation" class="c" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:600px">' + footer + "</table>" +
      "</td></tr></table></body></html>";
    return { subject: fillText(d.subject, vars), preheader: fillText(d.preheader, vars), html: html, text: renderText(d, vars, ft) };
  }

  function renderText(d, vars, ft) {
    var out = [];
    d.blocks.forEach(function (b) {
      if (b.type === "heading") out.push(fillText(b.text, vars).toUpperCase());
      else if (b.type === "text" || b.type === "imagetext") out.push(fillText(richToText(b.html), vars));
      else if (b.type === "button" && b.href) out.push(b.label + ": " + fillText(b.href, vars));
      else if (b.type === "image" && b.href) out.push((b.alt || "Link") + ": " + fillText(b.href, vars));
      else if (b.type === "video") { var id = youtubeId(b.url); out.push((b.caption || "Watch the video") + ": " + (id ? "https://www.youtube.com/watch?v=" + id : b.url)); }
      else if (b.type === "divider") out.push("----------");
      else if (b.type === "social") { var s = SOCIAL.filter(function (x) { return b[x[0]]; }).map(function (x) { return x[1] + ": " + b[x[0]]; }); if (s.length) out.push(s.join("\n")); }
    });
    out.push("--\n" + (ft.org || "Family Transitions, Inc.") + (ft.reason ? "\n" + ft.reason : "") + (ft.unsubUrl ? "\nUnsubscribe: " + ft.unsubUrl : ""));
    return out.filter(Boolean).join("\n\n");
  }

  // ---------- starter templates ----------
  function starters(site) {
    site = String(site || "https://familytransitionsinc.com").replace(/\/$/, "");
    var logo = { type: "logo", src: site + "/assets/email/fti-logo.png", width: 180, align: "center", href: site + "/" };
    var social = { type: "social", facebook: "https://www.facebook.com/", align: "center" };
    var P = function (s) { return "<p>" + s + "</p>"; };
    return [
      { id: "blank", label: "Blank", description: "Logo and a text block", design: { name: "New email", subject: "", preheader: "", blocks: [logo, { type: "text", html: P("Hi {first_name},") + P("") }] } },
      { id: "newsletter", label: "Newsletter", description: "Photo, story, two highlights and a button", design: {
        name: "Monthly newsletter", subject: "News from Family Transitions", preheader: "What's new this month at Family Transitions",
        blocks: [logo, { type: "image", src: site + "/assets/email/photo-home.jpg", alt: "A family together at home", width: 100, round: true },
          { type: "heading", text: "This month at Family Transitions", level: "1" },
          { type: "text", html: P("Hi {first_name},") + P("Here's a quick look at what's happening across our programs in Richmond and Petersburg.") },
          { type: "imagetext", src: site + "/assets/email/photo-day-support-sq.jpg", alt: "Adults at the day support center", side: "left", html: "<p><strong>DD Day Support</strong></p><p>[Short update about the Petersburg center.]</p>" },
          { type: "imagetext", src: site + "/assets/email/photo-residential-sq.jpg", alt: "A sponsored residential home", side: "right", html: "<p><strong>Sponsored Residential</strong></p><p>[Short update about homes and providers.]</p>" },
          { type: "button", label: "See all our services", href: site + "/services/", align: "center" }, { type: "divider" }, social] } },
      { id: "provider", label: "Provider recruitment", description: "Invite people to open their home", design: {
        name: "Become a provider", subject: "Open your home. Change a life.", preheader: "Learn how to become a Sponsored Residential provider",
        blocks: [logo, { type: "image", src: site + "/assets/email/photo-residential.jpg", alt: "A welcoming home", width: 100, round: true },
          { type: "heading", text: "Open your home. Change a life.", level: "1" },
          { type: "text", html: P("Hi {first_name},") + P("Thank you for your interest in becoming a Sponsored Residential provider. Here's what to expect:") + "<ul><li>Training and support from our team</li><li>A home study and approval</li><li>A match with an adult who fits your home</li></ul>" },
          { type: "button", label: "Learn how it works", href: site + "/become-a-provider/", align: "center" },
          { type: "text", html: P("Questions? Call us at {phone}.") }, social] } },
      { id: "event", label: "Event or open house", description: "Date, details and an RSVP button", design: {
        name: "Open house invite", subject: "You're invited: Family Transitions open house", preheader: "Join us on [DATE]",
        blocks: [logo, { type: "heading", text: "You're invited to our open house", level: "1", align: "center" },
          { type: "text", align: "center", html: P("<strong>[DATE] · [TIME]</strong><br>[LOCATION]") + P("Meet our team, tour the space and learn about our services.") },
          { type: "button", label: "RSVP", href: "mailto:[RSVP EMAIL]", align: "center" }, { type: "divider" }, social] } },
      { id: "partners", label: "Referral partner update", description: "For schools, DSS and case managers", design: {
        name: "Referral partner update", subject: "Openings and updates from Family Transitions", preheader: "Current availability and how to refer",
        blocks: [logo, { type: "heading", text: "Updates for our referral partners", level: "1" },
          { type: "text", html: P("Hi {first_name},") + P("Thank you for the families you send our way. Here's our current availability:") + "<ul><li>Intensive In-Home: [availability]</li><li>MH Skill Building: [availability]</li><li>DD Day Support: [availability]</li></ul>" },
          { type: "imagetext", src: site + "/assets/email/photo-referrals-sq.jpg", alt: "A care coordinator on the phone", side: "left", html: "<p><strong>Referring is quick</strong></p><p>Send the short online form or call {phone}. We respond within one business day.</p>" },
          { type: "button", label: "Send a referral", href: site + "/referrals/", align: "center" }, social] } },
    ];
  }

  var API = { FONTS: FONTS, DEFAULT_STYLE: DEFAULT_STYLE, TOKENS: TOKENS, SOCIAL: SOCIAL, MAX_BLOCKS: MAX_BLOCKS, BLOCK_TYPES: Object.keys(BLOCKS),
    sanitizeRich: sanitizeRich, cleanDesign: cleanDesign, render: render, starters: starters, youtubeId: youtubeId, safeUrl: safeUrl, safeImg: safeImg };
  if (typeof module === "object" && module.exports) module.exports = API; else root.FTIEmail = API;
})(typeof window !== "undefined" ? window : globalThis);
