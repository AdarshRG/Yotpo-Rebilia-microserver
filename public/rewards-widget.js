/*
 * BigCommerce installs this small loader through its Scripts API. It contains
 * no rewards UI: the UI is rendered by this app inside a hosted iframe.
 */
(function () {
  "use strict";
  var script = document.currentScript || document.querySelector('script[src*="/rewards-widget.js"]');
  if (!script) return;
  var scriptUrl = new URL(script.src);
  var clientId = (scriptUrl.searchParams.get("client_id") || scriptUrl.searchParams.get("amp;client_id") || "").trim();
  var storeHash = (scriptUrl.searchParams.get("store_hash") || scriptUrl.searchParams.get("amp;store_hash") || "").trim().toLowerCase().replace(/^store-/, "");
  var path = window.location.pathname.replace(/\/$/, "");
  var isHttps = window.location.protocol === "https:";
  var isLocal = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
  if ((!isHttps && !isLocal) || (scriptUrl.protocol !== "https:" && !isLocal)) return;
  if (!clientId || !storeHash || (path !== "/account.php" && path !== "/account")) return;

  function mount() {
    if (document.getElementById("rewards-connector-frame")) return;

    var appOrigin = scriptUrl.origin;
    var parentOrigin = window.location.origin;
    var frame = document.createElement("iframe");
    frame.id = "rewards-connector-frame";
    frame.title = "Yotpo rewards and Rebillia store credit";
    frame.loading = "lazy";
    frame.setAttribute("allow", "clipboard-read; clipboard-write");
    frame.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    frame.style.cssText = "display:block;width:100%;min-height:460px;border:0;border-radius:12px;margin:20px auto;max-width:1100px";
    var frameUrl = new URL("/rewards/embed", appOrigin);
    frameUrl.searchParams.set("store_hash", storeHash);
    frameUrl.searchParams.set("parent_origin", parentOrigin);
    frame.src = frameUrl.toString();

    var target = document.querySelector("[data-content-region='account_content']")
      || document.querySelector(".account")
      || document.querySelector(".account-body")
      || document.querySelector("[data-content-region='page_builder_content']")
      || document.querySelector(".page-content")
      || document.querySelector("main")
      || document.querySelector(".body");
    if (target) target.appendChild(frame);
    else document.body.appendChild(frame);

    async function sendFreshCustomerToken() {
      var response = await fetch("/customer/current.jwt?app_client_id=" + encodeURIComponent(clientId), {
        credentials: "same-origin",
        headers: { Accept: "text/plain" },
        cache: "no-store",
      });
      if (!response.ok) {
        frame.contentWindow.postMessage({ type: "rewards-auth-required" }, appOrigin);
        return;
      }
      var token = (await response.text()).trim();
      if (!token) {
        frame.contentWindow.postMessage({ type: "rewards-auth-required" }, appOrigin);
        return;
      }
      // The short-lived customer JWT travels only in memory via postMessage; it is
      // never placed in the iframe URL, browser storage, or a theme template.
      frame.contentWindow.postMessage({ type: "rewards-customer-token", token: token, storeHash: storeHash }, appOrigin);
    }

    window.addEventListener("message", function (event) {
      if (event.origin !== appOrigin || event.source !== frame.contentWindow || !event.data) return;
      if (event.data.type === "rewards-ready" || event.data.type === "rewards-token-request") {
        sendFreshCustomerToken().catch(function () {
          frame.contentWindow.postMessage({ type: "rewards-auth-required" }, appOrigin);
        });
      }
      if (event.data.type === "rewards-frame-height") {
        var height = Number(event.data.height);
        if (Number.isFinite(height)) frame.style.height = Math.max(400, Math.min(height, 4500)) + "px";
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount, { once: true });
  } else {
    mount();
  }
})();
