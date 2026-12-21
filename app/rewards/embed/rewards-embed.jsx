"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { extractYotpoOptions, formatCents } from "@/lib/rewards-shared";

function HistoryPager({ shown, total, initialLimit = 5, onMore, onLess }) {
  const remaining = Math.max(0, total - shown);
  if (remaining === 0 && shown <= initialLimit) return null;
  return (
    <div className="rewards-show-more">
      <span>Showing {shown} of {total}</span>
      <div className="rewards-show-more-actions">
        {remaining > 0 && (
          <button type="button" className="rewards-button secondary" onClick={onMore}>
            Show more ({Math.min(10, remaining)} more)
          </button>
        )}
        {shown > initialLimit && (
          <button type="button" className="rewards-button secondary" onClick={onLess}>
            Show less
          </button>
        )}
      </div>
    </div>
  );
}

export default function RewardsEmbed({ storeHash, parentOrigin }) {
  const [token, setToken] = useState("");
  const [tokenSeq, setTokenSeq] = useState(0);
  const [rewards, setRewards] = useState(null);
  const [optionsData, setOptionsData] = useState(null);
  const [rebilliaData, setRebilliaData] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [redemptionLocked, setRedemptionLocked] = useState(false);
  const [notice, setNotice] = useState(null);
  const [loading, setLoading] = useState(true);
  const [creditsLimit, setCreditsLimit] = useState(5);
  const [historyLimit, setHistoryLimit] = useState(5);

  const redemptionKeyFor = (optionId) => {
    const storageKey = `rewards-redemption:${storeHash}:${optionId}`;
    let key = window.sessionStorage.getItem(storageKey);
    if (!key) {
      key = crypto.randomUUID();
      window.sessionStorage.setItem(storageKey, key);
    }
    return { storageKey, key };
  };

  const requestToken = useCallback(() => {
    window.parent.postMessage({ type: "rewards-token-request", storeHash }, parentOrigin);
  }, [parentOrigin, storeHash]);

  useEffect(() => {
    const onMessage = (event) => {
      if (event.source !== window.parent || event.origin !== parentOrigin || !event.data) return;
      if (event.data.type === "rewards-customer-token" && event.data.storeHash === storeHash && typeof event.data.token === "string") {
        setToken(event.data.token);
        setTokenSeq((seq) => seq + 1);
        setNotice(null);
      }
      if (event.data.type === "rewards-auth-required") {
        setLoading(false);
        setNotice({ type: "error", text: "Please sign in to your store account to view and redeem your rewards." });
      }
    };
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ type: "rewards-ready", storeHash }, parentOrigin);
    const timer = window.setTimeout(requestToken, 400);
    // Keep the short-lived BigCommerce Current Customer JWT fresh while the account page stays open.
    const refreshTimer = window.setInterval(requestToken, 12 * 60 * 1000);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(refreshTimer);
      window.removeEventListener("message", onMessage);
    };
  }, [parentOrigin, requestToken, storeHash]);

  const fetchAccountState = useCallback(async (activeToken) => {
    const headers = { Authorization: `Bearer ${activeToken}`, Accept: "application/json" };
    const [customerResponse, optionsResponse, rebilliaResponse] = await Promise.all([
      fetch("/api/rewards/customer", { headers, cache: "no-store" }),
      fetch("/api/rewards/options", { headers, cache: "no-store" }),
      fetch("/api/rebillia/customer", { headers, cache: "no-store" }),
    ]);

    const [customer, options, rebillia] = await Promise.all([
      customerResponse.json().catch(() => ({})),
      optionsResponse.json().catch(() => ({})),
      rebilliaResponse.json().catch(() => ({})),
    ]);

    if (!customerResponse.ok) {
      if (customerResponse.status === 401 && customer.code === "token_expired_or_time_invalid") {
        requestToken();
      }
      const message = customer.error || "Could not load rewards.";
      throw new Error(customer.code ? `${message} (${customer.code})` : message);
    }

    let nextRebillia = null;
    if (rebilliaResponse.ok) {
      nextRebillia = rebillia;
    } else if (rebilliaResponse.status === 404) {
      nextRebillia = {
        customer: null,
        missingProfile: true,
        storeCredit: { totalCents: 0, amountFormatted: "$0.00", currencySymbol: "$", currencyCode: "", count: 0, credits: [] },
      };
    }

    return {
      rewards: customer,
      optionsData: optionsResponse.ok ? options : null,
      optionsError: optionsResponse.ok ? null : (options.error || "Reward cards could not be loaded."),
      rebilliaData: nextRebillia,
    };
  }, [requestToken]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    fetchAccountState(token)
      .then((next) => {
        if (cancelled) return;
        setRewards(next.rewards);
        setOptionsData(next.optionsData);
        setRebilliaData(next.rebilliaData);
        if (next.optionsError) setNotice({ type: "error", text: next.optionsError });
        setLoading(false);
      })
      .catch((error) => {
        if (cancelled) return;
        setNotice({ type: "error", text: error.message || "Could not load rewards. Please refresh." });
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [fetchAccountState, token, tokenSeq]);

  const options = useMemo(() => extractYotpoOptions(optionsData), [optionsData]);
  const creditTarget = rebilliaData?.creditTarget === "bigcommerce" ? "bigcommerce" : "rebillia";
  const bigCommerceCredit = rebilliaData?.bigCommerceCredit ?? null;
  const storeCredit = rebilliaData?.storeCredit ?? null;
  const activeCredit = creditTarget === "bigcommerce" ? bigCommerceCredit : storeCredit;
  const currencySymbol = activeCredit?.currencySymbol || bigCommerceCredit?.currencySymbol || storeCredit?.currencySymbol || "$";
  const pointsBalance = Number(rewards?.points?.balance || 0);

  useEffect(() => {
    const postHeight = () => {
      window.parent.postMessage({ type: "rewards-frame-height", height: document.documentElement.scrollHeight }, parentOrigin);
    };
    postHeight();
    const observer = new ResizeObserver(postHeight);
    observer.observe(document.documentElement);
    return () => observer.disconnect();
  }, [parentOrigin, loading, rewards, options, rebilliaData, notice, busyId, creditsLimit, historyLimit]);

  async function redeem(option) {
    setBusyId(option.id);
    setNotice(null);
    const { storageKey, key } = redemptionKeyFor(option.id);
    try {
      const response = await fetch("/api/rewards/options", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify({ redemptionOptionId: option.id }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 401) requestToken();
        // An explicit upstream rejection is known not to have redeemed points;
        // permit a later deliberate attempt to use a fresh key.
        if (result.code === "YOTPO_REDEMPTION_FAILED") window.sessionStorage.removeItem(storageKey);
        if (String(result.code || "").includes("UNKNOWN") || String(result.code || "").includes("RECOVERY") || String(result.code || "").includes("YOTPO_REDEEMED")) {
          setRedemptionLocked(true);
        }
        setNotice({ type: "error", text: result.error || "This reward could not be redeemed. Please contact the store." });
        return;
      }

      window.sessionStorage.removeItem(storageKey);
      const creditLabel = result.credit?.amountFormatted || formatCents(option.amountCents, currencySymbol);
      const currencyTag = result.credit?.currencyCode ? ` ${result.credit.currencyCode}` : "";
      const newBalTag = result.credit?.newBalanceFormatted ? ` (new balance: ${result.credit.newBalanceFormatted})` : "";
      const successText = result.credit?.target === "bigcommerce"
        ? `${result.reward?.name || option.name} redeemed (${Number(result.reward?.pointsSpent ?? option.pointsCost).toLocaleString()} pts). Added ${creditLabel}${currencyTag} to your BigCommerce store credit${newBalTag}.`
        : `${result.reward?.name || option.name} redeemed (${Number(result.reward?.pointsSpent ?? option.pointsCost).toLocaleString()} pts). Added ${creditLabel}${currencyTag} to your Rebillia store credit${newBalTag}.`;
      setNotice({ type: "success", text: successText });
      const next = await fetchAccountState(token).catch(() => null);
      if (next) {
        setRewards(next.rewards);
        setOptionsData(next.optionsData);
        setRebilliaData(next.rebilliaData);
      }
    } catch {
      setRedemptionLocked(true);
      setNotice({ type: "error", text: "The redemption result could not be confirmed. Refresh or check your activity before trying again." });
    } finally {
      setBusyId(null);
    }
  }

  if (loading) return <main className="rewards-embed"><p className="rewards-muted">Loading your rewards and store credit…</p></main>;
  if (!rewards) {
    return (
      <main className="rewards-embed">
        <p className="rewards-alert error">{notice?.text || "Sign in to view your rewards."}</p>
        <button className="rewards-button secondary" onClick={() => { setNotice(null); setLoading(true); requestToken(); }}>Try again</button>
      </main>
    );
  }

  return (
    <main className="rewards-embed">
      <header className="rewards-header">
        <div>
          <p className="rewards-eyebrow">Rewards &amp; Store Credit</p>
          <h1>{rewards.customer?.firstName ? `Hello, ${rewards.customer.firstName}` : "Rewards account"}</h1>
        </div>
        {rewards.tier?.name && <span className="rewards-tier">{rewards.tier.name} tier</span>}
      </header>

      <section className="rewards-balance-grid">
        <div className="rewards-balance">
          <span>Available Yotpo points</span>
          <strong>{pointsBalance.toLocaleString()}</strong>
          {rewards.points?.nextExpiryAmount > 0 ? (
            <small>{rewards.points.nextExpiryAmount.toLocaleString()} points expire {rewards.points.nextExpiry ? `on ${new Date(rewards.points.nextExpiry).toLocaleDateString()}` : "soon"}</small>
          ) : (
            <small>Redeem points below for instant Rebillia store credit</small>
          )}
        </div>
        <div className="rewards-balance credit">
          <span>{creditTarget === "bigcommerce" ? "Store credit balance" : "Rebillia store credit"}</span>
          <strong>{activeCredit ? activeCredit.amountFormatted : "—"}</strong>
          <small>
            {creditTarget === "bigcommerce"
              ? (bigCommerceCredit
                  ? `Available at BigCommerce checkout${bigCommerceCredit.currencyCode ? ` (${bigCommerceCredit.currencyCode})` : ""}`
                  : "BigCommerce store credit balance could not be loaded")
              : (rebilliaData?.missingProfile
                  ? "Your Rebillia credit profile will be linked on your first redemption"
                  : storeCredit
                    ? `${storeCredit.autoUse ? "Auto-applied to Rebillia orders & subscriptions" : "Available Rebillia store credit"}${storeCredit.currencyCode ? ` (${storeCredit.currencyCode})` : ""}`
                    : "Available store credit could not be loaded")}
          </small>
        </div>
      </section>

      {notice && <p className={`rewards-alert ${notice.type}`} role="status">{notice.text}</p>}

      <section className="rewards-section">
        <div className="rewards-section-heading">
          <h2>Redeem points for store credit</h2>
          <span>{options.length} available</span>
        </div>
        {options.length ? (
          <div className="rewards-cards">
            {options.map((option) => {
              const creditText = formatCents(option.amountCents, currencySymbol);
              const lacksPoints = option.pointsCost > 0 && pointsBalance < option.pointsCost;
              const disabled = busyId !== null || redemptionLocked || lacksPoints;
              let buttonText = `Redeem ${creditText}`;
              if (busyId === option.id) buttonText = creditTarget === "bigcommerce" ? "Adding store credit…" : "Crediting Rebillia…";
              else if (redemptionLocked) buttonText = "Check activity";
              else if (lacksPoints) buttonText = `Need ${(option.pointsCost - pointsBalance).toLocaleString()} more pts`;
              else if (option.pointsCost > 0) buttonText = `Redeem ${creditText} · ${option.pointsCost.toLocaleString()} pts`;

              return (
                <article className="rewards-card" key={option.id}>
                  <div>
                    <div className="rewards-card-top">
                      <span className="rewards-credit-pill">+{creditText} credit</span>
                      {option.pointsCost > 0 && <span className="rewards-points-pill">{option.pointsCost.toLocaleString()} pts</span>}
                    </div>
                    <h3>{option.name}</h3>
                    <p>{option.description || option.costText || `Convert ${option.pointsCost.toLocaleString()} points into ${creditText} store credit`}</p>
                  </div>
                  <button className="rewards-button" disabled={disabled} onClick={() => redeem(option)}>
                    {buttonText}
                  </button>
                </article>
              );
            })}
          </div>
        ) : (
          <p className="rewards-muted">There are no eligible dollar store-credit rewards available right now.</p>
        )}
      </section>

      {creditTarget === "rebillia" && (storeCredit?.entries?.length || storeCredit?.credits?.length) > 0 && (() => {
        const entries = storeCredit.entries ?? storeCredit.credits ?? [];
        const totalCredits = entries.length;
        const visibleCredits = entries.slice(0, creditsLimit);
        return (
          <section className="rewards-section">
            <div className="rewards-section-heading">
              <h2>Store credit history</h2>
              <span>{totalCredits} {totalCredits === 1 ? "entry" : "entries"}</span>
            </div>
            <ul className="rewards-history">
              {visibleCredits.map((item, index) => {
                const isDebit = item.direction === "debit";
                const dateText = item.createdAt ? new Date(item.createdAt).toLocaleDateString() : "";
                const balText = item.balanceAfterFormatted ? `Balance: ${item.balanceAfterFormatted}` : "";
                const subText = [dateText, balText].filter(Boolean).join(" · ") || "Store credit movement";
                return (
                  <li key={`${item.id ?? "credit"}-${index}`}>
                    <div>
                      <strong>{item.reason || item.description}</strong>
                      <small>{subText}</small>
                    </div>
                    <b className={isDebit ? "" : "positive"}>{isDebit ? "-" : "+"}{item.amountFormatted}</b>
                  </li>
                );
              })}
            </ul>
            <HistoryPager
              shown={visibleCredits.length}
              total={totalCredits}
              onMore={() => setCreditsLimit((n) => n + 10)}
              onLess={() => setCreditsLimit(5)}
            />
          </section>
        );
      })()}

      <section className="rewards-section">
        <div className="rewards-section-heading">
          <h2>Recent points activity</h2>
          <span>{rewards.history?.length || 0} entries</span>
        </div>
        {rewards.history?.length ? (() => {
          const totalHistory = rewards.history.length;
          const visibleHistory = rewards.history.slice(0, historyLimit);
          return (
            <>
              <ul className="rewards-history">
                {visibleHistory.map((item, index) => (
                  <li key={`${item.date || "activity"}-${index}`}>
                    <div>
                      <strong>{item.description}</strong>
                      <small>{item.date ? new Date(item.date).toLocaleDateString() : ""}{item.status ? ` · ${item.status}` : ""}</small>
                    </div>
                    <b className={item.points > 0 ? "positive" : ""}>{item.points > 0 ? "+" : ""}{item.points}</b>
                  </li>
                ))}
              </ul>
              <HistoryPager
                shown={visibleHistory.length}
                total={totalHistory}
                onMore={() => setHistoryLimit((n) => n + 10)}
                onLess={() => setHistoryLimit(5)}
              />
            </>
          );
        })() : (
          <p className="rewards-muted">Your rewards activity will appear here.</p>
        )}
      </section>

      <footer className="rewards-footer">
        {creditTarget === "bigcommerce"
          ? "Points and rewards are provided by Yotpo. Redeemed dollar amounts are added directly to your BigCommerce store credit balance."
          : "Points and rewards are provided by Yotpo. Redeemed dollar amounts are credited to your Rebillia account."}
      </footer>
    </main>
  );
}
