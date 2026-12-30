(function (root) {
  "use strict";

  const QUICK_DOSES = [2.5, 5.0, 7.5];

  const SIDE_EFFECTS = [
    "Decreased appetite",
    "Dry mouth",
    "Headache",
    "Jittery / Anxious",
    "Racing heart",
    "Rebound / Crash",
    "Trouble sleeping",
    "Stomach upset",
    "Irritability",
    "Sweating / Cold hands",
    "Dizziness",
    "Jaw clenching / Teeth grinding",
    "Tunnel vision / Unproductive hyperfocus",
    "Wired / Euphoric / Overstimulated",
    "Brain fog / Crash fatigue",
    "Racing thoughts"
  ];

  const EFFECT_PHASES = [
    "Too weak",
    "Working well (peak)",
    "Overstimulated / wired",
    "Wearing off / drop-off",
    "Baseline (off med)"
  ];

  const CHECKIN_CONTEXT_FACTORS = [
    "Poor sleep / fatigued",
    "High stress",
    "Dehydrated / skipped meals"
  ];

  const BP_CONTEXTS = [
    "Resting",
    "Before dose",
    "After dose (peak)",
    "Evening / Bedtime"
  ];

  const BP_ARMS = ["Left", "Right"];

  const DAY_NAMES = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const ICS_DAYS = ["", "MO", "TU", "WE", "TH", "FR", "SA", "SU"];

  function severityLabel(level) {
    if (level === 1) return "Mild";
    if (level === 2) return "Moderate";
    if (level === 3) return "Severe";
    return "None";
  }

  function formatMg(mg) {
    const num = Number(mg);
    if (!Number.isFinite(num)) return "0 mg";
    if (Math.abs(num % 1) < 1e-6) return `${Math.round(num)} mg`;
    return `${parseFloat(num.toFixed(2))} mg`;
  }

  function formatHoursCompact(hrs) {
    const num = Number(hrs);
    return Math.abs(num % 1) < 1e-6 ? `${Math.round(num)}` : num.toFixed(1);
  }

  function getI18n() {
    return root.DexI18n || null;
  }

  function t(key, vars) {
    const i18n = getI18n();
    if (i18n) return i18n.t(key, vars);
    return key;
  }

  function activeLocale() {
    const i18n = getI18n();
    return i18n ? i18n.getLocale() : undefined;
  }

  function formatDurationMinutes(totalMins) {
    const m = Math.max(0, Math.round(totalMins));
    const hrs = Math.floor(m / 60);
    const rem = m % 60;
    const hUnit = getI18n()?.getLang() === "nl" ? "u" : "h";
    if (hrs > 0 && rem > 0) return `${hrs}${hUnit} ${rem}m`;
    if (hrs > 0) return `${hrs}${hUnit}`;
    return `${rem}m`;
  }

  function formatTime(ms) {
    return new Date(ms).toLocaleTimeString(activeLocale(), { hour: "numeric", minute: "2-digit" });
  }

  function formatDate(ms) {
    return new Date(ms).toLocaleDateString(activeLocale(), { month: "short", day: "numeric", year: "numeric" });
  }

  function formatShortDate(ms) {
    return new Date(ms).toLocaleDateString(activeLocale(), { month: "short", day: "numeric" });
  }

  function formatDateTime(ms) {
    return new Date(ms).toLocaleString(activeLocale(), {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit"
    });
  }

  function formatIsoLocal(ms) {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function toDatetimeLocalValue(ms) {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function startOfWeekMonday(nowMs) {
    const d = new Date(nowMs);
    const day = d.getDay(); // 0=Sun, 1=Mon..6=Sat
    const diff = day === 0 ? -6 : 1 - day;
    const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() + diff, 0, 0, 0, 0);
    return monday.getTime();
  }

  function isSameLocalDay(msA, msB) {
    const a = new Date(msA);
    const b = new Date(msB);
    return a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate();
  }

  function computeDoseSpacing(lastDose, nowMs, minSpacingHours = 4.0, maxSpacingHours = 6.0) {
    const i18n = getI18n();
    if (!lastDose) {
      return {
        status: "NO_PRIOR_DOSE",
        lastDose: null,
        elapsedMinutes: null,
        remainingToMinMinutes: 0,
        nextSafeMs: null,
        progress: 1,
        headline: i18n ? t("readyFirstHeadline") : "Ready for first dose",
        subtitle: i18n ? t("readyFirstSub") : "Log 2.5–7.5 mg anytime. Spacing timer (4–6 hrs) starts automatically."
      };
    }

    const elapsedMs = Math.max(0, nowMs - lastDose.timestamp);
    const elapsedMin = Math.floor(elapsedMs / 60000);
    const minMs = Math.round(minSpacingHours * 3600000);
    const maxMs = Math.round(maxSpacingHours * 3600000);
    const nextSafeMs = lastDose.timestamp + minMs;

    if (elapsedMs < minMs) {
      const remMin = Math.ceil((minMs - elapsedMs) / 60000);
      return {
        status: "TOO_SOON",
        lastDose,
        elapsedMinutes: elapsedMin,
        remainingToMinMinutes: remMin,
        nextSafeMs,
        progress: Math.min(1, Math.max(0, elapsedMs / minMs)),
        headline: i18n ? t("waitHeadline", { dur: formatDurationMinutes(remMin) }) : `Wait ${formatDurationMinutes(remMin)}`,
        subtitle: i18n
          ? t("waitSub", {
              min: formatHoursCompact(minSpacingHours),
              max: formatHoursCompact(maxSpacingHours),
              time: formatTime(nextSafeMs)
            })
          : `Safe window (${formatHoursCompact(minSpacingHours)}–${formatHoursCompact(maxSpacingHours)}h) opens at ${formatTime(nextSafeMs)}`
      };
    }

    if (elapsedMs <= maxMs) {
      return {
        status: "OPTIMAL_WINDOW",
        lastDose,
        elapsedMinutes: elapsedMin,
        remainingToMinMinutes: 0,
        nextSafeMs,
        progress: 1,
        headline: i18n ? t("optimalHeadline") : "Dose window open",
        subtitle: i18n
          ? t("optimalSub", { dur: formatDurationMinutes(elapsedMin), mg: formatMg(lastDose.doseMg) })
          : `${formatDurationMinutes(elapsedMin)} since ${formatMg(lastDose.doseMg)} • OK anytime (including bedtime)`
      };
    }

    return {
      status: "PAST_TARGET_WINDOW",
      lastDose,
      elapsedMinutes: elapsedMin,
      remainingToMinMinutes: 0,
      nextSafeMs,
      progress: 1,
      headline: i18n ? t("pastHeadline") : "Ready whenever needed",
      subtitle: i18n
        ? t("pastSub", { dur: formatDurationMinutes(elapsedMin), mg: formatMg(lastDose.doseMg) })
        : `${formatDurationMinutes(elapsedMin)} since last dose (${formatMg(lastDose.doseMg)})`
    };
  }

  function findSpacingConflict(candidateMs, doses, minSpacingHours, ignoreId = null) {
    const minMs = Math.round(minSpacingHours * 3600000);
    let closest = null;
    for (const d of doses) {
      if (ignoreId && d.id === ignoreId) continue;
      const diff = Math.abs(candidateMs - d.timestamp);
      if (diff < minMs && (!closest || diff < closest.diffMs)) {
        closest = { dose: d, diffMs: diff, gapHours: diff / 3600000 };
      }
    }
    return closest;
  }

  function classifyBP(systolic, diastolic) {
    if (systolic >= 180 || diastolic >= 120) return { key: "CRISIS", label: "Very High — Seek Advice", short: "Very High", tone: "rose" };
    if (systolic >= 140 || diastolic >= 90) return { key: "STAGE_2", label: "High (Stage 2)", short: "Stage 2", tone: "rose" };
    if (systolic >= 130 || diastolic >= 80) return { key: "STAGE_1", label: "High (Stage 1)", short: "Stage 1", tone: "amber" };
    if (systolic >= 120 && systolic <= 129 && diastolic < 80) return { key: "ELEVATED", label: "Elevated", short: "Elevated", tone: "amber" };
    return { key: "NORMAL", label: "Normal", short: "Normal", tone: "safe" };
  }

  function computeWeeklyBpStatus(bpEntries, nowMs) {
    const weekStart = startOfWeekMonday(nowMs);
    const countThisWeek = bpEntries.filter((b) => b.timestamp >= weekStart && b.timestamp <= nowMs).length;
    const latest = bpEntries.length
      ? bpEntries.reduce((a, b) => (b.timestamp > a.timestamp ? b : a))
      : null;

    let daysSinceLast = null;
    if (latest) {
      const latestDay = new Date(latest.timestamp);
      latestDay.setHours(0, 0, 0, 0);
      const today = new Date(nowMs);
      today.setHours(0, 0, 0, 0);
      daysSinceLast = Math.max(0, Math.round((today.getTime() - latestDay.getTime()) / 86400000));
    }

    return {
      countThisWeek,
      requiredPerWeek: 1,
      goalMet: countThisWeek >= 1,
      daysSinceLast,
      latest,
      weekStart
    };
  }

  function avg(arr) {
    if (!arr.length) return null;
    return arr.reduce((s, v) => s + v, 0) / arr.length;
  }

  function computeDoseInsights(doses, checkIns) {
    if (!doses.length) return [];
    const byId = new Map(doses.map((d) => [d.id, d]));
    const sortedDoses = [...doses].sort((a, b) => a.timestamp - b.timestamp);

    const checkInsByMg = new Map();
    for (const ci of checkIns) {
      let matched = ci.linkedDoseId ? byId.get(ci.linkedDoseId) : null;
      if (!matched) {
        for (let i = sortedDoses.length - 1; i >= 0; i--) {
          const d = sortedDoses[i];
          if (d.timestamp <= ci.timestamp && ci.timestamp - d.timestamp <= 8 * 3600000) {
            matched = d;
            break;
          }
        }
      }
      if (matched) {
        const key = matched.doseMg;
        if (!checkInsByMg.has(key)) checkInsByMg.set(key, []);
        checkInsByMg.get(key).push(ci);
      }
    }

    const dosesByMg = new Map();
    for (const d of doses) {
      if (!dosesByMg.has(d.doseMg)) dosesByMg.set(d.doseMg, []);
      dosesByMg.get(d.doseMg).push(d);
    }

    return [...dosesByMg.keys()]
      .sort((a, b) => a - b)
      .map((mg) => {
        const dList = dosesByMg.get(mg) || [];
        const cList = checkInsByMg.get(mg) || [];
        const seMap = new Map();
        for (const c of cList) {
          for (const se of c.sideEffects || []) {
            seMap.set(se, (seMap.get(se) || 0) + 1);
          }
        }
        const topSideEffects = [...seMap.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4);

        return {
          doseMg: mg,
          doseLabel: formatMg(mg),
          doseCount: dList.length,
          checkInCount: cList.length,
          avgFocus: avg(cList.map((c) => c.focus).filter((v) => v != null)),
          avgExecutive: avg(cList.map((c) => c.executive).filter((v) => v != null)),
          avgCalm: avg(cList.map((c) => c.calm).filter((v) => v != null)),
          avgMood: avg(cList.map((c) => c.mood).filter((v) => v != null)),
          avgEnergy: avg(cList.map((c) => c.energy).filter((v) => v != null)),
          avgImpulse: avg(cList.map((c) => c.impulse).filter((v) => v != null)),
          topSideEffects
        };
      });
  }

  function computeReportSummary(doses, checkIns, bpEntries, rangeStartMs, rangeEndMs) {
    const sortedDoses = [...doses].sort((a, b) => a.timestamp - b.timestamp);
    const totalMg = sortedDoses.reduce((s, d) => s + d.doseMg, 0);
    const activeDayKeys = new Set(
      sortedDoses.map((d) => {
        const dt = new Date(d.timestamp);
        return `${dt.getFullYear()}-${dt.getMonth()}-${dt.getDate()}`;
      })
    );
    const avgDailyMg = activeDayKeys.size ? totalMg / activeDayKeys.size : null;

    const spacings = [];
    for (let i = 1; i < sortedDoses.length; i++) {
      const h = (sortedDoses[i].timestamp - sortedDoses[i - 1].timestamp) / 3600000;
      if (h >= 0.05 && h <= 12.0) spacings.push(h);
    }

    const doseCounts = new Map();
    for (const d of sortedDoses) {
      doseCounts.set(d.doseMg, (doseCounts.get(d.doseMg) || 0) + 1);
    }

    const seCounts = new Map();
    const phaseCounts = new Map();
    for (const c of checkIns) {
      for (const se of c.sideEffects || []) {
        seCounts.set(se, (seCounts.get(se) || 0) + 1);
      }
      if (c.effectPhase) {
        phaseCounts.set(c.effectPhase, (phaseCounts.get(c.effectPhase) || 0) + 1);
      }
    }

    // Calendar weeks covered
    const firstMon = startOfWeekMonday(rangeStartMs);
    const lastMon = startOfWeekMonday(rangeEndMs);
    const weeks = [];
    for (let cursor = firstMon; cursor <= lastMon; cursor += 7 * 86400000) {
      weeks.push(cursor);
    }
    const bpWeeks = new Set(bpEntries.map((b) => startOfWeekMonday(b.timestamp)));
    const weeksMeetingGoal = weeks.filter((w) => bpWeeks.has(w)).length;

    const sysAvg = avg(bpEntries.map((b) => b.systolic));
    const diaAvg = avg(bpEntries.map((b) => b.diastolic));
    const pulseAvg = avg(bpEntries.map((b) => b.pulse).filter((v) => v != null));

    return {
      rangeStartMs,
      rangeEndMs,
      totalDoses: sortedDoses.length,
      activeDays: activeDayKeys.size,
      totalMg,
      avgDailyMg,
      avgSpacingHours: avg(spacings),
      minSpacingHours: spacings.length ? Math.min(...spacings) : null,
      bedtimeDoseCount: sortedDoses.filter((d) => d.isBedtimeDose).length,
      doseCounts: [...doseCounts.entries()].sort((a, b) => a[0] - b[0]),
      totalCheckIns: checkIns.length,
      avgFocus: avg(checkIns.map((c) => c.focus).filter((v) => v != null)),
      avgExecutive: avg(checkIns.map((c) => c.executive).filter((v) => v != null)),
      avgCalm: avg(checkIns.map((c) => c.calm).filter((v) => v != null)),
      avgMood: avg(checkIns.map((c) => c.mood).filter((v) => v != null)),
      avgEnergy: avg(checkIns.map((c) => c.energy).filter((v) => v != null)),
      avgImpulse: avg(checkIns.map((c) => c.impulse).filter((v) => v != null)),
      phaseFrequencies: [...phaseCounts.entries()].sort((a, b) => b[1] - a[1]),
      sideEffectFrequencies: [...seCounts.entries()].sort((a, b) => b[1] - a[1]),
      totalBpReadings: bpEntries.length,
      avgSystolic: sysAvg != null ? Math.round(sysAvg) : null,
      avgDiastolic: diaAvg != null ? Math.round(diaAvg) : null,
      avgPulse: pulseAvg != null ? Math.round(pulseAvg) : null,
      weeksCovered: Math.max(1, weeks.length),
      weeksMeetingGoal,
      doseInsights: computeDoseInsights(sortedDoses, checkIns)
    };
  }

  function escapeCsv(val) {
    const s = String(val == null ? "" : val).replace(/\r?\n/g, " ");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function generateCsv(doses, checkIns, bpEntries, rangeStartMs, rangeEndMs, settings) {
    const lines = [];
    lines.push("# DexTrack Clinical Export - Dexamphetamine Tracking Log");
    if (settings.patientName && settings.patientName.trim()) {
      lines.push(`# Patient,${escapeCsv(settings.patientName.trim())}`);
    }
    lines.push(`# Period,${escapeCsv(`${formatDate(rangeStartMs)} to ${formatDate(rangeEndMs)}`)}`);
    lines.push(`# Regimen,${escapeCsv(settings.prescriberNote || "")}`);
    lines.push("");

    lines.push([
      "Timestamp",
      "EntryType",
      "DoseMg",
      "LinkedDoseMg",
      "SpacingFromPriorDoseHrs",
      "BedtimeDose",
      "WithFood",
      "HoursPostDose",
      "EffectPhase",
      "Focus_1to5",
      "Executive_1to5",
      "Calm_1to5",
      "Mood_1to5",
      "Energy_1to5",
      "ImpulseControl_1to5",
      "SideEffects",
      "SideEffectSeverity",
      "ContextFactors",
      "SleepHours",
      "Systolic_mmHg",
      "Diastolic_mmHg",
      "Pulse_bpm",
      "BP_Category",
      "BP_Context",
      "BP_Arm",
      "Notes"
    ].join(","));

    const sortedDoses = [...doses].sort((a, b) => a.timestamp - b.timestamp);
    const doseById = new Map(sortedDoses.map((d) => [d.id, d]));

    function findLinkedDoseMg(ts, explicitId) {
      if (explicitId && doseById.has(explicitId)) return doseById.get(explicitId).doseMg;
      for (let i = sortedDoses.length - 1; i >= 0; i--) {
        const d = sortedDoses[i];
        if (d.timestamp <= ts && ts - d.timestamp <= 8 * 3600000) return d.doseMg;
      }
      return null;
    }

    const rows = [];

    sortedDoses.forEach((d, idx) => {
      const gap = idx > 0 ? (d.timestamp - sortedDoses[idx - 1].timestamp) / 3600000 : null;
      rows.push({ ts: d.timestamp, type: "DOSE", item: d, gap });
    });
    checkIns.forEach((c) => rows.push({ ts: c.timestamp, type: "CHECK_IN", item: c }));
    bpEntries.forEach((b) => rows.push({ ts: b.timestamp, type: "BLOOD_PRESSURE", item: b }));
    rows.sort((a, b) => a.ts - b.ts);

    for (const r of rows) {
      let cols;
      if (r.type === "DOSE") {
        const d = r.item;
        const food = d.takenWithFood === true ? "With food" : d.takenWithFood === false ? "Empty stomach" : "";
        cols = [
          formatIsoLocal(d.timestamp),
          "DOSE",
          parseFloat(d.doseMg.toFixed(2)),
          "",
          r.gap != null ? r.gap.toFixed(2) : "",
          d.isBedtimeDose ? "Yes" : "No",
          food,
          "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "", "",
          d.notes || ""
        ];
      } else if (r.type === "CHECK_IN") {
        const c = r.item;
        const se = (c.sideEffects || []).join("; ");
        const ctx = (c.contextFactors || []).join("; ");
        const linkedMg = c.effectPhase === "Baseline (off med)" ? null : findLinkedDoseMg(c.timestamp, c.linkedDoseId);
        cols = [
          formatIsoLocal(c.timestamp),
          "CHECK_IN",
          "",
          linkedMg != null ? parseFloat(linkedMg.toFixed(2)) : "",
          "", "", "",
          c.hoursSinceLastDose != null ? c.hoursSinceLastDose.toFixed(2) : "",
          c.effectPhase || "",
          c.focus ?? "",
          c.executive ?? "",
          c.calm ?? "",
          c.mood ?? "",
          c.energy ?? "",
          c.impulse ?? "",
          se,
          se ? severityLabel(c.severity) : "None",
          ctx,
          c.sleepHours != null ? c.sleepHours : "",
          "", "", "", "", "", "",
          c.notes || ""
        ];
      } else {
        const b = r.item;
        const cat = classifyBP(b.systolic, b.diastolic).label;
        const linkedMg = findLinkedDoseMg(b.timestamp, null);
        cols = [
          formatIsoLocal(b.timestamp),
          "BLOOD_PRESSURE",
          "",
          linkedMg != null ? parseFloat(linkedMg.toFixed(2)) : "",
          "", "", "",
          b.hoursSinceLastDose != null ? b.hoursSinceLastDose.toFixed(2) : "",
          "", "", "", "", "", "", "", "", "", "", "",
          b.systolic,
          b.diastolic,
          b.pulse ?? "",
          cat,
          b.context || "Resting",
          b.arm || "Left",
          b.notes || ""
        ];
      }
      lines.push(cols.map(escapeCsv).join(","));
    }

    return lines.join("\r\n") + "\r\n";
  }

  function formatIcsUtc(ms) {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
  }

  function buildPostDoseIcs(dose, settings) {
    const nowStamp = formatIcsUtc(Date.now());
    const events = [];

    if (settings.checkInNudgeEnabled) {
      const start = dose.timestamp + settings.checkInNudgeMinutes * 60000;
      const end = start + 10 * 60000;
      events.push([
        "BEGIN:VEVENT",
        `UID:dextrack-checkin-${dose.id}@dextrack.local`,
        `DTSTAMP:${nowStamp}`,
        `DTSTART:${formatIcsUtc(start)}`,
        `DTEND:${formatIcsUtc(end)}`,
        `SUMMARY:DexTrack: Check in on ${formatMg(dose.doseMg)} dose`,
        "DESCRIPTION:Quick 15-second ADHD symptom and side-effect check-in in DexTrack.",
        "BEGIN:VALARM",
        "TRIGGER:PT0M",
        "ACTION:DISPLAY",
        "DESCRIPTION:DexTrack post-dose check-in",
        "END:VALARM",
        "END:VEVENT"
      ].join("\r\n"));
    }

    if (settings.doseReadyAlertEnabled) {
      const hrs = Math.max(settings.minSpacingHours, settings.doseReadyAlertHours);
      const start = dose.timestamp + Math.round(hrs * 3600000);
      const end = start + 10 * 60000;
      events.push([
        "BEGIN:VEVENT",
        `UID:dextrack-window-${dose.id}@dextrack.local`,
        `DTSTAMP:${nowStamp}`,
        `DTSTART:${formatIcsUtc(start)}`,
        `DTEND:${formatIcsUtc(end)}`,
        `SUMMARY:DexTrack: Next dose window open (${formatHoursCompact(hrs)}h)`,
        `DESCRIPTION:Safe spacing reached since your ${formatMg(dose.doseMg)} dose.`,
        "BEGIN:VALARM",
        "TRIGGER:PT0M",
        "ACTION:DISPLAY",
        "DESCRIPTION:DexTrack dose spacing window open",
        "END:VALARM",
        "END:VEVENT"
      ].join("\r\n"));
    }

    return [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//DexTrack//PWA//EN",
      ...events,
      "END:VCALENDAR",
      ""
    ].join("\r\n");
  }

  function normalizeBpDays(input, fallbackDay = 7) {
    const raw = Array.isArray(input) ? input : input != null ? [input] : [];
    const cleaned = [...new Set(raw.map((n) => parseInt(n, 10)).filter((n) => n >= 1 && n <= 7))].sort((a, b) => a - b);
    return cleaned.length > 0 ? cleaned : [fallbackDay >= 1 && fallbackDay <= 7 ? fallbackDay : 7];
  }

  function toggleBpDay(currentDays, dayNum) {
    const normalized = normalizeBpDays(currentDays);
    if (normalized.includes(dayNum)) {
      if (normalized.length <= 1) {
        return { days: normalized, blocked: true };
      }
      return { days: normalized.filter((d) => d !== dayNum), blocked: false };
    }
    return { days: [...normalized, dayNum].sort((a, b) => a - b), blocked: false };
  }

  function buildWeeklyBpIcs(daysInput) {
    const days = normalizeBpDays(daysInput);
    const now = new Date();

    // Find earliest upcoming occurrence across all selected days at 10:00 AM local
    let earliestStart = null;
    for (const dayOfWeek of days) {
      const targetJsDay = dayOfWeek === 7 ? 0 : dayOfWeek; // 0=Sun..6=Sat
      const diff = (targetJsDay - now.getDay() + 7) % 7;
      const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff, 10, 0, 0, 0);
      if (candidate.getTime() < now.getTime()) candidate.setDate(candidate.getDate() + 7);
      if (!earliestStart || candidate.getTime() < earliestStart.getTime()) {
        earliestStart = candidate;
      }
    }

    const end = new Date(earliestStart.getTime() + 15 * 60000);
    const byDay = days.map((d) => ICS_DAYS[d]).join(",");

    return [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//DexTrack//PWA//EN",
      "BEGIN:VEVENT",
      `UID:dextrack-weekly-bp-${days.join("-")}@dextrack.local`,
      `DTSTAMP:${formatIcsUtc(Date.now())}`,
      `DTSTART:${formatIcsUtc(earliestStart.getTime())}`,
      `DTEND:${formatIcsUtc(end.getTime())}`,
      `RRULE:FREQ=WEEKLY;BYDAY=${byDay}`,
      "SUMMARY:DexTrack: Blood Pressure Check",
      "DESCRIPTION:Scheduled blood pressure measurement for dexamphetamine check-in (minimum 1x/week required).",
      "BEGIN:VALARM",
      "TRIGGER:PT0M",
      "ACTION:DISPLAY",
      "DESCRIPTION:Time for your blood pressure reading",
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR",
      ""
    ].join("\r\n");
  }

  function renderBpChartSvg(readings, options = {}) {
    const sorted = [...readings].sort((a, b) => a.timestamp - b.timestamp).slice(-14);
    if (sorted.length < 2) return "";

    const width = options.width || 520;
    const height = options.height || 175;
    const padL = 36;
    const padR = 14;
    const padT = 14;
    const padB = 24;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const minVal = Math.min(60, Math.min(...sorted.map((b) => b.diastolic)) - 10);
    const maxVal = Math.max(145, Math.max(...sorted.map((b) => b.systolic)) + 10);

    const toY = (v) => padT + plotH - ((v - minVal) / (maxVal - minVal)) * plotH;
    const toX = (i) => padL + (i / (sorted.length - 1)) * plotW;

    const sysPts = sorted.map((b, i) => `${toX(i).toFixed(1)},${toY(b.systolic).toFixed(1)}`).join(" ");
    const diaPts = sorted.map((b, i) => `${toX(i).toFixed(1)},${toY(b.diastolic).toFixed(1)}`).join(" ");

    const refLines = [80, 120]
      .filter((v) => v >= minVal && v <= maxVal)
      .map((v) => {
        const y = toY(v).toFixed(1);
        return `
          <line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="#94a3b8" stroke-dasharray="5 5" stroke-width="1" opacity="0.65"/>
          <text x="${padL - 6}" y="${Number(y) + 3}" text-anchor="end" font-size="10" fill="#64748b">${v}</text>
        `;
      })
      .join("");

    const dots = sorted
      .map((b, i) => {
        const x = toX(i).toFixed(1);
        const sy = toY(b.systolic).toFixed(1);
        const dy = toY(b.diastolic).toFixed(1);
        return `
          <circle cx="${x}" cy="${sy}" r="3.6" fill="#be123c" stroke="#ffffff" stroke-width="1.4"/>
          <circle cx="${x}" cy="${dy}" r="3.6" fill="#3b5b92" stroke="#ffffff" stroke-width="1.4"/>
        `;
      })
      .join("");

    return `
      <svg viewBox="0 0 ${width} ${height}" width="100%" height="auto" role="img" aria-label="Blood pressure trend chart">
        ${refLines}
        <text x="${padL - 6}" y="${padT + 4}" text-anchor="end" font-size="10" fill="#64748b">${Math.round(maxVal)}</text>
        <text x="${padL - 6}" y="${height - padB + 3}" text-anchor="end" font-size="10" fill="#64748b">${Math.round(minVal)}</text>
        <polyline fill="none" stroke="#be123c" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" points="${sysPts}" />
        <polyline fill="none" stroke="#3b5b92" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" points="${diaPts}" />
        ${dots}
        <text x="${padL}" y="${height - 5}" font-size="10" fill="#64748b">${formatShortDate(sorted[0].timestamp)}</text>
        <text x="${width / 2}" y="${height - 5}" text-anchor="middle" font-size="10" fill="#64748b">${getI18n() ? t("bpChartDashed") : "Dashed: 120 / 80 mmHg"}</text>
        <text x="${width - padR}" y="${height - 5}" text-anchor="end" font-size="10" fill="#64748b">${formatShortDate(sorted[sorted.length - 1].timestamp)}</text>
      </svg>
    `;
  }

  function doseColorForMg(mg, idx) {
    if (Math.abs(mg - 2.5) < 0.05) return "#3b5b92";
    if (Math.abs(mg - 5.0) < 0.05) return "#0f766e";
    if (Math.abs(mg - 7.5) < 0.05) return "#d97706";
    const fallbacks = ["#0284c7", "#15803d", "#ea580c", "#64748b"];
    return fallbacks[idx % fallbacks.length];
  }

  function computeDoseDurationCurves(doses, checkIns) {
    if (!doses.length || !checkIns.length) return [];
    const byId = new Map(doses.map((d) => [d.id, d]));
    const sortedDoses = [...doses].sort((a, b) => a.timestamp - b.timestamp);

    const pointsByMg = new Map();

    for (const ci of checkIns) {
      let matched = ci.linkedDoseId ? byId.get(ci.linkedDoseId) : null;
      if (!matched) {
        for (let i = sortedDoses.length - 1; i >= 0; i--) {
          const d = sortedDoses[i];
          if (d.timestamp <= ci.timestamp && ci.timestamp - d.timestamp <= 8 * 3600000) {
            matched = d;
            break;
          }
        }
      }
      if (!matched) continue;

      const hrs =
        ci.hoursSinceLastDose != null
          ? ci.hoursSinceLastDose
          : (ci.timestamp - matched.timestamp) / 3600000;
      if (!Number.isFinite(hrs) || hrs < 0 || hrs > 8.5) continue;

      const ratedVals = [ci.focus, ci.executive, ci.calm, ci.mood, ci.energy, ci.impulse].filter(
        (v) => v != null && Number.isFinite(v)
      );
      let score = ratedVals.length ? avg(ratedVals) : null;
      if (score == null && ci.effectPhase) {
        if (ci.effectPhase === "Working well (peak)") score = 4.2;
        else if (ci.effectPhase === "Overstimulated / wired") score = 3.5;
        else if (ci.effectPhase === "Wearing off / drop-off") score = 2.2;
        else if (ci.effectPhase === "Too weak") score = 2.0;
      }

      const seList = ci.sideEffects || [];
      const isWearOff =
        ci.effectPhase === "Wearing off / drop-off" ||
        seList.includes("Rebound / Crash") ||
        seList.includes("Brain fog / Crash fatigue");
      const isSeriousSe = (ci.severity || 0) >= 2;

      if (score == null && !isWearOff) continue;

      const mg = matched.doseMg;
      if (!pointsByMg.has(mg)) pointsByMg.set(mg, []);
      pointsByMg.get(mg).push({
        hours: hrs,
        score: score != null ? score : 2.2,
        isWearOff,
        isSeriousSe,
        effectPhase: ci.effectPhase || ""
      });
    }

    const sortedMgs = [...pointsByMg.keys()].sort((a, b) => a - b);
    return sortedMgs.map((mg, idx) => {
      const pts = pointsByMg.get(mg).sort((a, b) => a.hours - b.hours);

      // Bucket into 0.5h bins for smooth average trend curve
      const binMap = new Map();
      for (const p of pts) {
        const binHr = Math.round(p.hours * 2) / 2;
        if (!binMap.has(binHr)) binMap.set(binHr, []);
        binMap.get(binHr).push(p.score);
      }
      const curveBins = [...binMap.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([hour, scores]) => ({ hour, avgScore: avg(scores), count: scores.length }));

      const peakScore = curveBins.length ? Math.max(...curveBins.map((b) => b.avgScore)) : null;
      const peakBinIdx = curveBins.findIndex((b) => b.avgScore === peakScore);

      // Estimate wear-off time: prefer explicit wear-off/crash tags; else score drop after peak
      const explicitWearOffHrs = pts.filter((p) => p.isWearOff).map((p) => p.hours);
      let estimatedWearOffHours = null;
      let wearOffSource = null;

      if (explicitWearOffHrs.length > 0) {
        estimatedWearOffHours = avg(explicitWearOffHrs);
        wearOffSource = "explicit";
      } else if (curveBins.length >= 2 && peakBinIdx >= 0) {
        for (let i = peakBinIdx + 1; i < curveBins.length; i++) {
          if (curveBins[i].avgScore < 3.0 || (curveBins[i].avgScore <= peakScore - 1.25 && curveBins[i].avgScore <= 3.5)) {
            estimatedWearOffHours = curveBins[i].hour;
            wearOffSource = "drop";
            break;
          }
        }
      }

      return {
        doseMg: mg,
        doseLabel: formatMg(mg),
        color: doseColorForMg(mg, idx),
        points: pts,
        curveBins,
        peakScore,
        estimatedWearOffHours,
        wearOffSource,
        seriousSeCount: pts.filter((p) => p.isSeriousSe).length,
        totalCheckIns: pts.length
      };
    });
  }

  function checkInCompositeScore(ci) {
    const vals = [ci.focus, ci.executive, ci.calm, ci.mood, ci.energy, ci.impulse].filter(
      (v) => v != null && Number.isFinite(v)
    );
    return vals.length ? avg(vals) : null;
  }

  function computeDetailedDoseProfiles(doses, checkIns) {
    const sortedDoses = [...doses].sort((a, b) => a.timestamp - b.timestamp);
    const doseById = new Map(sortedDoses.map((d) => [d.id, d]));

    const baselineCheckIns = [];
    const checkInsByMg = new Map();

    for (const ci of checkIns) {
      if (ci.effectPhase === "Baseline (off med)") {
        baselineCheckIns.push(ci);
        continue;
      }
      let matched = ci.linkedDoseId ? doseById.get(ci.linkedDoseId) : null;
      if (!matched) {
        for (let i = sortedDoses.length - 1; i >= 0; i--) {
          const d = sortedDoses[i];
          if (d.timestamp <= ci.timestamp && ci.timestamp - d.timestamp <= 8 * 3600000) {
            matched = d;
            break;
          }
        }
      }
      if (!matched) {
        baselineCheckIns.push(ci);
        continue;
      }
      const hrs =
        ci.hoursSinceLastDose != null
          ? ci.hoursSinceLastDose
          : (ci.timestamp - matched.timestamp) / 3600000;
      if (!checkInsByMg.has(matched.doseMg)) checkInsByMg.set(matched.doseMg, []);
      checkInsByMg.get(matched.doseMg).push({ ci, hrs });
    }

    const baseScores = baselineCheckIns.map(checkInCompositeScore).filter((v) => v != null);
    const baseline = {
      count: baselineCheckIns.length,
      avgOverall: avg(baseScores),
      avgFocus: avg(baselineCheckIns.map((c) => c.focus).filter((v) => v != null)),
      avgExecutive: avg(baselineCheckIns.map((c) => c.executive).filter((v) => v != null)),
      avgCalm: avg(baselineCheckIns.map((c) => c.calm).filter((v) => v != null)),
      avgMood: avg(baselineCheckIns.map((c) => c.mood).filter((v) => v != null)),
      avgEnergy: avg(baselineCheckIns.map((c) => c.energy).filter((v) => v != null)),
      avgImpulse: avg(baselineCheckIns.map((c) => c.impulse).filter((v) => v != null))
    };

    const dosesByMg = new Map();
    for (const d of sortedDoses) {
      if (!dosesByMg.has(d.doseMg)) dosesByMg.set(d.doseMg, []);
      dosesByMg.get(d.doseMg).push(d);
    }

    const curvesByMg = new Map(computeDoseDurationCurves(doses, checkIns).map((c) => [c.doseMg, c]));
    const sortedMgs = [...dosesByMg.keys()].sort((a, b) => a - b);

    const profiles = sortedMgs.map((mg, idx) => {
      const dList = dosesByMg.get(mg) || [];
      const linked = checkInsByMg.get(mg) || [];
      const cList = linked.map((x) => x.ci);
      const curve = curvesByMg.get(mg) || null;

      const allScores = cList.map(checkInCompositeScore).filter((v) => v != null);
      const avgOverall = avg(allScores);

      // Peak window (0.5 - 3.5h post-dose) vs Late/Target window (3.5 - 6.0h post-dose)
      const peakList = linked
        .filter((x) => x.hrs >= 0.25 && x.hrs <= 3.5)
        .map((x) => checkInCompositeScore(x.ci))
        .filter((v) => v != null);
      const lateList = linked
        .filter((x) => x.hrs > 3.5 && x.hrs <= 6.25)
        .map((x) => checkInCompositeScore(x.ci))
        .filter((v) => v != null);

      const peakAvg = avg(peakList);
      const window4to6Avg = avg(lateList);

      // Explicit wear-off range
      const explicitWearHrs = linked
        .filter(({ ci }) => {
          const se = ci.sideEffects || [];
          return (
            ci.effectPhase === "Wearing off / drop-off" ||
            se.includes("Rebound / Crash") ||
            se.includes("Brain fog / Crash fatigue")
          );
        })
        .map((x) => x.hrs)
        .filter((h) => Number.isFinite(h) && h >= 0 && h <= 8.5);

      const estimatedWearOffHours = curve ? curve.estimatedWearOffHours : null;
      const wearOffSource = curve ? curve.wearOffSource : null;
      const wearOffMinHours = explicitWearHrs.length >= 2 ? Math.min(...explicitWearHrs) : null;
      const wearOffMaxHours = explicitWearHrs.length >= 2 ? Math.max(...explicitWearHrs) : null;

      // Phase breakdown
      const phaseCounts = {
        workingWell: cList.filter((c) => c.effectPhase === "Working well (peak)").length,
        tooWeak: cList.filter((c) => c.effectPhase === "Too weak").length,
        overstimulated: cList.filter((c) => c.effectPhase === "Overstimulated / wired").length,
        wearingOff: cList.filter((c) => c.effectPhase === "Wearing off / drop-off").length
      };

      // Side effect tolerability
      const modSevSeCount = cList.filter((c) => (c.severity || 0) >= 2).length;
      const noneMildSeCount = cList.length - modSevSeCount;
      const seMap = new Map();
      for (const c of cList) {
        for (const se of c.sideEffects || []) {
          seMap.set(se, (seMap.get(se) || 0) + 1);
        }
      }
      const topSideEffects = [...seMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);

      const primaryRelief = peakAvg != null ? peakAvg : avgOverall;
      const deltaVsBaseline =
        primaryRelief != null && baseline.avgOverall != null
          ? primaryRelief - baseline.avgOverall
          : null;

      // Transparent, data-driven clinical summary verdict
      let verdictKey = "needsData";
      let verdictTone = "teal";
      if (cList.length >= 1 && primaryRelief != null) {
        if (modSevSeCount > 0 || phaseCounts.overstimulated > 0) {
          verdictKey = "watchSideEffects";
          verdictTone = "rose";
        } else if (primaryRelief < 3.0 || (phaseCounts.tooWeak > phaseCounts.workingWell && primaryRelief < 3.5)) {
          verdictKey = "underDosed";
          verdictTone = "amber";
        } else if (estimatedWearOffHours != null && estimatedWearOffHours < 4.0) {
          verdictKey = "goodShort";
          verdictTone = "amber";
        } else if (primaryRelief >= 3.6 && (window4to6Avg == null || window4to6Avg >= 3.3)) {
          verdictKey = "strongSteady";
          verdictTone = "safe";
        } else if (window4to6Avg != null && window4to6Avg < 3.3) {
          verdictKey = "goodShort";
          verdictTone = "amber";
        } else {
          verdictKey = "moderateRelief";
          verdictTone = "teal";
        }
      }

      return {
        doseMg: mg,
        doseLabel: formatMg(mg),
        color: doseColorForMg(mg, idx),
        doseCount: dList.length,
        checkInCount: cList.length,
        avgOverall,
        avgFocus: avg(cList.map((c) => c.focus).filter((v) => v != null)),
        avgExecutive: avg(cList.map((c) => c.executive).filter((v) => v != null)),
        avgCalm: avg(cList.map((c) => c.calm).filter((v) => v != null)),
        avgMood: avg(cList.map((c) => c.mood).filter((v) => v != null)),
        avgEnergy: avg(cList.map((c) => c.energy).filter((v) => v != null)),
        avgImpulse: avg(cList.map((c) => c.impulse).filter((v) => v != null)),
        deltaVsBaseline,
        peakAvg,
        peakCount: peakList.length,
        window4to6Avg,
        window4to6Count: lateList.length,
        estimatedWearOffHours,
        wearOffMinHours,
        wearOffMaxHours,
        wearOffCount: explicitWearHrs.length,
        wearOffSource,
        phaseCounts,
        noneMildSeCount,
        modSevSeCount,
        topSideEffects,
        verdictKey,
        verdictTone
      };
    });

    return { baseline, profiles };
  }

  function renderSymptomComparisonSvg(doses, checkIns, options = {}) {
    const { baseline, profiles } = computeDetailedDoseProfiles(doses, checkIns);
    const activeProfiles = profiles.filter((p) => p.checkInCount > 0 && p.avgOverall != null);
    if (!activeProfiles.length) return "";

    const i18n = getI18n();
    const series = [];
    if (baseline.count > 0 && baseline.avgOverall != null) {
      series.push({
        label: i18n ? t("pdfBaseline") : "Baseline",
        color: "#94a3b8",
        vals: [
          baseline.avgFocus,
          baseline.avgExecutive,
          baseline.avgCalm,
          baseline.avgImpulse,
          baseline.avgMood,
          baseline.avgEnergy
        ]
      });
    }
    for (const p of activeProfiles) {
      series.push({
        label: p.doseLabel,
        color: p.color,
        vals: [p.avgFocus, p.avgExecutive, p.avgCalm, p.avgImpulse, p.avgMood, p.avgEnergy]
      });
    }

    const categories = [
      i18n ? t("shortFocus") : "Focus",
      i18n ? t("shortExec") : "Exec",
      i18n ? t("shortCalm") : "Calm",
      i18n ? t("shortImpulse") : "Impulse",
      i18n ? t("shortMood") : "Mood",
      i18n ? t("shortEnergy") : "Energy"
    ];

    const hasAnyVal = series.some((s) => s.vals.some((v) => v != null));
    if (!hasAnyVal) return "";

    const width = options.width || 540;
    const height = options.height || 185;
    const padL = 32;
    const padR = 14;
    const padT = 16;
    const padB = 26;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const toY = (v) => padT + plotH - ((Math.min(5, Math.max(0, v)) / 5) * plotH);

    const yGrid = [1, 2, 3, 4, 5]
      .map((v) => {
        const y = toY(v).toFixed(1);
        const dash = v === 3 ? 'stroke-dasharray="4 4"' : "";
        return `
          <line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="#94a3b8" ${dash} stroke-width="${v === 3 ? 0.9 : 0.55}" opacity="${v === 3 ? 0.5 : 0.32}"/>
          <text x="${padL - 7}" y="${Number(y) + 3.5}" text-anchor="end" font-size="9.5" fill="#64748b">${v}</text>
        `;
      })
      .join("");

    const groupW = plotW / categories.length;
    const innerPad = 10;
    const usableW = Math.max(16, groupW - innerPad * 2);
    const gap = 3;
    const barW = Math.min(20, Math.max(7, (usableW - gap * (series.length - 1)) / series.length));
    const totalBarsW = barW * series.length + gap * (series.length - 1);

    const barsSvg = categories
      .map((cat, cIdx) => {
        const groupCenter = padL + cIdx * groupW + groupW / 2;
        const startX = groupCenter - totalBarsW / 2;

        const groupBars = series
          .map((s, sIdx) => {
            const val = s.vals[cIdx];
            if (val == null) return "";
            const x = startX + sIdx * (barW + gap);
            const y = toY(val);
            const h = Math.max(2, padT + plotH - y);
            const labelTxt = val.toFixed(1);
            return `
              <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${s.color}" />
              ${
                series.length <= 4
                  ? `<text x="${(x + barW / 2).toFixed(1)}" y="${(y - 3).toFixed(1)}" text-anchor="middle" font-size="8.2" font-weight="700" fill="${s.color}">${labelTxt}</text>`
                  : ""
              }
            `;
          })
          .join("");

        return `
          ${groupBars}
          <text x="${groupCenter.toFixed(1)}" y="${height - 8}" text-anchor="middle" font-size="10" font-weight="600" fill="#475569">${cat}</text>
        `;
      })
      .join("");

    return `
      <svg viewBox="0 0 ${width} ${height}" width="100%" height="auto" role="img" aria-label="Symptom improvement by dosage chart">
        ${yGrid}
        <line x1="${padL}" y1="${(padT + plotH).toFixed(1)}" x2="${width - padR}" y2="${(padT + plotH).toFixed(1)}" stroke="#cbd5e1" stroke-width="1"/>
        ${barsSvg}
      </svg>
    `;
  }

  function renderDoseDurationChartSvg(doses, checkIns, options = {}) {
    const series = computeDoseDurationCurves(doses, checkIns);
    const totalPoints = series.reduce((sum, s) => sum + s.points.length, 0);
    if (totalPoints < 1) return "";

    const { profiles } = computeDetailedDoseProfiles(doses, checkIns);
    const profileByMg = new Map(profiles.map((p) => [p.doseMg, p]));

    const i18n = getI18n();
    const hUnit = i18n?.getLang() === "nl" ? "u" : "h";
    const width = options.width || 540;

    // Extra space at bottom for per-dose Wear-Off Speed Track when wear-off estimates exist
    const wearOffSeries = series.filter((s) => s.estimatedWearOffHours != null);
    const trackHeaderH = wearOffSeries.length > 0 ? 18 : 0;
    const trackRowH = 17;
    const trackTotalH = trackHeaderH + wearOffSeries.length * trackRowH + (wearOffSeries.length > 0 ? 6 : 0);

    const plotHeight = options.height || 195;
    const height = plotHeight + trackTotalH;
    const padL = 42;
    const padR = 44;
    const padT = 26;
    const padB = 30;
    const plotW = width - padL - padR;
    const plotH = plotHeight - padT - padB;

    const maxPointHr = Math.max(...series.flatMap((s) => s.points.map((p) => p.hours)));
    const maxHr = Math.min(8, Math.max(6, Math.ceil(maxPointHr)));

    const toX = (hr) => padL + (Math.min(maxHr, Math.max(0, hr)) / maxHr) * plotW;
    const toY = (val) => padT + plotH - ((Math.min(5, Math.max(1, val)) - 1) / 4) * plotH;

    // Shaded 4–6 hr target window
    const winX1 = toX(4);
    const winX2 = toX(6);
    const winLabel = i18n ? t("wearOffWindowLabel") : "4–6h window";

    // Horizontal Y grid (1..5) + Effective >= 3.5 reference line
    const yGrid = [1, 2, 3, 4, 5]
      .map((v) => {
        const y = toY(v).toFixed(1);
        return `
          <line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="#94a3b8" stroke-width="0.6" opacity="0.35"/>
          <text x="${padL - 8}" y="${Number(y) + 3.5}" text-anchor="end" font-size="10" fill="#64748b">${v}</text>
        `;
      })
      .join("");

    const effY = toY(3.5).toFixed(1);
    const effLabel = i18n ? t("wearOffGoodThreshold") : "Good (3.5+)";
    const effLine = `
      <line x1="${padL}" y1="${effY}" x2="${width - padR}" y2="${effY}" stroke="#0f766e" stroke-dasharray="4 4" stroke-width="1" opacity="0.5"/>
      <text x="${padL + 4}" y="${(Number(effY) - 3).toFixed(1)}" font-size="8.5" font-weight="600" fill="#0f766e" opacity="0.75">${effLabel}</text>
    `;

    // X-axis hour ticks (0h .. maxHr)
    const xTicks = [];
    for (let h = 0; h <= maxHr; h++) {
      const x = toX(h).toFixed(1);
      xTicks.push(`
        <line x1="${x}" y1="${padT}" x2="${x}" y2="${plotHeight - padB}" stroke="#cbd5e1" stroke-width="0.5" opacity="0.45"/>
        <text x="${x}" y="${plotHeight - padB + 14}" text-anchor="middle" font-size="10" fill="#64748b">${h}${hUnit}</text>
      `);
    }

    // Series curves, wear-off drop lines, inline mg labels, and distinct dots/triangles
    const seriesSvg = series
      .map((s) => {
        const linePts = s.curveBins.map((b) => `${toX(b.hour).toFixed(1)},${toY(b.avgScore).toFixed(1)}`).join(" ");
        const polyline =
          s.curveBins.length >= 2
            ? `<polyline fill="none" stroke="${s.color}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" points="${linePts}" />`
            : "";

        const wearOffMarker =
          s.estimatedWearOffHours != null
            ? (() => {
                const wx = toX(s.estimatedWearOffHours).toFixed(1);
                return `
                  <line x1="${wx}" y1="${padT}" x2="${wx}" y2="${plotHeight - padB}" stroke="${s.color}" stroke-dasharray="4 3" stroke-width="1.4" opacity="0.75"/>
                  <text x="${wx}" y="${padT - 6}" text-anchor="middle" font-size="9" font-weight="700" fill="${s.color}">↓${s.estimatedWearOffHours.toFixed(1)}${hUnit}</text>
                `;
              })()
            : "";

        // Inline dosage tag at the rightmost point of each curve
        const lastBin = s.curveBins[s.curveBins.length - 1];
        const endTag = lastBin
          ? `<text x="${(toX(lastBin.hour) + 6).toFixed(1)}" y="${(toY(lastBin.avgScore) + 3.5).toFixed(1)}" font-size="9" font-weight="800" fill="${s.color}">${s.doseLabel}</text>`
          : "";

        const dots = s.points
          .map((p) => {
            const cx = toX(p.hours);
            const cy = toY(p.score);
            const halo = p.isSeriousSe
              ? `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="7.4" fill="none" stroke="#be123c" stroke-width="2" />`
              : "";
            if (p.isWearOff) {
              // Downward triangle for explicit wear-off check-ins
              const tri = `${(cx - 4.6).toFixed(1)},${(cy - 3.4).toFixed(1)} ${(cx + 4.6).toFixed(1)},${(cy - 3.4).toFixed(1)} ${cx.toFixed(1)},${(cy + 5.0).toFixed(1)}`;
              return `${halo}<polygon points="${tri}" fill="${s.color}" stroke="#ffffff" stroke-width="1.2" />`;
            }
            return `${halo}<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.8" fill="${s.color}" stroke="#ffffff" stroke-width="1.4" />`;
          })
          .join("");

        return `${wearOffMarker}${polyline}${dots}${endTag}`;
      })
      .join("");

    // Compact Wear-Off Speed Comparison Track aligned to the exact same 0..maxHr X-axis
    let trackSvg = "";
    if (wearOffSeries.length > 0) {
      const trackTop = plotHeight + 4;
      const trackTitle = i18n ? t("wearOffTrackTitle") : "Wear-off timing by dose (mg)";
      const rowsSvg = wearOffSeries
        .map((s, rIdx) => {
          const prof = profileByMg.get(s.doseMg);
          const cy = trackTop + trackHeaderH + rIdx * trackRowH + 8;
          const x0 = toX(0);
          const xEst = toX(s.estimatedWearOffHours);
          const rangeBar =
            prof && prof.wearOffMinHours != null && prof.wearOffMaxHours != null
              ? `<line x1="${toX(prof.wearOffMinHours).toFixed(1)}" y1="${cy.toFixed(1)}" x2="${toX(prof.wearOffMaxHours).toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${s.color}" stroke-width="6" stroke-linecap="round" opacity="0.32" />`
              : "";
          const labelVal =
            prof && prof.wearOffMinHours != null && prof.wearOffMaxHours != null
              ? `${s.estimatedWearOffHours.toFixed(1)}${hUnit} (${prof.wearOffMinHours.toFixed(1)}–${prof.wearOffMaxHours.toFixed(1)})`
              : `~${s.estimatedWearOffHours.toFixed(1)}${hUnit}`;
          const flipLabel = xEst > width - padR - 52;
          const lblX = (flipLabel ? xEst - 7 : xEst + 7).toFixed(1);
          const lblAnchor = flipLabel ? "end" : "start";
          return `
            <text x="${padL - 6}" y="${(cy + 3.5).toFixed(1)}" text-anchor="end" font-size="9" font-weight="700" fill="${s.color}">${s.doseLabel}</text>
            <line x1="${x0.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${xEst.toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${s.color}" stroke-width="3" stroke-linecap="round" opacity="0.7" />
            ${rangeBar}
            <circle cx="${xEst.toFixed(1)}" cy="${cy.toFixed(1)}" r="4" fill="${s.color}" stroke="#ffffff" stroke-width="1.3" />
            <text x="${lblX}" y="${(cy + 3.2).toFixed(1)}" text-anchor="${lblAnchor}" font-size="8.6" font-weight="700" fill="${s.color}" paint-order="stroke" stroke="#ffffff" stroke-width="2.5">${labelVal}</text>
          `;
        })
        .join("");

      trackSvg = `
        <line x1="${padL}" y1="${trackTop}" x2="${width - padR}" y2="${trackTop}" stroke="#cbd5e1" stroke-width="0.8" />
        <rect x="${winX1.toFixed(1)}" y="${trackTop + trackHeaderH}" width="${(winX2 - winX1).toFixed(1)}" height="${(wearOffSeries.length * trackRowH).toFixed(1)}" fill="#15803d" opacity="0.07" rx="2" />
        <text x="${padL}" y="${(trackTop + 12).toFixed(1)}" font-size="9" font-weight="700" fill="#475569">${trackTitle}</text>
        ${rowsSvg}
      `;
    }

    const xAxisLabel = i18n ? t("wearOffXLabel") : "Hours after dose";

    return `
      <svg viewBox="0 0 ${width} ${height}" width="100%" height="auto" role="img" aria-label="Dose duration and wear-off chart">
        <rect x="${winX1.toFixed(1)}" y="${padT}" width="${(winX2 - winX1).toFixed(1)}" height="${plotH}" fill="#15803d" opacity="0.09" rx="3" />
        <text x="${((winX1 + winX2) / 2).toFixed(1)}" y="${padT + 12}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#15803d" opacity="0.85">${winLabel}</text>
        ${yGrid}
        ${effLine}
        ${xTicks.join("")}
        ${seriesSvg}
        <text x="${padL + plotW / 2}" y="${plotHeight - 3}" text-anchor="middle" font-size="9.5" fill="#64748b">${xAxisLabel}</text>
        ${trackSvg}
      </svg>
    `;
  }

  const PILL_STRENGTH_MG = 5.0;

  function toDateInputValue(ms) {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function parseYmdLocal(ymd, endOfDay) {
    if (typeof ymd !== "string") return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
    if (!m) return null;
    const y = parseInt(m[1], 10);
    const mo = parseInt(m[2], 10) - 1;
    const day = parseInt(m[3], 10);
    const d = endOfDay
      ? new Date(y, mo, day, 23, 59, 59, 999)
      : new Date(y, mo, day, 0, 0, 0, 0);
    if (d.getFullYear() !== y || d.getMonth() !== mo || d.getDate() !== day) return null;
    return d.getTime();
  }

  function parseLocalDateRange(startDateStr, endDateStr, endToday = true, nowMs = Date.now()) {
    const todayStr = toDateInputValue(nowMs);
    const defaultStartDate = new Date(nowMs);
    defaultStartDate.setDate(defaultStartDate.getDate() - 29);
    const fallbackStartStr = toDateInputValue(defaultStartDate.getTime());

    let sStr = parseYmdLocal(startDateStr, false) != null ? startDateStr.trim() : fallbackStartStr;
    let eStr =
      endToday || parseYmdLocal(endDateStr, true) == null ? todayStr : endDateStr.trim();

    let startMs = parseYmdLocal(sStr, false);
    let endMs = parseYmdLocal(eStr, true);

    if (startMs > endMs) {
      const tmpStr = sStr;
      sStr = eStr;
      eStr = tmpStr;
      startMs = parseYmdLocal(sStr, false);
      endMs = parseYmdLocal(eStr, true);
    }

    return {
      startDateStr: sStr,
      endDateStr: eStr,
      startMs,
      endMs,
      isEndToday: Boolean(endToday) || eStr === todayStr
    };
  }

  function formatPillCount(pills) {
    const num = Number(pills);
    if (!Number.isFinite(num)) return "0";
    const rounded = Math.round(num * 100) / 100;
    if (Object.is(rounded, -0) || Math.abs(rounded) < 1e-6) return "0";
    if (Math.abs(rounded % 1) < 1e-6) return String(Math.round(rounded));
    return String(parseFloat(rounded.toFixed(2)));
  }

  function computePillTally(doses, options = {}) {
    const nowMs = options.nowMs != null ? options.nowMs : Date.now();
    const strength = Number(options.pillStrengthMg) > 0 ? Number(options.pillStrengthMg) : PILL_STRENGTH_MG;
    const range = parseLocalDateRange(
      options.startDate,
      options.endDate,
      options.endToday !== false,
      nowMs
    );

    const matching = (Array.isArray(doses) ? doses : []).filter(
      (d) => d && Number.isFinite(d.timestamp) && d.timestamp >= range.startMs && d.timestamp <= range.endMs
    );

    const totalMg =
      Math.round(matching.reduce((sum, d) => sum + (Number(d.doseMg) || 0), 0) * 100) / 100;
    const totalPills = Math.round((totalMg / strength) * 100) / 100;

    const byMg = new Map();
    for (const d of matching) {
      const mg = Math.round((Number(d.doseMg) || 0) * 100) / 100;
      if (mg <= 0) continue;
      if (!byMg.has(mg)) byMg.set(mg, 0);
      byMg.set(mg, byMg.get(mg) + 1);
    }

    const breakdown = [...byMg.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([doseMg, count]) => {
        const subMg = Math.round(doseMg * count * 100) / 100;
        const pills = Math.round((subMg / strength) * 100) / 100;
        return {
          doseMg,
          doseLabel: formatMg(doseMg),
          count,
          totalMg: subMg,
          pills
        };
      });

    const rawStart = options.startingPills;
    const startingPills =
      rawStart !== "" && rawStart != null && Number.isFinite(Number(rawStart)) && Number(rawStart) >= 0
        ? Math.round(Number(rawStart) * 100) / 100
        : null;
    const remainingPills =
      startingPills != null ? Math.round((startingPills - totalPills) * 100) / 100 : null;

    return {
      ...range,
      pillStrengthMg: strength,
      doseCount: matching.length,
      totalMg,
      totalPills,
      breakdown,
      startingPills,
      remainingPills
    };
  }

  const api = {
    QUICK_DOSES,
    PILL_STRENGTH_MG,
    SIDE_EFFECTS,
    EFFECT_PHASES,
    CHECKIN_CONTEXT_FACTORS,
    BP_CONTEXTS,
    BP_ARMS,
    DAY_NAMES,
    severityLabel,
    formatMg,
    formatPillCount,
    formatHoursCompact,
    formatDurationMinutes,
    formatTime,
    formatDate,
    formatShortDate,
    formatDateTime,
    formatIsoLocal,
    toDatetimeLocalValue,
    toDateInputValue,
    parseLocalDateRange,
    startOfWeekMonday,
    isSameLocalDay,
    computeDoseSpacing,
    findSpacingConflict,
    classifyBP,
    computeWeeklyBpStatus,
    computeDoseInsights,
    computeReportSummary,
    computePillTally,
    generateCsv,
    buildPostDoseIcs,
    normalizeBpDays,
    toggleBpDay,
    buildWeeklyBpIcs,
    renderBpChartSvg,
    computeDoseDurationCurves,
    computeDetailedDoseProfiles,
    renderSymptomComparisonSvg,
    renderDoseDurationChartSvg
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.DexClinical = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
