// Workout Tracker App — Main Logic (Zero-Dependency Offline-First)
(function () {
  const DATA = window.WORKOUT_DATA;
  const STORAGE_KEYS = {
    PROGRAM: "wt_active_program",
    DAY: "wt_active_day",
    DRAFT: "wt_session_draft",
    HISTORY: "wt_workout_history",
    LAST_LOGS: "wt_last_exercise_logs",
    AUTO_REST: "wt_auto_rest"
  };

  // Generated JPGs available in assets/exercises/ (remaining exercises use custom SVGs)
  const JPG_SLUGS = new Set([
    "seated-dumbbell-bicep-curl",
    "seated-hammer-curl",
    "dumbbell-crunch",
    "seated-dumbbell-lateral-raise",
    "lying-dumbbell-triceps-extension"
  ]);

  function getExerciseImage(slug) {
    return JPG_SLUGS.has(slug)
      ? `./assets/exercises/${slug}.jpg`
      : `./assets/exercises/${slug}.svg`;
  }

  // App State
  let state = {
    programId: localStorage.getItem(STORAGE_KEYS.PROGRAM) || "4day",
    dayId: localStorage.getItem(STORAGE_KEYS.DAY) || null,
    activeTab: "workout",
    autoRest: localStorage.getItem(STORAGE_KEYS.AUTO_REST) !== "false",
    drafts: loadJSON(STORAGE_KEYS.DRAFT, {}),
    history: loadJSON(STORAGE_KEYS.HISTORY, []),
    lastLogs: loadJSON(STORAGE_KEYS.LAST_LOGS, {}),
    // Workout Stopwatch
    workoutRunning: false,
    workoutSeconds: 0,
    workoutInterval: null,
    // Rest Timer
    restTotal: 90,
    restRemaining: 90,
    restRunning: false,
    restInterval: null,
    restExerciseName: ""
  };

  // Helpers
  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {
      console.warn("Storage save failed:", e);
    }
  }

  function formatMMSS(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2600);
  }

  // Web Audio API Sound Effects (100% Offline)
  let audioCtx = null;
  function getAudioCtx() {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) audioCtx = new Ctx();
    }
    if (audioCtx && audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playTone(freq, duration = 0.12, type = "sine", gainVal = 0.16) {
    try {
      const ctx = getAudioCtx();
      if (!ctx) return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, ctx.currentTime);
      gain.gain.setValueAtTime(gainVal, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch {}
  }

  function playSetDoneSound() {
    playTone(587.33, 0.09, "triangle", 0.14);
    setTimeout(() => playTone(880, 0.14, "triangle", 0.16), 80);
  }

  function playRestFinishedSound() {
    playTone(659.25, 0.12, "sine", 0.18);
    setTimeout(() => playTone(880, 0.12, "sine", 0.18), 140);
    setTimeout(() => playTone(1046.5, 0.28, "sine", 0.22), 280);
    if (navigator.vibrate) navigator.vibrate([180, 80, 180]);
  }

  // Current Program & Day Accessors
  function getCurrentProgram() {
    return DATA.programs[state.programId] || DATA.programs["4day"];
  }

  function getCurrentDay() {
    const prog = getCurrentProgram();
    let day = prog.days.find((d) => d.id === state.dayId);
    if (!day) {
      day = prog.days[0];
      state.dayId = day.id;
      localStorage.setItem(STORAGE_KEYS.DAY, day.id);
    }
    return day;
  }

  // Ensure draft sets exist for a given day & exercise
  function getExerciseSets(dayId, ex) {
    if (!state.drafts[dayId]) state.drafts[dayId] = {};
    if (!state.drafts[dayId][ex.id]) {
      const prev = state.lastLogs[ex.slug];
      const sets = [];
      for (let i = 0; i < ex.defaultSets; i++) {
        const prevSet = prev && prev[i] ? prev[i] : null;
        sets.push({
          weight: prevSet ? prevSet.weight : 0,
          reps: prevSet ? prevSet.reps : ex.defaultReps,
          done: false
        });
      }
      state.drafts[dayId][ex.id] = sets;
      saveJSON(STORAGE_KEYS.DRAFT, state.drafts);
    }
    return state.drafts[dayId][ex.id];
  }

  function getDayStats(day) {
    let totalSets = 0;
    let doneSets = 0;
    let totalReps = 0;
    let totalVolume = 0;

    day.exercises.forEach((ex) => {
      const sets = getExerciseSets(day.id, ex);
      totalSets += sets.length;
      sets.forEach((s) => {
        if (s.done) {
          doneSets++;
          const r = Number(s.reps) || 0;
          const w = Number(s.weight) || 0;
          totalReps += r;
          totalVolume += r * w;
        }
      });
    });

    return { totalSets, doneSets, totalReps, totalVolume };
  }

  // Workout Stopwatch
  function startWorkoutTimer() {
    if (state.workoutRunning) return;
    state.workoutRunning = true;
    state.workoutInterval = setInterval(() => {
      state.workoutSeconds++;
      document.getElementById("statDuration").textContent = formatMMSS(state.workoutSeconds);
    }, 1000);
    updateWorkoutTimerBtn();
  }

  function pauseWorkoutTimer() {
    state.workoutRunning = false;
    clearInterval(state.workoutInterval);
    updateWorkoutTimerBtn();
  }

  function updateWorkoutTimerBtn() {
    const btn = document.getElementById("toggleWorkoutTimerBtn");
    btn.textContent = state.workoutRunning ? "⏸ พักเวลา" : (state.workoutSeconds > 0 ? "▶ จับเวลาต่อ" : "▶ เริ่มจับเวลา");
  }

  // Rest Timer
  const RING_CIRCUMFERENCE = 2 * Math.PI * 22; // 138.23

  function startRestTimer(seconds, exerciseName = "") {
    clearInterval(state.restInterval);
    state.restTotal = Math.max(5, seconds);
    state.restRemaining = state.restTotal;
    state.restRunning = true;
    state.restExerciseName = exerciseName || "พักระหว่างเซ็ต";

    const bar = document.getElementById("restTimerBar");
    bar.classList.add("visible");
    bar.classList.remove("finished");

    updateRestTimerUI();

    state.restInterval = setInterval(() => {
      if (!state.restRunning) return;
      state.restRemaining--;
      if (state.restRemaining > 0 && state.restRemaining <= 3) {
        playTone(520, 0.08, "sine", 0.14);
      }
      if (state.restRemaining <= 0) {
        state.restRemaining = 0;
        state.restRunning = false;
        clearInterval(state.restInterval);
        bar.classList.add("finished");
        playRestFinishedSound();
        showToast("🔔 หมดเวลาพักแล้ว! ลุยเซ็ตต่อไปเลย");
      }
      updateRestTimerUI();
    }, 1000);
  }

  function updateRestTimerUI() {
    const digits = document.getElementById("restTimerDigits");
    const title = document.getElementById("restTimerTitle");
    const sub = document.getElementById("restTimerExercise");
    const ring = document.getElementById("timerRingFg");
    const pauseBtn = document.getElementById("restPauseBtn");

    digits.textContent = formatMMSS(state.restRemaining);
    sub.textContent = state.restExerciseName;

    const ratio = state.restTotal > 0 ? state.restRemaining / state.restTotal : 0;
    ring.style.strokeDashoffset = RING_CIRCUMFERENCE * (1 - ratio);

    if (state.restRemaining <= 0) {
      title.textContent = "ครบเวลาพักแล้ว! พร้อมลุยต่อ";
      pauseBtn.textContent = "เริ่มใหม่";
    } else if (state.restRunning) {
      title.textContent = "กำลังพักระหว่างเซ็ต";
      pauseBtn.textContent = "หยุดชั่วคราว";
    } else {
      title.textContent = "หยุดพักเวลาชั่วคราว";
      pauseBtn.textContent = "นับต่อ";
    }
  }

  function adjustRestTimer(delta) {
    state.restRemaining = Math.max(5, state.restRemaining + delta);
    if (state.restRemaining > state.restTotal) {
      state.restTotal = state.restRemaining;
    }
    const bar = document.getElementById("restTimerBar");
    bar.classList.remove("finished");
    if (!state.restRunning) {
      startRestTimer(state.restRemaining, state.restExerciseName);
    } else {
      updateRestTimerUI();
    }
  }

  // Renderers
  function renderHeader() {
    const prog = getCurrentProgram();
    document.getElementById("programSubtitle").textContent = `${prog.frequency} • ${prog.split}`;
    document.getElementById("openSheetLink").href = DATA.sheetUrl;

    document.querySelectorAll(".program-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.program === state.programId);
    });
  }

  function renderDayTabs() {
    const prog = getCurrentProgram();
    const activeDay = getCurrentDay();
    const container = document.getElementById("dayTabs");

    container.innerHTML = prog.days
      .map((day) => {
        const stats = getDayStats(day);
        const isDone = stats.totalSets > 0 && stats.doneSets === stats.totalSets;
        return `
          <button class="day-pill ${day.id === activeDay.id ? "active" : ""}"
                  style="--day-color: ${day.color}"
                  data-day-id="${day.id}">
            <div class="day-pill-top">
              <span>${day.dayLabel}</span>
              <span class="day-pill-progress ${isDone ? "done" : ""}">
                ${isDone ? "✓ ครบ" : `${stats.doneSets}/${stats.totalSets}`}
              </span>
            </div>
            <div class="day-pill-title">${day.title}</div>
          </button>
        `;
      })
      .join("");

    container.querySelectorAll(".day-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.dayId = btn.dataset.dayId;
        localStorage.setItem(STORAGE_KEYS.DAY, state.dayId);
        renderWorkoutView();
      });
    });
  }

  function renderSessionStats() {
    const day = getCurrentDay();
    const stats = getDayStats(day);
    const pct = stats.totalSets > 0 ? Math.round((stats.doneSets / stats.totalSets) * 100) : 0;

    document.getElementById("sessionDayTitle").textContent = `${day.dayLabel} — ${day.title}`;
    document.getElementById("sessionDaySub").textContent = day.subtitle;
    document.getElementById("statDuration").textContent = formatMMSS(state.workoutSeconds);
    document.getElementById("statSets").textContent = `${stats.doneSets} / ${stats.totalSets}`;
    document.getElementById("statVolume").textContent = `${stats.totalVolume.toLocaleString()} kg`;
    document.getElementById("sessionProgressFill").style.width = `${pct}%`;
    document.getElementById("autoRestToggle").checked = state.autoRest;
  }

  function renderExercises() {
    const day = getCurrentDay();
    const container = document.getElementById("exerciseList");

    container.innerHTML = day.exercises
      .map((ex) => {
        const sets = getExerciseSets(day.id, ex);
        const doneCount = sets.filter((s) => s.done).length;
        const allDone = sets.length > 0 && doneCount === sets.length;
        const prev = state.lastLogs[ex.slug];
        const prevSummary = prev && prev.length
          ? `ครั้งก่อน: ${prev.map((s) => `${s.weight}kg×${s.reps}`).join(" | ")}`
          : "ยังไม่มีประวัติท่านี้ — บันทึกน้ำหนักและจำนวนครั้งได้เลย";

        const imgSrc = getExerciseImage(ex.slug);

        const setRowsHtml = sets
          .map(
            (s, idx) => `
            <div class="set-row ${s.done ? "completed" : ""}" data-ex-id="${ex.id}" data-set-idx="${idx}">
              <div class="set-num">${idx + 1}</div>
              <div class="stepper-input">
                <button class="stepper-btn" data-action="w-dec" aria-label="ลดน้ำหนัก">−</button>
                <input class="stepper-field" type="number" inputmode="decimal" step="0.5" min="0" value="${s.weight}" data-field="weight" aria-label="น้ำหนัก กก." />
                <button class="stepper-btn" data-action="w-inc" aria-label="เพิ่มน้ำหนัก">+</button>
              </div>
              <div class="stepper-input">
                <button class="stepper-btn" data-action="r-dec" aria-label="ลดจำนวนครั้ง">−</button>
                <input class="stepper-field" type="number" inputmode="numeric" step="1" min="0" value="${s.reps}" data-field="reps" aria-label="จำนวนครั้ง" />
                <button class="stepper-btn" data-action="r-inc" aria-label="เพิ่มจำนวนครั้ง">+</button>
              </div>
              <button class="done-check-btn" data-action="toggle-done" title="ติ๊กจบเซ็ตนี้">
                ${s.done ? "✓" : "○"}
              </button>
            </div>
          `
          )
          .join("");

        return `
          <article class="exercise-card ${allDone ? "all-done" : ""}" data-ex-card="${ex.id}">
            <div class="exercise-header">
              <div class="exercise-thumb-wrap" data-open-modal="${ex.id}" title="กดดูภาพใหญ่และเทคนิคการเล่น">
                <img class="exercise-thumb" src="${imgSrc}" alt="${ex.name}" loading="lazy" />
                <span class="thumb-zoom-badge">🔍 ดูวิธีเล่น</span>
              </div>
              <div class="exercise-meta">
                <div class="exercise-title-row">
                  <div class="exercise-name">
                    <span class="exercise-order">${ex.order}</span>${ex.name}
                  </div>
                </div>
                <div class="exercise-badges">
                  <span class="badge badge-muscle">🎯 ${ex.muscle}</span>
                  <span class="badge badge-target">🔁 ${ex.setsText} เซ็ต × ${ex.repsText}</span>
                  <span class="badge">🪑 ${ex.equipment}</span>
                </div>
                ${ex.tip ? `<div class="exercise-tip-bar">💡 ${ex.tip}</div>` : ""}
              </div>
            </div>

            <div class="exercise-actions-row">
              <div style="display:flex; gap:6px; flex-wrap:wrap;">
                <button class="mini-action-btn rest-trigger" data-start-rest="${ex.defaultRestSec}" data-ex-name="${ex.name}">
                  ⏱️ จับเวลาพัก (${ex.restText})
                </button>
                <button class="mini-action-btn" data-open-modal="${ex.id}">
                  📖 เทคนิคการเล่น
                </button>
              </div>
              ${
                ex.refUrl
                  ? `<a class="mini-action-btn" href="${ex.refUrl}" target="_blank" rel="noopener noreferrer">🔗 คู่มือต้นฉบับ</a>`
                  : ""
              }
            </div>

            <div class="sets-section">
              <div class="prev-hint">${prevSummary}</div>
              <div class="sets-header">
                <span>เซ็ต</span>
                <span>น้ำหนัก (กก.)</span>
                <span>จำนวน (Rep)</span>
                <span>เสร็จ</span>
              </div>
              ${setRowsHtml}
              <div class="sets-footer">
                <button class="set-mod-btn" data-add-set="${ex.id}">+ เพิ่มเซ็ต</button>
                <span style="font-size:0.75rem; color:var(--text-muted);">${doneCount} / ${sets.length} เซ็ตเสร็จแล้ว</span>
                ${
                  sets.length > 1
                    ? `<button class="set-mod-btn" data-remove-set="${ex.id}">− ลบเซ็ต</button>`
                    : `<span></span>`
                }
              </div>
            </div>
          </article>
        `;
      })
      .join("");

    bindExerciseEvents();
  }

  function bindExerciseEvents() {
    const day = getCurrentDay();
    const container = document.getElementById("exerciseList");

    // Open exercise detail modal
    container.querySelectorAll("[data-open-modal]").forEach((el) => {
      el.addEventListener("click", () => {
        const ex = day.exercises.find((e) => e.id === el.dataset.openModal);
        if (ex) openExerciseModal(ex);
      });
    });

    // Quick rest timer trigger
    container.querySelectorAll("[data-start-rest]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sec = Number(btn.dataset.startRest) || 75;
        startRestTimer(sec, btn.dataset.exName);
      });
    });

    // Add / remove sets
    container.querySelectorAll("[data-add-set]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ex = day.exercises.find((e) => e.id === btn.dataset.addSet);
        if (!ex) return;
        const sets = getExerciseSets(day.id, ex);
        const last = sets[sets.length - 1] || { weight: 0, reps: ex.defaultReps };
        sets.push({ weight: last.weight, reps: last.reps, done: false });
        saveJSON(STORAGE_KEYS.DRAFT, state.drafts);
        renderWorkoutView();
      });
    });

    container.querySelectorAll("[data-remove-set]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ex = day.exercises.find((e) => e.id === btn.dataset.removeSet);
        if (!ex) return;
        const sets = getExerciseSets(day.id, ex);
        if (sets.length > 1) {
          sets.pop();
          saveJSON(STORAGE_KEYS.DRAFT, state.drafts);
          renderWorkoutView();
        }
      });
    });

    // Set row interactions
    container.querySelectorAll(".set-row").forEach((row) => {
      const exId = row.dataset.exId;
      const idx = Number(row.dataset.setIdx);
      const ex = day.exercises.find((e) => e.id === exId);
      const sets = getExerciseSets(day.id, ex);
      const setObj = sets[idx];

      row.querySelectorAll(".stepper-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const act = btn.dataset.action;
          if (act === "w-inc") setObj.weight = Math.round((Number(setObj.weight) + 1) * 10) / 10;
          if (act === "w-dec") setObj.weight = Math.max(0, Math.round((Number(setObj.weight) - 1) * 10) / 10);
          if (act === "r-inc") setObj.reps = (Number(setObj.reps) || 0) + 1;
          if (act === "r-dec") setObj.reps = Math.max(0, (Number(setObj.reps) || 0) - 1);
          saveJSON(STORAGE_KEYS.DRAFT, state.drafts);
          row.querySelector('[data-field="weight"]').value = setObj.weight;
          row.querySelector('[data-field="reps"]').value = setObj.reps;
          renderSessionStats();
        });
      });

      row.querySelectorAll(".stepper-field").forEach((inp) => {
        inp.addEventListener("change", () => {
          const val = Math.max(0, Number(inp.value) || 0);
          setObj[inp.dataset.field] = val;
          inp.value = val;
          saveJSON(STORAGE_KEYS.DRAFT, state.drafts);
          renderSessionStats();
        });
      });

      row.querySelector('[data-action="toggle-done"]').addEventListener("click", () => {
        setObj.done = !setObj.done;
        saveJSON(STORAGE_KEYS.DRAFT, state.drafts);
        if (setObj.done) {
          playSetDoneSound();
          if (!state.workoutRunning) startWorkoutTimer();
          if (state.autoRest) {
            startRestTimer(ex.defaultRestSec, `${ex.name} (เซ็ต ${idx + 1})`);
          }
        }
        renderWorkoutView();
      });
    });
  }

  function renderWorkoutView() {
    renderHeader();
    renderDayTabs();
    renderSessionStats();
    renderExercises();
  }

  // Exercise Detail Modal
  function openExerciseModal(ex) {
    document.getElementById("modalExTitle").textContent = `${ex.order}. ${ex.name}`;
    const imgSrc = getExerciseImage(ex.slug);
    document.getElementById("modalExBody").innerHTML = `
      <img class="modal-img" src="${imgSrc}" alt="${ex.name}" />
      <div class="exercise-badges" style="margin-bottom: 14px;">
        <span class="badge badge-muscle">🎯 ${ex.muscle}</span>
        <span class="badge badge-target">🔁 ${ex.setsText} เซ็ต × ${ex.repsText}</span>
        <span class="badge">⏱️ พัก ${ex.restText}</span>
      </div>
      <div class="detail-section">
        <div class="detail-label">อุปกรณ์และระดับม้านั่ง</div>
        <div class="detail-text">${ex.equipment}</div>
      </div>
      <div class="detail-section">
        <div class="detail-label">วิธีการฝึกและข้อควรระวัง</div>
        <div class="detail-text">${ex.technique}</div>
      </div>
      ${
        ex.tip
          ? `<div class="detail-section">
               <div class="detail-label">ทริคจำง่าย</div>
               <div class="detail-text">💡 ${ex.tip}</div>
             </div>`
          : ""
      }
      <div style="display:flex; gap:10px; margin-top:16px; flex-wrap:wrap;">
        <button class="btn-primary" id="modalStartRestBtn">⏱️ จับเวลาพัก (${ex.defaultRestSec} วิ)</button>
        ${
          ex.refUrl
            ? `<a class="btn-secondary" href="${ex.refUrl}" target="_blank" rel="noopener noreferrer">🔗 เปิดลิงก์ ${ex.refLabel}</a>`
            : ""
        }
      </div>
    `;
    document.getElementById("modalStartRestBtn").addEventListener("click", () => {
      closeExerciseModal();
      startRestTimer(ex.defaultRestSec, ex.name);
    });
    document.getElementById("exerciseModal").classList.add("open");
  }

  function closeExerciseModal() {
    document.getElementById("exerciseModal").classList.remove("open");
  }

  // Finish Workout
  function finishWorkout() {
    const prog = getCurrentProgram();
    const day = getCurrentDay();
    const stats = getDayStats(day);

    if (stats.doneSets === 0) {
      showToast("กรุณาติ๊ก ✓ เซ็ตที่เล่นเสร็จอย่างน้อย 1 เซ็ตก่อนจบการฝึกครับ");
      return;
    }

    const exerciseLogs = [];
    day.exercises.forEach((ex) => {
      const sets = getExerciseSets(day.id, ex);
      const completedSets = sets.filter((s) => s.done);
      if (completedSets.length > 0) {
        exerciseLogs.push({
          slug: ex.slug,
          name: ex.name,
          muscle: ex.muscle,
          sets: completedSets.map((s) => ({ weight: Number(s.weight) || 0, reps: Number(s.reps) || 0 }))
        });
        // Update last logs memory for this exercise
        state.lastLogs[ex.slug] = sets.map((s) => ({
          weight: Number(s.weight) || 0,
          reps: Number(s.reps) || 0
        }));
      }
    });

    const record = {
      id: Date.now(),
      date: new Date().toISOString(),
      programId: prog.id,
      programName: prog.shortName,
      dayId: day.id,
      dayLabel: `${day.dayLabel} — ${day.title}`,
      durationSec: state.workoutSeconds,
      doneSets: stats.doneSets,
      totalReps: stats.totalReps,
      totalVolume: stats.totalVolume,
      exercises: exerciseLogs
    };

    state.history.unshift(record);
    saveJSON(STORAGE_KEYS.HISTORY, state.history);
    saveJSON(STORAGE_KEYS.LAST_LOGS, state.lastLogs);

    // Reset current day's done checkboxes (keeping weights & reps)
    day.exercises.forEach((ex) => {
      const sets = getExerciseSets(day.id, ex);
      sets.forEach((s) => (s.done = false));
    });
    saveJSON(STORAGE_KEYS.DRAFT, state.drafts);

    pauseWorkoutTimer();
    state.workoutSeconds = 0;
    updateWorkoutTimerBtn();

    playRestFinishedSound();
    showToast(`🎉 บันทึกการฝึกสำเร็จ! (${stats.doneSets} เซ็ต • ${stats.totalVolume.toLocaleString()} kg)`);
    renderWorkoutView();
    switchTab("history");
  }

  // History View
  function renderHistoryView() {
    const totalWorkouts = state.history.length;
    const totalSets = state.history.reduce((acc, h) => acc + (h.doneSets || 0), 0);
    const totalVol = state.history.reduce((acc, h) => acc + (h.totalVolume || 0), 0);

    document.getElementById("histTotalWorkouts").textContent = `${totalWorkouts} ครั้ง`;
    document.getElementById("histTotalSets").textContent = `${totalSets} เซ็ต`;
    document.getElementById("histTotalVolume").textContent = `${totalVol.toLocaleString()} kg`;

    const list = document.getElementById("historyList");
    if (!state.history.length) {
      list.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">📋</div>
          <div>ยังไม่มีประวัติการฝึก</div>
          <div style="font-size:0.8rem; margin-top:4px;">เมื่อฝึกเสร็จและกดปุ่ม "✓ จบการฝึก" ข้อมูลจะมาแสดงที่นี่ครับ</div>
        </div>
      `;
      return;
    }

    list.innerHTML = state.history
      .map((h) => {
        const d = new Date(h.date);
        const dateStr = d.toLocaleDateString("th-TH", {
          year: "numeric",
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit"
        });
        const exHtml = (h.exercises || [])
          .map(
            (ex) => `
            <div class="history-ex-item">
              <span>${ex.name}</span>
              <span style="color:var(--accent); font-weight:600;">
                ${ex.sets.map((s) => `${s.weight}kg×${s.reps}`).join(", ")}
              </span>
            </div>
          `
          )
          .join("");

        return `
          <div class="history-card">
            <div class="history-card-top">
              <div>
                <div style="font-weight:700; font-size:0.95rem;">${h.dayLabel}</div>
                <div style="font-size:0.76rem; color:var(--text-muted);">${h.programName} • ${dateStr}</div>
              </div>
              <button class="set-mod-btn" data-del-hist="${h.id}" title="ลบรายการนี้">🗑️</button>
            </div>
            <div class="history-meta-row">
              <span>⏱️ ${formatMMSS(h.durationSec || 0)}</span>
              <span>✅ ${h.doneSets} เซ็ต</span>
              <span>🔁 ${h.totalReps} ครั้ง</span>
              <span>🏋️ ${(h.totalVolume || 0).toLocaleString()} kg</span>
            </div>
            <div class="history-details">${exHtml}</div>
          </div>
        `;
      })
      .join("");

    list.querySelectorAll("[data-del-hist]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = Number(btn.dataset.delHist);
        if (confirm("ต้องการลบประวัติการฝึกครั้งนี้ใช่ไหมครับ?")) {
          state.history = state.history.filter((h) => h.id !== id);
          saveJSON(STORAGE_KEYS.HISTORY, state.history);
          renderHistoryView();
          showToast("ลบประวัติเรียบร้อยแล้ว");
        }
      });
    });
  }

  // Guide View
  function renderGuideView() {
    const g = DATA.benchSafetyGuide;
    const p3 = DATA.programs["3day"];
    const p4 = DATA.programs["4day"];

    document.getElementById("guideContent").innerHTML = `
      <div class="history-card" style="border-color: rgba(239,68,68,0.4); background: rgba(239,68,68,0.08);">
        <div style="font-weight:700; color:#fca5a5; margin-bottom:6px;">⚠️ ${g.title}</div>
        <div style="font-size:0.86rem; color:#fecaca; line-height:1.6;">${g.warning}</div>
      </div>

      <div class="history-card">
        <div style="font-weight:700; margin-bottom:10px;">🪑 ระดับพนักพิงม้านั่งที่แนะนำ (ระดับ 2–5)</div>
        ${g.levels
          .map(
            (l) => `
            <div style="margin-bottom:10px; padding-bottom:10px; border-bottom:1px solid var(--border);">
              <div style="font-weight:700; color:var(--accent); font-size:0.88rem;">${l.level}</div>
              <div style="font-size:0.84rem; color:#cbd5e1; margin-top:2px;">${l.usage}</div>
            </div>
          `
          )
          .join("")}
      </div>

      <div class="history-card">
        <div style="font-weight:700; margin-bottom:8px;">📌 หมายเหตุวันพัก (Rest Days)</div>
        <div style="font-size:0.84rem; color:#cbd5e1; margin-bottom:8px;">
          <strong>โปรแกรม 4 วัน:</strong> ${p4.restNote}
        </div>
        <div style="font-size:0.84rem; color:#cbd5e1;">
          <strong>โปรแกรม 3 วัน:</strong> ${p3.restNote}
        </div>
      </div>
    `;
  }

  // Export CSV / JSON
  function exportCSV() {
    if (!state.history.length) {
      showToast("ยังไม่มีประวัติให้ส่งออกครับ");
      return;
    }
    const rows = [["วันที่", "โปรแกรม", "วันฝึก", "ท่าออกกำลังกาย", "เซ็ตที่", "น้ำหนัก (กก.)", "จำนวนครั้ง (Rep)", "ปริมาณ (kg)"]];
    state.history.forEach((h) => {
      const d = new Date(h.date).toLocaleString("th-TH");
      (h.exercises || []).forEach((ex) => {
        ex.sets.forEach((s, idx) => {
          rows.push([d, h.programName, h.dayLabel, ex.name, idx + 1, s.weight, s.reps, s.weight * s.reps]);
        });
      });
    });

    const csv = "\uFEFF" + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\r\n");
    downloadFile(csv, `workout-history-${new Date().toISOString().slice(0, 10)}.csv`, "text/csv;charset=utf-8;");
    showToast("📥 ดาวน์โหลดไฟล์ CSV เรียบร้อยแล้ว");
  }

  function exportJSON() {
    const payload = {
      exportedAt: new Date().toISOString(),
      history: state.history,
      lastLogs: state.lastLogs
    };
    downloadFile(JSON.stringify(payload, null, 2), `workout-backup-${new Date().toISOString().slice(0, 10)}.json`, "application/json");
    showToast("💾 สำรองข้อมูล JSON เรียบร้อยแล้ว");
  }

  function downloadFile(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // Tab Navigation
  function switchTab(tab) {
    state.activeTab = tab;
    document.getElementById("viewWorkout").style.display = tab === "workout" ? "block" : "none";
    document.getElementById("viewHistory").style.display = tab === "history" ? "block" : "none";
    document.getElementById("viewGuide").style.display = tab === "guide" ? "block" : "none";

    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tab);
    });

    if (tab === "history") renderHistoryView();
    if (tab === "guide") renderGuideView();
  }

  // Init & Event Wiring
  function init() {
    // Program switcher
    document.querySelectorAll(".program-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.programId = btn.dataset.program;
        localStorage.setItem(STORAGE_KEYS.PROGRAM, state.programId);
        state.dayId = DATA.programs[state.programId].days[0].id;
        localStorage.setItem(STORAGE_KEYS.DAY, state.dayId);
        renderWorkoutView();
        showToast(`สลับเป็น ${DATA.programs[state.programId].name}`);
      });
    });

    // Bottom nav
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // Safety guide shortcut
    document.getElementById("openSafetyModalBtn").addEventListener("click", () => switchTab("guide"));

    // Workout timer controls
    document.getElementById("toggleWorkoutTimerBtn").addEventListener("click", () => {
      if (state.workoutRunning) pauseWorkoutTimer();
      else startWorkoutTimer();
    });

    document.getElementById("finishWorkoutBtn").addEventListener("click", finishWorkout);

    document.getElementById("autoRestToggle").addEventListener("change", (e) => {
      state.autoRest = e.target.checked;
      localStorage.setItem(STORAGE_KEYS.AUTO_REST, String(state.autoRest));
    });

    document.getElementById("resetDayBtn").addEventListener("click", () => {
      const day = getCurrentDay();
      if (confirm(`รีเซ็ตการติ๊กเซ็ตทั้งหมดของ ${day.dayLabel} ใช่ไหมครับ?`)) {
        delete state.drafts[day.id];
        saveJSON(STORAGE_KEYS.DRAFT, state.drafts);
        pauseWorkoutTimer();
        state.workoutSeconds = 0;
        updateWorkoutTimerBtn();
        renderWorkoutView();
        showToast("รีเซ็ตข้อมูลวันนี้เรียบร้อย");
      }
    });

    // Rest timer drawer controls
    document.getElementById("openRestTimerBtn").addEventListener("click", () => {
      const bar = document.getElementById("restTimerBar");
      if (bar.classList.contains("visible")) {
        bar.classList.remove("visible");
      } else {
        bar.classList.add("visible");
        if (!state.restRunning && state.restRemaining === 0) {
          state.restRemaining = state.restTotal;
        }
        updateRestTimerUI();
      }
    });

    document.getElementById("restMinus15Btn").addEventListener("click", () => adjustRestTimer(-15));
    document.getElementById("restPlus15Btn").addEventListener("click", () => adjustRestTimer(15));
    document.getElementById("restPauseBtn").addEventListener("click", () => {
      if (state.restRemaining <= 0) {
        startRestTimer(state.restTotal, state.restExerciseName);
      } else {
        state.restRunning = !state.restRunning;
        updateRestTimerUI();
      }
    });
    document.getElementById("restCloseBtn").addEventListener("click", () => {
      clearInterval(state.restInterval);
      state.restRunning = false;
      document.getElementById("restTimerBar").classList.remove("visible");
    });

    document.querySelectorAll(".preset-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        const sec = Number(chip.dataset.rest) || 60;
        startRestTimer(sec, "จับเวลาพักแบบกำหนดเอง");
      });
    });

    // Modal close
    document.getElementById("closeExerciseModal").addEventListener("click", closeExerciseModal);
    document.getElementById("exerciseModal").addEventListener("click", (e) => {
      if (e.target.id === "exerciseModal") closeExerciseModal();
    });

    // Export / Import
    document.getElementById("exportCsvBtn").addEventListener("click", exportCSV);
    document.getElementById("exportJsonBtn").addEventListener("click", exportJSON);
    document.getElementById("importJsonInput").addEventListener("change", (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          if (Array.isArray(parsed.history)) {
            state.history = parsed.history;
            saveJSON(STORAGE_KEYS.HISTORY, state.history);
          }
          if (parsed.lastLogs && typeof parsed.lastLogs === "object") {
            state.lastLogs = parsed.lastLogs;
            saveJSON(STORAGE_KEYS.LAST_LOGS, state.lastLogs);
          }
          renderHistoryView();
          renderWorkoutView();
          showToast("📤 นำเข้าข้อมูลสำรองสำเร็จ!");
        } catch {
          showToast("❌ ไฟล์ JSON ไม่ถูกต้อง");
        }
      };
      reader.readAsText(file);
      e.target.value = "";
    });

    renderWorkoutView();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
