(function () {
  "use strict";

  const C = window.DexClinical;
  const I = window.DexI18n;
  const t = (key, vars) => I.t(key, vars);
  const tOpt = (val) => I.tOption(val);

  const STORAGE_KEY = "dextrack_pwa_state_v1";

  const DEFAULT_SETTINGS = {
    minSpacingHours: 4.0,
    maxTargetSpacingHours: 6.0,
    doseReadyAlertEnabled: true,
    doseReadyAlertHours: 4.0,
    checkInNudgeEnabled: true,
    checkInNudgeMinutes: 90,
    weeklyBpReminderEnabled: true,
    weeklyBpReminderDays: [7],
    patientName: "",
    prescriberNote: "Dexamphetamine 2.5–7.5 mg (spaced 4–6 hrs, flexible timing)",
    theme: "auto", // auto | light | dark
    language: "en", // en | nl
    privacyWelcomeSeen: false,
    lastBackupAt: null,
    spacingWindowMigratedV2: true,
    pillTallyStartDate: null,
    pillTallyEndDate: null,
    pillTallyEndToday: true,
    pillTallyStartingCount: null
  };

  function normalizeSettings(rawSettings) {
    const merged = { ...DEFAULT_SETTINGS, ...(rawSettings || {}) };
    const fallback = merged.weeklyBpReminderDayOfWeek || 7;
    merged.weeklyBpReminderDays = C.normalizeBpDays(
      rawSettings && rawSettings.weeklyBpReminderDays != null
        ? rawSettings.weeklyBpReminderDays
        : fallback,
      7
    );
    merged.language = merged.language === "nl" ? "nl" : "en";
    merged.privacyWelcomeSeen = Boolean(merged.privacyWelcomeSeen);
    merged.lastBackupAt = typeof merged.lastBackupAt === "number" ? merged.lastBackupAt : null;
    merged.pillTallyStartDate =
      typeof merged.pillTallyStartDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(merged.pillTallyStartDate)
        ? merged.pillTallyStartDate
        : null;
    merged.pillTallyEndDate =
      typeof merged.pillTallyEndDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(merged.pillTallyEndDate)
        ? merged.pillTallyEndDate
        : null;
    merged.pillTallyEndToday = merged.pillTallyEndToday !== false;
    merged.pillTallyStartingCount =
      merged.pillTallyStartingCount != null &&
      merged.pillTallyStartingCount !== "" &&
      Number.isFinite(Number(merged.pillTallyStartingCount)) &&
      Number(merged.pillTallyStartingCount) >= 0
        ? Math.round(Number(merged.pillTallyStartingCount) * 100) / 100
        : null;

    // One-time migration for existing users upgrading from 3–5h window to 4–6h window
    if (rawSettings && !rawSettings.spacingWindowMigratedV2) {
      if (merged.minSpacingHours < 4.0) merged.minSpacingHours = 4.0;
      if (merged.maxTargetSpacingHours < 6.0) merged.maxTargetSpacingHours = 6.0;
      if (merged.doseReadyAlertHours < 4.0) merged.doseReadyAlertHours = 4.0;
      if (merged.prescriberNote === "Dexamphetamine 2.5–7.5 mg (spaced 3–5 hrs, flexible timing)") {
        merged.prescriberNote = DEFAULT_SETTINGS.prescriberNote;
      }
    }
    merged.spacingWindowMigratedV2 = true;
    return merged;
  }

  const RANGE_OPTIONS = [
    { key: "7", labelKey: "range7", days: 7 },
    { key: "14", labelKey: "range14", days: 14 },
    { key: "30", labelKey: "range30", days: 30 },
    { key: "90", labelKey: "range90", days: 90 },
    { key: "all", labelKey: "rangeAll", days: null }
  ];

  // State
  let store = loadStore();
  let activeTab = "today";
  let logFilter = "all";
  let reportRange = "30";
  let deferredInstallPrompt = null;
  let lastLoggedDoseForNudge = null;
  let activeTimers = [];

  function uid() {
    return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function loadStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          doses: Array.isArray(parsed.doses) ? parsed.doses : [],
          checkIns: Array.isArray(parsed.checkIns) ? parsed.checkIns : [],
          bloodPressures: Array.isArray(parsed.bloodPressures) ? parsed.bloodPressures : [],
          settings: normalizeSettings(parsed.settings)
        };
      }
    } catch (_e) {
      // Fallback to fresh store
    }
    return {
      doses: [],
      checkIns: [],
      bloodPressures: [],
      settings: normalizeSettings(null)
    };
  }

  function saveStore() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (_e) {
      showToast("Storage full — export a JSON backup");
    }
  }

  function applyThemeAndLang() {
    I.setLang(store.settings.language || "en");

    const theme = store.settings.theme || "auto";
    if (theme === "auto") {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", theme);
    }

    const langBtn = document.getElementById("btn-lang-toggle");
    if (langBtn) {
      langBtn.textContent = I.getLang().toUpperCase();
    }

    const privacyLabel = document.getElementById("privacy-btn-label");
    if (privacyLabel) {
      privacyLabel.textContent = t("privacyPill");
    }

    const navLabels = {
      "nav-label-today": t("navToday"),
      "nav-label-logbook": t("navLogbook"),
      "nav-label-bp": t("navBp"),
      "nav-label-report": t("navReport")
    };
    for (const [id, text] of Object.entries(navLabels)) {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    }
  }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function getLatestDose(beforeMs = Infinity) {
    let latest = null;
    for (const d of store.doses) {
      if (d.timestamp <= beforeMs && (!latest || d.timestamp > latest.timestamp)) {
        latest = d;
      }
    }
    return latest;
  }

  function getReportBounds() {
    const now = Date.now();
    const opt = RANGE_OPTIONS.find((r) => r.key === reportRange) || RANGE_OPTIONS[2];
    if (opt.days != null) {
      return { start: now - opt.days * 86400000, end: now };
    }
    const allTs = [
      ...store.doses.map((d) => d.timestamp),
      ...store.checkIns.map((c) => c.timestamp),
      ...store.bloodPressures.map((b) => b.timestamp)
    ];
    const earliest = allTs.length ? Math.min(...allTs) : now - 30 * 86400000;
    return { start: earliest, end: now };
  }

  function scheduleForegroundNotifications(dose) {
    activeTimers.forEach((id) => clearTimeout(id));
    activeTimers = [];
    if (!("Notification" in window) || Notification.permission !== "granted") return;

    const now = Date.now();
    const s = store.settings;
    if (s.checkInNudgeEnabled) {
      const delay = dose.timestamp + s.checkInNudgeMinutes * 60000 - now;
      if (delay > 5000 && delay < 2147483647) {
        activeTimers.push(
          setTimeout(() => {
            const title =
              I.getLang() === "nl"
                ? `Hoe voelt je dosis van ${C.formatMg(dose.doseMg)}?`
                : `How is your ${C.formatMg(dose.doseMg)} dose feeling?`;
            const body =
              I.getLang() === "nl"
                ? "Tik om focus, stemming en bijwerkingen te loggen in DexTrack."
                : "Tap to log focus, mood, and any side effects in DexTrack.";
            new Notification(title, { body, icon: "./icons/icon-192.png" });
          }, delay)
        );
      }
    }

    if (s.doseReadyAlertEnabled) {
      const hrs = Math.max(s.minSpacingHours, s.doseReadyAlertHours);
      const delay = dose.timestamp + Math.round(hrs * 3600000) - now;
      if (delay > 5000 && delay < 2147483647) {
        activeTimers.push(
          setTimeout(() => {
            const title =
              I.getLang() === "nl"
                ? "DexTrack: Dosisvenster open"
                : "DexTrack: Dose window open";
            const body =
              I.getLang() === "nl"
                ? `${C.formatHoursCompact(hrs)} uur verstreken sinds je dosis van ${C.formatMg(dose.doseMg)}.`
                : `${C.formatHoursCompact(hrs)} hours have passed since your ${C.formatMg(dose.doseMg)} dose.`;
            new Notification(title, { body, icon: "./icons/icon-192.png" });
          }, delay)
        );
      }
    }
  }

  // ---- Render Tabs ----

  function render() {
    applyThemeAndLang();
    const titleMap = {
      today: t("titleToday"),
      logbook: t("titleLogbook"),
      bp: t("titleBp"),
      report: t("titleReport")
    };
    document.getElementById("topbar-title").textContent = titleMap[activeTab] || "DexTrack";

    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === activeTab);
    });

    const main = document.getElementById("main-content");
    if (activeTab === "today") main.innerHTML = renderToday();
    else if (activeTab === "logbook") main.innerHTML = renderLogbook();
    else if (activeTab === "bp") main.innerHTML = renderBpTab();
    else main.innerHTML = renderReportTab();

    bindRenderedHandlers();
  }

  function renderToday() {
    const now = Date.now();
    const s = store.settings;
    const latest = getLatestDose();
    const spacing = C.computeDoseSpacing(latest, now, s.minSpacingHours, s.maxTargetSpacingHours);
    const weeklyBp = C.computeWeeklyBpStatus(store.bloodPressures, now);

    const todayDoses = store.doses.filter((d) => C.isSameLocalDay(d.timestamp, now));
    const todayMg = todayDoses.reduce((sum, d) => sum + d.doseMg, 0);
    const todayPills = Math.round((todayMg / C.PILL_STRENGTH_MG) * 100) / 100;
    const last24hMg = store.doses
      .filter((d) => d.timestamp >= now - 86400000)
      .reduce((sum, d) => sum + d.doseMg, 0);

    const pillTally = C.computePillTally(store.doses, {
      startDate: s.pillTallyStartDate,
      endDate: s.pillTallyEndDate,
      endToday: s.pillTallyEndToday,
      startingPills: s.pillTallyStartingCount,
      nowMs: now
    });
    const todayYmd = C.toDateInputValue(now);
    const pillRangeBadge =
      pillTally.startDateStr === todayYmd && pillTally.endDateStr === todayYmd
        ? t("pillTallyTodayOnly")
        : pillTally.isEndToday
        ? t("pillTallyRangeToToday", { start: C.formatShortDate(pillTally.startMs) })
        : t("pillTallyRangeSpan", {
            start: C.formatShortDate(pillTally.startMs),
            end: C.formatShortDate(pillTally.endMs)
          });
    const pillCountStr = `${C.formatPillCount(pillTally.totalPills)} ${
      Math.abs(pillTally.totalPills - 1) < 1e-6 ? t("pillWordOne") : t("pillWordMany")
    }`;
    const pillLeftTone =
      pillTally.remainingPills == null
        ? ""
        : pillTally.remainingPills <= 0
        ? "tone-rose"
        : pillTally.remainingPills <= 5
        ? "tone-amber"
        : "tone-safe";

    const heroTone =
      spacing.status === "TOO_SOON"
        ? "tone-wait"
        : spacing.status === "OPTIMAL_WINDOW"
        ? "tone-optimal"
        : "tone-ready";

    const todayEvents = [
      ...todayDoses.map((d) => ({ type: "dose", ts: d.timestamp, item: d })),
      ...store.checkIns
        .filter((c) => C.isSameLocalDay(c.timestamp, now))
        .map((c) => ({ type: "checkin", ts: c.timestamp, item: c })),
      ...store.bloodPressures
        .filter((b) => C.isSameLocalDay(b.timestamp, now))
        .map((b) => ({ type: "bp", ts: b.timestamp, item: b }))
    ].sort((a, b) => b.ts - a.ts);

    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
    const hidePinBanner = sessionStorage.getItem("dextrack_hide_pin_banner") === "1";

    const installBanner = !isStandalone && !hidePinBanner
      ? `
        <div class="banner tone-primary" id="btn-install-pwa" role="button" tabindex="0">
          <div>
            <div class="banner-title">${esc(deferredInstallPrompt ? t("installTitlePrompt") : t("installTitleGuide"))}</div>
            <div class="banner-sub">${esc(deferredInstallPrompt ? t("installSubPrompt") : t("installSubGuide"))}</div>
          </div>
          <span class="banner-cta">${esc(deferredInstallPrompt ? t("installCta") : t("howCta"))}</span>
        </div>
      `
      : "";

    const nudgeBar = lastLoggedDoseForNudge
      ? `
        <div class="nudge-bar">
          <div class="nudge-text">
            <strong>${esc(t("nudgeLogged", { mg: C.formatMg(lastLoggedDoseForNudge.doseMg) }))}</strong> ${esc(t("nudgePrompt"))}
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            <button type="button" class="btn btn-outline btn-sm" id="btn-download-dose-ics">${esc(t("btnAddDoseIcs"))}</button>
            <button type="button" class="btn btn-danger-text btn-sm" id="btn-dismiss-nudge" aria-label="Dismiss">✕</button>
          </div>
        </div>
      `
      : "";

    const bpAgo =
      weeklyBp.latest != null
        ? weeklyBp.daysSinceLast === 0
          ? t("todayWord")
          : weeklyBp.daysSinceLast === 1
          ? t("yesterdayWord")
          : t("daysAgoWord", { n: weeklyBp.daysSinceLast })
        : null;

    return `
      ${installBanner}
      <section class="hero-card ${heroTone}" aria-label="Dose spacing status">
        <div class="hero-kicker">
          <span>${esc(t("spacingKicker", { min: C.formatHoursCompact(s.minSpacingHours), max: C.formatHoursCompact(s.maxTargetSpacingHours) }))}</span>
          <span>${esc(spacing.lastDose?.isBedtimeDose ? t("bedtimeBadge") : t("flexibleBadge"))}</span>
        </div>
        <h2 class="hero-headline">${esc(spacing.headline)}</h2>
        <p class="hero-sub">${esc(spacing.subtitle)}</p>
        ${
          spacing.lastDose
            ? `
          <div class="progress-track">
            <div class="progress-fill" style="width:${Math.round(spacing.progress * 100)}%"></div>
          </div>
          <div class="hero-meta">
            <span>${esc(t("lastDoseMeta", { mg: C.formatMg(spacing.lastDose.doseMg), time: C.formatTime(spacing.lastDose.timestamp) }))}</span>
            <span>${esc(t("agoMeta", { dur: C.formatDurationMinutes(spacing.elapsedMinutes) }))}</span>
          </div>
        `
            : ""
        }
      </section>

      <div class="grid-2">
        <button type="button" class="btn btn-primary" id="btn-quick-dose">${esc(t("btnLogDose"))}</button>
        <button type="button" class="btn btn-tonal" id="btn-quick-checkin">${esc(t("btnCheckIn"))}</button>
      </div>

      ${nudgeBar}

      <div class="grid-2">
        <div class="stat-card">
          <div class="stat-label">${esc(t("statTodayTotal"))}</div>
          <div class="stat-value">${C.formatMg(todayMg)}</div>
          <div class="stat-sub">${todayDoses.length} ${esc(todayDoses.length === 1 ? t("doseWordOne") : t("doseWordMany"))}${todayPills > 0 ? ` • ${C.formatPillCount(todayPills)} ${esc(Math.abs(todayPills - 1) < 1e-6 ? t("pillWordOne") : t("pillWordMany"))}` : ""}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">${esc(t("statLast24h"))}</div>
          <div class="stat-value">${C.formatMg(last24hMg)}</div>
          <div class="stat-sub">${esc(t("statIncludesOvernight"))}</div>
        </div>
      </div>

      <div class="stat-card pill-tally-card" id="btn-pill-tally" role="button" tabindex="0" aria-label="${esc(t("pillTallyTitle"))}">
        <div class="pill-tally-top">
          <div class="stat-label">${esc(t("pillTallyTitle"))}</div>
          <span class="pill-range-chip">${esc(pillRangeBadge)} ▾</span>
        </div>
        <div class="pill-tally-body">
          <div>
            <div class="stat-value">${esc(pillCountStr)}</div>
            <div class="stat-sub">${C.formatMg(pillTally.totalMg)} • ${pillTally.doseCount} ${esc(pillTally.doseCount === 1 ? t("doseWordOne") : t("doseWordMany"))}</div>
          </div>
          <div class="pill-tally-right">
            ${
              pillTally.remainingPills != null
                ? `
                  <div class="pill-left-val ${pillLeftTone}">${esc(t("pillTallyLeftVal", { n: C.formatPillCount(pillTally.remainingPills) }))}</div>
                  <div class="stat-sub">${esc(t("pillTallyOfStart", { n: C.formatPillCount(pillTally.startingPills) }))}</div>
                `
                : `<span class="pill-edit-hint">${esc(t("pillTallySetHint"))}</span>`
            }
          </div>
        </div>
      </div>

      <div class="banner ${weeklyBp.goalMet ? "tone-safe" : "tone-amber"}" id="btn-banner-bp" role="button" tabindex="0">
        <div>
          <div class="banner-title">
            ${esc(weeklyBp.goalMet ? t("bpBannerMet", { count: weeklyBp.countThisWeek }) : t("bpBannerDue"))}
          </div>
          <div class="banner-sub">
            ${esc(
              weeklyBp.latest
                ? t("bpLatest", { sys: weeklyBp.latest.systolic, dia: weeklyBp.latest.diastolic, ago: bpAgo })
                : t("bpTapToLog")
            )}
          </div>
        </div>
        <span class="banner-cta">${esc(t("bpBannerCta"))}</span>
      </div>

      <h3 class="section-heading">${esc(t("todayActivity"))}</h3>
      ${
        todayEvents.length === 0
          ? `
        <div class="empty-state">
          <div class="empty-title">${esc(t("emptyTodayTitle"))}</div>
          <div class="empty-sub">${t("emptyTodaySub")}</div>
        </div>
      `
          : todayEvents.map((ev) => renderEntryCard(ev, false)).join("")
      }
    `;
  }

  function renderLogbook() {
    const insights = C.computeDoseInsights(store.doses, store.checkIns);
    const items = [
      ...(logFilter === "all" || logFilter === "dose"
        ? store.doses.map((d) => ({ type: "dose", ts: d.timestamp, item: d }))
        : []),
      ...(logFilter === "all" || logFilter === "checkin"
        ? store.checkIns.map((c) => ({ type: "checkin", ts: c.timestamp, item: c }))
        : []),
      ...(logFilter === "all" || logFilter === "bp"
        ? store.bloodPressures.map((b) => ({ type: "bp", ts: b.timestamp, item: b }))
        : [])
    ].sort((a, b) => b.ts - a.ts);

    const insightsHtml = insights.length
      ? `
        <section class="card">
          <h2 class="section-heading" style="margin-top:0;">${esc(t("insightsTitle"))}</h2>
          <p class="field-hint" style="margin:4px 0 10px;">
            ${esc(t("insightsSub"))}
          </p>
          ${insights
            .map((b) => {
              const scores = [
                b.avgFocus != null ? `${t("shortFocus")} ${b.avgFocus.toFixed(1)}` : null,
                b.avgExecutive != null ? `${t("shortExec")} ${b.avgExecutive.toFixed(1)}` : null,
                b.avgCalm != null ? `${t("shortCalm")} ${b.avgCalm.toFixed(1)}` : null,
                b.avgMood != null ? `${t("shortMood")} ${b.avgMood.toFixed(1)}` : null,
                b.avgEnergy != null ? `${t("shortEnergy")} ${b.avgEnergy.toFixed(1)}` : null,
                b.avgImpulse != null ? `${t("shortImpulse")} ${b.avgImpulse.toFixed(1)}` : null
              ].filter(Boolean);
              const seStr = b.topSideEffects.length
                ? `<div class="entry-alert">${esc(t("sideEffectsPrefix"))}: ${esc(b.topSideEffects.map(([k, v]) => `${tOpt(k)} (${v})`).join(", "))}</div>`
                : "";
              return `
                <div class="insight-row">
                  <div class="entry-top">
                    <span class="entry-title" style="color:var(--primary);">${esc(b.doseLabel)}</span>
                    <span class="entry-time">${b.doseCount} ${esc(b.doseCount === 1 ? t("doseWordOne") : t("doseWordMany"))} • ${b.checkInCount} ${esc(b.checkInCount === 1 ? t("checkInWordOne") : t("checkInWordMany"))}</span>
                  </div>
                  <div class="entry-meta">${scores.length ? esc(scores.join(" • ")) : esc(t("noLinkedCheckIns"))}</div>
                  ${seStr}
                </div>
              `;
            })
            .join("")}
        </section>
      `
      : "";

    const filters = [
      { key: "all", label: t("filterAll") },
      { key: "dose", label: t("filterDoses") },
      { key: "checkin", label: t("filterCheckIns") },
      { key: "bp", label: t("filterBp") }
    ];

    return `
      ${insightsHtml}
      <div class="chip-row" role="tablist" aria-label="Filter logbook">
        ${filters
          .map(
            (f) => `<button type="button" class="chip ${logFilter === f.key ? "selected" : ""}" data-filter="${f.key}">${esc(f.label)}</button>`
          )
          .join("")}
      </div>
      ${
        items.length === 0
          ? `
        <div class="empty-state">
          <div class="empty-title">${esc(t("emptyLogTitle"))}</div>
          <div class="empty-sub">${esc(t("emptyLogSub"))}</div>
        </div>
      `
          : items.map((ev) => renderEntryCard(ev, true)).join("")
      }
    `;
  }

  function renderBpTab() {
    const now = Date.now();
    const readings = [...store.bloodPressures].sort((a, b) => b.timestamp - a.timestamp);
    const weekly = C.computeWeeklyBpStatus(readings, now);

    const avgSys = readings.length ? Math.round(readings.reduce((s, b) => s + b.systolic, 0) / readings.length) : null;
    const avgDia = readings.length ? Math.round(readings.reduce((s, b) => s + b.diastolic, 0) / readings.length) : null;
    const pulses = readings.map((b) => b.pulse).filter((v) => v != null);
    const avgPulse = pulses.length ? Math.round(pulses.reduce((s, v) => s + v, 0) / pulses.length) : null;
    const avgCat = avgSys != null ? C.classifyBP(avgSys, avgDia) : null;

    const chartSvg = C.renderBpChartSvg(readings);

    return `
      <section class="hero-card ${weekly.goalMet ? "tone-optimal" : "tone-wait"}">
        <div class="hero-kicker">
          <span>${esc(t("bpReqKicker"))}</span>
          <span>${weekly.countThisWeek} / 1</span>
        </div>
        <h2 class="hero-headline" style="font-size:1.35rem;">
          ${esc(weekly.goalMet ? t("bpReqComplete") : t("bpReqDue"))}
        </h2>
        <p class="hero-sub">
          ${esc(weekly.goalMet ? t("bpReqCompleteSub", { count: weekly.countThisWeek }) : t("bpReqDueSub"))}
        </p>
        <div style="margin-top:12px;">
          <button type="button" class="btn btn-primary btn-sm" id="btn-bp-add">${esc(t("btnLogBp"))}</button>
        </div>
      </section>

      ${
        avgSys != null
          ? `
        <div class="grid-2">
          <div class="stat-card">
            <div class="stat-label">${esc(t("avgBpLabel"))}</div>
            <div class="stat-value">${avgSys}/${avgDia}</div>
            <div class="stat-sub">${esc(tOpt(avgCat.label))}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">${esc(t("avgPulseLabel"))}</div>
            <div class="stat-value">${avgPulse != null ? `${avgPulse} bpm` : "—"}</div>
            <div class="stat-sub">${esc(t("totalReadingsLabel", { n: readings.length, unit: readings.length === 1 ? t("readingWordOne") : t("readingWordMany") }))}</div>
          </div>
        </div>
      `
          : ""
      }

      <section class="card">
        <div class="entry-top" style="margin-bottom:8px;">
          <h3 class="section-heading" style="margin:0;">${esc(t("bpTrendTitle"))}</h3>
          <div class="chart-legend">
            <span class="legend-item"><span class="legend-dot" style="background:#be123c;"></span>${esc(t("systolic"))}</span>
            <span class="legend-item"><span class="legend-dot" style="background:#3b5b92;"></span>${esc(t("diastolic"))}</span>
          </div>
        </div>
        <div class="chart-wrap">
          ${
            chartSvg ||
            `<p class="field-hint" style="margin:12px 0;">${esc(t("bpChartHint"))}</p>`
          }
        </div>
      </section>

      <h3 class="section-heading">${esc(t("recordedMeasurements"))}</h3>
      ${
        readings.length === 0
          ? `
        <div class="empty-state">
          <div class="empty-title">${esc(t("emptyBpTitle"))}</div>
          <div class="empty-sub">${t("emptyBpSub")}</div>
        </div>
      `
          : readings.map((b) => renderEntryCard({ type: "bp", ts: b.timestamp, item: b }, true)).join("")
      }
    `;
  }

  function renderDoseComparisonBlock(doses, checkIns) {
    const { baseline, profiles } = C.computeDetailedDoseProfiles(doses, checkIns);
    if (!profiles.length) {
      return `<p class="field-hint" style="margin:4px 0 0;">${esc(t("doseComparisonEmpty"))}</p>`;
    }

    const hUnit = I.getLang() === "nl" ? "u" : "h";
    const baselineHtml =
      baseline.count > 0 && baseline.avgOverall != null
        ? `<div class="baseline-strip">${esc(
            t("baselineSummaryBanner", {
              val: baseline.avgOverall.toFixed(1),
              n: baseline.count,
              unit: baseline.count === 1 ? t("checkInWordOne") : t("checkInWordMany")
            })
          )}</div>`
        : "";

    const cardsHtml = profiles
      .map((p) => {
        const verdictText = t(`verdict_${p.verdictKey}`);
        const peakVal = p.peakAvg != null ? p.peakAvg : p.avgOverall;
        const peakLabel = p.peakAvg != null ? t("metricPeakWindow") : t("metricOverallAvg");
        const deltaHtml =
          p.deltaVsBaseline != null
            ? `<div class="dose-kpi-sub ${p.deltaVsBaseline >= 0 ? "dose-delta-pos" : "dose-delta-neg"}">${esc(
                t("deltaVsBaseline", {
                  val: `${p.deltaVsBaseline >= 0 ? "+" : ""}${p.deltaVsBaseline.toFixed(1)}`
                })
              )}</div>`
            : `<div class="dose-kpi-sub">${p.peakAvg != null ? `${p.peakCount} ${esc(p.peakCount === 1 ? t("checkInWordOne") : t("checkInWordMany"))}` : ""}</div>`;

        const lateValHtml = p.window4to6Avg != null ? `${p.window4to6Avg.toFixed(1)}/5` : "—";
        const lateSubHtml =
          p.window4to6Count > 0
            ? `${p.window4to6Count} ${esc(p.window4to6Count === 1 ? t("checkInWordOne") : t("checkInWordMany"))}`
            : "—";

        const wearValHtml =
          p.estimatedWearOffHours != null ? `~${p.estimatedWearOffHours.toFixed(1)}${hUnit}` : "—";
        const wearSubHtml =
          p.wearOffMinHours != null && p.wearOffMaxHours != null
            ? `${p.wearOffMinHours.toFixed(1)}–${p.wearOffMaxHours.toFixed(1)}${hUnit}`
            : p.estimatedWearOffHours != null
            ? esc(t("wearOffLegendMark"))
            : esc(t("wearOffNoDropStat"));

        const phasePills = [
          p.phaseCounts.workingWell > 0
            ? `<span class="phase-pill tone-safe">${esc(t("phaseWorkingShort"))} ×${p.phaseCounts.workingWell}</span>`
            : "",
          p.phaseCounts.tooWeak > 0
            ? `<span class="phase-pill tone-amber">${esc(t("phaseWeakShort"))} ×${p.phaseCounts.tooWeak}</span>`
            : "",
          p.phaseCounts.overstimulated > 0
            ? `<span class="phase-pill tone-rose">${esc(t("phaseOverstimShort"))} ×${p.phaseCounts.overstimulated}</span>`
            : "",
          p.phaseCounts.wearingOff > 0
            ? `<span class="phase-pill tone-amber">${esc(t("phaseWearOffShort"))} ×${p.phaseCounts.wearingOff}</span>`
            : ""
        ]
          .filter(Boolean)
          .join("");

        const symptomRows = [
          [t("shortFocus"), p.avgFocus],
          [t("shortExec"), p.avgExecutive],
          [t("shortCalm"), p.avgCalm],
          [t("shortImpulse"), p.avgImpulse],
          [t("shortMood"), p.avgMood],
          [t("shortEnergy"), p.avgEnergy]
        ].filter(([, v]) => v != null);

        const barsHtml = symptomRows.length
          ? `<div class="symptom-bars">${symptomRows
              .map(([lbl, val]) => {
                const pct = Math.min(100, Math.max(4, Math.round((val / 5) * 100)));
                return `
                  <div class="symptom-bar-row">
                    <span class="symptom-bar-lbl">${esc(lbl)}</span>
                    <div class="symptom-bar-track"><div class="symptom-bar-fill" style="width:${pct}%;background:${p.color};"></div></div>
                    <span class="symptom-bar-val">${val.toFixed(1)}</span>
                  </div>
                `;
              })
              .join("")}</div>`
          : "";

        const seBadgeTxt =
          p.modSevSeCount === 0
            ? t("wearOffSeriousSeZero")
            : t("wearOffSeriousSeCount", { n: p.modSevSeCount });
        const seBadgeStyle = p.modSevSeCount > 0 ? "color:var(--rose);font-weight:700;" : "color:var(--safe);font-weight:600;";
        const topSeTxt = p.topSideEffects.length
          ? p.topSideEffects.map(([k, v]) => `${tOpt(k)} (${v})`).join(", ")
          : t("pdfNoneReported");

        return `
          <article class="dose-profile-card" style="border-left-color:${p.color};">
            <div class="dose-profile-header">
              <div>
                <div class="dose-profile-title">
                  <span class="legend-dot" style="background:${p.color};width:10px;height:10px;"></span>
                  <span>${esc(p.doseLabel)}</span>
                </div>
                <div class="dose-profile-counts">
                  ${p.doseCount} ${esc(p.doseCount === 1 ? t("doseWordOne") : t("doseWordMany"))} • ${p.checkInCount} ${esc(p.checkInCount === 1 ? t("checkInWordOne") : t("checkInWordMany"))}
                </div>
              </div>
              <span class="badge badge-${p.verdictTone}">${esc(verdictText)}</span>
            </div>

            <div class="dose-kpi-grid">
              <div class="dose-kpi">
                <div class="dose-kpi-label">${esc(peakLabel)}</div>
                <div class="dose-kpi-value">${peakVal != null ? `${peakVal.toFixed(1)}/5` : "—"}</div>
                ${deltaHtml}
              </div>
              <div class="dose-kpi">
                <div class="dose-kpi-label">${esc(t("metricLateWindow"))}</div>
                <div class="dose-kpi-value">${lateValHtml}</div>
                <div class="dose-kpi-sub">${lateSubHtml}</div>
              </div>
              <div class="dose-kpi">
                <div class="dose-kpi-label">${esc(t("metricWearOffSpeed"))}</div>
                <div class="dose-kpi-value">${wearValHtml}</div>
                <div class="dose-kpi-sub">${wearSubHtml}</div>
              </div>
            </div>

            ${phasePills ? `<div class="phase-pill-row">${phasePills}</div>` : ""}
            ${barsHtml}

            <div class="dose-se-line">
              <span style="${seBadgeStyle}">${esc(seBadgeTxt)}</span>
              <span>${esc(t("sideEffectsPrefix"))}: ${esc(topSeTxt)}</span>
            </div>
          </article>
        `;
      })
      .join("");

    return `${baselineHtml}<div class="dose-profile-list">${cardsHtml}</div>`;
  }

  function renderSymptomComparisonBlock(doses, checkIns, isPrint) {
    const { baseline, profiles } = C.computeDetailedDoseProfiles(doses, checkIns);
    const activeProfiles = profiles.filter((p) => p.checkInCount > 0 && p.avgOverall != null);
    const svg = C.renderSymptomComparisonSvg(doses, checkIns, {
      width: isPrint ? 560 : 540,
      height: isPrint ? 170 : 190
    });

    if (!svg) {
      return isPrint
        ? ""
        : `<p class="field-hint" style="margin:4px 0 0;">${esc(t("symptomChartEmpty"))}</p>`;
    }

    const legendItems = [
      baseline.count > 0 && baseline.avgOverall != null
        ? `<span class="legend-item"><span class="legend-dot" style="background:#94a3b8;"></span>${esc(t("pdfBaseline"))}</span>`
        : "",
      ...activeProfiles.map(
        (p) =>
          `<span class="legend-item"><span class="legend-dot" style="background:${p.color};"></span><strong>${esc(p.doseLabel)}</strong></span>`
      )
    ]
      .filter(Boolean)
      .join("");

    return `
      <div class="chart-legend" style="flex-wrap:wrap;gap:10px 14px;margin:2px 0 4px;">
        ${legendItems}
      </div>
      <div class="chart-wrap">${svg}</div>
    `;
  }

  function renderDoseDurationBlock(doses, checkIns, isPrint) {
    const curves = C.computeDoseDurationCurves(doses, checkIns);
    const { profiles } = C.computeDetailedDoseProfiles(doses, checkIns);
    const profileByMg = new Map(profiles.map((p) => [p.doseMg, p]));
    const svg = C.renderDoseDurationChartSvg(doses, checkIns, {
      width: isPrint ? 560 : 540,
      height: isPrint ? 175 : 200
    });

    if (!curves.length || !svg) {
      return isPrint
        ? ""
        : `<p class="field-hint" style="margin:6px 0 0;">${esc(t("wearOffChartEmpty"))}</p>`;
    }

    const legendItems = curves
      .map(
        (s) =>
          `<span class="legend-item"><span class="legend-dot" style="background:${s.color};"></span><strong>${esc(s.doseLabel)}</strong></span>`
      )
      .join("");

    const summaryRows = curves
      .map((s) => {
        const prof = profileByMg.get(s.doseMg);
        const peakTxt = s.peakScore != null ? t("wearOffPeakStat", { val: s.peakScore.toFixed(1) }) : "—";
        const wearTxt =
          s.estimatedWearOffHours != null
            ? prof && prof.wearOffMinHours != null && prof.wearOffMaxHours != null
              ? t("wearOffRangeStat", {
                  hrs: s.estimatedWearOffHours.toFixed(1),
                  min: prof.wearOffMinHours.toFixed(1),
                  max: prof.wearOffMaxHours.toFixed(1)
                })
              : t("wearOffEstStat", { hrs: s.estimatedWearOffHours.toFixed(1) })
            : t("wearOffNoDropStat");
        const seTxt =
          s.seriousSeCount === 0
            ? t("wearOffSeriousSeZero")
            : t("wearOffSeriousSeCount", { n: s.seriousSeCount });
        const seStyle = s.seriousSeCount > 0 ? "color:#be123c;font-weight:700;" : "color:#15803d;font-weight:600;";
        return `
          <div class="kv-row" style="align-items:center;">
            <span style="display:inline-flex;align-items:center;gap:6px;color:inherit;font-weight:700;">
              <span class="legend-dot" style="background:${s.color};"></span>${esc(s.doseLabel)}
            </span>
            <span>${esc(peakTxt)} • ${esc(wearTxt)} • <span style="${seStyle}">${esc(seTxt)}</span></span>
          </div>
        `;
      })
      .join("");

    return `
      <div class="chart-legend" style="flex-wrap:wrap;gap:8px 13px;margin:2px 0 4px;">
        ${legendItems}
        <span class="legend-item"><span class="legend-tri"></span>${esc(t("wearOffLegendTri"))}</span>
        <span class="legend-item"><span class="legend-dot" style="background:transparent;border:2px solid #be123c;width:10px;height:10px;"></span>${esc(t("wearOffLegendModSev"))}</span>
        <span class="legend-item" style="font-weight:600;">↓ ${esc(t("wearOffLegendMark"))}</span>
      </div>
      <div class="chart-wrap">${svg}</div>
      <div class="kv-list" style="margin-top:6px;">${summaryRows}</div>
    `;
  }

  function renderReportTab() {
    const s = store.settings;
    const { start, end } = getReportBounds();
    const rDoses = store.doses.filter((d) => d.timestamp >= start && d.timestamp <= end);
    const rCheckIns = store.checkIns.filter((c) => c.timestamp >= start && c.timestamp <= end);
    const rBps = store.bloodPressures.filter((b) => b.timestamp >= start && b.timestamp <= end);
    const summary = C.computeReportSummary(rDoses, rCheckIns, rBps, start, end);

    const notifSupported = "Notification" in window;
    const notifPerm = notifSupported ? Notification.permission : "unsupported";

    return `
      <section class="card" style="display:flex;flex-direction:column;gap:13px;">
        <div>
          <h2 class="section-heading" style="margin:0;">${esc(t("doctorReportTitle"))}</h2>
          <p class="field-hint" style="margin:4px 0 0;">
            ${esc(t("doctorReportSub"))}
          </p>
        </div>

        <div class="chip-row">
          ${RANGE_OPTIONS.map(
            (opt) => `<button type="button" class="chip ${reportRange === opt.key ? "selected" : ""}" data-range="${opt.key}">${esc(t(opt.labelKey))}</button>`
          ).join("")}
        </div>

        <div class="kv-list">
          <div class="kv-row"><span>${esc(t("previewPeriod"))}</span><span>${esc(C.formatDate(summary.rangeStartMs))} – ${esc(C.formatDate(summary.rangeEndMs))}</span></div>
          <div class="kv-row"><span>${esc(t("previewDoses"))}</span><span>${summary.totalDoses}${summary.avgDailyMg != null ? ` (${esc(t("previewAvgDaily", { mg: C.formatMg(summary.avgDailyMg) }))})` : ""}</span></div>
          <div class="kv-row"><span>${esc(t("previewAvgSpacing"))}</span><span>${summary.avgSpacingHours != null ? `${summary.avgSpacingHours.toFixed(1)} ${esc(t("hrsUnit"))}` : "—"}</span></div>
          <div class="kv-row"><span>${esc(t("previewCheckIns"))}</span><span>${summary.totalCheckIns}${summary.avgFocus != null ? ` (${esc(t("previewAvgFocus", { val: summary.avgFocus.toFixed(1) }))})` : ""}</span></div>
          <div class="kv-row"><span>${esc(t("previewBp"))}</span><span>${summary.avgSystolic != null ? esc(t("previewBpAvg", { sys: summary.avgSystolic, dia: summary.avgDiastolic, n: summary.totalBpReadings })) : esc(t("previewBpNone"))}</span></div>
          <div class="kv-row"><span>${esc(t("previewBpCompliance"))}</span><span>${esc(t("previewBpComplianceVal", { met: summary.weeksMeetingGoal, total: summary.weeksCovered }))}</span></div>
        </div>

        <div class="grid-2">
          <button type="button" class="btn btn-primary" id="btn-export-pdf">${esc(t("btnPrintPdf"))}</button>
          <button type="button" class="btn btn-outline" id="btn-export-csv">${esc(t("btnExportCsv"))}</button>
        </div>
      </section>

      <section class="card" style="display:flex;flex-direction:column;gap:10px;">
        <div>
          <h2 class="section-heading" style="margin:0;">${esc(t("doseComparisonTitle"))}</h2>
          <p class="field-hint" style="margin:4px 0 0;">${esc(t("doseComparisonSub"))}</p>
        </div>
        ${renderDoseComparisonBlock(rDoses, rCheckIns)}
      </section>

      <section class="card" style="display:flex;flex-direction:column;gap:8px;">
        <div>
          <h2 class="section-heading" style="margin:0;">${esc(t("symptomChartTitle"))}</h2>
          <p class="field-hint" style="margin:4px 0 0;">${esc(t("symptomChartSub"))}</p>
        </div>
        ${renderSymptomComparisonBlock(rDoses, rCheckIns, false)}
      </section>

      <section class="card" style="display:flex;flex-direction:column;gap:8px;">
        <div>
          <h2 class="section-heading" style="margin:0;">${esc(t("wearOffChartTitle"))}</h2>
          <p class="field-hint" style="margin:4px 0 0;">${esc(t("wearOffChartSub"))}</p>
        </div>
        ${renderDoseDurationBlock(rDoses, rCheckIns, false)}
      </section>

      <section class="card" style="display:flex;flex-direction:column;gap:14px;">
        <h2 class="section-heading" style="margin:0;">${esc(t("spacingSettingsTitle"))}</h2>

        <div class="field">
          <label class="field-label">${esc(t("minSpacingLabel"))}</label>
          <span class="field-hint">${esc(t("minSpacingHint"))}</span>
          <div class="chip-row">
            ${[4.0, 4.5, 5.0]
              .map(
                (h) => `<button type="button" class="chip ${s.minSpacingHours === h ? "selected" : ""}" data-min-spacing="${h}">${C.formatHoursCompact(h)} ${esc(t("hrsUnit"))}</button>`
              )
              .join("")}
          </div>
        </div>

        <div class="toggle-row">
          <div>
            <div class="field-label">${esc(t("doseAlertLabel"))}</div>
            <div class="field-hint">${esc(t("doseAlertHint"))}</div>
          </div>
          <label class="switch">
            <input type="checkbox" id="set-dose-alert" ${s.doseReadyAlertEnabled ? "checked" : ""}>
            <span class="slider"></span>
          </label>
        </div>
        ${
          s.doseReadyAlertEnabled
            ? `<div class="chip-row">
                ${[4.0, 4.5, 5.0, 5.5, 6.0]
                  .filter((h) => h >= s.minSpacingHours)
                  .map(
                    (h) => `<button type="button" class="chip ${s.doseReadyAlertHours === h ? "selected" : ""}" data-alert-hrs="${h}">${esc(t("afterHrs", { h: C.formatHoursCompact(h) }))}</button>`
                  )
                  .join("")}
              </div>`
            : ""
        }

        <div class="toggle-row">
          <div>
            <div class="field-label">${esc(t("checkInNudgeLabel"))}</div>
            <div class="field-hint">${esc(t("checkInNudgeHint"))}</div>
          </div>
          <label class="switch">
            <input type="checkbox" id="set-checkin-nudge" ${s.checkInNudgeEnabled ? "checked" : ""}>
            <span class="slider"></span>
          </label>
        </div>
        ${
          s.checkInNudgeEnabled
            ? `<div class="chip-row">
                ${[
                  [60, t("hr1")],
                  [90, t("hr15")],
                  [120, t("hr2")]
                ]
                  .map(
                    ([m, lbl]) => `<button type="button" class="chip ${s.checkInNudgeMinutes === m ? "selected" : ""}" data-checkin-min="${m}">${esc(lbl)}</button>`
                  )
                  .join("")}
              </div>`
            : ""
        }

        <div class="field">
          <label class="field-label">${esc(t("bpDaysLabel"))}</label>
          <span class="field-hint">${esc(t("bpDaysHint", { count: s.weeklyBpReminderDays.length, days: s.weeklyBpReminderDays.map((d) => I.dayFull(d)).join(", ") }))}</span>
          <div class="chip-row">
            ${[1, 2, 3, 4, 5, 6, 7]
              .map(
                (num) => `<button type="button" class="chip ${s.weeklyBpReminderDays.includes(num) ? "selected" : ""}" data-bp-day="${num}" aria-pressed="${s.weeklyBpReminderDays.includes(num)}">${esc(I.dayShort(num))}</button>`
              )
              .join("")}
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px;">
            <button type="button" class="btn btn-outline btn-sm" id="btn-weekly-bp-ics">${esc(t("btnAddBpIcs"))}</button>
            ${
              notifSupported && notifPerm !== "granted"
                ? `<button type="button" class="btn btn-outline btn-sm" id="btn-enable-web-notif">${esc(t("btnEnableWebNotif"))}</button>`
                : ""
            }
          </div>
        </div>
      </section>

      <section class="card" style="display:flex;flex-direction:column;gap:12px;">
        <h2 class="section-heading" style="margin:0;">${esc(t("reportHeaderTitle"))}</h2>

        <div class="field">
          <label class="field-label">${esc(t("languageTitle"))}</label>
          <div class="chip-row">
            <button type="button" class="chip ${s.language === "en" ? "selected" : ""}" data-lang-choice="en">English</button>
            <button type="button" class="chip ${s.language === "nl" ? "selected" : ""}" data-lang-choice="nl">Nederlands</button>
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="set-patient-name">${esc(t("patientNameLabel"))}</label>
          <input class="input" id="set-patient-name" type="text" value="${esc(s.patientName)}" placeholder="${esc(t("patientNamePlaceholder"))}">
        </div>
        <div class="field">
          <label class="field-label" for="set-regimen">${esc(t("regimenLabel"))}</label>
          <input class="input" id="set-regimen" type="text" value="${esc(s.prescriberNote)}">
        </div>
        <div class="field">
          <label class="field-label">${esc(t("themeLabel"))}</label>
          <div class="chip-row">
            ${[
              ["auto", t("themeAuto")],
              ["light", t("themeLight")],
              ["dark", t("themeDark")]
            ]
              .map(
                ([k, lbl]) => `<button type="button" class="chip ${s.theme === k ? "selected" : ""}" data-theme-choice="${k}">${esc(lbl)}</button>`
              )
              .join("")}
          </div>
        </div>
      </section>

      <section class="card" style="display:flex;flex-direction:column;gap:10px;">
        <h2 class="section-heading" style="margin:0;">${esc(t("shortcutsCardTitle"))}</h2>
        <p class="field-hint" style="margin:0;">${esc(t("shortcutsCardSub"))}</p>
        <button type="button" class="btn btn-outline btn-sm" id="btn-open-shortcut-guide">${esc(t("btnOpenShortcutGuide"))}</button>
      </section>

      <section class="card" style="display:flex;flex-direction:column;gap:10px;">
        <h2 class="section-heading" style="margin:0;">${esc(t("backupCardTitle"))}</h2>
        <p class="field-hint" style="margin:0;">${esc(t("backupCardSub"))}</p>
        <div class="kv-list">
          <div class="kv-row"><span>${esc(t("privacyLastBackupLabel"))}</span><span>${esc(s.lastBackupAt ? C.formatDateTime(s.lastBackupAt) : t("privacyNeverBackedUp"))}</span></div>
        </div>
        <div class="grid-2">
          <button type="button" class="btn btn-outline btn-sm" id="btn-backup-json">${esc(t("btnBackupJson"))}</button>
          <button type="button" class="btn btn-outline btn-sm" id="btn-restore-json">${esc(t("btnRestoreJson"))}</button>
        </div>
        <button type="button" class="btn btn-outline btn-sm" id="btn-open-privacy-sheet">${esc(t("privacySheetTitle"))}</button>
      </section>
    `;
  }

  function renderEntryCard(ev, showFullDateAndDelete) {
    const timeStr = showFullDateAndDelete ? C.formatDateTime(ev.ts) : C.formatTime(ev.ts);
    const delBtn = showFullDateAndDelete
      ? `<button type="button" class="entry-del" data-del-type="${ev.type}" data-del-id="${ev.item.id}" aria-label="Delete">🗑</button>`
      : "";

    if (ev.type === "dose") {
      const d = ev.item;
      const tags = [];
      if (d.isBedtimeDose) tags.push(t("bedtimeDoseTag"));
      if (d.takenWithFood === true) tags.push(t("withFoodTag"));
      if (d.takenWithFood === false) tags.push(t("emptyStomachTag"));
      if (d.notes) tags.push(d.notes);

      return `
        <article class="entry-card" data-edit-type="dose" data-edit-id="${d.id}">
          <span class="entry-dot dose"></span>
          <div class="entry-body">
            <div class="entry-top">
              <span class="entry-title">${esc(t("medName"))} ${C.formatMg(d.doseMg)}</span>
              <span class="entry-time">${esc(timeStr)}</span>
            </div>
            ${tags.length ? `<div class="entry-meta">${esc(tags.join(" • "))}</div>` : ""}
          </div>
          ${delBtn}
        </article>
      `;
    }

    if (ev.type === "checkin") {
      const c = ev.item;
      const timing = c.hoursSinceLastDose != null ? ` ${t("postDoseTag", { h: c.hoursSinceLastDose.toFixed(1) })}` : "";
      const scores = [
        c.focus != null ? `${t("shortFocus")} ${c.focus}/5` : null,
        c.executive != null ? `${t("shortExec")} ${c.executive}/5` : null,
        c.calm != null ? `${t("shortCalm")} ${c.calm}/5` : null,
        c.mood != null ? `${t("shortMood")} ${c.mood}/5` : null,
        c.energy != null ? `${t("shortEnergy")} ${c.energy}/5` : null,
        c.impulse != null ? `${t("shortImpulse")} ${c.impulse}/5` : null
      ].filter(Boolean);
      const se = c.sideEffects || [];
      const ctxParts = [
        ...(c.contextFactors || []).map(tOpt),
        c.sleepHours != null ? t("sleepHoursTag", { h: c.sleepHours }) : null
      ].filter(Boolean);
      const phaseTone =
        c.effectPhase === "Working well (peak)"
          ? "safe"
          : c.effectPhase === "Overstimulated / wired"
          ? "rose"
          : c.effectPhase === "Too weak" || c.effectPhase === "Wearing off / drop-off"
          ? "amber"
          : "teal";
      const phaseBadge = c.effectPhase
        ? `<span class="badge badge-${phaseTone}" style="margin-left:6px;">${esc(tOpt(c.effectPhase))}</span>`
        : "";
      return `
        <article class="entry-card" data-edit-type="checkin" data-edit-id="${c.id}">
          <span class="entry-dot checkin"></span>
          <div class="entry-body">
            <div class="entry-top">
              <span class="entry-title">${esc(t("checkInTitle"))}${esc(timing)}${phaseBadge}</span>
              <span class="entry-time">${esc(timeStr)}</span>
            </div>
            ${scores.length ? `<div class="entry-meta" style="color:var(--text);">${esc(scores.join(" • "))}</div>` : ""}
            <div class="${se.length ? "entry-alert" : "entry-meta"}">
              ${
                se.length
                  ? esc(`${t("sideEffectsPrefix")} (${tOpt(C.severityLabel(c.severity))}): ${se.map(tOpt).join(", ")}`)
                  : esc(t("noSideEffects"))
              }
            </div>
            ${ctxParts.length ? `<div class="entry-meta">${esc(t("contextPrefix"))}: ${esc(ctxParts.join(" • "))}</div>` : ""}
            ${c.notes ? `<div class="entry-meta">${esc(c.notes)}</div>` : ""}
          </div>
          ${delBtn}
        </article>
      `;
    }

    const b = ev.item;
    const cat = C.classifyBP(b.systolic, b.diastolic);
    const meta = [
      b.pulse != null ? `${b.pulse} bpm` : null,
      `${tOpt(b.context || "Resting")} (${t("armSuffix", { arm: tOpt(b.arm || "Left") })})`,
      b.hoursSinceLastDose != null ? t("postDoseTag", { h: b.hoursSinceLastDose.toFixed(1) }).replace(/[()]/g, "") : null
    ].filter(Boolean);
    return `
      <article class="entry-card" data-edit-type="bp" data-edit-id="${b.id}">
        <span class="entry-dot bp"></span>
        <div class="entry-body">
          <div class="entry-top">
            <span class="entry-title">${b.systolic}/${b.diastolic} mmHg <span class="badge badge-${cat.tone}" style="margin-left:4px;">${esc(tOpt(cat.short))}</span></span>
            <span class="entry-time">${esc(timeStr)}</span>
          </div>
          <div class="entry-meta">${esc(meta.join(" • "))}</div>
          ${b.notes ? `<div class="entry-meta">${esc(b.notes)}</div>` : ""}
        </div>
        ${delBtn}
      </article>
    `;
  }

  // ---- Event Wiring ----

  function bindRenderedHandlers() {
    const byId = (id) => document.getElementById(id);

    byId("btn-quick-dose")?.addEventListener("click", () => openDoseSheet(null));
    byId("btn-quick-checkin")?.addEventListener("click", () => openCheckInSheet(null));
    byId("btn-banner-bp")?.addEventListener("click", () => openBpSheet(null));
    byId("btn-bp-add")?.addEventListener("click", () => openBpSheet(null));
    byId("btn-pill-tally")?.addEventListener("click", () => openPillTallySheet());
    byId("btn-pill-tally")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openPillTallySheet();
      }
    });

    byId("btn-install-pwa")?.addEventListener("click", async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        if (choice.outcome === "accepted") {
          deferredInstallPrompt = null;
          showToast(t("installingToast"));
          render();
        }
      } else {
        openShortcutGuideSheet();
      }
    });

    byId("btn-open-shortcut-guide")?.addEventListener("click", () => {
      openShortcutGuideSheet();
    });

    byId("btn-download-dose-ics")?.addEventListener("click", () => {
      if (!lastLoggedDoseForNudge) return;
      const ics = C.buildPostDoseIcs(lastLoggedDoseForNudge, store.settings);
      downloadFile(ics, `DexTrack_Reminders_${Date.now()}.ics`, "text/calendar");
      showToast(t("icsDoseToast"));
    });

    byId("btn-dismiss-nudge")?.addEventListener("click", () => {
      lastLoggedDoseForNudge = null;
      render();
    });

    document.querySelectorAll("[data-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        logFilter = btn.dataset.filter;
        render();
      });
    });

    document.querySelectorAll("[data-range]").forEach((btn) => {
      btn.addEventListener("click", () => {
        reportRange = btn.dataset.range;
        render();
      });
    });

    document.querySelectorAll("[data-edit-id]").forEach((card) => {
      card.addEventListener("click", (e) => {
        if (e.target.closest(".entry-del")) return;
        const type = card.dataset.editType;
        const id = card.dataset.editId;
        if (type === "dose") openDoseSheet(store.doses.find((d) => d.id === id) || null);
        else if (type === "checkin") openCheckInSheet(store.checkIns.find((c) => c.id === id) || null);
        else if (type === "bp") openBpSheet(store.bloodPressures.find((b) => b.id === id) || null);
      });
    });

    document.querySelectorAll("[data-del-id]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!window.confirm(t("deleteConfirm"))) return;
        const type = btn.dataset.delType;
        const id = btn.dataset.delId;
        if (type === "dose") store.doses = store.doses.filter((d) => d.id !== id);
        else if (type === "checkin") store.checkIns = store.checkIns.filter((c) => c.id !== id);
        else if (type === "bp") store.bloodPressures = store.bloodPressures.filter((b) => b.id !== id);
        saveStore();
        showToast(t("entryDeleted"));
        render();
      });
    });

    // Report Exports
    byId("btn-export-pdf")?.addEventListener("click", exportDoctorPdf);
    byId("btn-export-csv")?.addEventListener("click", exportDoctorCsv);

    // Settings
    document.querySelectorAll("[data-min-spacing]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const val = parseFloat(btn.dataset.minSpacing);
        store.settings.minSpacingHours = val;
        store.settings.doseReadyAlertHours = Math.max(val, store.settings.doseReadyAlertHours);
        saveStore();
        render();
      });
    });

    byId("set-dose-alert")?.addEventListener("change", (e) => {
      store.settings.doseReadyAlertEnabled = e.target.checked;
      saveStore();
      render();
    });

    document.querySelectorAll("[data-alert-hrs]").forEach((btn) => {
      btn.addEventListener("click", () => {
        store.settings.doseReadyAlertHours = parseFloat(btn.dataset.alertHrs);
        saveStore();
        render();
      });
    });

    byId("set-checkin-nudge")?.addEventListener("change", (e) => {
      store.settings.checkInNudgeEnabled = e.target.checked;
      saveStore();
      render();
    });

    document.querySelectorAll("[data-checkin-min]").forEach((btn) => {
      btn.addEventListener("click", () => {
        store.settings.checkInNudgeMinutes = parseInt(btn.dataset.checkinMin, 10);
        saveStore();
        render();
      });
    });

    document.querySelectorAll("[data-bp-day]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dayNum = parseInt(btn.dataset.bpDay, 10);
        const result = C.toggleBpDay(store.settings.weeklyBpReminderDays, dayNum);
        if (result.blocked) {
          showToast(t("bpMinOneToast"));
          return;
        }
        store.settings.weeklyBpReminderDays = result.days;
        saveStore();
        render();
      });
    });

    byId("btn-weekly-bp-ics")?.addEventListener("click", () => {
      const ics = C.buildWeeklyBpIcs(store.settings.weeklyBpReminderDays);
      downloadFile(ics, "DexTrack_BP_Reminders.ics", "text/calendar");
      showToast(t("icsBpToast"));
    });

    byId("btn-enable-web-notif")?.addEventListener("click", async () => {
      if (!("Notification" in window)) return;
      const res = await Notification.requestPermission();
      showToast(res === "granted" ? t("webNotifGranted") : t("webNotifDenied"));
      render();
    });

    document.querySelectorAll("[data-lang-choice]").forEach((btn) => {
      btn.addEventListener("click", () => {
        store.settings.language = btn.dataset.langChoice === "nl" ? "nl" : "en";
        saveStore();
        applyThemeAndLang();
        showToast(t("langToast"));
        render();
      });
    });

    byId("set-patient-name")?.addEventListener("input", (e) => {
      store.settings.patientName = e.target.value;
      saveStore();
    });

    byId("set-regimen")?.addEventListener("input", (e) => {
      store.settings.prescriberNote = e.target.value;
      saveStore();
    });

    document.querySelectorAll("[data-theme-choice]").forEach((btn) => {
      btn.addEventListener("click", () => {
        store.settings.theme = btn.dataset.themeChoice;
        saveStore();
        render();
      });
    });

    byId("btn-backup-json")?.addEventListener("click", exportJsonBackup);
    byId("btn-restore-json")?.addEventListener("click", triggerJsonRestore);
    byId("btn-open-privacy-sheet")?.addEventListener("click", openPrivacySheet);
  }

  // ---- Bottom Sheet Helpers ----

  function openSheet(html, onMount) {
    const backdrop = document.getElementById("modal-backdrop");
    const sheet = document.getElementById("modal-sheet");
    sheet.innerHTML = `<div class="sheet-handle"></div>${html}`;
    backdrop.classList.remove("hidden");
    onMount(sheet);
  }

  function closeSheet() {
    document.getElementById("modal-backdrop").classList.add("hidden");
  }

  function openDoseSheet(existing) {
    let selectedMg = existing ? existing.doseMg : 5.0;
    let useCustom = existing != null && !C.QUICK_DOSES.includes(existing.doseMg);
    let ts = existing ? existing.timestamp : Date.now();
    let takenWithFood = existing ? existing.takenWithFood : null;
    const hr = new Date().getHours();
    let isBedtime = existing ? Boolean(existing.isBedtimeDose) : hr >= 20 || hr < 4;
    let notes = existing ? existing.notes || "" : "";

    function renderSheet() {
      const conflict = C.findSpacingConflict(ts, store.doses, store.settings.minSpacingHours, existing?.id);
      const conflictHtml = conflict
        ? `
          <div class="warning-box">
            <strong>${esc(t("spacingNoticePrefix"))}</strong> ${esc(
              t("spacingNoticeBody", {
                gap: conflict.gapHours.toFixed(1),
                mg: C.formatMg(conflict.dose.doseMg),
                time: C.formatTime(conflict.dose.timestamp),
                min: C.formatHoursCompact(store.settings.minSpacingHours)
              })
            )}
          </div>
        `
        : "";

      openSheet(
        `
        <h2 class="sheet-title">${esc(existing ? t("editDoseTitle") : t("logDoseTitle"))}</h2>
        ${conflictHtml}

        <div class="field">
          <label class="field-label">${esc(t("dosageLabel"))}</label>
          <div class="chip-row">
            ${C.QUICK_DOSES.map(
              (mg) => `<button type="button" class="chip ${!useCustom && selectedMg === mg ? "selected" : ""}" data-mg="${mg}">${C.formatMg(mg)}</button>`
            ).join("")}
            <button type="button" class="chip ${useCustom ? "selected" : ""}" id="dose-custom-toggle">${esc(t("customChip"))}</button>
          </div>
          ${
            useCustom
              ? `<input class="input" id="dose-custom-input" type="number" step="0.25" min="0.5" max="50" value="${selectedMg || ""}" placeholder="${esc(t("customDosePlaceholder"))}">`
              : ""
          }
        </div>

        <div class="field">
          <label class="field-label" for="dose-dt">${esc(t("timeTakenLabel"))}</label>
          <input class="input" id="dose-dt" type="datetime-local" value="${C.toDatetimeLocalValue(ts)}">
          <div class="chip-row">
            <button type="button" class="chip" data-offset="0">${esc(t("nowChip"))}</button>
            <button type="button" class="chip" data-offset="15">-15m</button>
            <button type="button" class="chip" data-offset="30">-30m</button>
            <button type="button" class="chip" data-offset="60">-1${I.getLang() === "nl" ? "u" : "h"}</button>
          </div>
        </div>

        <div class="field">
          <label class="field-label">${esc(t("foodContextLabel"))}</label>
          <div class="chip-row">
            <button type="button" class="chip ${takenWithFood === true ? "selected" : ""}" data-food="yes">${esc(t("withFoodTag"))}</button>
            <button type="button" class="chip ${takenWithFood === false ? "selected" : ""}" data-food="no">${esc(t("emptyStomachTag"))}</button>
          </div>
        </div>

        <div class="toggle-row">
          <label for="dose-bedtime" style="cursor:pointer;flex:1;">
            <div class="field-label">${esc(t("bedtimeDoseTag"))}</div>
            <div class="field-hint">${esc(t("bedtimeToggleHint", { min: C.formatHoursCompact(store.settings.minSpacingHours) }))}</div>
          </label>
          <label class="switch">
            <input type="checkbox" id="dose-bedtime" ${isBedtime ? "checked" : ""}>
            <span class="slider"></span>
          </label>
        </div>

        <div class="field">
          <label class="field-label" for="dose-notes">${esc(t("notesOptionalLabel"))}</label>
          <textarea class="textarea" id="dose-notes" placeholder="${esc(t("doseNotesPlaceholder"))}">${esc(notes)}</textarea>
        </div>

        <div class="grid-2">
          <button type="button" class="btn btn-outline" id="sheet-cancel">${esc(t("cancelBtn"))}</button>
          <button type="button" class="btn btn-primary" id="sheet-save">${esc(existing ? t("updateDoseBtn") : t("saveDoseBtn"))}</button>
        </div>
        `,
        (sheet) => {
          sheet.querySelectorAll("[data-mg]").forEach((btn) => {
            btn.addEventListener("click", () => {
              useCustom = false;
              selectedMg = parseFloat(btn.dataset.mg);
              renderSheet();
            });
          });
          sheet.querySelector("#dose-custom-toggle")?.addEventListener("click", () => {
            useCustom = true;
            renderSheet();
          });
          sheet.querySelector("#dose-custom-input")?.addEventListener("input", (e) => {
            selectedMg = parseFloat(e.target.value);
          });
          sheet.querySelector("#dose-dt")?.addEventListener("change", (e) => {
            const parsed = new Date(e.target.value).getTime();
            if (Number.isFinite(parsed)) {
              ts = parsed;
              renderSheet();
            }
          });
          sheet.querySelectorAll("[data-offset]").forEach((btn) => {
            btn.addEventListener("click", () => {
              ts = Date.now() - parseInt(btn.dataset.offset, 10) * 60000;
              renderSheet();
            });
          });
          sheet.querySelectorAll("[data-food]").forEach((btn) => {
            btn.addEventListener("click", () => {
              const target = btn.dataset.food === "yes";
              takenWithFood = takenWithFood === target ? null : target;
              renderSheet();
            });
          });
          sheet.querySelector("#dose-bedtime")?.addEventListener("change", (e) => {
            isBedtime = e.target.checked;
          });
          sheet.querySelector("#dose-notes")?.addEventListener("input", (e) => {
            notes = e.target.value;
          });
          sheet.querySelector("#sheet-cancel")?.addEventListener("click", closeSheet);
          sheet.querySelector("#sheet-save")?.addEventListener("click", () => {
            if (!Number.isFinite(selectedMg) || selectedMg <= 0 || selectedMg > 50) {
              showToast(t("invalidDoseToast"));
              return;
            }
            const warnings = [];
            const c = C.findSpacingConflict(ts, store.doses, store.settings.minSpacingHours, existing?.id);
            if (c) {
              warnings.push(
                t("earlyDoseWarn", {
                  gap: c.gapHours.toFixed(1),
                  mg: C.formatMg(c.dose.doseMg),
                  time: C.formatTime(c.dose.timestamp),
                  min: C.formatHoursCompact(store.settings.minSpacingHours)
                })
              );
            }
            if (selectedMg < 2.5 || selectedMg > 7.5) {
              warnings.push(t("outsideRangeWarn", { mg: C.formatMg(selectedMg) }));
            }
            if (warnings.length && !window.confirm(`${warnings.join("\n\n")}\n\n${t("logAnywayConfirm")}`)) {
              return;
            }

            const entry = {
              id: existing ? existing.id : uid(),
              timestamp: ts,
              doseMg: selectedMg,
              takenWithFood,
              isBedtimeDose: isBedtime,
              notes: notes.trim()
            };
            if (existing) {
              store.doses = store.doses.map((d) => (d.id === existing.id ? entry : d));
            } else {
              store.doses.push(entry);
              lastLoggedDoseForNudge = entry;
              scheduleForegroundNotifications(entry);
            }
            saveStore();
            closeSheet();
            showToast(existing ? t("doseUpdatedToast") : t("doseLoggedToast", { mg: C.formatMg(selectedMg) }));
            render();
          });
        }
      );
    }

    renderSheet();
  }

  function openCheckInSheet(existing) {
    let ts = existing ? existing.timestamp : Date.now();
    let effectPhase = existing?.effectPhase || "";
    const scores = {
      focus: existing?.focus ?? null,
      executive: existing?.executive ?? null,
      calm: existing?.calm ?? null,
      mood: existing?.mood ?? null,
      energy: existing?.energy ?? null,
      impulse: existing?.impulse ?? null
    };
    let selectedEffects = existing ? [...(existing.sideEffects || [])] : [];
    let severity = existing?.severity || 1;
    let selectedContext = existing ? [...(existing.contextFactors || [])] : [];
    let sleepHoursText = existing?.sleepHours != null ? String(existing.sleepHours) : "";
    let notes = existing ? existing.notes || "" : "";

    const metrics = [
      ["focus", t("metricFocus"), t("metricFocusLow"), t("metricFocusHigh")],
      ["executive", t("metricExec"), t("metricExecLow"), t("metricExecHigh")],
      ["calm", t("metricCalm"), t("metricCalmLow"), t("metricCalmHigh")],
      ["mood", t("metricMood"), t("metricMoodLow"), t("metricMoodHigh")],
      ["energy", t("metricEnergy"), t("metricEnergyLow"), t("metricEnergyHigh")],
      ["impulse", t("metricImpulse"), t("metricImpulseLow"), t("metricImpulseHigh")]
    ];

    function renderSheet() {
      const priorDose = getLatestDose(ts);
      const hrsSince = priorDose ? (ts - priorDose.timestamp) / 3600000 : null;
      const linkedBanner =
        priorDose && hrsSince >= 0 && hrsSince <= 12
          ? `<div class="field-hint" style="color:var(--primary);font-weight:600;">${esc(t("linkedDoseBanner", { mg: C.formatMg(priorDose.doseMg), hrs: hrsSince.toFixed(1) }))}</div>`
          : "";

      const allChips = [...new Set([...C.SIDE_EFFECTS, ...selectedEffects])];

      openSheet(
        `
        <div>
          <h2 class="sheet-title">${esc(existing ? t("editCheckInTitle") : t("logCheckInTitle"))}</h2>
          ${linkedBanner}
        </div>

        <div class="field">
          <label class="field-label" for="ci-dt">${esc(t("checkInTimeLabel"))}</label>
          <input class="input" id="ci-dt" type="datetime-local" value="${C.toDatetimeLocalValue(ts)}">
          <div class="chip-row">
            <button type="button" class="chip" data-ci-offset="0">${esc(t("nowChip"))}</button>
            <button type="button" class="chip" data-ci-offset="15">-15m</button>
            <button type="button" class="chip" data-ci-offset="30">-30m</button>
            <button type="button" class="chip" data-ci-offset="60">-1${I.getLang() === "nl" ? "u" : "h"}</button>
          </div>
        </div>

        <div class="field">
          <label class="field-label">${esc(t("effectPhaseLabel"))}</label>
          <div class="chip-row">
            ${C.EFFECT_PHASES.map(
              (ph) => `<button type="button" class="chip ${effectPhase === ph ? "selected" : ""}" data-ci-phase="${esc(ph)}">${esc(tOpt(ph))}</button>`
            ).join("")}
          </div>
        </div>

        ${metrics
          .map(
            ([key, label, low, high]) => `
          <div class="rating-group">
            <div class="rating-header">
              <span>${esc(label)}</span>
              <span style="color:${scores[key] ? "var(--primary)" : "var(--text-muted)"};">${scores[key] ? `${scores[key]} / 5` : esc(t("tapToRate"))}</span>
            </div>
            <div class="rating-pills">
              ${[1, 2, 3, 4, 5]
                .map(
                  (n) => `<button type="button" class="rating-pill ${scores[key] === n ? "active" : ""}" data-metric="${key}" data-val="${n}">${n}</button>`
                )
                .join("")}
            </div>
            <div class="rating-scale"><span>${esc(low)}</span><span>${esc(high)}</span></div>
          </div>
        `
          )
          .join("")}

        <div class="field">
          <label class="field-label">${esc(t("sideEffectsLabel"))}</label>
          <div class="chip-row">
            <button type="button" class="chip ${selectedEffects.length === 0 ? "selected" : ""}" id="ci-se-none">${esc(t("noneChip"))}</button>
            ${allChips
              .map(
                (se) => `<button type="button" class="chip ${selectedEffects.includes(se) ? "selected" : ""}" data-se="${esc(se)}">${esc(tOpt(se))}</button>`
              )
              .join("")}
          </div>
          <div style="display:flex;gap:8px;margin-top:4px;">
            <input class="input" id="ci-custom-se" type="text" placeholder="${esc(t("otherSideEffectPlaceholder"))}">
            <button type="button" class="btn btn-outline btn-sm" id="ci-add-se">${esc(t("addBtn"))}</button>
          </div>
        </div>

        ${
          selectedEffects.length > 0
            ? `
          <div class="field">
            <label class="field-label">${esc(t("severityLabel"))}</label>
            <div class="chip-row">
              ${[
                [1, tOpt("Mild")],
                [2, tOpt("Moderate")],
                [3, tOpt("Severe")]
              ]
                .map(
                  ([lvl, lbl]) => `<button type="button" class="chip ${severity === lvl ? "selected" : ""}" data-sev="${lvl}">${esc(lbl)}</button>`
                )
                .join("")}
            </div>
          </div>
        `
            : ""
        }

        <div class="field">
          <label class="field-label">${esc(t("externalFactorsLabel"))}</label>
          <span class="field-hint">${esc(t("externalFactorsHint"))}</span>
          <div class="chip-row">
            ${C.CHECKIN_CONTEXT_FACTORS.map(
              (cf) => `<button type="button" class="chip ${selectedContext.includes(cf) ? "selected" : ""}" data-ci-ctx="${esc(cf)}">${esc(tOpt(cf))}</button>`
            ).join("")}
          </div>
          <div style="margin-top:4px;">
            <input class="input" id="ci-sleep-hrs" type="number" step="0.5" min="0" max="24" inputmode="decimal" placeholder="${esc(t("sleepPlaceholder"))}" value="${esc(sleepHoursText)}">
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="ci-notes">${esc(t("notesOptionalLabel"))}</label>
          <textarea class="textarea" id="ci-notes" placeholder="${esc(t("checkInNotesPlaceholder"))}">${esc(notes)}</textarea>
        </div>

        <div class="grid-2">
          <button type="button" class="btn btn-outline" id="sheet-cancel">${esc(t("cancelBtn"))}</button>
          <button type="button" class="btn btn-primary" id="sheet-save">${esc(existing ? t("updateBtn") : t("saveCheckInBtn"))}</button>
        </div>
        `,
        (sheet) => {
          sheet.querySelector("#ci-dt")?.addEventListener("change", (e) => {
            const p = new Date(e.target.value).getTime();
            if (Number.isFinite(p)) {
              ts = p;
              renderSheet();
            }
          });
          sheet.querySelectorAll("[data-ci-offset]").forEach((btn) => {
            btn.addEventListener("click", () => {
              ts = Date.now() - parseInt(btn.dataset.ciOffset, 10) * 60000;
              renderSheet();
            });
          });
          sheet.querySelectorAll("[data-ci-phase]").forEach((btn) => {
            btn.addEventListener("click", () => {
              const ph = btn.dataset.ciPhase;
              effectPhase = effectPhase === ph ? "" : ph;
              renderSheet();
            });
          });
          sheet.querySelectorAll("[data-metric]").forEach((btn) => {
            btn.addEventListener("click", () => {
              const k = btn.dataset.metric;
              const v = parseInt(btn.dataset.val, 10);
              scores[k] = scores[k] === v ? null : v;
              renderSheet();
            });
          });
          sheet.querySelector("#ci-se-none")?.addEventListener("click", () => {
            selectedEffects = [];
            renderSheet();
          });
          sheet.querySelectorAll("[data-se]").forEach((btn) => {
            btn.addEventListener("click", () => {
              const se = btn.dataset.se;
              if (selectedEffects.includes(se)) {
                selectedEffects = selectedEffects.filter((x) => x !== se);
              } else {
                selectedEffects.push(se);
              }
              renderSheet();
            });
          });
          sheet.querySelector("#ci-add-se")?.addEventListener("click", () => {
            const inp = sheet.querySelector("#ci-custom-se");
            const val = inp.value.trim();
            if (val && !selectedEffects.includes(val)) {
              selectedEffects.push(val);
              renderSheet();
            }
          });
          sheet.querySelectorAll("[data-sev]").forEach((btn) => {
            btn.addEventListener("click", () => {
              severity = parseInt(btn.dataset.sev, 10);
              renderSheet();
            });
          });
          sheet.querySelectorAll("[data-ci-ctx]").forEach((btn) => {
            btn.addEventListener("click", () => {
              const cf = btn.dataset.ciCtx;
              if (selectedContext.includes(cf)) {
                selectedContext = selectedContext.filter((x) => x !== cf);
              } else {
                selectedContext.push(cf);
              }
              renderSheet();
            });
          });
          sheet.querySelector("#ci-sleep-hrs")?.addEventListener("input", (e) => {
            sleepHoursText = e.target.value;
          });
          sheet.querySelector("#ci-notes")?.addEventListener("input", (e) => {
            notes = e.target.value;
          });
          sheet.querySelector("#sheet-cancel")?.addEventListener("click", closeSheet);
          sheet.querySelector("#sheet-save")?.addEventListener("click", () => {
            const prior = getLatestDose(ts);
            const hrs = prior ? (ts - prior.timestamp) / 3600000 : null;
            const validHrs = hrs != null && hrs >= 0 && hrs <= 12 ? hrs : null;
            const parsedSleep = sleepHoursText.trim() === "" ? null : parseFloat(sleepHoursText);
            if (parsedSleep != null && (!Number.isFinite(parsedSleep) || parsedSleep < 0 || parsedSleep > 24)) {
              showToast(t("invalidSleepToast"));
              return;
            }

            const entry = {
              id: existing ? existing.id : uid(),
              timestamp: ts,
              linkedDoseId: validHrs != null ? prior.id : null,
              hoursSinceLastDose: validHrs,
              effectPhase: effectPhase || "",
              focus: scores.focus,
              executive: scores.executive,
              calm: scores.calm,
              mood: scores.mood,
              energy: scores.energy,
              impulse: scores.impulse,
              sideEffects: [...selectedEffects],
              severity: selectedEffects.length ? severity : 0,
              contextFactors: [...selectedContext],
              sleepHours: parsedSleep,
              notes: notes.trim()
            };
            if (existing) {
              store.checkIns = store.checkIns.map((c) => (c.id === existing.id ? entry : c));
            } else {
              store.checkIns.push(entry);
            }
            saveStore();
            closeSheet();
            showToast(existing ? t("checkInUpdatedToast") : t("checkInSavedToast"));
            render();
          });
        }
      );
    }

    renderSheet();
  }

  function openBpSheet(existing) {
    let sys = existing ? String(existing.systolic) : "";
    let dia = existing ? String(existing.diastolic) : "";
    let pulse = existing?.pulse != null ? String(existing.pulse) : "";
    let context = existing?.context || "Resting";
    let arm = existing?.arm || "Left";
    let ts = existing ? existing.timestamp : Date.now();
    let notes = existing?.notes || "";

    function renderSheet() {
      const sNum = parseInt(sys, 10);
      const dNum = parseInt(dia, 10);
      const cat = Number.isFinite(sNum) && Number.isFinite(dNum) && sNum > dNum ? C.classifyBP(sNum, dNum) : null;

      openSheet(
        `
        <div class="entry-top">
          <h2 class="sheet-title">${esc(existing ? t("editBpTitle") : t("logBpTitle"))}</h2>
          ${cat ? `<span class="badge badge-${cat.tone}" id="bp-live-badge">${esc(tOpt(cat.label))}</span>` : `<span id="bp-live-badge"></span>`}
        </div>

        <div class="grid-2">
          <div class="field">
            <label class="field-label" for="bp-sys">${esc(t("systolicLabel"))}</label>
            <input class="input" id="bp-sys" type="number" inputmode="numeric" min="60" max="260" placeholder="118" value="${esc(sys)}">
          </div>
          <div class="field">
            <label class="field-label" for="bp-dia">${esc(t("diastolicLabel"))}</label>
            <input class="input" id="bp-dia" type="number" inputmode="numeric" min="35" max="160" placeholder="76" value="${esc(dia)}">
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="bp-pulse">${esc(t("pulseLabel"))}</label>
          <input class="input" id="bp-pulse" type="number" inputmode="numeric" min="30" max="230" placeholder="72" value="${esc(pulse)}">
        </div>

        <div class="field">
          <label class="field-label" for="bp-dt">${esc(t("bpTimeLabel"))}</label>
          <input class="input" id="bp-dt" type="datetime-local" value="${C.toDatetimeLocalValue(ts)}">
          <div class="chip-row">
            <button type="button" class="chip" data-bp-offset="0">${esc(t("nowChip"))}</button>
            <button type="button" class="chip" data-bp-offset="15">-15m</button>
            <button type="button" class="chip" data-bp-offset="30">-30m</button>
          </div>
        </div>

        <div class="field">
          <label class="field-label">${esc(t("contextLabel"))}</label>
          <div class="chip-row">
            ${C.BP_CONTEXTS.map(
              (ctx) => `<button type="button" class="chip ${context === ctx ? "selected" : ""}" data-bp-ctx="${esc(ctx)}">${esc(tOpt(ctx))}</button>`
            ).join("")}
          </div>
        </div>

        <div class="field">
          <label class="field-label">${esc(t("armLabel"))}</label>
          <div class="chip-row">
            ${C.BP_ARMS.map(
              (a) => `<button type="button" class="chip ${arm === a ? "selected" : ""}" data-bp-arm="${a}">${esc(t("armSuffix", { arm: tOpt(a) }))}</button>`
            ).join("")}
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="bp-notes">${esc(t("notesOptionalLabel"))}</label>
          <textarea class="textarea" id="bp-notes" placeholder="${esc(t("bpNotesPlaceholder"))}">${esc(notes)}</textarea>
        </div>

        <p class="field-hint" style="margin:0;">${esc(t("bpDisclaimer"))}</p>

        <div class="grid-2">
          <button type="button" class="btn btn-outline" id="sheet-cancel">${esc(t("cancelBtn"))}</button>
          <button type="button" class="btn btn-primary" id="sheet-save">${esc(existing ? t("updateBtn") : t("saveReadingBtn"))}</button>
        </div>
        `,
        (sheet) => {
          function updateLiveBadge() {
            const sn = parseInt(sys, 10);
            const dn = parseInt(dia, 10);
            const badge = sheet.querySelector("#bp-live-badge");
            if (!badge) return;
            if (Number.isFinite(sn) && Number.isFinite(dn) && sn > dn) {
              const c = C.classifyBP(sn, dn);
              badge.className = `badge badge-${c.tone}`;
              badge.textContent = tOpt(c.label);
            } else {
              badge.className = "";
              badge.textContent = "";
            }
          }

          sheet.querySelector("#bp-sys")?.addEventListener("input", (e) => {
            sys = e.target.value;
            updateLiveBadge();
          });
          sheet.querySelector("#bp-dia")?.addEventListener("input", (e) => {
            dia = e.target.value;
            updateLiveBadge();
          });
          sheet.querySelector("#bp-pulse")?.addEventListener("input", (e) => {
            pulse = e.target.value;
          });
          sheet.querySelector("#bp-dt")?.addEventListener("change", (e) => {
            const p = new Date(e.target.value).getTime();
            if (Number.isFinite(p)) ts = p;
          });
          sheet.querySelectorAll("[data-bp-offset]").forEach((btn) => {
            btn.addEventListener("click", () => {
              ts = Date.now() - parseInt(btn.dataset.bpOffset, 10) * 60000;
              renderSheet();
            });
          });
          sheet.querySelectorAll("[data-bp-ctx]").forEach((btn) => {
            btn.addEventListener("click", () => {
              context = btn.dataset.bpCtx;
              renderSheet();
            });
          });
          sheet.querySelectorAll("[data-bp-arm]").forEach((btn) => {
            btn.addEventListener("click", () => {
              arm = btn.dataset.bpArm;
              renderSheet();
            });
          });
          sheet.querySelector("#bp-notes")?.addEventListener("input", (e) => {
            notes = e.target.value;
          });
          sheet.querySelector("#sheet-cancel")?.addEventListener("click", closeSheet);
          sheet.querySelector("#sheet-save")?.addEventListener("click", () => {
            const sn = parseInt(sys, 10);
            const dn = parseInt(dia, 10);
            const pn = pulse.trim() === "" ? null : parseInt(pulse, 10);
            if (!Number.isFinite(sn) || !Number.isFinite(dn) || sn < 60 || sn > 260 || dn < 35 || dn > 160 || sn <= dn) {
              showToast(t("invalidBpToast"));
              return;
            }
            if (pn != null && (!Number.isFinite(pn) || pn < 30 || pn > 230)) {
              showToast(t("invalidPulseToast"));
              return;
            }

            const prior = getLatestDose(ts);
            const hrs = prior ? (ts - prior.timestamp) / 3600000 : null;
            const validHrs = hrs != null && hrs >= 0 && hrs <= 12 ? hrs : null;

            const entry = {
              id: existing ? existing.id : uid(),
              timestamp: ts,
              systolic: sn,
              diastolic: dn,
              pulse: pn,
              context,
              arm,
              hoursSinceLastDose: validHrs,
              notes: notes.trim()
            };
            if (existing) {
              store.bloodPressures = store.bloodPressures.map((b) => (b.id === existing.id ? entry : b));
            } else {
              store.bloodPressures.push(entry);
            }
            saveStore();
            closeSheet();
            showToast(t("bpSavedToast", { sys: sn, dia: dn }));
            render();
          });
        }
      );
    }

    renderSheet();
  }

  // ---- Exports ----

  function downloadFile(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function exportDoctorCsv() {
    const { start, end } = getReportBounds();
    const doses = store.doses.filter((d) => d.timestamp >= start && d.timestamp <= end);
    const checkIns = store.checkIns.filter((c) => c.timestamp >= start && c.timestamp <= end);
    const bps = store.bloodPressures.filter((b) => b.timestamp >= start && b.timestamp <= end);
    const csv = C.generateCsv(doses, checkIns, bps, start, end, store.settings);
    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `DexTrack_Report_${stamp}.csv`;

    try {
      const file = new File([csv], filename, { type: "text/csv" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: t("pdfTitle"),
          files: [file]
        });
        return;
      }
    } catch (_err) {
      // Fall back to download
    }

    downloadFile(csv, filename, "text/csv;charset=utf-8");
    showToast(t("csvDownloadedToast", { file: filename }));
  }

  function exportDoctorPdf() {
    const { start, end } = getReportBounds();
    const doses = store.doses.filter((d) => d.timestamp >= start && d.timestamp <= end).sort((a, b) => a.timestamp - b.timestamp);
    const checkIns = store.checkIns.filter((c) => c.timestamp >= start && c.timestamp <= end).sort((a, b) => a.timestamp - b.timestamp);
    const bps = store.bloodPressures.filter((b) => b.timestamp >= start && b.timestamp <= end).sort((a, b) => a.timestamp - b.timestamp);
    const summary = C.computeReportSummary(doses, checkIns, bps, start, end);
    const s = store.settings;

    const doseBreakdown = summary.doseCounts.length
      ? summary.doseCounts.map(([mg, cnt]) => `${C.formatMg(mg)}: ${cnt}`).join(" • ")
      : t("pdfNoDoses");

    const topSe = summary.sideEffectFrequencies.length
      ? `${t("pdfTopSe")}: ` + summary.sideEffectFrequencies.slice(0, 3).map(([k, v]) => `${tOpt(k)} (${v})`).join(", ")
      : t("pdfNoSeReported", { n: summary.totalCheckIns });

    const symptomAvgLine = [
      summary.avgFocus != null ? `${t("shortFocus")} ${summary.avgFocus.toFixed(1)}` : null,
      summary.avgCalm != null ? `${t("shortCalm")} ${summary.avgCalm.toFixed(1)}` : null,
      summary.avgImpulse != null ? `${t("shortImpulse")} ${summary.avgImpulse.toFixed(1)}` : null,
      summary.avgMood != null ? `${t("shortMood")} ${summary.avgMood.toFixed(1)}` : null
    ].filter(Boolean).join(" / ") || `${summary.totalCheckIns} ${t("checkInWordMany")}`;

    const spacingByDoseId = new Map();
    for (let i = 1; i < doses.length; i++) {
      spacingByDoseId.set(doses[i].id, (doses[i].timestamp - doses[i - 1].timestamp) / 3600000);
    }

    const chrono = [
      ...doses.map((d) => {
        const gap = spacingByDoseId.get(d.id);
        const gapTxt = gap == null ? t("pdfFirstGap") : gap <= 24 ? t("pdfGap", { h: gap.toFixed(1) }) : t("pdfGapOver24");
        const tags = [];
        if (d.isBedtimeDose) tags.push(t("bedtimeDoseTag"));
        if (d.takenWithFood === true) tags.push(t("withFoodTag"));
        if (d.takenWithFood === false) tags.push(t("emptyStomachTag"));
        if (d.notes) tags.push(d.notes);
        return { ts: d.timestamp, type: t("pdfTypeDose"), primary: C.formatMg(d.doseMg), timing: gapTxt, details: tags.join(" • ") || "—" };
      }),
      ...checkIns.map((c) => {
        const sc = [
          c.focus != null ? `${t("shortFocus")}:${c.focus}` : null,
          c.executive != null ? `${t("shortExec")}:${c.executive}` : null,
          c.calm != null ? `${t("shortCalm")}:${c.calm}` : null,
          c.mood != null ? `${t("shortMood")}:${c.mood}` : null,
          c.energy != null ? `${t("shortEnergy")}:${c.energy}` : null,
          c.impulse != null ? `${t("shortImpulse")}:${c.impulse}` : null
        ].filter(Boolean).join(" ");
        const se = c.sideEffects || [];
        const seTxt = se.length
          ? `${t("sideEffectsPrefix")} (${tOpt(C.severityLabel(c.severity))}): ${se.map(tOpt).join(", ")}`
          : `${t("sideEffectsPrefix")}: ${t("noneChip")}`;
        const ctxList = [
          ...(c.contextFactors || []).map(tOpt),
          c.sleepHours != null ? t("sleepHoursTag", { h: c.sleepHours }) : null
        ].filter(Boolean);
        const ctxTxt = ctxList.length ? `${t("contextPrefix")}: ${ctxList.join(", ")}` : "";
        const phaseTxt = c.effectPhase ? `${t("pdfPhasePrefix")}: ${tOpt(c.effectPhase)}` : "";
        return {
          ts: c.timestamp,
          type: t("pdfTypeCheckIn"),
          primary: sc || t("checkInTitle"),
          timing: c.hoursSinceLastDose != null ? t("pdfPostShort", { h: c.hoursSinceLastDose.toFixed(1) }) : t("pdfBaseline"),
          details: [phaseTxt, seTxt, ctxTxt, c.notes].filter(Boolean).join(" • ")
        };
      })
    ].sort((a, b) => a.ts - b.ts);

    const bpChartSvg = C.renderBpChartSvg(bps, { width: 560, height: 145 });

    const container = document.getElementById("print-report");
    container.innerHTML = `
      <div class="pr-header">
        <h1>${esc(t("pdfTitle"))}</h1>
        <p>${esc(t("pdfPeriod"))}: ${esc(C.formatDate(summary.rangeStartMs))} – ${esc(C.formatDate(summary.rangeEndMs))}${s.patientName ? `   |   ${esc(t("pdfPatient"))}: ${esc(s.patientName)}` : ""}</p>
        <p>${esc(t("pdfRegimen"))}: ${esc(s.prescriberNote)}   |   ${esc(t("pdfGenerated"))}: ${esc(C.formatDate(Date.now()))}</p>
      </div>

      <div class="pr-section">
        <h2>${esc(t("pdfSec1"))}</h2>
        <div class="pr-grid">
          <div class="pr-card">
            <div class="pr-card-k">${esc(t("pdfCardDosage"))}</div>
            <div class="pr-card-v">${summary.totalDoses} ${esc(summary.totalDoses === 1 ? t("doseWordOne") : t("doseWordMany"))} (${summary.avgDailyMg != null ? `${summary.avgDailyMg.toFixed(1)} mg/${I.getLang() === "nl" ? "dag" : "day"}` : "—"})</div>
            <div class="pr-card-s">${esc(doseBreakdown)}</div>
          </div>
          <div class="pr-card">
            <div class="pr-card-k">${esc(t("pdfCardSpacing"))}</div>
            <div class="pr-card-v">${summary.avgSpacingHours != null ? esc(t("pdfAvgHrs", { h: summary.avgSpacingHours.toFixed(1) })) : "—"}</div>
            <div class="pr-card-s">${summary.minSpacingHours != null ? esc(t("pdfShortestGap", { h: summary.minSpacingHours.toFixed(1) })) : esc(t("pdfTargetSpacing"))}${summary.bedtimeDoseCount ? ` • ${esc(t("pdfBedtimeCount", { n: summary.bedtimeDoseCount }))}` : ""}</div>
          </div>
          <div class="pr-card">
            <div class="pr-card-k">${esc(t("pdfCardBp"))}</div>
            <div class="pr-card-v">${summary.avgSystolic != null ? `${summary.avgSystolic}/${summary.avgDiastolic} mmHg` : esc(t("pdfNoReadings"))}</div>
            <div class="pr-card-s">${summary.totalBpReadings} ${esc(summary.totalBpReadings === 1 ? t("readingWordOne") : t("readingWordMany"))}${summary.avgPulse != null ? ` • ${esc(t("pdfAvgPulse", { p: summary.avgPulse }))}` : ""} • ${esc(t("pdfWeeklyGoal", { met: summary.weeksMeetingGoal, total: summary.weeksCovered }))}</div>
          </div>
          <div class="pr-card">
            <div class="pr-card-k">${esc(t("pdfCardSymptoms"))}</div>
            <div class="pr-card-v">${esc(symptomAvgLine)}</div>
            <div class="pr-card-s">${esc(topSe)}</div>
          </div>
        </div>
      </div>

      ${
        (() => {
          const { baseline, profiles } = C.computeDetailedDoseProfiles(doses, checkIns);
          const hUnit = I.getLang() === "nl" ? "u" : "h";
          if (!profiles.length) return "";

          const baselineExecRow =
            baseline.count > 0 && baseline.avgOverall != null
              ? `
                <tr class="pr-baseline-row">
                  <td><span class="pr-swatch" style="background:#94a3b8;"></span><strong>${esc(t("pdfBaseline"))}</strong></td>
                  <td>0 / ${baseline.count}</td>
                  <td>${baseline.avgOverall.toFixed(1)}/5</td>
                  <td>—</td>
                  <td>—</td>
                  <td>—</td>
                  <td>—</td>
                  <td>${esc(t("pdfBaseline"))}</td>
                </tr>
              `
              : "";

          const profileRows = profiles
            .map((p) => {
              const peakVal = p.peakAvg != null ? p.peakAvg : p.avgOverall;
              const deltaTxt =
                p.deltaVsBaseline != null
                  ? ` (${p.deltaVsBaseline >= 0 ? "+" : ""}${p.deltaVsBaseline.toFixed(1)})`
                  : "";
              const peakCell = peakVal != null ? `<strong>${peakVal.toFixed(1)}/5</strong>${esc(deltaTxt)}` : "—";
              const lateCell = p.window4to6Avg != null ? `${p.window4to6Avg.toFixed(1)}/5` : "—";
              const wearCell =
                p.estimatedWearOffHours != null
                  ? p.wearOffMinHours != null && p.wearOffMaxHours != null
                    ? `<strong>~${p.estimatedWearOffHours.toFixed(1)}${hUnit}</strong> (${p.wearOffMinHours.toFixed(1)}–${p.wearOffMaxHours.toFixed(1)}${hUnit})`
                    : `<strong>~${p.estimatedWearOffHours.toFixed(1)}${hUnit}</strong>`
                  : "—";

              const phaseParts = [
                p.phaseCounts.workingWell > 0 ? `${t("phaseWorkingShort")} ×${p.phaseCounts.workingWell}` : "",
                p.phaseCounts.tooWeak > 0 ? `${t("phaseWeakShort")} ×${p.phaseCounts.tooWeak}` : "",
                p.phaseCounts.overstimulated > 0 ? `${t("phaseOverstimShort")} ×${p.phaseCounts.overstimulated}` : "",
                p.phaseCounts.wearingOff > 0 ? `${t("phaseWearOffShort")} ×${p.phaseCounts.wearingOff}` : ""
              ].filter(Boolean);

              const seSummary = [
                p.modSevSeCount === 0
                  ? t("wearOffSeriousSeZero")
                  : t("wearOffSeriousSeCount", { n: p.modSevSeCount }),
                p.topSideEffects.length
                  ? p.topSideEffects.map(([k, v]) => `${tOpt(k)} (${v})`).join(", ")
                  : t("pdfNoneReported")
              ].join(" • ");

              return `
                <tr>
                  <td><span class="pr-swatch" style="background:${p.color};"></span><strong>${esc(p.doseLabel)}</strong></td>
                  <td>${p.doseCount} / ${p.checkInCount}</td>
                  <td>${peakCell}</td>
                  <td>${lateCell}</td>
                  <td>${wearCell}</td>
                  <td>${phaseParts.length ? esc(phaseParts.join(", ")) : "—"}</td>
                  <td>${esc(seSummary)}</td>
                  <td><span class="pr-badge pr-badge-${p.verdictTone}">${esc(t(`verdict_${p.verdictKey}`))}</span></td>
                </tr>
              `;
            })
            .join("");

          const symChartBlock = renderSymptomComparisonBlock(doses, checkIns, true);
          const activeSymProfiles = profiles.filter((p) => p.checkInCount > 0 && p.avgOverall != null);
          const baselineSymRow =
            baseline.count > 0 && baseline.avgOverall != null
              ? `
                <tr class="pr-baseline-row">
                  <td><span class="pr-swatch" style="background:#94a3b8;"></span><strong>${esc(t("pdfBaseline"))}</strong></td>
                  <td>${baseline.avgFocus != null ? `${baseline.avgFocus.toFixed(1)}/5` : "—"}</td>
                  <td>${baseline.avgExecutive != null ? `${baseline.avgExecutive.toFixed(1)}/5` : "—"}</td>
                  <td>${baseline.avgCalm != null ? `${baseline.avgCalm.toFixed(1)}/5` : "—"}</td>
                  <td>${baseline.avgImpulse != null ? `${baseline.avgImpulse.toFixed(1)}/5` : "—"}</td>
                  <td>${baseline.avgMood != null ? `${baseline.avgMood.toFixed(1)}/5` : "—"}</td>
                  <td>${baseline.avgEnergy != null ? `${baseline.avgEnergy.toFixed(1)}/5` : "—"}</td>
                </tr>
              `
              : "";

          const symRows = activeSymProfiles
            .map(
              (p) => `
                <tr>
                  <td><span class="pr-swatch" style="background:${p.color};"></span><strong>${esc(p.doseLabel)}</strong></td>
                  <td>${p.avgFocus != null ? `${p.avgFocus.toFixed(1)}/5` : "—"}</td>
                  <td>${p.avgExecutive != null ? `${p.avgExecutive.toFixed(1)}/5` : "—"}</td>
                  <td>${p.avgCalm != null ? `${p.avgCalm.toFixed(1)}/5` : "—"}</td>
                  <td>${p.avgImpulse != null ? `${p.avgImpulse.toFixed(1)}/5` : "—"}</td>
                  <td>${p.avgMood != null ? `${p.avgMood.toFixed(1)}/5` : "—"}</td>
                  <td>${p.avgEnergy != null ? `${p.avgEnergy.toFixed(1)}/5` : "—"}</td>
                </tr>
              `
            )
            .join("");

          const symSection = symChartBlock
            ? `
              <div class="pr-section">
                <h2>${esc(t("pdfSec2B"))}</h2>
                <p style="margin:0 0 6px;font-size:8pt;color:#475569;">${esc(t("symptomChartSub"))}</p>
                ${symChartBlock}
                <table class="pr-table" style="margin-top:8px;">
                  <thead>
                    <tr>
                      <th>${esc(t("pdfThDose"))}</th>
                      <th>${esc(t("shortFocus"))}</th>
                      <th>${esc(t("shortExec"))}</th>
                      <th>${esc(t("shortCalm"))}</th>
                      <th>${esc(t("shortImpulse"))}</th>
                      <th>${esc(t("shortMood"))}</th>
                      <th>${esc(t("shortEnergy"))}</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${baselineSymRow}
                    ${symRows}
                  </tbody>
                </table>
              </div>
            `
            : "";

          const durationBlock = renderDoseDurationBlock(doses, checkIns, true);
          const durationSection = durationBlock
            ? `
              <div class="pr-section">
                <h2>${esc(t("pdfSec2C"))}</h2>
                <p style="margin:0 0 6px;font-size:8pt;color:#475569;">${esc(t("wearOffChartSub"))}</p>
                ${durationBlock}
              </div>
            `
            : "";

          return `
            <div class="pr-section">
              <h2>${esc(t("pdfSec2"))}</h2>
              <table class="pr-table">
                <thead>
                  <tr>
                    <th>${esc(t("pdfThDose"))}</th>
                    <th>${esc(t("pdfThDosesCheckIns"))}</th>
                    <th>${esc(t("pdfThPeak"))}</th>
                    <th>${esc(t("pdfThWindow4to6"))}</th>
                    <th>${esc(t("pdfThWearOff"))}</th>
                    <th>${esc(t("pdfThPhases"))}</th>
                    <th>${esc(t("pdfThTolerability"))}</th>
                    <th>${esc(t("pdfThAssessment"))}</th>
                  </tr>
                </thead>
                <tbody>
                  ${baselineExecRow}
                  ${profileRows}
                </tbody>
              </table>
            </div>
            ${symSection}
            ${durationSection}
          `;
        })()
      }

      <div class="pr-section">
        <h2>${esc(t("pdfSec3"))}</h2>
        ${bpChartSvg ? `<div style="margin-bottom:8px;">${bpChartSvg}</div>` : ""}
        ${
          bps.length === 0
            ? `<p style="color:#475569;font-size:9pt;">${esc(t("pdfNoBpPeriod"))}</p>`
            : `
          <table class="pr-table">
            <thead>
              <tr>
                <th>${esc(t("pdfThDateTime"))}</th>
                <th>${esc(t("pdfThBp"))}</th>
                <th>${esc(t("pdfThPulse"))}</th>
                <th>${esc(t("pdfThCategory"))}</th>
                <th>${esc(t("pdfThPostDose"))}</th>
                <th>${esc(t("pdfThContextNotes"))}</th>
              </tr>
            </thead>
            <tbody>
              ${bps
                .map((b) => {
                  const cat = tOpt(C.classifyBP(b.systolic, b.diastolic).short);
                  return `
                    <tr>
                      <td>${esc(C.formatDateTime(b.timestamp))}</td>
                      <td><strong>${b.systolic}/${b.diastolic}</strong></td>
                      <td>${b.pulse != null ? `${b.pulse} bpm` : "—"}</td>
                      <td>${esc(cat)}</td>
                      <td>${b.hoursSinceLastDose != null ? `+${b.hoursSinceLastDose.toFixed(1)}${I.getLang() === "nl" ? "u" : "h"}` : "—"}</td>
                      <td>${esc([`${tOpt(b.context)} (${tOpt(b.arm)})`, b.notes].filter(Boolean).join(" • "))}</td>
                    </tr>
                  `;
                })
                .join("")}
            </tbody>
          </table>
        `
        }
      </div>

      <div class="pr-section">
        <h2>${esc(t("pdfSec4"))}</h2>
        ${
          chrono.length === 0
            ? `<p style="color:#475569;font-size:9pt;">${esc(t("pdfNoLogPeriod"))}</p>`
            : `
          <table class="pr-table">
            <thead>
              <tr>
                <th>${esc(t("pdfThDateTime"))}</th>
                <th>${esc(t("pdfThType"))}</th>
                <th>${esc(t("pdfThDoseRatings"))}</th>
                <th>${esc(t("pdfThTiming"))}</th>
                <th>${esc(t("pdfThSeNotes"))}</th>
              </tr>
            </thead>
            <tbody>
              ${chrono
                .map(
                  (row) => `
                <tr>
                  <td>${esc(C.formatDateTime(row.ts))}</td>
                  <td>${esc(row.type)}</td>
                  <td><strong>${esc(row.primary)}</strong></td>
                  <td>${esc(row.timing)}</td>
                  <td>${esc(row.details)}</td>
                </tr>
              `
                )
                .join("")}
            </tbody>
          </table>
        `
        }
      </div>

      <div class="pr-footer">${esc(t("pdfFooter"))}</div>
    `;

    window.print();
  }

  function openShortcutGuideSheet() {
    const baseUrl = window.location.origin + window.location.pathname;
    openSheet(
      `
      <h2 class="sheet-title">${esc(t("shortcutSheetTitle"))}</h2>

      ${
        deferredInstallPrompt
          ? `<button type="button" class="btn btn-primary" id="sheet-install-now">${esc(t("installNowBtn"))}</button>`
          : ""
      }

      <div class="kv-list" style="gap:10px;">
        <div>
          <strong>${esc(t("shortcutStep1Title"))}</strong>
          <div class="field-hint" style="margin-top:2px;">${t("shortcutStep1Body")}</div>
        </div>
        <div>
          <strong>${esc(t("shortcutStep2Title"))}</strong>
          <div class="field-hint" style="margin-top:2px;">${t("shortcutStep2Body")}</div>
        </div>
        <div>
          <strong>${esc(t("shortcutStep3Title"))}</strong>
          <div class="field-hint" style="margin-top:2px;">${t("shortcutStep3Body")}</div>
          <div class="chip-row" style="margin-top:8px;">
            <a class="chip" style="text-decoration:none;" href="${esc(baseUrl)}?action=dose">${esc(t("shortcutLinkDose"))}</a>
            <a class="chip" style="text-decoration:none;" href="${esc(baseUrl)}?action=checkin">${esc(t("shortcutLinkCheckIn"))}</a>
            <a class="chip" style="text-decoration:none;" href="${esc(baseUrl)}?action=bp">${esc(t("shortcutLinkBp"))}</a>
          </div>
        </div>
      </div>

      <div class="grid-2">
        <button type="button" class="btn btn-outline" id="sheet-hide-banner">${esc(t("hideBannerBtn"))}</button>
        <button type="button" class="btn btn-primary" id="sheet-close-guide">${esc(t("doneBtn"))}</button>
      </div>
      `,
      (sheet) => {
        sheet.querySelector("#sheet-install-now")?.addEventListener("click", async () => {
          if (!deferredInstallPrompt) return;
          deferredInstallPrompt.prompt();
          const choice = await deferredInstallPrompt.userChoice;
          if (choice.outcome === "accepted") {
            deferredInstallPrompt = null;
            closeSheet();
            showToast(t("installingToast"));
            render();
          }
        });
        sheet.querySelector("#sheet-hide-banner")?.addEventListener("click", () => {
          sessionStorage.setItem("dextrack_hide_pin_banner", "1");
          closeSheet();
          render();
        });
        sheet.querySelector("#sheet-close-guide")?.addEventListener("click", closeSheet);
      }
    );
  }

  function exportJsonBackup() {
    store.settings.lastBackupAt = Date.now();
    saveStore();
    const stamp = new Date().toISOString().slice(0, 10);
    downloadFile(JSON.stringify(store, null, 2), `DexTrack_Backup_${stamp}.json`, "application/json");
    showToast(t("backupDownloaded"));
    render();
  }

  function triggerJsonRestore() {
    const inp = document.getElementById("input-restore-file");
    if (inp) {
      inp.value = "";
      inp.click();
    }
  }

  function openPrivacySheet() {
    const s = store.settings;
    const lastBackupStr = s.lastBackupAt ? C.formatDateTime(s.lastBackupAt) : t("privacyNeverBackedUp");
    const summaryStr = t("privacyStoredSummary", {
      doses: store.doses.length,
      checkIns: store.checkIns.length,
      bp: store.bloodPressures.length
    });

    openSheet(
      `
      <h2 class="sheet-title">${esc(t("privacySheetTitle"))}</h2>

      <div class="privacy-hero">
        <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>
          <path d="M9 12l2 2 4-4"></path>
        </svg>
        <div>
          <div style="font-weight:800;font-size:0.95rem;">${esc(t("privacyHeroTitle"))}</div>
          <div style="font-size:0.81rem;opacity:0.9;">${esc(t("privacyHeroSub"))}</div>
        </div>
      </div>

      <div class="privacy-points">
        <div class="privacy-point">
          <div class="privacy-point-title">${esc(t("privacyPoint1Title"))}</div>
          <div class="privacy-point-body">${esc(t("privacyPoint1Body"))}</div>
        </div>
        <div class="privacy-point">
          <div class="privacy-point-title">${esc(t("privacyPoint2Title"))}</div>
          <div class="privacy-point-body">${esc(t("privacyPoint2Body"))}</div>
        </div>
        <div class="privacy-point">
          <div class="privacy-point-title">${esc(t("privacyPoint3Title"))}</div>
          <div class="privacy-point-body">${esc(t("privacyPoint3Body"))}</div>
        </div>
      </div>

      <div class="kv-list">
        <div class="kv-row"><span>${esc(t("privacyStoredLabel"))}</span><span>${esc(summaryStr)}</span></div>
        <div class="kv-row"><span>${esc(t("privacyLastBackupLabel"))}</span><span>${esc(lastBackupStr)}</span></div>
      </div>

      <p class="field-hint" style="margin:0;">${esc(t("privacyBackupWarn"))}</p>

      <div class="grid-2">
        <button type="button" class="btn btn-primary btn-sm" id="sheet-privacy-backup">${esc(t("btnBackupJson"))}</button>
        <button type="button" class="btn btn-outline btn-sm" id="sheet-privacy-restore">${esc(t("btnRestoreJson"))}</button>
      </div>

      <button type="button" class="btn btn-danger-outline btn-sm" id="sheet-privacy-erase">${esc(t("btnDeleteAllData"))}</button>
      <button type="button" class="btn btn-outline" id="sheet-privacy-close">${esc(t("doneBtn"))}</button>
      `,
      (sheet) => {
        sheet.querySelector("#sheet-privacy-backup")?.addEventListener("click", () => {
          exportJsonBackup();
          openPrivacySheet();
        });
        sheet.querySelector("#sheet-privacy-restore")?.addEventListener("click", () => {
          closeSheet();
          triggerJsonRestore();
        });
        sheet.querySelector("#sheet-privacy-erase")?.addEventListener("click", () => {
          openEraseConfirmSheet();
        });
        sheet.querySelector("#sheet-privacy-close")?.addEventListener("click", closeSheet);
      }
    );
  }

  function openEraseConfirmSheet() {
    const summaryStr = t("privacyStoredSummary", {
      doses: store.doses.length,
      checkIns: store.checkIns.length,
      bp: store.bloodPressures.length
    });

    openSheet(
      `
      <h2 class="sheet-title" style="color:var(--rose);">${esc(t("eraseConfirmTitle"))}</h2>
      <p class="field-hint" style="margin:0;color:var(--text);font-size:0.9rem;">
        ${esc(t("eraseConfirmBody", { summary: summaryStr }))}
      </p>

      <button type="button" class="btn btn-outline btn-sm" id="sheet-erase-backup-first">${esc(t("eraseBackupFirstBtn"))}</button>

      <label class="confirm-check-row" for="erase-confirm-checkbox">
        <input type="checkbox" id="erase-confirm-checkbox">
        <span>${esc(t("eraseCheckboxLabel"))}</span>
      </label>

      <div class="grid-2">
        <button type="button" class="btn btn-outline" id="sheet-erase-cancel">${esc(t("cancelBtn"))}</button>
        <button type="button" class="btn btn-danger" id="sheet-erase-submit" disabled>${esc(t("eraseSubmitBtn"))}</button>
      </div>
      `,
      (sheet) => {
        const checkbox = sheet.querySelector("#erase-confirm-checkbox");
        const submitBtn = sheet.querySelector("#sheet-erase-submit");

        checkbox?.addEventListener("change", () => {
          if (submitBtn) submitBtn.disabled = !checkbox.checked;
        });

        sheet.querySelector("#sheet-erase-backup-first")?.addEventListener("click", () => {
          exportJsonBackup();
        });

        sheet.querySelector("#sheet-erase-cancel")?.addEventListener("click", () => {
          openPrivacySheet();
        });

        submitBtn?.addEventListener("click", () => {
          if (!checkbox?.checked) return;
          const keepLang = store.settings.language;
          const keepTheme = store.settings.theme;
          store = {
            doses: [],
            checkIns: [],
            bloodPressures: [],
            settings: normalizeSettings({ language: keepLang, theme: keepTheme, privacyWelcomeSeen: true })
          };
          lastLoggedDoseForNudge = null;
          saveStore();
          closeSheet();
          showToast(t("allDataDeletedToast"));
          render();
        });
      }
    );
  }

  function openPillTallySheet() {
    const now = Date.now();
    const s = store.settings;
    const initial = C.computePillTally(store.doses, {
      startDate: s.pillTallyStartDate,
      endDate: s.pillTallyEndDate,
      endToday: s.pillTallyEndToday,
      startingPills: s.pillTallyStartingCount,
      nowMs: now
    });

    let startDate = initial.startDateStr;
    let endDate = initial.endDateStr;
    let endToday = s.pillTallyEndToday !== false;
    let startingStr = s.pillTallyStartingCount != null ? String(s.pillTallyStartingCount) : "";

    function pillWord(n) {
      return Math.abs(n - 1) < 1e-6 ? t("pillWordOne") : t("pillWordMany");
    }

    function renderPreviewHtml() {
      const parsedStart =
        startingStr.trim() === ""
          ? null
          : Number.isFinite(Number(startingStr)) && Number(startingStr) >= 0
          ? Number(startingStr)
          : null;
      const tally = C.computePillTally(store.doses, {
        startDate,
        endDate,
        endToday,
        startingPills: parsedStart,
        nowMs: Date.now()
      });

      const leftToneStyle =
        tally.remainingPills == null
          ? ""
          : tally.remainingPills <= 0
          ? "color:var(--rose);"
          : tally.remainingPills <= 5
          ? "color:var(--amber);"
          : "color:var(--safe);";

      const breakdownHtml = tally.breakdown.length
        ? tally.breakdown
            .map(
              (b) => `
              <div class="kv-row">
                <span>${esc(b.doseLabel)} × ${b.count} (${esc(C.formatMg(b.totalMg))})</span>
                <span>${C.formatPillCount(b.pills)} ${esc(pillWord(b.pills))}</span>
              </div>
            `
            )
            .join("")
        : `<div class="field-hint" style="margin:2px 0 0;">${esc(t("pillTallyNoDosesRange"))}</div>`;

      return `
        <div class="kv-row">
          <span>${esc(t("pillTallyTakenLabel"))}</span>
          <span><strong>${C.formatPillCount(tally.totalPills)} ${esc(pillWord(tally.totalPills))}</strong> (${C.formatMg(tally.totalMg)})</span>
        </div>
        ${
          tally.remainingPills != null
            ? `
          <div class="kv-row">
            <span>${esc(t("pillTallyEstLeftLabel"))}</span>
            <span style="${leftToneStyle}"><strong>${C.formatPillCount(tally.remainingPills)} ${esc(pillWord(tally.remainingPills))}</strong> (${esc(t("pillTallyOfStart", { n: C.formatPillCount(tally.startingPills) }))})</span>
          </div>
        `
            : ""
        }
        ${breakdownHtml}
      `;
    }

    openSheet(
      `
      <div>
        <h2 class="sheet-title">${esc(t("pillTallySheetTitle"))}</h2>
        <p class="field-hint" style="margin:3px 0 0;">${esc(t("pillTallySheetSub"))}</p>
      </div>

      <div class="chip-row">
        <button type="button" class="chip" data-pill-preset="today">${esc(t("pillTallyPresetToday"))}</button>
        <button type="button" class="chip" data-pill-preset="7">${esc(t("pillTallyPreset7"))}</button>
        <button type="button" class="chip" data-pill-preset="14">${esc(t("pillTallyPreset14"))}</button>
        <button type="button" class="chip" data-pill-preset="30">${esc(t("pillTallyPreset30"))}</button>
        <button type="button" class="chip" data-pill-preset="all">${esc(t("pillTallyPresetAll"))}</button>
      </div>

      <div class="grid-2">
        <div class="field">
          <label class="field-label" for="pill-start-date">${esc(t("pillTallyStartDate"))}</label>
          <input class="input" id="pill-start-date" type="date" value="${esc(startDate)}">
        </div>
        <div class="field">
          <label class="field-label" for="pill-end-date">${esc(t("pillTallyEndDate"))}</label>
          <input class="input" id="pill-end-date" type="date" value="${esc(endDate)}">
        </div>
      </div>

      <div class="toggle-row">
        <label for="pill-end-today" style="cursor:pointer;flex:1;">
          <div class="field-label">${esc(t("pillTallyEndTodayLabel"))}</div>
          <div class="field-hint">${esc(t("pillTallyEndTodayHint"))}</div>
        </label>
        <label class="switch">
          <input type="checkbox" id="pill-end-today" ${endToday ? "checked" : ""}>
          <span class="slider"></span>
        </label>
      </div>

      <div class="field">
        <label class="field-label" for="pill-start-count">${esc(t("pillTallyStartCountLabel"))}</label>
        <span class="field-hint">${esc(t("pillTallyStartCountHint"))}</span>
        <input class="input" id="pill-start-count" type="number" step="0.5" min="0" inputmode="decimal" value="${esc(startingStr)}" placeholder="${esc(t("pillTallyStartCountPlaceholder"))}">
      </div>

      <div class="kv-list" id="pill-tally-preview">${renderPreviewHtml()}</div>

      <p class="field-hint" style="margin:0;">${esc(t("pillTallyPrivateNote"))}</p>

      <div class="grid-2">
        <button type="button" class="btn btn-outline" id="sheet-cancel">${esc(t("cancelBtn"))}</button>
        <button type="button" class="btn btn-primary" id="sheet-save-pill">${esc(t("pillTallySaveBtn"))}</button>
      </div>
      `,
      (sheet) => {
        const startInp = sheet.querySelector("#pill-start-date");
        const endInp = sheet.querySelector("#pill-end-date");
        const endTodayChk = sheet.querySelector("#pill-end-today");
        const startCountInp = sheet.querySelector("#pill-start-count");
        const previewEl = sheet.querySelector("#pill-tally-preview");

        function updatePreview() {
          if (previewEl) previewEl.innerHTML = renderPreviewHtml();
        }

        sheet.querySelectorAll("[data-pill-preset]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const preset = btn.dataset.pillPreset;
            const nowMs = Date.now();
            const todayStr = C.toDateInputValue(nowMs);
            if (preset === "today") {
              startDate = todayStr;
            } else if (preset === "all") {
              const earliest = store.doses.length
                ? Math.min(...store.doses.map((d) => d.timestamp))
                : nowMs;
              startDate = C.toDateInputValue(earliest);
            } else {
              const days = parseInt(preset, 10) || 30;
              const d = new Date(nowMs);
              d.setDate(d.getDate() - (days - 1));
              startDate = C.toDateInputValue(d.getTime());
            }
            endToday = true;
            endDate = todayStr;
            if (startInp) startInp.value = startDate;
            if (endInp) endInp.value = endDate;
            if (endTodayChk) endTodayChk.checked = true;
            updatePreview();
          });
        });

        startInp?.addEventListener("change", (e) => {
          if (e.target.value) {
            startDate = e.target.value;
            updatePreview();
          }
        });

        endInp?.addEventListener("change", (e) => {
          if (e.target.value) {
            endDate = e.target.value;
            endToday = false;
            if (endTodayChk) endTodayChk.checked = false;
            updatePreview();
          }
        });

        endTodayChk?.addEventListener("change", (e) => {
          endToday = e.target.checked;
          if (endToday) {
            endDate = C.toDateInputValue(Date.now());
            if (endInp) endInp.value = endDate;
          }
          updatePreview();
        });

        startCountInp?.addEventListener("input", (e) => {
          startingStr = e.target.value;
          updatePreview();
        });

        sheet.querySelector("#sheet-cancel")?.addEventListener("click", closeSheet);

        sheet.querySelector("#sheet-save-pill")?.addEventListener("click", () => {
          const trimmed = startingStr.trim();
          let parsedCount = null;
          if (trimmed !== "") {
            const val = parseFloat(trimmed);
            if (!Number.isFinite(val) || val < 0) {
              showToast(t("pillTallyInvalidStartToast"));
              return;
            }
            parsedCount = Math.round(val * 100) / 100;
          }

          const normalized = C.parseLocalDateRange(startDate, endDate, endToday, Date.now());
          store.settings.pillTallyStartDate = normalized.startDateStr;
          store.settings.pillTallyEndDate = endToday ? null : normalized.endDateStr;
          store.settings.pillTallyEndToday = endToday;
          store.settings.pillTallyStartingCount = parsedCount;
          saveStore();
          closeSheet();
          showToast(t("pillTallySavedToast"));
          render();
        });
      }
    );
  }

  function openWelcomePrivacySheet() {
    openSheet(
      `
      <div class="entry-top">
        <div>
          <h2 class="sheet-title">${esc(t("welcomeTitle"))}</h2>
          <p class="field-hint" style="margin:3px 0 0;">${esc(t("welcomeSub"))}</p>
        </div>
      </div>

      <div class="chip-row" aria-label="Language">
        <button type="button" class="chip ${store.settings.language === "en" ? "selected" : ""}" data-welcome-lang="en">English</button>
        <button type="button" class="chip ${store.settings.language === "nl" ? "selected" : ""}" data-welcome-lang="nl">Nederlands</button>
      </div>

      <div class="privacy-hero">
        <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>
          <path d="M9 12l2 2 4-4"></path>
        </svg>
        <div>
          <div style="font-weight:800;font-size:0.93rem;">${esc(t("privacyHeroTitle"))}</div>
          <div style="font-size:0.8rem;opacity:0.9;">${esc(t("privacyHeroSub"))}</div>
        </div>
      </div>

      <div class="privacy-points">
        <div class="privacy-point">
          <div class="privacy-point-title">${esc(t("welcomePoint1Title"))}</div>
          <div class="privacy-point-body">${esc(t("welcomePoint1Body"))}</div>
        </div>
        <div class="privacy-point">
          <div class="privacy-point-title">${esc(t("welcomePoint2Title"))}</div>
          <div class="privacy-point-body">${esc(t("welcomePoint2Body"))}</div>
        </div>
        <div class="privacy-point">
          <div class="privacy-point-title">${esc(t("welcomePoint3Title"))}</div>
          <div class="privacy-point-body">${esc(t("welcomePoint3Body"))}</div>
        </div>
      </div>

      <button type="button" class="btn btn-primary" id="sheet-welcome-start">${esc(t("welcomeStartBtn"))}</button>
      `,
      (sheet) => {
        sheet.querySelectorAll("[data-welcome-lang]").forEach((btn) => {
          btn.addEventListener("click", () => {
            store.settings.language = btn.dataset.welcomeLang === "nl" ? "nl" : "en";
            saveStore();
            applyThemeAndLang();
            render();
            openWelcomePrivacySheet();
          });
        });
        sheet.querySelector("#sheet-welcome-start")?.addEventListener("click", () => {
          store.settings.privacyWelcomeSeen = true;
          saveStore();
          closeSheet();
        });
      }
    );
  }

  // ---- Init ----

  function init() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      render();
    });

    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeTab = btn.dataset.tab;
        render();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
    });

    // Topbar Privacy Shield pill
    document.getElementById("btn-privacy-shield")?.addEventListener("click", openPrivacySheet);

    // Topbar 1-tap EN / NL switcher
    document.getElementById("btn-lang-toggle")?.addEventListener("click", () => {
      store.settings.language = store.settings.language === "nl" ? "en" : "nl";
      saveStore();
      applyThemeAndLang();
      showToast(t("langToast"));
      render();
    });

    // Theme quick toggle
    document.getElementById("btn-theme-toggle")?.addEventListener("click", () => {
      const order = ["auto", "light", "dark"];
      const next = order[(order.indexOf(store.settings.theme || "auto") + 1) % order.length];
      store.settings.theme = next;
      saveStore();
      applyThemeAndLang();
      const themeNames = { auto: t("themeAuto"), light: t("themeLight"), dark: t("themeDark") };
      showToast(t("themeToast", { theme: themeNames[next] || next }));
      if (activeTab === "report") render();
    });

    // Global JSON backup restore handler (works from Privacy Sheet on any tab AND Report tab)
    document.getElementById("input-restore-file")?.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (!Array.isArray(parsed.doses) || !Array.isArray(parsed.bloodPressures)) {
            throw new Error("Invalid backup format");
          }
          store = {
            doses: parsed.doses,
            checkIns: Array.isArray(parsed.checkIns) ? parsed.checkIns : [],
            bloodPressures: parsed.bloodPressures,
            settings: normalizeSettings(parsed.settings)
          };
          saveStore();
          applyThemeAndLang();
          showToast(t("backupRestored"));
          render();
        } catch (err) {
          showToast(t("backupFailed", { msg: err.message }));
        }
      };
      reader.readAsText(file);
    });

    document.getElementById("modal-backdrop")?.addEventListener("click", (e) => {
      if (e.target.id === "modal-backdrop") {
        // Keep first-launch welcome modal until user taps Got it
        if (!store.settings.privacyWelcomeSeen && document.getElementById("sheet-welcome-start")) {
          return;
        }
        closeSheet();
      }
    });

    const params = new URLSearchParams(window.location.search);
    const action = params.get("action");

    render();

    if (action === "dose") {
      openDoseSheet(null);
      window.history.replaceState(null, "", window.location.pathname);
    } else if (action === "checkin") {
      openCheckInSheet(null);
      window.history.replaceState(null, "", window.location.pathname);
    } else if (action === "bp") {
      activeTab = "bp";
      render();
      openBpSheet(null);
      window.history.replaceState(null, "", window.location.pathname);
    } else if (!store.settings.privacyWelcomeSeen) {
      openWelcomePrivacySheet();
    }

    setInterval(() => {
      if (activeTab === "today") render();
    }, 30000);
  }

  document.addEventListener("DOMContentLoaded", init);
})();
