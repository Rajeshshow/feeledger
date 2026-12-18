"use strict";

(() => {
  const byId = id => document.getElementById(id);
  const all = selector => Array.from(document.querySelectorAll(selector));
  const set = (id, value) => { const el = byId(id); if (el) el.textContent = value; };

  const currencies = { USD: "$", EUR: "€", GBP: "£", CAD: "C$", AUD: "A$", INR: "₹" };
  const names = { upwork: "Upwork", fiverr: "Fiverr", paypal: "PayPal", custom: "Custom" };
  const fxRates = { USD: 1, EUR: 0.92, GBP: 0.79, CAD: 1.38, AUD: 1.53, INR: 92 };
  // Per-currency global source and date: each currency keeps its own source and exact API date.
  const globalFxSources = { USD: "live", EUR: "fallback", GBP: "fallback", CAD: "fallback", AUD: "fallback", INR: "fallback" };
  const globalFxDates = { USD: "", EUR: "", GBP: "", CAD: "", AUD: "", INR: "" };
  let liveState = "loading"; // "loading" | "done"
  const liveListeners = [];
  // Only provider rates are cached. User overrides stay in memory.
  const rateKey = code => "fl-public-rate-v1-" + code;
  const fresh = date => {
    const age = Date.now() - Date.parse(date);
    return age >= 0 && age < 7 * 86400000;
  };
  for (const code of Object.keys(fxRates)) {
    if (code === "USD") continue;
    try {
      const key = rateKey(code);
      const entry = JSON.parse(localStorage.getItem(key));
      if (entry && fresh(entry.date) && Number.isFinite(entry.rate) && entry.rate > 0) {
        fxRates[code] = entry.rate;
      } else if (entry) localStorage.removeItem(key);
    } catch {}
  }

  // ---------------------------------------------------------------------------
  // 1. Shared Exact Integer-Cent Arithmetic (used across Fee Calc & Comparison)
  // ---------------------------------------------------------------------------
  const RATE_UNIT = 1000000n;
  const WHOLE_RATE = 100n * RATE_UNIT;

  // Round a non-negative rational numerator/denominator to nearest integer (halves up).
  function nearest(numerator, denominator) {
    return (2n * numerator + denominator) / (2n * denominator);
  }

  // Parse a non-negative decimal string into BigInt scaled by 10^precision.
  function parseScaledDecimal(raw, precision, label, optional = false, badInput = false) {
    const value = raw.trim();
    if (!value && optional && !badInput) return 0n;
    const match = /^(\d*)(?:\.(\d*))?$/.exec(value);
    if (!match || !(match[1] || match[2]) || (match[2] || "").length > precision) {
      throw new Error(`Enter a non-negative ${label} with up to ${precision} decimal places.`);
    }
    return BigInt(match[1] + (match[2] || "").padEnd(precision, "0"));
  }

  // Shared core calculation engine: fees rounded to nearest cent FIRST, then net = gross - fees.
  function calculatePlatformTotals(amountCents, mode, { rate, fixed, withdraw, fx = 0n }) {
    // Undo the spread before undoing the transaction fee for reverse quotes.
    const beforeFx = mode === "reverse" && fx
      ? nearest(amountCents * WHOLE_RATE, WHOLE_RATE - fx)
      : amountCents;
    const gross = mode === "reverse"
      ? nearest((beforeFx + fixed + withdraw) * WHOLE_RATE, WHOLE_RATE - rate)
      : amountCents;
    const percentageFee = nearest(gross * rate, WHOLE_RATE);
    const remaining = gross - percentageFee - fixed - withdraw;
    const fxFee = remaining > 0n ? nearest(remaining * fx, WHOLE_RATE) : 0n;
    const fees = percentageFee + fixed + withdraw + fxFee;
    return { gross, percentageFee, fixed, withdraw, fxFee, fees, net: gross - fees };
  }

  function formatMoneyCents(cents, currency) {
    const absolute = cents < 0n ? -cents : cents;
    const major = (absolute / 100n).toLocaleString(currency === "INR" ? "en-IN" : "en-US");
    return (cents < 0n ? "−" : "") + (currencies[currency] || "$") + major + "." + String(absolute % 100n).padStart(2, "0");
  }

  function detectLocaleCurrency(fallbackCur = "USD") {
    const pageDefault = document.body.dataset.defaultPayout;
    if (pageDefault && Object.hasOwn(currencies, pageDefault)) return pageDefault;
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
      if (/^Asia\/(Kolkata|Calcutta)$/i.test(tz)) return "INR";
      if (/^Europe\/London$/i.test(tz)) return "GBP";
      if (/^Australia\//i.test(tz)) return "AUD";
      if (/^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina|Montreal)/i.test(tz)) return "CAD";
      if (/^Europe\/(Berlin|Paris|Madrid|Rome|Amsterdam|Brussels|Vienna|Dublin|Lisbon|Helsinki|Athens|Luxembourg|Tallinn|Riga|Vilnius|Ljubljana|Bratislava|Nicosia|Malta|Zagreb)/i.test(tz)) return "EUR";
      const langs = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language]).filter(Boolean);
      const euroRegions = new Set(["AT", "BE", "CY", "DE", "EE", "ES", "FI", "FR", "GR", "HR", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PT", "SI", "SK"]);
      for (const lang of langs) {
        const parts = lang.replace("_", "-").split("-");
        const region = (parts[parts.length - 1] || "").toUpperCase();
        if (region === "IN") return "INR";
        if (region === "GB" || region === "UK") return "GBP";
        if (region === "CA") return "CAD";
        if (region === "AU") return "AUD";
        if (region === "US") return "USD";
        if (euroRegions.has(region)) return "EUR";
      }
    } catch {}
    return fallbackCur;
  }

  // ---------------------------------------------------------------------------
  // 2. Theme Toggle (Light / Dark)
  // ---------------------------------------------------------------------------
  const themeBtn = byId("theme-toggle");
  const themeIcon = byId("theme-icon");
  function syncThemeIcon() {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    if (themeIcon) themeIcon.textContent = isDark ? "☀" : "☾";
    if (themeBtn) themeBtn.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
  }
  syncThemeIcon();
  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      if (next === "dark") document.documentElement.setAttribute("data-theme", "dark");
      else document.documentElement.removeAttribute("data-theme");
      try { localStorage.setItem("fl-theme", next); } catch {}
      syncThemeIcon();
    });
  }

  // ---------------------------------------------------------------------------
  // 3. Tools Dropdown Menu
  // ---------------------------------------------------------------------------
  const dropBtn = document.querySelector(".nav-drop-btn");
  const dropMenu = document.querySelector(".nav-drop-menu");
  if (dropBtn && dropMenu) {
    dropBtn.addEventListener("click", e => {
      e.stopPropagation();
      const open = !dropMenu.hidden;
      dropMenu.hidden = open;
      dropBtn.setAttribute("aria-expanded", String(!open));
    });
    document.addEventListener("click", () => {
      if (!dropMenu.hidden) {
        dropMenu.hidden = true;
        dropBtn.setAttribute("aria-expanded", "false");
      }
    });
  }

  // ---------------------------------------------------------------------------
  // 4. Toast Notification & Clipboard Helper
  // ---------------------------------------------------------------------------
  let toastTimer;
  function notify(message) {
    const toast = byId("toast");
    if (!toast) return;
    clearTimeout(toastTimer);
    toast.textContent = message;
    toast.hidden = false;
    toastTimer = setTimeout(() => { toast.hidden = true; }, 2400);
  }

  async function copyTextToClipboard(text) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      usage("summary_copied");
      notify("Copied!");
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;left:-9999px;top:0";
      document.body.append(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch {}
      finally { ta.remove(); }
      if (ok) { usage("summary_copied"); notify("Copied!"); }
      else window.prompt("Copy summary:", text);
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Dual-Source Live Exchange Rate Loader (Timeout covers fetch + res.json())
  // ---------------------------------------------------------------------------
  async function fetchJsonWithTimeout(url, timeoutMs = 5000) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    let timer = null;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        if (controller) controller.abort();
        reject(new Error("Request timeout"));
      }, timeoutMs);
    });
    try {
      const work = (async () => {
        const res = await fetch(url, {
          cache: "no-store",
          ...(controller ? { signal: controller.signal } : {})
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      })();
      return await Promise.race([work, timeoutPromise]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  function normalizeApiDate(rawDate) {
    if (typeof rawDate !== "string") return "";
    const trimmed = rawDate.trim();
    if (!trimmed) return "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
    return trimmed;
  }

  async function loadLiveRates() {
    const sources = [
      {
        url: "https://api.frankfurter.dev/v1/latest?base=USD",
        parse: data => ({ rates: data && data.rates, date: normalizeApiDate(data && data.date) })
      },
      {
        url: "https://open.er-api.com/v6/latest/USD",
        parse: data => ({
          rates: data && data.rates,
          date: normalizeApiDate(data && data.time_last_update_utc)
        })
      }
    ];
    for (const src of sources) {
      const missingCodes = Object.keys(currencies).filter(c => c !== "USD" && globalFxSources[c] !== "live");
      if (!missingCodes.length) break;
      try {
        const raw = await fetchJsonWithTimeout(src.url, 5000);
        const parsed = src.parse(raw);
        if (!parsed.rates) continue;
        const srcDate = parsed.date || "";
        for (const code of missingCodes) {
          const r = parsed.rates[code];
          if (typeof r === "number" && Number.isFinite(r) && r > 0) {
            fxRates[code] = Number(r.toFixed(4));
            globalFxSources[code] = "live";
            globalFxDates[code] = srcDate;
            if (fresh(srcDate)) {
              try {
                localStorage.setItem(rateKey(code), JSON.stringify({rate: fxRates[code], date: srcDate}));
              } catch {}
            }
          }
        }
      } catch {
        // Timeout or network/JSON error: try next provider
      }
    }
    liveState = "done";
    liveListeners.forEach(fn => fn());
  }

  function formatMoneyFloat(val, cur) {
    const abs = Math.abs(val);
    const formatted = abs.toLocaleString(cur === "INR" ? "en-IN" : "en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    return (val < 0 ? "−" : "") + (currencies[cur] || "$") + formatted;
  }

  function formatRateDisplay(rate) {
    if (!Number.isFinite(rate) || rate <= 0) return "0";
    const decimals = rate < 1 ? 6 : 4;
    return Number(rate.toFixed(decimals)).toFixed(decimals);
  }

  function formatRateInput(rate) {
    if (!Number.isFinite(rate) || rate <= 0) return "";
    const decimals = rate < 1 ? 6 : 4;
    return String(Number(rate.toFixed(decimals)));
  }

  function makeInitialSources() {
    return { USD: "live", EUR: "fallback", GBP: "fallback", CAD: "fallback", AUD: "fallback", INR: "fallback" };
  }

  function makeInitialDates() {
    return { USD: "", EUR: "", GBP: "", CAD: "", AUD: "", INR: "" };
  }

  function rateStatusLabel(source, rateDate = "") {
    if (source === "custom") return "Custom rate applied · Editable";
    if (source === "live") return `Live rate${rateDate ? " (" + rateDate + ")" : ""} · Editable`;
    if (liveState === "loading") return "Loading live rate… (fallback active)";
    return "Fallback rate · Editable";
  }

  const currencySelect = byId("currency");
  const requestedCurrency = new URLSearchParams(location.search).get("currency");
  if (currencySelect && Object.hasOwn(currencies, requestedCurrency)) {
    currencySelect.value = requestedCurrency;
  }

  const pageType = document.body.dataset.page || "info";
  let usage = () => {};
  let quoteLoaded = false;
  // The invoice page consumes and clears the private quote before analytics runs.
  queueMicrotask(() => {
    try { startUsageAnalytics(); } catch { /* Tools work even when analytics is blocked. */ }
  });

  if (pageType === "info") {
    if (currencySelect) {
      currencySelect.addEventListener("change", () => {
        location.assign("/?currency=" + encodeURIComponent(currencySelect.value));
      });
    }
    return;
  }

  // ===========================================================================
  // PAGE A: Main & Dedicated Platform Fee Calculators
  // ===========================================================================
  if (pageType === "fee-calc") {
    let mode = document.body.dataset.defaultMode || "reverse";
    let platform = document.body.dataset.defaultPlatform || "upwork";
    if (document.body.dataset.paypalPreset && byId("pp-rate")) {
      byId("pp-rate").value = document.body.dataset.paypalPreset;
    }
    if (document.body.dataset.paypalConvert && byId("pp-convert")) {
      byId("pp-convert").value = document.body.dataset.paypalConvert;
    }

    let summary = "";
    const fxRateStrings = Object.fromEntries(Object.entries(fxRates).map(([k,v]) => [k, String(v)]));
    const rateSources = makeInitialSources();
    const rateDates = makeInitialDates();
    const fxInput = byId("fx-rate");
    const payoutSelect = byId("payout-currency");
    const manuallyEdited = new Set();
    const explicitPagePayout = document.body.dataset.defaultPayout || "";
    const localePayout = detectLocaleCurrency(currencySelect ? currencySelect.value : "USD");
    let payoutManuallyChosen = false;
    let currentCurrency = "";
    let exchange = RATE_UNIT;
    let activeWithdrawPresetUsdCents = null;
    const editableAmounts = ["amount", "up-withdraw", "custom-fixed"];

    // Inject "Create invoice for $X" handoff button right below Copy button.
    const copyBtn = byId("copy");
    let invoiceBtn = byId("create-invoice-btn");
    if (copyBtn && !invoiceBtn) {
      invoiceBtn = document.createElement("a");
      invoiceBtn.id = "create-invoice-btn";
      invoiceBtn.className = "invoice-handoff-btn";
      invoiceBtn.href = "/invoice-generator";
      invoiceBtn.innerHTML = '<span aria-hidden="true">↗</span> <span id="create-invoice-label">Create invoice</span>';
      copyBtn.after(invoiceBtn);
    }

    function inputValue(id, precision, label, optional = false) {
      const field = byId(id);
      return parseScaledDecimal(field.value, precision, label, optional, Boolean(field.validity?.badInput));
    }

    function convertUsd(cents) {
      return nearest(cents * exchange, RATE_UNIT);
    }

    function formatCentsPlain(cents) {
      return (cents / 100n) + "." + String(cents % 100n).padStart(2, "0");
    }

    function money(cents, curOverride) {
      return formatMoneyCents(cents, curOverride || currencySelect.value);
    }

    const percent = rate => String(rate / RATE_UNIT) + (
      rate % RATE_UNIT ? "." + String(rate % RATE_UNIT).padStart(6, "0").replace(/0+$/, "") : ""
    ) + "%";

    function setSelection(selector, key, value) {
      all(selector).forEach(button => {
        const selected = button.dataset[key] === value;
        button.classList.toggle("active", selected);
        button.setAttribute(button.getAttribute("role") === "tab" ? "aria-selected" : "aria-pressed", String(selected));
      });
    }

    function getQuickValues(cur) {
      if (cur === "INR") return [5000, 10000, 25000, 50000];
      return [100, 250, 500, 1000];
    }

    function updateQuickButtons(cur) {
      const vals = getQuickValues(cur);
      const currentVal = Number(byId("amount").value);
      all("[data-quick]").forEach((btn, idx) => {
        const v = vals[idx];
        btn.dataset.quickVal = String(v);
        btn.textContent = currencies[cur] + v.toLocaleString(cur === "INR" ? "en-IN" : "en-US");
        btn.classList.toggle("active", byId("amount").value.trim() !== "" && Math.abs(currentVal - v) < 0.005);
      });
    }

    function updateFxStatus(cur) {
      const statusEl = byId("fx-status");
      if (!statusEl || cur === "USD") return;
      statusEl.textContent = rateStatusLabel(rateSources[cur], rateDates[cur]);
    }

    function updateExchange(cur) {
      const switched = currentCurrency !== cur;
      if (switched) {
        currentCurrency = cur;
        if (cur !== "USD" && !manuallyEdited.has(cur) && globalFxSources[cur] === "live") {
          fxRateStrings[cur] = String(fxRates[cur]);
          rateSources[cur] = "live";
          rateDates[cur] = globalFxDates[cur];
        }
        fxInput.value = fxRateStrings[cur];
        if (payoutSelect && !payoutManuallyChosen) {
          if (explicitPagePayout && Object.hasOwn(currencies, explicitPagePayout)) {
            payoutSelect.value = explicitPagePayout;
          } else {
            payoutSelect.value = localePayout;
          }
        }
      }
      byId("fx-box").hidden = cur === "USD";
      set("fx-unit", cur);
      updateFxStatus(cur);
      const next = inputValue("fx-rate", 6, "exchange rate");
      if (!next) throw new Error("Enter an exchange rate greater than zero.");
      fxRateStrings[cur] = fxInput.value;
      editableAmounts.forEach(id => { byId(id).disabled = false; });
      if (exchange !== next) {
        exchange = next;
        // Keep typed user amounts intact; only convert active USD withdrawal preset.
        if (activeWithdrawPresetUsdCents !== null) {
          byId("up-withdraw").value = formatCentsPlain(convertUsd(activeWithdrawPresetUsdCents));
        }
      }
      for (const el of all("[data-usd-cents]")) {
        const fee = BigInt(el.dataset.usdCents);
        el.textContent = el.dataset.feeLabel + " " + money(convertUsd(fee));
      }
      set("comp-fixed", money(convertUsd(49n)));
      let currentWithdrawCents = null;
      try { currentWithdrawCents = inputValue("up-withdraw", 2, "withdrawal fee", true); } catch {}
      for (const button of all("[data-preset]")) {
        const presetUsd = BigInt(button.dataset.usdCents);
        const active = activeWithdrawPresetUsdCents !== null
          ? activeWithdrawPresetUsdCents === presetUsd
          : (currentWithdrawCents !== null && currentWithdrawCents === convertUsd(presetUsd));
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      }
    }

    const fxRow = document.createElement("div");
    fxRow.innerHTML = '<span id="fx-fee-label"></span><b id="fx-fee"></b>';
    fxRow.hidden = true;
    byId("fixed").parentElement.after(fxRow);

    // Keep custom India and US spreads separate when switching presets.
    const ppMethod = byId("pp-rate");
    const ppMarkup = byId("pp-convert");
    let indiaSelected = ppMethod.value === "india_export";
    const spreads = { true: "3", false: "0" };
    function syncSpread() {
      const next = ppMethod.value === "india_export";
      if (next === indiaSelected) return;
      spreads[indiaSelected] = ppMarkup.value;
      ppMarkup.value = spreads[next];
      indiaSelected = next;
    }

    function settings() {
      let fx = 0n;
      let rate = 0n, fixed = 0n, withdraw = 0n;
      const ppCrossWrap = byId("pp-cross-wrap");
      if (platform === "upwork") {
        rate = inputValue("up-rate", 6, "service fee");
        if (rate > 15n * RATE_UNIT) throw new Error("Upwork’s service fee must be between 0% and 15%.");
        withdraw = inputValue("up-withdraw", 2, "withdrawal fee", true);
      } else if (platform === "fiverr") {
        rate = 20n * RATE_UNIT + inputValue("fv-convert", 6, "conversion markup", true);
        withdraw = convertUsd(inputValue("fv-withdraw", 2, "withdrawal fee"));
      } else if (platform === "paypal") {
        const method = byId("pp-rate").value;
        const isIndiaExport = method === "india_export";
        if (ppCrossWrap) ppCrossWrap.hidden = isIndiaExport;
        if (isIndiaExport) byId("pp-cross").checked = false;
        let baseRate = 2990000n;
        let baseFixedUsd = 49n;
        if (method === "checkout") { baseRate = 3490000n; baseFixedUsd = 49n; }
        else if (method === "goods") { baseRate = 2990000n; baseFixedUsd = 0n; }
        else if (method === "card") { baseRate = 2990000n; baseFixedUsd = 49n; }
        else if (isIndiaExport) { baseRate = 4400000n; baseFixedUsd = 30n; }
        const markup = inputValue("pp-convert", 6, "conversion markup", true);
        if (isIndiaExport) {
          fx = markup;
          if (fx >= WHOLE_RATE) throw new Error("Conversion markup must be below 100%.");
        }
        rate = baseRate
          + (!isIndiaExport && byId("pp-cross").checked ? 1500000n : 0n)
          + (isIndiaExport ? 0n : markup);
        fixed = baseFixedUsd ? convertUsd(baseFixedUsd) : 0n;
      } else {
        rate = inputValue("custom-rate", 6, "percentage fee");
        fixed = inputValue("custom-fixed", 2, "fixed fee", true);
      }
      if (rate >= WHOLE_RATE && mode === "reverse") {
        throw new Error("The combined percentage must be below 100% to calculate a reverse quote.");
      }
      return { rate, fixed, withdraw, fx };
    }

    function clearVisualComparison(message) {
      if (!byId("visual-bars")) return;
      set("comparison-heading", message || "Enter a valid amount to compare platforms.");
      for (const key of ["direct", "paypal", "upwork", "fiverr"]) {
        set("vbar-val-" + key, "—");
        set("vbar-meta-" + key, "—");
        const fill = byId("vbar-fill-" + key);
        if (fill) fill.style.width = "0%";
      }
    }

    function updateVisualComparison(amount) {
      if (!byId("visual-bars")) return;
      const rows = [
        ["direct", 0n, 0n],
        ["paypal", 3490000n, convertUsd(49n)],
        ["upwork", 10000000n, 0n],
        ["fiverr", 20000000n, 0n]
      ];
      set("comparison-heading", mode === "reverse"
        ? `What to quote to take home ${money(amount)} across platforms (longer bar = higher share kept).`
        : `Compare your ${money(amount)} project across platforms (what you take home).`);
      for (const [key, rate, fixed] of rows) {
        const res = calculatePlatformTotals(amount, mode, { rate, fixed, withdraw: 0n });
        const displayVal = mode === "reverse" ? res.gross : res.net;
        const keepPct = res.gross > 0n ? Math.max(0, Math.min(100, Number(nearest(res.net * 1000n, res.gross)) / 10)) : 0;
        set("vbar-val-" + key, money(displayVal));
        const fill = byId("vbar-fill-" + key);
        if (fill) fill.style.width = keepPct.toFixed(1) + "%";
        set("vbar-meta-" + key, mode === "reverse"
          ? `Keep ${keepPct.toFixed(1)}% · ${money(res.fees)} total fee to add`
          : `Keep ${keepPct.toFixed(1)}% · ${money(res.fees)} fee deducted`);
      }
    }

    function updateLocalPayout(netCents, activeCur) {
      if (!payoutSelect || !byId("local-payout-box")) return;
      const targetCur = payoutSelect.value;
      if (targetCur === activeCur) {
        set("local-payout-amount", money(netCents, activeCur));
        set("local-payout-note", "Same as invoice currency (switch dropdown to convert)");
        return;
      }
      const activeRateToUsd = Number(fxRateStrings[activeCur]) || fxRates[activeCur] || 1;
      const targetRateToUsd = Number(fxRateStrings[targetCur]) || fxRates[targetCur] || 1;
      const netFloat = Number(netCents) / 100;
      const converted = (netFloat / activeRateToUsd) * targetRateToUsd;
      const crossRate = targetRateToUsd / activeRateToUsd;
      set("local-payout-amount", formatMoneyFloat(converted, targetCur));

      const s1 = activeCur === "USD" ? "live" : rateSources[activeCur];
      const s2 = targetCur === "USD" ? "live" : rateSources[targetCur];
      let sourceWord = "fallback rate";
      if (s1 === "custom" || s2 === "custom") sourceWord = "custom rate";
      else if (s1 === "live" && s2 === "live") sourceWord = "live rate";
      set("local-payout-note", `Estimated at ${sourceWord} · 1 ${activeCur} ≈ ${formatRateDisplay(crossRate)} ${targetCur}`);
    }

    function render() {
      const reverse = mode === "reverse";
      const cur = currencySelect.value;
      const symbol = currencies[cur];
      setSelection("[data-mode]", "mode", mode);
      setSelection("[data-platform]", "platform", platform);
      all("[data-settings]").forEach(group => { group.hidden = group.dataset.settings !== platform; });
      set("amount-label", reverse ? "Desired take-home amount" : "Gross invoice amount");
      set("result-label", reverse ? "Gross quote needed" : "Net take-home pay");
      set("amount-symbol", symbol);
      all("[data-cur-symbol]").forEach(el => { el.textContent = symbol; });
      set("rate-read", byId("up-rate").value + "%");
      set("receipt-platform", names[platform]);
      syncSpread();
      fxRow.hidden = true;

      let amount;
      let validRate = false;
      try {
        updateExchange(cur);
        validRate = true;
        updateQuickButtons(cur);
        amount = inputValue("amount", 2, "amount");
        updateVisualComparison(amount);
        const terms = settings();
        const result = calculatePlatformTotals(amount, mode, terms);
        const { gross, percentageFee, fixed, withdraw, fees, net } = result;
        set("result-amount", money(reverse ? gross : net));
        set("gross", money(gross));
        set("percent-label", `Percentage fee (${percent(terms.rate)})`);
        set("percent", money(-percentageFee));
        set("fixed", money(-fixed));
        fxRow.hidden = !terms.fx;
        set("fx-fee-label", "FX after fees (" + percent(terms.fx) + ")");
        set("fx-fee", money(-result.fxFee));
        set("withdrawal", money(-withdraw));
        set("total-fees", money(-fees));
        set("net", money(net));
        updateLocalPayout(net, cur);

        if (invoiceBtn) {
          if (gross > 0n) {
            const params = new URLSearchParams({
              amount: formatCentsPlain(gross),
              currency: cur,
              desc: `${names[platform]} Project Quote`
            });
            invoiceBtn.href = "/invoice-generator#quote=" + params.toString();
            set("create-invoice-label", `Create invoice for ${money(gross)}`);
            invoiceBtn.hidden = false;
          } else {
            invoiceBtn.hidden = true;
          }
        }

        const feeBps = gross ? nearest(fees * 10000n, gross) : 0n;
        const keepBps = 10000n - feeBps;
        const share = bps => {
          const abs = bps < 0n ? -bps : bps;
          return (bps < 0n ? "−" : "") + (abs / 100n) + "." + String(abs % 100n).padStart(2, "0") + "%";
        };
        const keepText = gross ? share(keepBps) : "—";
        const feeText = gross ? share(feeBps) : "—";
        set("keep-share", keepText);
        set("fee-share", feeText);
        byId("keep-bar").style.width = (gross && keepBps > 0n ? Number(keepBps) / 100 : 0) + "%";
        byId("allocation").style.opacity = gross ? "" : "0.25";
        const rateSrcNote = cur !== "USD" ? ` (${rateSources[cur]})` : "";
        const lines = [
          `FeeLedger | ${names[platform]} | ${cur}`,
          ...(cur !== "USD" ? [`Exchange rate: 1 USD = ${fxRateStrings[cur]} ${cur}${rateSrcNote}`] : []),
          reverse ? "Reverse quote" : "Fee breakdown",
          `Gross quote: ${money(gross)}`,
          `Percentage fee (${percent(terms.rate)}): ${money(percentageFee)}`,
          `Fixed fee: ${money(fixed)}`,
          ...(terms.fx ? [`FX after fees (${percent(terms.fx)}): ${money(result.fxFee)}`] : []),
          `Withdrawal fee: ${money(withdraw)}`,
          `Total fees: ${money(fees)} (${feeText})`,
          `Final take-home: ${money(net)}`
        ];
        summary = lines.join("\n");
        byId("error").hidden = true;
        byId("copy").disabled = false;
      } catch (err) {
        if (!validRate) {
          editableAmounts.forEach(id => { byId(id).disabled = true; });
          for (const el of all("[data-usd-cents]")) el.textContent = el.dataset.feeLabel + " —";
          set("comp-fixed", "—");
          clearVisualComparison("Enter a valid exchange rate to compare platforms.");
        } else if (amount === undefined) {
          clearVisualComparison("Enter a valid amount to compare platforms.");
        }
        summary = "";
        byId("copy").disabled = true;
        if (invoiceBtn) invoiceBtn.hidden = true;
        byId("error").hidden = false;
        set("error", err.message);
        for (const id of ["result-amount", "gross", "percent", "fixed", "withdrawal", "total-fees", "net", "keep-share", "fee-share", "local-payout-amount"]) set(id, "—");
        set("local-payout-note", "Enter valid inputs to estimate local payout");
        byId("keep-bar").style.width = "0%";
        byId("allocation").style.opacity = "0.25";
      }
    }

    if (payoutSelect) {
      payoutSelect.addEventListener("change", () => { payoutManuallyChosen = true; render(); });
    }
    byId("copy").addEventListener("click", () => copyTextToClipboard(summary));

    document.addEventListener("click", event => {
      const btn = event.target.closest("[data-mode], [data-platform], [data-preset], [data-quick]");
      if (!btn) return;
      if (btn.dataset.mode) mode = btn.dataset.mode;
      if (btn.dataset.platform) platform = btn.dataset.platform;
      if (btn.hasAttribute("data-preset") && !byId("up-withdraw").disabled) {
        activeWithdrawPresetUsdCents = BigInt(btn.dataset.usdCents);
        byId("up-withdraw").value = formatCentsPlain(convertUsd(activeWithdrawPresetUsdCents));
      }
      if (btn.hasAttribute("data-quick") && !byId("amount").disabled) {
        byId("amount").value = btn.dataset.quickVal || "500";
      }
      render();
    });

    document.addEventListener("input", event => {
      if (event.target.id === "fx-rate") {
        manuallyEdited.add(currencySelect.value);
        rateSources[currencySelect.value] = "custom";
        rateDates[currencySelect.value] = "";
      }
      if (event.target.id === "up-withdraw") {
        activeWithdrawPresetUsdCents = null;
      }
      render();
    });
    document.addEventListener("change", render);

    liveListeners.push(() => {
      for (const code of Object.keys(currencies)) {
        if (code === "USD" || manuallyEdited.has(code)) continue;
        // Only update currencies that were ACTUALLY returned live by the API
        if (globalFxSources[code] !== "live") continue;
        fxRateStrings[code] = String(fxRates[code]);
        rateSources[code] = "live";
        rateDates[code] = globalFxDates[code];
        if (code === currentCurrency) {
          fxInput.value = fxRateStrings[code];
        }
      }
      render();
    });

    render();
    loadLiveRates();
  }

  // ===========================================================================
  // PAGE B: Dedicated Platform Comparison Page (USES SHARED EXACT CENT ENGINE!)
  // ===========================================================================
  if (pageType === "platform-compare") {
    const pcFxStrings = Object.fromEntries(Object.entries(fxRates).map(([k,v]) => [k, String(v)]));
    const pcSources = makeInitialSources();
    const pcDates = makeInitialDates();
    const pcManual = new Set();
    let activeCur = currencySelect.value;

    function clearCompareOutputs(msg) {
      const errEl = byId("pc-error");
      errEl.hidden = false;
      errEl.textContent = msg;
      set("pc-heading", "Enter valid inputs to compare platforms.");
      for (const k of ["direct", "paypal", "upwork", "fiverr"]) {
        set("pc-val-" + k, "—");
        set("pc-meta-" + k, "—");
        const b = byId("pc-bar-" + k); if (b) b.style.width = "0%";
      }
    }

    function renderCompare(switched = false) {
      const cur = currencySelect.value;
      const box = byId("pc-fx-box");
      const rateIn = byId("pc-fx-rate");
      const status = byId("pc-fx-status");
      const errEl = byId("pc-error");

      if (switched) {
        activeCur = cur;
        if (cur !== "USD" && !pcManual.has(cur) && globalFxSources[cur] === "live") {
          pcFxStrings[cur] = String(fxRates[cur]);
          pcSources[cur] = "live";
          pcDates[cur] = globalFxDates[cur];
        }
        if (cur !== "USD") rateIn.value = pcFxStrings[cur];
      }

      box.hidden = cur === "USD";
      set("pc-fx-unit", cur);
      set("pc-symbol", currencies[cur]);

      let activeRateBigInt = RATE_UNIT;
      if (cur !== "USD") {
        try {
          activeRateBigInt = parseScaledDecimal(rateIn.value, 6, "exchange rate", false, Boolean(rateIn.validity?.badInput));
          if (!activeRateBigInt) throw new Error("Enter an exchange rate greater than zero.");
        } catch (err) {
          set("pc-pp-fixed", "—");
          clearCompareOutputs(err.message);
          return;
        }
        pcFxStrings[cur] = rateIn.value.trim();
        status.textContent = rateStatusLabel(pcSources[cur], pcDates[cur]);
      }

      let amtCents;
      try {
        const amtField = byId("pc-amount");
        amtCents = parseScaledDecimal(amtField.value, 2, "project budget", false, Boolean(amtField.validity?.badInput));
      } catch (err) {
        clearCompareOutputs(err.message);
        return;
      }

      const rawUpStr = byId("pc-upwork-rate").value.trim();
      let upRateBigInt;
      let upRateDisplay = rawUpStr === "" ? "10" : rawUpStr;
      try {
        upRateBigInt = parseScaledDecimal(upRateDisplay, 6, "Upwork service fee");
        if (upRateBigInt > WHOLE_RATE) throw new Error("Upwork service fee must be between 0% and 100%.");
      } catch (err) {
        clearCompareOutputs(err.message);
        return;
      }

      errEl.hidden = true;
      const ppFixedCents = nearest(49n * activeRateBigInt, RATE_UNIT);

      set("pc-upwork-read", upRateDisplay + "%");
      set("pc-upwork-label", `(${upRateDisplay}% selected)`);
      set("pc-pp-fixed", formatMoneyCents(ppFixedCents, cur));
      set("pc-heading", `Compare your ${formatMoneyCents(amtCents, cur)} project`);

      const quickBase = cur === "INR" ? [10000, 25000, 50000, 100000] : [250, 500, 1000, 2500];
      all("[data-pc-quick]").forEach((btn, i) => {
        btn.dataset.pcQuickVal = String(quickBase[i]);
        btn.textContent = currencies[cur] + quickBase[i].toLocaleString(cur === "INR" ? "en-IN" : "en-US");
        btn.classList.toggle("active", amtCents === BigInt(quickBase[i]) * 100n);
      });

      // Exact same calculatePlatformTotals() rounding rule as main calculator!
      const rows = [
        ["direct", 0n, 0n],
        ["paypal", 3490000n, amtCents > 0n ? ppFixedCents : 0n],
        ["upwork", upRateBigInt, 0n],
        ["fiverr", 20000000n, 0n]
      ];
      rows.forEach(([key, rate, fixed]) => {
        const res = calculatePlatformTotals(amtCents, "breakdown", { rate, fixed, withdraw: 0n });
        const keepCents = res.net > 0n ? res.net : 0n;
        const pct = res.gross > 0n ? Math.max(0, Math.min(100, Number(nearest(keepCents * 1000n, res.gross)) / 10)) : 0;
        set("pc-val-" + key, formatMoneyCents(keepCents, cur));
        const bar = byId("pc-bar-" + key);
        if (bar) bar.style.width = pct.toFixed(1) + "%";
        set("pc-meta-" + key, `Keep ${pct.toFixed(1)}% · ${formatMoneyCents(res.fees, cur)} fee`);
      });
    }

    currencySelect.addEventListener("change", () => renderCompare(true));
    byId("pc-amount").addEventListener("input", () => renderCompare(false));
    byId("pc-fx-rate").addEventListener("input", () => {
      pcManual.add(activeCur);
      pcSources[activeCur] = "custom";
      pcDates[activeCur] = "";
      pcFxStrings[activeCur] = byId("pc-fx-rate").value.trim();
      renderCompare(false);
    });
    byId("pc-upwork-rate").addEventListener("input", () => renderCompare(false));
    document.addEventListener("click", e => {
      const btn = e.target.closest("[data-pc-quick]");
      if (!btn) return;
      const v = btn.dataset.pcQuickVal;
      if (!v) return;
      byId("pc-amount").value = v;
      renderCompare(false);
    });
    liveListeners.push(() => {
      for (const code of Object.keys(currencies)) {
        if (code === "USD" || pcManual.has(code)) continue;
        if (globalFxSources[code] !== "live") continue;
        pcFxStrings[code] = String(fxRates[code]);
        pcSources[code] = "live";
        pcDates[code] = globalFxDates[code];
        if (code === activeCur) {
          byId("pc-fx-rate").value = pcFxStrings[activeCur];
        }
      }
      renderCompare(false);
    });

    renderCompare(activeCur !== "USD");
    loadLiveRates();
  }

  // ===========================================================================
  // PAGE C: Freelance Hourly Rate Calculator
  // ===========================================================================
  if (pageType === "hourly-calc") {
    let hrSummary = "";

    function updateQuickHrButtons(cur, income, hasValue) {
      const presets = cur === "INR" ? [600000, 1200000, 1800000, 3000000] : [30000, 60000, 90000, 120000];
      all("[data-hr-quick]").forEach((btn, idx) => {
        const v = presets[idx];
        btn.dataset.hrQuickVal = String(v);
        btn.textContent = currencies[cur] + v.toLocaleString(cur === "INR" ? "en-IN" : "en-US");
        btn.classList.toggle("active", hasValue && Math.abs(income - v) < 1);
      });
    }

    function clearHrOutputs(msg) {
      const errEl = byId("hr-error");
      errEl.hidden = false;
      errEl.textContent = msg;
      for (const id of ["hr-result", "hr-day", "hr-annual-hours", "hr-gross", "hr-exp-year", "hr-deductions", "hr-monthly-net"]) set(id, "—");
      hrSummary = "";
      byId("hr-copy").disabled = true;
    }

    function renderHourly() {
      const cur = currencySelect.value;
      set("hr-cur-tag", cur);
      all("[data-cur-symbol]").forEach(el => { el.textContent = currencies[cur]; });

      const rawIncStr = byId("hr-income").value.trim();
      const income = rawIncStr === "" ? NaN : Number(rawIncStr);
      const monthlyExp = byId("hr-expenses").value.trim() === "" ? 0 : Number(byId("hr-expenses").value);
      const hrsWeek = Number(byId("hr-hours").value);
      const weeksOff = byId("hr-weeks-off").value.trim() === "" ? 0 : Number(byId("hr-weeks-off").value);
      const taxPct = byId("hr-tax").value.trim() === "" ? 0 : Number(byId("hr-tax").value);
      const feePct = byId("hr-fee").value.trim() === "" ? 0 : Number(byId("hr-fee").value);

      updateQuickHrButtons(cur, Number.isFinite(income) ? income : 0, rawIncStr !== "");

      if (!Number.isFinite(income) || income < 0 || !Number.isFinite(monthlyExp) || monthlyExp < 0 || !Number.isFinite(taxPct) || taxPct < 0 || !Number.isFinite(feePct) || feePct < 0) {
        clearHrOutputs("Enter valid non-negative numbers for income, expenses, tax, and fees.");
        return;
      }
      const workWeeks = 52 - weeksOff;
      const annualHrs = hrsWeek * workWeeks;
      const combined = (taxPct + feePct) / 100;
      if (!Number.isFinite(annualHrs) || annualHrs <= 0 || workWeeks <= 0) {
        clearHrOutputs("Enter at least 1 billable hour per week and fewer than 52 weeks off.");
        return;
      }
      if (combined >= 1) {
        clearHrOutputs("Combined tax and platform fee percentage must be below 100%.");
        return;
      }

      byId("hr-error").hidden = true;
      byId("hr-copy").disabled = false;
      const annualExp = monthlyExp * 12;
      const grossNeeded = (income + annualExp) / (1 - combined);
      const deductions = grossNeeded - income - annualExp;
      const hourly = grossNeeded / annualHrs;
      const dayRate = hourly * 8;

      set("hr-result", formatMoneyFloat(hourly, cur) + "/hr");
      set("hr-day", formatMoneyFloat(dayRate, cur));
      set("hr-annual-hours", annualHrs.toLocaleString("en-US") + " hrs");
      set("hr-gross", formatMoneyFloat(grossNeeded, cur));
      set("hr-exp-year", formatMoneyFloat(annualExp, cur));
      set("hr-deductions", formatMoneyFloat(deductions, cur));
      set("hr-monthly-net", formatMoneyFloat(income / 12, cur));

      hrSummary = [
        `FeeLedger | Hourly Rate Plan (${cur})`,
        `Recommended hourly rate: ${formatMoneyFloat(hourly, cur)}/hr`,
        `8-hour day rate: ${formatMoneyFloat(dayRate, cur)}`,
        `Annual billable hours: ${annualHrs}`,
        `Annual gross target: ${formatMoneyFloat(grossNeeded, cur)}`,
        `Monthly net goal: ${formatMoneyFloat(income / 12, cur)}`
      ].join("\n");
    }

    currencySelect.addEventListener("change", renderHourly);
    byId("hr-income").addEventListener("input", renderHourly);
    byId("hr-expenses").addEventListener("input", renderHourly);
    document.addEventListener("click", e => {
      const btn = e.target.closest("[data-hr-quick]");
      if (!btn) return;
      const v = Number(btn.dataset.hrQuickVal);
      if (!Number.isFinite(v)) return;
      byId("hr-income").value = String(v);
      renderHourly();
    });
    ["hr-hours", "hr-weeks-off", "hr-tax", "hr-fee"].forEach(id => {
      byId(id).addEventListener("input", renderHourly);
    });
    byId("hr-copy").addEventListener("click", () => copyTextToClipboard(hrSummary));

    renderHourly();
  }

  // ===========================================================================
  // PAGE D: Freelancer Currency Converter (PER-CURRENCY SOURCE CHECK!)
  // ===========================================================================
  if (pageType === "fx-calc") {
    let fxSummary = "";
    const fromSel = byId("cc-from");
    const toSel = byId("cc-to");
    const amtInput = byId("cc-amount");
    const rateInput = byId("cc-rate-input");
    const spreadInput = byId("cc-spread");
    const resetRateBtn = byId("cc-reset-rate");
    const errEl = byId("cc-error");
    let prevFrom = fromSel.value;
    let prevTo = toSel.value;
    let customPairRate = null; // null = use live/fallback pair rate

    function getMarketPairRate(from, to) {
      return (fxRates[to] || 1) / (fxRates[from] || 1);
    }

    function getPairSource(from, to) {
      if (customPairRate !== null) return "custom";
      const sFrom = from === "USD" ? "live" : globalFxSources[from];
      const sTo = to === "USD" ? "live" : globalFxSources[to];
      return (sFrom === "live" && sTo === "live") ? "live" : "fallback";
    }

    function getPairDateLabel(from, to) {
      const dFrom = from !== "USD" ? globalFxDates[from] : "";
      const dTo = to !== "USD" ? globalFxDates[to] : "";
      if (dFrom && dTo) {
        return dFrom === dTo ? dFrom : `${from} ${dFrom}, ${to} ${dTo}`;
      }
      return dFrom || dTo || "";
    }

    function updateQuickCcButtons(from, amt, hasValue) {
      const presets = from === "INR" ? [5000, 25000, 50000, 100000] : [100, 500, 1000, 5000];
      all("[data-cc-quick]").forEach((btn, idx) => {
        const v = presets[idx];
        btn.dataset.ccQuickVal = String(v);
        btn.textContent = currencies[from] + v.toLocaleString(from === "INR" ? "en-IN" : "en-US");
        btn.classList.toggle("active", hasValue && Math.abs(amt - v) < 0.01);
      });
    }

    function clearFxOutputs(msg) {
      errEl.hidden = false;
      errEl.textContent = msg;
      fxSummary = "";
      byId("cc-copy").disabled = true;
      for (const id of ["cc-result", "cc-mid", "cc-after-spread", "cc-loss", "cc-eff-rate", "cc-inverse-line"]) set(id, "—");
      set("cc-bar-heading", "Enter valid inputs to compare FX spreads.");
      for (let i = 0; i < 4; i++) {
        set("cc-bar-val-" + i, "—");
        set("cc-bar-meta-" + i, "—");
        const f = byId("cc-bar-fill-" + i);
        if (f) f.style.width = "0%";
      }
    }

    function renderFx(syncRateField = false) {
      const from = fromSel.value;
      const to = toSel.value;
      const marketRate = getMarketPairRate(from, to);
      const pairSource = getPairSource(from, to);

      set("cc-from-sym", currencies[from]);
      set("cc-pair", `${from} → ${to}`);
      set("cc-rate-label", `Exchange rate (1 ${from} =)`);
      set("cc-rate-unit", to);

      if (syncRateField) {
        const r = customPairRate !== null ? customPairRate : marketRate;
        rateInput.value = formatRateInput(r);
      }

      const rawAmtStr = amtInput.value.trim();
      const amt = rawAmtStr === "" ? NaN : Number(rawAmtStr);
      updateQuickCcButtons(from, Number.isFinite(amt) ? amt : 0, rawAmtStr !== "");

      const status = byId("cc-status");
      if (status) {
        if (pairSource === "custom") {
          status.textContent = "Custom exchange rate applied · Click Reset to restore live rate";
        } else if (pairSource === "live") {
          const pairDate = getPairDateLabel(from, to);
          status.textContent = `Live rate${pairDate ? " (" + pairDate + ")" : ""} · Editable`;
        } else if (liveState === "loading") {
          status.textContent = "Loading live rates… (fallback active)";
        } else {
          status.textContent = "Fallback rate active · Editable";
        }
      }
      resetRateBtn.hidden = customPairRate === null;

      if (rawAmtStr === "" || !Number.isFinite(amt) || amt < 0) {
        clearFxOutputs("Enter a non-negative amount to convert.");
        return;
      }

      const rawRateStr = rateInput.value.trim();
      const parsedRate = Number(rawRateStr);
      if (!rawRateStr || !Number.isFinite(parsedRate) || parsedRate <= 0) {
        clearFxOutputs("Enter an exchange rate greater than zero.");
        return;
      }

      const rawSpreadStr = spreadInput.value.trim();
      const spreadPct = rawSpreadStr === "" ? 0 : Number(rawSpreadStr);
      if (!Number.isFinite(spreadPct) || spreadPct < 0 || spreadPct >= 100) {
        clearFxOutputs("Enter an FX spread between 0% and 99.9%.");
        return;
      }

      errEl.hidden = true;
      byId("cc-copy").disabled = false;

      const activeRate = parsedRate;
      const inverseRate = 1 / activeRate;
      const midVal = amt * activeRate;
      const effRate = activeRate * (1 - spreadPct / 100);
      const afterSpread = amt * effRate;
      const loss = midVal - afterSpread;

      set("cc-rate-line", `1 ${from} = ${formatRateDisplay(activeRate)} ${to}`);
      set("cc-inverse-line", `1 ${to} = ${formatRateDisplay(inverseRate)} ${from}`);
      set("cc-result", formatMoneyFloat(midVal, to));
      set("cc-mid", formatMoneyFloat(midVal, to));
      set("cc-custom-label", `After ${spreadPct}% FX spread`);
      set("cc-after-spread", formatMoneyFloat(afterSpread, to));
      set("cc-loss", "−" + formatMoneyFloat(loss, to));
      set("cc-eff-rate", `${formatRateDisplay(effRate)} ${to}`);

      set("cc-bar-heading", `See how different FX spreads affect ${formatMoneyFloat(amt, from)} converted to ${to}.`);
      const tiers = [0, 0.6, 2.5, 4.0];
      tiers.forEach((sp, idx) => {
        const val = midVal * (1 - sp / 100);
        const diff = midVal - val;
        const pct = amt > 0 ? (100 - sp) : 0;
        set("cc-bar-val-" + idx, formatMoneyFloat(val, to));
        const fill = byId("cc-bar-fill-" + idx);
        if (fill) fill.style.width = pct.toFixed(1) + "%";
        set("cc-bar-meta-" + idx, idx === 0
          ? `${pct.toFixed(1)}% of wholesale value · ${formatMoneyFloat(0, to)} spread`
          : `${pct.toFixed(1)}% of value · −${formatMoneyFloat(diff, to)} spread`);
      });

      fxSummary = [
        `FeeLedger | Currency Conversion (${from} → ${to})`,
        `Amount: ${formatMoneyFloat(amt, from)}`,
        `Rate (${pairSource}): 1 ${from} = ${formatRateDisplay(activeRate)} ${to}`,
        `Mid-market payout: ${formatMoneyFloat(midVal, to)}`,
        `After ${spreadPct}% spread: ${formatMoneyFloat(afterSpread, to)} (FX loss: ${formatMoneyFloat(loss, to)})`
      ].join("\n");
    }

    fromSel.addEventListener("change", () => {
      if (fromSel.value === toSel.value) {
        toSel.value = prevFrom !== fromSel.value ? prevFrom : (fromSel.value === "USD" ? "INR" : "USD");
      }
      prevFrom = fromSel.value;
      prevTo = toSel.value;
      customPairRate = null;
      renderFx(true);
    });

    toSel.addEventListener("change", () => {
      if (toSel.value === fromSel.value) {
        fromSel.value = prevTo !== toSel.value ? prevTo : (toSel.value === "USD" ? "INR" : "USD");
      }
      prevFrom = fromSel.value;
      prevTo = toSel.value;
      customPairRate = null;
      renderFx(true);
    });

    byId("cc-swap").addEventListener("click", () => {
      const oldFrom = fromSel.value;
      fromSel.value = toSel.value;
      toSel.value = oldFrom;
      prevFrom = fromSel.value;
      prevTo = toSel.value;
      customPairRate = null;
      renderFx(true);
    });

    rateInput.addEventListener("input", () => {
      const v = Number(rateInput.value);
      customPairRate = (rateInput.value.trim() !== "" && Number.isFinite(v) && v > 0) ? v : 0;
      renderFx(false);
    });

    resetRateBtn.addEventListener("click", () => {
      customPairRate = null;
      renderFx(true);
    });

    document.addEventListener("click", e => {
      const btn = e.target.closest("[data-cc-quick]");
      if (!btn) return;
      amtInput.value = btn.dataset.ccQuickVal || "1000";
      renderFx(false);
    });

    amtInput.addEventListener("input", () => renderFx(false));
    spreadInput.addEventListener("input", () => renderFx(false));
    byId("cc-copy").addEventListener("click", () => copyTextToClipboard(fxSummary));

    liveListeners.push(() => {
      if (customPairRate === null) renderFx(true);
      else renderFx(false);
    });

    renderFx(true);
    loadLiveRates();
  }

  // ===========================================================================
  // PAGE E: Free Freelancer Invoice Generator (localStorage + Calculator Handoff)
  // ===========================================================================
  if (pageType === "invoice-gen") {
    const STORAGE_KEY = "fl-invoice-v1";
    const itemsWrap = byId("inv-items");
    const invCurSel = byId("inv-cur");
    const today = new Date();
    const due = new Date(today);
    due.setDate(today.getDate() + 14);
    const iso = d => [d.getFullYear(), String(d.getMonth()+1).padStart(2,"0"), String(d.getDate()).padStart(2,"0")].join("-");
    byId("inv-date").value = iso(today);
    byId("inv-due").value = iso(due);

    const defaultFields = {
      num: byId("inv-num").value,
      cur: invCurSel.value || "USD",
      from: byId("inv-from").value,
      to: byId("inv-to").value,
      tax: byId("inv-tax").value,
      discount: byId("inv-discount").value,
      notes: byId("inv-notes").value
    };
    const defaultItems = () => [
      { desc: "Website UI & Frontend Development", qty: 1, rate: 500 },
      { desc: "Responsive Mobile Optimization", qty: 1, rate: 150 }
    ];

    let lineItems = defaultItems();

    // Preferences and a single, explicitly saved draft are separate.
    // A new quote must never pick up the previous customer or invoice number.
    const PREFS = "fl-invoice-settings-v2";
    const remember = byId("inv-remember");
    const status = msg => set("inv-status", msg);
    const prefFields = ["from", "cur", "tax", "notes"];
    const draftFields = [...prefFields, "num", "to", "discount", "date", "due"];
    const collect = keys => Object.fromEntries(keys.map(k => [k, byId("inv-" + k).value]));
    function apply(data, keys) {
      for (const k of keys) {
        if (typeof data[k] !== "string") continue;
        if (k === "cur" && !Object.hasOwn(currencies, data[k])) continue;
        byId("inv-" + k).value = data[k];
      }
    }
    function savePreferences() {
      if (!remember?.checked) return;
      try {
        localStorage.setItem(PREFS, JSON.stringify(collect(prefFields)));
        status("Business details saved on this device.");
      } catch {
        remember.checked = false;
        status("Could not save settings. Check browser storage.");
      }
    }
    const loadBtn = byId("inv-load");
    try {
      const prefs = JSON.parse(localStorage.getItem(PREFS));
      if (prefs && remember) {
        apply(prefs, prefFields);
        remember.checked = true;
      }
      if (loadBtn) loadBtn.disabled = !localStorage.getItem(STORAGE_KEY);
    } catch { status("Saved settings unavailable. You can still create a PDF."); }
    remember?.addEventListener("change", () => {
      if (remember.checked) return savePreferences();
      try {
        localStorage.removeItem(PREFS);
        status("Saved settings cleared. Any saved draft stays separate.");
      } catch { status("Unable to clear settings. Check browser storage."); }
    });
    byId("inv-save")?.addEventListener("click", () => {
      try {
        if (localStorage.getItem(STORAGE_KEY) && !confirm("Replace your saved draft with this invoice?")) return;
        localStorage.setItem(STORAGE_KEY, JSON.stringify({...collect(draftFields), items:lineItems}));
        loadBtn.disabled = false;
        usage("invoice_draft_saved");
        status("Draft saved on this device. Save again after edits.");
      } catch { status("Could not save this draft. Save a PDF instead."); }
    });
    loadBtn?.addEventListener("click", () => {
      try {
        const draft = JSON.parse(localStorage.getItem(STORAGE_KEY));
        if (!draft?.items?.length || !Array.isArray(draft.items)) return status("No usable draft found.");
        const restored = draft.items.map(it => ({
          desc: String(it.desc ?? ""), qty: Number(it.qty), rate: Number(it.rate)
        }));
        if (restored.some(it => !Number.isFinite(it.qty) || !Number.isFinite(it.rate))) return status("Invalid draft values.");
        if (!confirm("Replace the current form with the saved draft? Unsaved edits will be lost.")) return;
        apply(draft, draftFields);
        lineItems = restored;
        renderItemInputs();
        renderInvoice();
        status("Draft opened. Check the client, invoice number and dates before printing.");
      } catch { status("Could not open saved draft."); }
    });
    byId("inv-clear")?.addEventListener("click", () => {
      if (!confirm("Delete saved business settings and the saved draft from this browser? The open form will stay unchanged.")) return;
      try {
        localStorage.removeItem(PREFS);
        localStorage.removeItem(STORAGE_KEY);
        remember.checked = false;
        loadBtn.disabled = true;
        status("Saved data cleared. Reset the form to remove visible details.");
      } catch { status("Could not clear all data. Check browser storage."); }
    });

    // A fragment keeps the quote out of the HTTP request. Accept older links too.
    const quoteHash = location.hash.startsWith("#quote=");
    const handoff = new URLSearchParams(quoteHash ? location.hash.slice(7) : location.search);
    const amount = handoff.get("amount");
    const code = handoff.get("currency");
    let prefilledFromCalc = false;
    if (quoteHash || handoff.has("amount")) {
      try { history.replaceState(null, "", location.pathname); } catch {}
      if (/^\d{1,12}(?:\.\d{1,2})?$/.test(amount || "") && Number(amount) > 0 && Object.hasOwn(currencies,code)) {
        invCurSel.value = code;
        lineItems = [{desc: handoff.get("desc")?.trim() || "Freelance Project", qty: 1, rate: Number(amount)}];
        byId("inv-to").value = "";
        byId("inv-num").value = "";
        byId("inv-discount").value = "0";
        prefilledFromCalc = true;
        quoteLoaded = true;
        status("Quote loaded as subtotal. Enter the client and invoice number, then check tax and total.");
      } else {
        status("Invalid quote. Enter the amount and currency manually.");
        lineItems = [{desc:"", qty:1, rate:0}];
      }
    }

    function renderItemInputs() {
      itemsWrap.innerHTML = "";
      lineItems.forEach((item, idx) => {
        const row = document.createElement("div");
        row.className = "inv-item-row";
        row.innerHTML = `
          <input type="text" value="" data-idx="${idx}" data-field="desc" placeholder="Service description" aria-label="Description">
          <input type="number" value="${item.qty}" min="0" step="1" data-idx="${idx}" data-field="qty" aria-label="Quantity">
          <input type="number" value="${item.rate}" min="0" step=".01" data-idx="${idx}" data-field="rate" aria-label="Rate">
          <button type="button" class="inv-rm" data-rm="${idx}" aria-label="Remove item">×</button>
        `;
        row.querySelector("input").value = item.desc;
        itemsWrap.append(row);
      });
    }

    function renderInvoice() {
      const cur = invCurSel.value;
      set("pv-num", byId("inv-num").value || "—");
      set("pv-date", byId("inv-date").value || "—");
      set("pv-due", byId("inv-due").value || "—");
      set("pv-from", byId("inv-from").value);
      set("pv-to", byId("inv-to").value);
      set("pv-notes", byId("inv-notes").value);

      const tbody = byId("pv-rows");
      tbody.innerHTML = "";
      let subtotal = 0;
      lineItems.forEach(item => {
        const amt = (Number(item.qty) || 0) * (Number(item.rate) || 0);
        subtotal += amt;
        const tr = document.createElement("tr");
        const td1 = document.createElement("td"); td1.textContent = item.desc || "Service";
        const td2 = document.createElement("td"); td2.textContent = String(item.qty || 0);
        const td3 = document.createElement("td"); td3.textContent = formatMoneyFloat(Number(item.rate) || 0, cur);
        const td4 = document.createElement("td"); td4.textContent = formatMoneyFloat(amt, cur);
        tr.append(td1, td2, td3, td4);
        tbody.append(tr);
      });

      const taxPct = Math.max(0, Number(byId("inv-tax").value) || 0);
      const disc = Math.max(0, Number(byId("inv-discount").value) || 0);
      const taxAmt = subtotal * (taxPct / 100);
      const total = Math.max(0, subtotal + taxAmt - disc);

      set("pv-subtotal", formatMoneyFloat(subtotal, cur));
      set("pv-tax-pct", String(taxPct));
      set("pv-tax", formatMoneyFloat(taxAmt, cur));
      set("pv-disc", "−" + formatMoneyFloat(disc, cur));
      set("pv-total", formatMoneyFloat(total, cur));
      byId("pv-tax-row").hidden = taxPct === 0;
      byId("pv-disc-row").hidden = disc === 0;
    }

    invCurSel.addEventListener("change", () => {
      savePreferences();
      renderInvoice();
    });

    itemsWrap.addEventListener("input", e => {
      const idx = Number(e.target.dataset.idx);
      const field = e.target.dataset.field;
      if (Number.isNaN(idx) || !field) return;
      if (field === "desc") {
        lineItems[idx].desc = e.target.value;
      } else {
        lineItems[idx][field] = Number(e.target.value) || 0;
      }
      renderInvoice();
    });

    itemsWrap.addEventListener("click", e => {
      const btn = e.target.closest("[data-rm]");
      if (!btn || lineItems.length <= 1) return;
      lineItems.splice(Number(btn.dataset.rm), 1);
      renderItemInputs();
      renderInvoice();
    });

    byId("inv-add-item").addEventListener("click", () => {
      lineItems.push({ desc: "Additional Deliverable", qty: 1, rate: 100 });
      renderItemInputs();
      renderInvoice();
    });

    const resetBtn = byId("inv-reset");
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        if (!confirm("Reset the open form to sample values? Unsaved edits will be lost. Saved data stays on this device.")) return;
        status("Form reset. Saved data unchanged.");
        byId("inv-num").value = defaultFields.num;
        invCurSel.value = defaultFields.cur;
        byId("inv-from").value = defaultFields.from;
        byId("inv-to").value = defaultFields.to;
        byId("inv-tax").value = defaultFields.tax;
        byId("inv-discount").value = defaultFields.discount;
        byId("inv-notes").value = defaultFields.notes;
        byId("inv-date").value = iso(today);
        byId("inv-due").value = iso(due);
        lineItems = defaultItems();
        renderItemInputs();
        renderInvoice();
        notify("Invoice reset to sample");
      });
    }

    byId("inv-print").addEventListener("click", () => {
      if (!byId("inv-num").value.trim() || !byId("inv-to").value.trim()) {
        status("Enter the invoice number and client before printing.");
        byId(!byId("inv-num").value.trim() ? "inv-num" : "inv-to").focus();
        return;
      }
      usage("invoice_print_requested");
      window.print();
    });
    document.addEventListener("input", e => {
      if (e.target.closest("#inv-items") || e.target === remember) return;
      if (["inv-tax","inv-from","inv-notes"].includes(e.target.id)) savePreferences();
      renderInvoice();
    });

    renderItemInputs();
    renderInvoice();
    if (prefilledFromCalc) {
      notify(`Prefilled ${formatMoneyFloat(lineItems[0].rate, invCurSel.value)} from calculator`);
    }
  }

  // GA4 is optional. Keep analytics independent of calculations and invoice state.
  function startUsageAnalytics() {
    const id = "G-JNNWHH2C12";
    const choiceKey = "fl-analytics-v1";
    const disableKey = "ga-disable-" + id;
    const canonical = document.querySelector('link[rel="canonical"]')?.href;
    if (location.origin !== "https://feeledger.pages.dev" || !canonical ||
        !canonical.startsWith(location.origin + "/") || byId("fl-consent")) return;

    let choice = "";
    try { choice = localStorage.getItem(choiceKey) || ""; } catch {}
    let started = false;
    let allowed = false;
    let pending;
    const recorded = new Set();
    const currencyCode = field => {
      const code = byId(field)?.value;
      return Object.hasOwn(currencies, code) ? code : undefined;
    };
    const tool = ({
      "fee-calc": "fees", "platform-compare": "comparison", "hourly-calc": "hourly",
      "fx-calc": "converter", "invoice-gen": "invoice"
    })[pageType] || "info";

    // Only known marketing labels can accompany the canonical URL. Drop free text,
    // quote fragments, search terms, invoice details and referrer paths.
    function pageContext() {
      const clean = new URL(canonical);
      clean.search = clean.hash = "";
      const query = new URLSearchParams(location.search);
      const safe = {
        utm_source: ["hypewars","producthunt","product_hunt","reddit","google","bing","linkedin","twitter","x","facebook","newsletter","quora","whatsapp"],
        utm_medium: ["social","referral","organic","email","post","community","profile","directory","link","spotlight","launch"],
        utm_campaign: ["launch","spotlight","feeledger","feeledger_launch","producthunt","hypewars","reddit","launch_day","product_hunt","dec2026"]
      };
      for (const [key, values] of Object.entries(safe)) {
        const label = query.get(key)?.toLowerCase();
        if (values.includes(label)) clean.searchParams.set(key, label);
      }
      let referrer = "";
      try {
        const source = new URL(document.referrer);
        if (["https:", "http:"].includes(source.protocol)) referrer = source.origin + "/";
      } catch {}
      return {page_location: clean.href, page_referrer: referrer, page_title: document.title};
    }

    function gtag() { window.dataLayer.push(arguments); }
    function enable() {
      if (allowed) return;
      allowed = true;
      window[disableKey] = false;
      if (started) {
        gtag("consent", "update", {analytics_storage: "granted"});
        return;
      }
      // Enhanced measurement can read search terms directly from location,
      // even with page_location overridden. FeeLedger has no site search.
      const here = new URL(location.href);
      for (const field of [...here.searchParams.keys()]) {
        if (/^(q|s|search|query|keyword|search_term|amount|desc|email|name|client|invoice)$/i.test(field)) {
          here.searchParams.delete(field);
        }
      }
      if (here.hash.startsWith("#quote=")) here.hash = "";
      if (here.href !== location.href) {
        try { history.replaceState(history.state, "", here.href); }
        catch { allowed = false; return; }
      }
      started = true;
      window.dataLayer = window.dataLayer || [];
      window.gtag = gtag;
      gtag("consent", "default", {
        analytics_storage: "granted", ad_storage: "denied",
        ad_user_data: "denied", ad_personalization: "denied"
      });
      const options = {
        ...pageContext(), allow_google_signals: false, allow_ad_personalization_signals: false,
        cookie_domain: "none", cookie_flags: "SameSite=Lax;Secure",
        cookie_expires: 15552000, cookie_update: false
      };
      // Set defaults before js so the container's automatic events also use safe URLs.
      gtag("set", options);
      gtag("js", new Date());
      gtag("config", id, options);
      const tag = document.createElement("script");
      tag.async = true;
      tag.referrerPolicy = "no-referrer";
      tag.src = "https://www.googletagmanager.com/gtag/js?id=" + id;
      document.head.appendChild(tag);
    }

    function disable() {
      allowed = false;
      window[disableKey] = true;
      clearTimeout(pending);
      if (started) gtag("consent", "update", {analytics_storage: "denied"});
      try {
        for (const name of ["_ga", "_ga_" + id.slice(2)]) {
          document.cookie = name + "=; Max-Age=0; Path=/; SameSite=Lax; Secure";
          document.cookie = name + "=; Max-Age=0; Path=/; Domain=" + location.hostname + "; Secure";
        }
      } catch {}
    }

    // No Google script, cookies or signals until a visitor opts in.
    const style = document.createElement("style");
    style.textContent = `
      #fl-consent {position:fixed;z-index:80;bottom:14px;right:14px;box-sizing:border-box;
        width:min(385px, calc(100% - 28px));padding:16px 18px;background:var(--surface);
        border:1px solid var(--line);border-radius:16px;box-shadow:0 5px 26px #0c362324;
        color:var(--ink);font-size:14px;line-height:1.45;max-height:75vh;overflow:auto}
      #fl-consent[hidden]{display:none}
      #fl-consent p {margin:4px 0 12px;font-size:13px;line-height:1.5;color:var(--muted)}
      #fl-consent a {text-decoration:underline;color:var(--green)}
      #fl-consent div {display:flex;gap:10px}
      #fl-consent button {flex:1;min-height:40px;border:1px solid var(--green-border);
        background:var(--green-soft);color:var(--ink);font-size:13px;font-weight:600;border-radius:10px}
      #fl-settings {text-align:left;background:none;border:0;padding:0;font-size:13.5px;
        color:var(--muted);align-self:flex-start}
      #fl-settings:hover {text-decoration:underline;color:var(--green)}
      @media print {#fl-consent, #fl-settings {display:none!important}}
    `;
    document.head.appendChild(style);
    const box = document.createElement("aside");
    box.id = "fl-consent";
    box.className = "no-print";
    box.hidden = true;
    box.setAttribute("aria-labelledby", "fl-consent-title");
    box.innerHTML = `<strong id="fl-consent-title">Optional analytics</strong>
      <p>May we use Google Analytics cookies to see which tools you use? Your amounts and invoice details stay in your browser. <a href="/privacy-policy#analytics">Privacy policy</a></p>
      <div><button type="button" id="fl-decline">Decline</button><button type="button" id="fl-allow">Allow analytics</button></div>`;
    document.body.appendChild(box);
    const settings = document.createElement("button");
    settings.type = "button";
    settings.id = "fl-settings";
    settings.textContent = "Analytics settings";
    settings.setAttribute("aria-controls", box.id);
    const privacyLink = document.querySelector('footer a[href="/privacy-policy"]');
    (privacyLink?.parentElement || document.querySelector("footer") || document.body).appendChild(settings);
    let opened = false;
    function show(showBox) {
      box.hidden = !showBox;
      settings.setAttribute("aria-expanded", String(showBox));
      byId("fl-consent-title").textContent = choice === "allow" ? "Google Analytics is on" :
        choice === "decline" ? "Google Analytics is off" : "Optional analytics";
    }
    settings.addEventListener("click", () => {
      opened = true;
      show(true);
      byId("fl-decline").focus({preventScroll: true});
    });
    function apply(value) {
      choice = value;
      show(!["allow", "decline"].includes(value));
      if (choice === "allow") enable();
      else if (started || choice === "decline") disable();
    }
    function save(value) {
      try { localStorage.setItem(choiceKey, value); } catch {}
      apply(value);
      if (opened) settings.focus({preventScroll: true});
    }
    byId("fl-allow").addEventListener("click", () => save("allow"));
    byId("fl-decline").addEventListener("click", () => save("decline"));
    window.addEventListener("storage", e => {
      if (e.key === choiceKey || e.key === null) apply(e.newValue || "");
    });
    window.addEventListener("pageshow", e => {
      if (e.persisted) {
        try { apply(localStorage.getItem(choiceKey) || ""); } catch {}
      }
    });
    apply(choice);

    // Only fixed action labels and allowlisted currency/platform codes are sent.
    // Counting one use per combination avoids counting each key or a rate refresh.
    function details() {
      const info = {tool_name: tool};
      if (tool === "fees") {
        const platform = document.querySelector("[data-platform].active")?.dataset.platform;
        if (Object.hasOwn(names, platform)) info.fee_platform = platform;
        info.quote_mode = document.querySelector('[data-mode="reverse"].active') ? "reverse" : "breakdown";
        info.payout_currency = currencyCode("payout-currency");
      }
      if (tool === "converter") {
        info.from_currency = currencyCode("cc-from");
        info.to_currency = currencyCode("cc-to");
      } else {
        info.display_currency = currencyCode(tool === "invoice" ? "inv-cur" : "currency");
      }
      return info;
    }
    function send(name, once = false) {
      if (!allowed) return;
      const params = details();
      const key = name + JSON.stringify(params);
      if (once && recorded.has(key)) return;
      if (once) recorded.add(key);
      gtag("event", name, {send_to: id, ...params});
    }
    function countResult() {
      clearTimeout(pending);
      if (!allowed) return;
      const rule = {
        fees: ["amount","error",document.querySelector('[data-mode="reverse"].active') ? "reverse_quote" : "fee_breakdown"],
        hourly: ["hr-income","hr-error","hourly_rate"],
        comparison: ["pc-amount","pc-error","platform_compare"],
        converter: ["cc-amount","cc-error","currency_convert"]
      }[tool];
      if (rule && byId(rule[1])?.hidden && Number(byId(rule[0])?.value) > 0) send(rule[2], true);
    }
    function input(e) {
      if (!allowed || !e.isTrusted || tool === "info" || !e.target.matches("input,select,textarea")) return;
      if (tool === "invoice") {
        if (e.target.id !== "inv-remember") send("invoice_edited", true);
        return;
      }
      clearTimeout(pending);
      if (e.type === "change") countResult();
      else pending = setTimeout(countResult, 650);
    }
    // Bubble after the existing document handlers have rendered and validated results.
    window.addEventListener("input", input);
    window.addEventListener("change", input);
    window.addEventListener("click", e => {
      if (!allowed || !e.isTrusted || !(e.target instanceof Element)) return;
      if (e.target.closest("[data-quick],[data-preset],[data-cc-quick],[data-pc-quick],[data-hr-quick],#cc-swap,#cc-reset-rate")) countResult();
      if (e.target.closest("#copy,#cc-copy,#hr-copy,#create-invoice-btn")) countResult();
    });
    // Check the active state before the site's click handler changes it.
    window.addEventListener("click", e => {
      if (!allowed || !e.isTrusted || !(e.target instanceof Element)) return;
      const el = e.target.closest("[data-mode],[data-platform]");
      if (el && !el.classList.contains("active")) setTimeout(countResult, 0);
    }, true);
    usage = action => {
      try {
        if (["summary_copied","invoice_draft_saved","invoice_print_requested","invoice_from_quote"].includes(action)) send(action);
      } catch { /* Usage reporting must never interrupt a tool. */ }
    };
    if (quoteLoaded) usage("invoice_from_quote");
  }
})();
