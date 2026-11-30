// 前端接入 shim：把 LOCUS 前端对 /api/* 的请求改走本站 Site 函数（/functions/v1/app）。
// 放在 index.html 的 <head>，在任何 module 脚本（app.js）之前执行。
// 不改动 app.js / lib/api.js：所有调用都经 fetch 与 /api/* 链接。
(function () {
  window.__LOCUS_SITE_PROXY__ = true;
  var BASE = "/functions/v1/app";

  // 1) 覆盖 fetch：仅改写以 /api/ 开头的同源请求
  var _fetch = window.fetch ? window.fetch.bind(window) : null;
  if (_fetch) {
    window.fetch = function (input, init) {
      try {
        if (typeof input === "string" && input.indexOf("/api/") === 0) return _fetch(BASE + input, init);
      } catch (e) { /* 保底：不改写 */ }
      return _fetch(input, init);
    };
  }

  // 2) 拦截 /api/* 下载链接（原件下载），改走 Site 函数
  document.addEventListener(
    "click",
    function (e) {
      var el = e.target;
      var a = el && el.closest ? el.closest('a[href^="/api/"]') : null;
      if (a) {
        if (a.target === "_blank") {
          a.href = BASE + a.getAttribute("href");
          return;
        }
        e.preventDefault();
        window.location.href = BASE + a.getAttribute("href");
      }
    },
    true
  );
})();
