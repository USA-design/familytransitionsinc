/* Preview frame for the CRM email editor. It only shows email HTML the CRM sends it (same site only) and reports
   which block was clicked. Scripts can't run in what it shows: this page's security policy allows only this file. */
(function () {
  "use strict";
  var root = document.getElementById("root"), es = document.getElementById("es");
  function mark(i, scroll) {
    Array.prototype.forEach.call(root.querySelectorAll(".sel"), function (x) { x.classList.remove("sel"); });
    var t = root.querySelector('[data-b="' + i + '"]');
    if (t) { t.classList.add("sel"); if (scroll) t.scrollIntoView({ block: "nearest" }); }
  }
  window.addEventListener("message", function (e) {
    if (e.origin !== location.origin || e.source !== window.parent) return;
    var m = e.data || {};
    if (m.type !== "render" || typeof m.html !== "string") return;
    var doc = new DOMParser().parseFromString(m.html, "text/html");
    es.textContent = Array.prototype.map.call(doc.querySelectorAll("style"), function (s) { return s.textContent; }).join("\n");
    document.body.style.background = doc.body.style.background || "#fff";
    var nodes = Array.prototype.map.call(doc.body.childNodes, function (n) { return document.importNode(n, true); });
    root.replaceChildren.apply(root, nodes);
    mark(m.sel, true);
  });
  root.addEventListener("click", function (e) {
    if (e.target.closest("a")) e.preventDefault();
    var b = e.target.closest("[data-b]");
    window.parent.postMessage({ type: "select", i: b ? Number(b.getAttribute("data-b")) : -1 }, location.origin);
  });
  window.parent.postMessage({ type: "ready" }, location.origin);
})();
