"use client";

import { useEffect, useState } from "react";
import { createClient } from "@supabase/supabase-js";

// Keep one browser client per app runtime. Recreating it on each render can
// make Supabase Auth open competing sessions against the same local storage.
let supabaseClient;
function getSupabaseClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  if (!supabaseClient) supabaseClient = createClient(url, key);
  return supabaseClient;
}

const emptyForm = {
  storeName: "",
  storeHash: "",
  storefrontOrigin: "",
  yotpoGuid: "",
  yotpoApiKey: "",
  creditTarget: "bigcommerce",
  rebilliaApiKey: "",
  bigCommerceAccessToken: "",
};

export default function MerchantConsole() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabasePublicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const supabase = getSupabaseClient();

  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(Boolean(supabaseUrl && supabasePublicKey));
  const [authMode, setAuthMode] = useState("signup");
  const [authForm, setAuthForm] = useState({ email: "", password: "" });
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState(null);
  const [stores, setStores] = useState([]);
  const [missingMigrations, setMissingMigrations] = useState([]);
  const [widgetClientId, setWidgetClientId] = useState("");
  const [connectionChecks, setConnectionChecks] = useState({});
  const [transferLists, setTransferLists] = useState({});
  const [transferLimits, setTransferLimits] = useState({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!supabase) {
      return;
    }
    // Supabase Auth owns password hashing and session refresh for this portal.
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (!nextSession) setStores([]);
    });
    return () => listener.subscription.unsubscribe();
  }, [supabase]);

  async function api(path, options = {}) {
    const accessToken = session?.access_token;
    const response = await fetch(path, {
      ...options,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...options.headers,
      },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  async function refreshStores() {
    if (!session) return;
    try {
      const data = await api("/api/merchant/stores");
      setStores(data.stores || []);
      setMissingMigrations(data.missingMigrations || []);
      setWidgetClientId(data.widgetClientId || "");
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  useEffect(() => {
    if (!session?.access_token) return;
    let active = true;
    fetch("/api/merchant/stores", {
      headers: { Authorization: `Bearer ${session.access_token}` },
    }).then(async (response) => {
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not load connected stores");
      if (active) {
        setStores(data.stores || []);
        setMissingMigrations(data.missingMigrations || []);
        setWidgetClientId(data.widgetClientId || "");
      }
    }).catch((requestError) => {
      if (active) setError(requestError.message);
    });
    return () => { active = false; };
  }, [session?.access_token]);

  async function submitAuth(event) {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = authMode === "signup"
        ? await supabase.auth.signUp({ email: authForm.email, password: authForm.password })
        : await supabase.auth.signInWithPassword({ email: authForm.email, password: authForm.password });
      if (result.error) throw result.error;
      if (authMode === "signup" && !result.data.session) {
        setNotice("Check your email to confirm the account, then sign in here.");
      } else {
        setNotice(authMode === "signup" ? "Account created. Add your first store below." : "Signed in.");
      }
    } catch (requestError) {
      setError(requestError.message || "Could not authenticate");
    } finally {
      setBusy(false);
    }
  }

  async function saveStore(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api("/api/merchant/stores", {
        method: editingId ? "PUT" : "POST",
        body: JSON.stringify(editingId ? { ...form, id: editingId } : form),
      });
      setForm(emptyForm);
      setEditingId(null);
      await refreshStores();
      setNotice(editingId ? "Store settings updated. Credentials are encrypted before they are saved." : "Store connected. Credentials are encrypted before they are saved.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function disconnectStore(id) {
    if (!window.confirm("Disconnect this store? Its saved integration credentials will be deleted.")) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/merchant/stores?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      await refreshStores();
      setNotice("Store disconnected.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function repairWidget(id) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api("/api/merchant/stores/widget", { method: "POST", body: JSON.stringify({ storeId: id }) });
      await refreshStores();
      setNotice("The rewards widget is installed on the BigCommerce storefront.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function checkStoreConnections(id) {
    setBusy(true);
    setError("");
    try {
      const result = await api("/api/merchant/stores/check", { method: "POST", body: JSON.stringify({ storeId: id }) });
      setConnectionChecks((current) => ({ ...current, [id]: result.connections }));
      setNotice("Provider connection checks completed.");
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function loadTransfers(id) {
    setBusy(true);
    setError("");
    try {
      const result = await api(`/api/merchant/stores/transfers?storeId=${encodeURIComponent(id)}`);
      setTransferLists((current) => ({ ...current, [id]: result.transfers || [] }));
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  function scriptUrlForStore(storeHash) {
    const origin = typeof window !== "undefined" ? window.location.origin : "https://toby-yotpo-api.vercel.app";
    const clientId = widgetClientId || "<APP_CLIENT_ID>";
    return `${origin}/rewards-widget.js?client_id=${encodeURIComponent(clientId)}&store_hash=${encodeURIComponent(storeHash)}`;
  }

  async function copyScriptUrl(store) {
    const url = scriptUrlForStore(store.storeHash);
    try {
      await navigator.clipboard.writeText(url);
      setNotice(`Copied Script Manager URL for ${store.storeName} (${store.storeHash}).`);
    } catch {
      setNotice(`Copy this URL into Script Manager: ${url}`);
    }
  }

  function editStore(store) {
    setEditingId(store.id);
    // Provider secrets are never returned by the API, so enter them again here
    // when saving an edit. This avoids a secret-reveal route in the portal.
    setForm({
      storeName: store.storeName,
      storeHash: store.storeHash,
      storefrontOrigin: store.storefrontOrigin,
      yotpoGuid: "",
      yotpoApiKey: "",
      creditTarget: store.creditTarget || "rebillia",
      rebilliaApiKey: "",
      bigCommerceAccessToken: "",
    });
    setNotice("Edit mode: re-enter Yotpo GUID and key. Saved Rebillia and BigCommerce tokens are kept if left blank.");
    setError("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  if (!supabaseUrl || !supabasePublicKey) {
    return <main className="shell"><section className="panel setup-warning">
      <p className="eyebrow">Merchant console</p><h1>Finish the Supabase setup</h1>
      <p>Add <code>NEXT_PUBLIC_SUPABASE_URL</code> and <code>NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY</code> to your local environment, then restart Next.js.</p>
      <p>See <code>WORKFLOW.md</code> for the database setup steps.</p>
    </section></main>;
  }

  if (loading) return <main className="shell"><section className="panel">Loading your merchant account…</section></main>;

  return <main className="shell">
    <header className="topbar">
      <div><p className="eyebrow">Multi-store loyalty &amp; store credit service</p><h1>Rewards Connector</h1></div>
      {session && <div className="account"><span>{session.user.email}</span><button className="button quiet" onClick={() => supabase.auth.signOut()}>Sign out</button></div>}
    </header>

    {notice && <div className="notice success" role="status">{notice}</div>}
    {error && <div className="notice failure" role="alert">{error}</div>}
    {missingMigrations.length > 0 && (
      <div className="notice failure" role="alert">
        <strong>Supabase database setup incomplete:</strong> run{" "}
        <code>{missingMigrations.join(" and ")}</code> (in <code>supabase/migrations/</code>) in your Supabase SQL Editor so BigCommerce app installation, automatic account iframe tracking, and Yotpo → Rebillia transfers work properly.
      </div>
    )}

    {!session ? <section className="auth-layout">
      <div className="intro"><p className="eyebrow">One service · isolated store connections</p>
        <h2>Connect a store and keep its provider keys on the server.</h2>
        <p>Each merchant signs in, registers a BigCommerce store, and supplies that store’s Yotpo and optional Rebillia credentials. The storefront API selects a store from its signed customer token.</p>
        <div className="mini-flow"><span>Sign in</span><b>→</b><span>Connect store</span><b>→</b><span>Call API</span></div>
      </div>
      <form className="panel auth-card" onSubmit={submitAuth}>
        <p className="eyebrow">Merchant account</p><h2>{authMode === "signup" ? "Create account" : "Welcome back"}</h2>
        <label>Email<input autoComplete="email" type="email" required value={authForm.email} onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })} /></label>
        <label>Password<input autoComplete={authMode === "signup" ? "new-password" : "current-password"} type="password" minLength={8} required value={authForm.password} onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })} /></label>
        <button className="button primary" disabled={busy}>{busy ? "Please wait…" : authMode === "signup" ? "Create account" : "Sign in"}</button>
        <button type="button" className="text-button" onClick={() => { setError(""); setNotice(""); setAuthMode(authMode === "signup" ? "signin" : "signup"); }}>{authMode === "signup" ? "Already registered? Sign in" : "New here? Create an account"}</button>
      </form>
    </section> : <>
      <section className="summary-row">
        <article className="panel summary"><span>Connected stores</span><strong>{stores.length}</strong></article>
        <article className="panel summary"><span>Customer API identity</span><strong>Signed BigCommerce token</strong></article>
        <article className="panel summary"><span>Credential storage</span><strong>AES-256-GCM encrypted</strong></article>
      </section>

      <section className="content-grid">
        <form className="panel store-form" onSubmit={saveStore}>
          <div className="section-heading"><div><p className="eyebrow">Onboarding</p><h2>{editingId ? "Edit store connection" : "Connect a BigCommerce store"}</h2></div><span className="badge">{editingId ? "Editing" : "New connection"}</span></div>
          <p className="muted">The store hash and exact storefront origin bind the connection to its BigCommerce token and CORS policy.</p>
          <div className="form-grid">
            <label>Store display name<input required maxLength={100} placeholder="Example Store" value={form.storeName} onChange={(e) => setForm({ ...form, storeName: e.target.value })} /></label>
            <label>BigCommerce store hash<input required placeholder="abc123xyz" value={form.storeHash} onChange={(e) => setForm({ ...form, storeHash: e.target.value })} /></label>
            <label className="span-two">Storefront origin<input required type="url" placeholder="https://shop.example.com" value={form.storefrontOrigin} onChange={(e) => setForm({ ...form, storefrontOrigin: e.target.value })} /><small>Enter the scheme and host only; no page path.</small></label>
            <label>Yotpo GUID<input required autoComplete="off" value={form.yotpoGuid} onChange={(e) => setForm({ ...form, yotpoGuid: e.target.value })} /></label>
            <label>Yotpo API key<input required autoComplete="new-password" type="password" value={form.yotpoApiKey} onChange={(e) => setForm({ ...form, yotpoApiKey: e.target.value })} /></label>
            <label className="span-two">Credit destination
              <select value={form.creditTarget} onChange={(e) => setForm({ ...form, creditTarget: e.target.value })}>
                <option value="bigcommerce">BigCommerce Store Credit (real customer balance usable at checkout)</option>
                <option value="rebillia">Rebillia Store Credit (direct customer store-credit ledger)</option>
              </select>
            </label>
            <label className="span-two">BigCommerce Store API Access Token <span className="muted inline">({form.creditTarget === "bigcommerce" ? "required unless already saved" : "optional"})</span>
              <input autoComplete="new-password" type="password" value={form.bigCommerceAccessToken} onChange={(e) => setForm({ ...form, bigCommerceAccessToken: e.target.value })} />
              <small>Create in BigCommerce Admin → Settings → API → Store-level API accounts with <strong>Customers: Modify</strong> (and optional Store Information: Read-only). Updates real customer store credit via <code>PUT /v3/customers</code>.</small>
            </label>
            <label className="span-two">Rebillia API key <span className="muted inline">({form.creditTarget === "rebillia" ? "required unless already saved" : "optional"})</span><input autoComplete="new-password" type="password" value={form.rebilliaApiKey} onChange={(e) => setForm({ ...form, rebilliaApiKey: e.target.value })} /><small>Used on the server to read Rebillia store credit balances and credit redeemed points via <code>/v1/customers/:id/store-credit/entries</code>.</small></label>
          </div>
          <div className="form-actions"><button className="button primary" disabled={busy}>{busy ? "Saving…" : editingId ? "Encrypt and save changes" : "Encrypt and connect store"}</button>{editingId && <button type="button" className="button quiet" onClick={() => { setEditingId(null); setForm(emptyForm); }}>Cancel edit</button>}</div>
        </form>

        <aside className="panel guide-card"><p className="eyebrow">Storefront installation</p><h2>Add to any store in 2 minutes</h2>
          <p>After saving a store on the left, copy its personalized script URL from <strong>Your connected stores</strong> below — no BigCommerce Partner account or theme edits required.</p>
          <ol><li><strong>Recommended (Script Manager):</strong> Open <strong>BigCommerce Admin → Storefront → Script Manager → Create a Script</strong>, choose <strong>Footer</strong>, <strong>Storefront pages</strong>, <strong>Script type: URL</strong>, and paste that store’s exact URL from below.</li><li><strong>BigCommerce Store Credit mode:</strong> Create a Store-level API token under <strong>Settings → API → Store-level API accounts</strong> with <strong>Customers: Modify</strong> and paste it into the store form.</li><li><strong>Optional OAuth install:</strong> Set callbacks to <code>/api/bigcommerce/auth</code>, <code>/api/bigcommerce/load</code>, and <code>/api/bigcommerce/uninstall</code> with <code>Content: modify</code>.</li></ol>
          <div className="code-box"><code>BigCommerce loader → /account.php rewards iframe<br />Iframe UI → Yotpo points + Customer store credit ($)<br />Redeem → Yotpo deduction + BigCommerce / Rebillia credit</code><span>Each connected store gets its own ready-to-copy Script Manager URL automatically below.</span></div>
          <p className="small-warning"><strong>Security &amp; trust:</strong> All API keys are encrypted server-side with AES-256-GCM and never sent to storefronts or browsers. For BigCommerce Store Credit, create a <strong>least-privilege Store-level API token</strong> with only <strong>Customers: Modify</strong> (you can revoke it anytime in BigCommerce Admin).</p>
        </aside>
      </section>

      <section className="panel connected-section">
        <div className="section-heading"><div><p className="eyebrow">Tenant records</p><h2>Your connected stores</h2></div><button className="button quiet" disabled={busy} onClick={refreshStores}>Refresh status</button></div>
        {!stores.length ? <p className="muted">No stores connected yet. Add the first one using the form above.</p> : <div className="store-list">{stores.map((store) => <article className="store-card" key={store.id}>
          <div className="store-mark">{store.storeName.slice(0, 1).toUpperCase()}</div>
          <div className="store-details"><h3>{store.storeName}</h3><p><code>{store.storeHash}</code> · {store.storefrontOrigin}</p><div className="chips"><span>{store.creditTarget === "bigcommerce" ? "Target: BigCommerce Store Credit" : "Target: Rebillia Credit"}</span><span>{store.hasYotpoCredentials ? "Yotpo configured" : "Yotpo missing"}</span><span>{store.hasBigCommerceToken ? "BC API token saved" : "BC API token missing"}</span><span>{store.rewardsWidgetInstalled ? "Rewards widget active" : "Script Manager / Widget"}</span></div>
            {connectionChecks[store.id] && <p className="connection-result">Yotpo: {connectionChecks[store.id].yotpo.connected ? "connected" : "not connected"} · BigCommerce Customers API: {connectionChecks[store.id].bigcommerce.tokenConfigured ? (connectionChecks[store.id].bigcommerce.customersApiConnected ? "connected" : `error (${connectionChecks[store.id].bigcommerce.customersApiStatus})`) : "no token"} · Rebillia: {connectionChecks[store.id].rebillia.configured ? (connectionChecks[store.id].rebillia.connected ? "connected" : "not connected") : "not configured"}</p>}
            {transferLists[store.id] && (() => {
              const allTransfers = transferLists[store.id];
              const limit = transferLimits[store.id] || 5;
              const visibleTransfers = allTransfers.slice(0, limit);
              const remainingTransfers = Math.max(0, allTransfers.length - visibleTransfers.length);
              return (
                <div className="transfer-list">
                  <div className="transfer-list-head">
                    <strong>Recent reward transfers</strong>
                    {allTransfers.length > 0 && <span>Showing {visibleTransfers.length} of {allTransfers.length}</span>}
                  </div>
                  {allTransfers.length ? visibleTransfers.map((transfer) => (
                    <p key={transfer.id}>{new Date(transfer.created_at).toLocaleString()} · Option {transfer.redemption_option_id} · {transfer.amount_cents == null ? "amount pending" : `$${(transfer.amount_cents / 100).toFixed(2)}`} · {transfer.status}{transfer.rebillia_credit_id ? ` · Credit #${transfer.rebillia_credit_id}` : ""}{transfer.error_message ? ` · ${transfer.error_message}` : ""}</p>
                  )) : <p>No reward transfers recorded.</p>}
                  {(remainingTransfers > 0 || limit > 5) && (
                    <div className="list-more-bar">
                      {remainingTransfers > 0 && (
                        <button type="button" className="button sm quiet" onClick={() => setTransferLimits((c) => ({ ...c, [store.id]: limit + 10 }))}>
                          Show more ({Math.min(10, remainingTransfers)} more)
                        </button>
                      )}
                      {limit > 5 && (
                        <button type="button" className="button sm quiet" onClick={() => setTransferLimits((c) => ({ ...c, [store.id]: 5 }))}>
                          Show less
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
            <div className="script-snippet">
              <div className="script-snippet-row">
                <strong>Script Manager URL (Footer · Storefront pages · URL)</strong>
                <button type="button" className="button sm quiet" onClick={() => copyScriptUrl(store)}>Copy Script URL</button>
              </div>
              <code>{scriptUrlForStore(store.storeHash)}</code>
            </div>
          </div>
          <div className="store-actions"><button className="button sm quiet" disabled={busy} onClick={() => checkStoreConnections(store.id)}>Test connections</button><button className="button sm quiet" disabled={busy} onClick={() => loadTransfers(store.id)}>Transfer history</button>{store.bigCommerceConnected && <button className="button sm quiet" disabled={busy} onClick={() => repairWidget(store.id)}>{store.rewardsWidgetInstalled ? "Repair widget" : "Install widget"}</button>}<button className="button sm quiet" disabled={busy} onClick={() => editStore(store)}>Edit</button><button className="button sm danger-outline" disabled={busy} onClick={() => disconnectStore(store.id)}>Disconnect</button></div>
        </article>)}</div>}
      </section>
      <footer className="footer-note">Multi-store BigCommerce, Yotpo Loyalty, and Rebillia Store Credit connector.</footer>
    </>}
  </main>;
}
