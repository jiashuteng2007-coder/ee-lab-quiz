(function () {
  "use strict";

  const STORAGE_KEY = "ee_lab_quiz_stats_v1";
  const LAYOUT_KEY = "ee_lab_quiz_layout_v1";
  const SYNC_CFG_KEY = "ee_lab_quiz_sync_cfg_v1";
  const PASSCODE_KEY = "ee_lab_quiz_passcode_v1";
  const GIST_FILENAME = "ee_lab_quiz_progress.json";
  const TRANSPARENT_PIXEL = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

  const WRONG_BUCKETS = [
    { key: "all", label: "全部", match: (rec) => isInWrongBook(rec) },
    { key: "bookmarked", label: "★ 收藏", isBookmark: true, match: (rec) => rec.bookmarked === true },
    { key: "1", label: "错 1 次", match: (rec) => rec.wrongCount === 1 },
    { key: "2", label: "错 2 次", match: (rec) => rec.wrongCount === 2 },
    { key: "3", label: "错 3 次", match: (rec) => rec.wrongCount === 3 },
    { key: "4", label: "错 4 次", match: (rec) => rec.wrongCount === 4 },
    { key: "5", label: "错 5 次", match: (rec) => rec.wrongCount === 5 },
    { key: "gt5", label: "错 5 次以上", match: (rec) => rec.wrongCount > 5 }
  ];

  const KEY_CHAPTER_NUMBERS = new Set([
    "3.1", "3.2", "3.3", "3.4", "3.5", "3.6", "3.7", "3.8",
    "3.11", "3.12", "3.13", "3.14", "3.21", "3.22", "3.23"
  ]);

  function isKeyChapter(ch) {
    if (!ch || !ch.code) return false;
    const matches = String(ch.code).match(/\d+\.\d+/g);
    return Boolean(matches && matches.some((num) => KEY_CHAPTER_NUMBERS.has(num)));
  }

  // =========================================================================
  // State
  // =========================================================================

  let data = null;
  let chapterMap = new Map();
  let questionMap = new Map();
  let questionOrderMap = new Map();

  let store = loadStore();
  let serverPersistenceEnabled = false;
  let syncConfig = loadSyncConfig();
  let syncState = {
    status: syncConfig.token && syncConfig.gistId ? "idle" : "unconfigured", // "unconfigured" | "idle" | "syncing" | "ok" | "pending" | "error"
    lastError: "",
    inFlight: false,
    pendingPush: false,
    debounceTimer: null,
    lastPullAt: 0
  };
  let encryptedMode = false;
  let activeCryptoKey = null;
  let activePasscode = "";
  let cachedEncPayload = null;
  const encImgUrlCache = new Map();
  const encImgInFlight = new Map();
  let appBooted = false;
  let eventsBound = false;

  function loadLayoutPreference() {
    try {
      const saved = localStorage.getItem(LAYOUT_KEY);
      return saved === "stacked" ? "stacked" : "split";
    } catch (_) {
      return "split";
    }
  }

  function saveLayoutPreference(layout) {
    try {
      localStorage.setItem(LAYOUT_KEY, layout);
    } catch (_) {
      // ignore storage errors
    }
  }

  const ui = {
    view: "home", // "home" | "quiz" | "summary"
    activeTab: "chapters", // "chapters" | "wrong"
    selectedChapters: new Set(),
    chapterScope: "all", // "all" | "textbook" | "supplement"
    chapterOrder: "sequential", // "sequential" | "random"
    wrongBuckets: new Set(["all"]), // contains "all" OR subset of "bookmarked","1","2","3","4","5","gt5"
    wrongChapterFilter: "all",
    wrongOrder: "sequential", // "sequential" | "random" | "wrongDesc"
    summaryOrder: "sequential", // "sequential" | "random"
    quizLayout: loadLayoutPreference(), // "split" | "stacked"
    toastTimer: null
  };

  let session = null; // Active quiz round object

  // =========================================================================
  // DOM References
  // =========================================================================

  const $ = (id) => document.getElementById(id);

  const dom = {
    brandHomeBtn: $("brandHomeBtn"),
    appTitle: $("appTitle"),
    appSubtitle: $("appSubtitle"),
    headerStats: $("headerStats"),
    exportBtn: $("exportBtn"),
    importBtn: $("importBtn"),
    clearAllBtn: $("clearAllBtn"),
    importFileInput: $("importFileInput"),
    syncModalBtn: $("syncModalBtn"),
    syncDot: $("syncDot"),
    syncLabel: $("syncLabel"),

    lockView: $("lockView"),
    unlockForm: $("unlockForm"),
    unlockPasscodeInput: $("unlockPasscodeInput"),
    rememberPasscodeCheck: $("rememberPasscodeCheck"),
    unlockError: $("unlockError"),
    unlockStatus: $("unlockStatus"),
    unlockBtn: $("unlockBtn"),

    dataErrorView: $("dataErrorView"),
    homeView: $("homeView"),
    quizView: $("quizView"),
    summaryView: $("summaryView"),

    tabChapters: $("tabChapters"),
    tabWrong: $("tabWrong"),
    tabChaptersBadge: $("tabChaptersBadge"),
    tabWrongBadge: $("tabWrongBadge"),
    panelChapters: $("panelChapters"),
    panelWrong: $("panelWrong"),

    selectAllChaptersBtn: $("selectAllChaptersBtn"),
    clearChaptersBtn: $("clearChaptersBtn"),
    selectKeyChaptersBtn: $("selectKeyChaptersBtn"),
    selectWrongChaptersBtn: $("selectWrongChaptersBtn"),
    scopeControl: $("scopeControl"),
    orderControl: $("orderControl"),
    chapterCtaSummary: $("chapterCtaSummary"),
    startChapterQuizBtn: $("startChapterQuizBtn"),
    chapterGrid: $("chapterGrid"),

    wrongCountChips: $("wrongCountChips"),
    wrongChapterSelect: $("wrongChapterSelect"),
    wrongOrderControl: $("wrongOrderControl"),
    wrongCtaSummary: $("wrongCtaSummary"),
    startWrongQuizBtn: $("startWrongQuizBtn"),
    clearAllWrongBtn: $("clearAllWrongBtn"),
    wrongListSubtitle: $("wrongListSubtitle"),
    wrongListBody: $("wrongListBody"),

    backHomeBtn: $("backHomeBtn"),
    quizModePill: $("quizModePill"),
    quizOrderToggleBtn: $("quizOrderToggleBtn"),
    quizLayoutToggleBtn: $("quizLayoutToggleBtn"),
    quizProgressText: $("quizProgressText"),
    quizAccuracyText: $("quizAccuracyText"),
    openSheetBtn: $("openSheetBtn"),
    quizProgressBar: $("quizProgressBar"),
    questionCard: $("questionCard"),
    questionMeta: $("questionMeta"),
    bookmarkToggleBtn: $("bookmarkToggleBtn"),
    questionStem: $("questionStem"),
    questionFigures: $("questionFigures"),
    printErrorBar: $("printErrorBar"),
    revealPrintErrorBtn: $("revealPrintErrorBtn"),
    optionsList: $("optionsList"),
    answerPanel: $("answerPanel"),
    answerPlaceholder: $("answerPlaceholder"),
    feedbackWrap: $("feedbackWrap"),
    feedbackBanner: $("feedbackBanner"),
    explanationCard: $("explanationCard"),
    explanationBadges: $("explanationBadges"),
    explanationBody: $("explanationBody"),
    prevQuestionBtn: $("prevQuestionBtn"),
    mobileSheetBtn: $("mobileSheetBtn"),
    nextQuestionBtn: $("nextQuestionBtn"),
    quickNextQuestionBtn: $("quickNextQuestionBtn"),
    quizWorkspace: $("quizWorkspace"),

    summaryModePill: $("summaryModePill"),
    summarySubtitle: $("summarySubtitle"),
    summaryAccuracyBadge: $("summaryAccuracyBadge"),
    summaryAccuracyNum: $("summaryAccuracyNum"),
    summaryMetrics: $("summaryMetrics"),
    summaryOrderControl: $("summaryOrderControl"),
    retryWrongRoundBtn: $("retryWrongRoundBtn"),
    retrySameRoundBtn: $("retrySameRoundBtn"),
    summaryHomeBtn: $("summaryHomeBtn"),
    summaryWrongCard: $("summaryWrongCard"),
    summaryWrongList: $("summaryWrongList"),

    footerStatus: $("footerStatus"),

    sheetModal: $("sheetModal"),
    closeSheetBtn: $("closeSheetBtn"),
    sheetGrid: $("sheetGrid"),

    lightboxModal: $("lightboxModal"),
    lightboxCaption: $("lightboxCaption"),
    lightboxZoomBtn: $("lightboxZoomBtn"),
    closeLightboxBtn: $("closeLightboxBtn"),
    lightboxStage: $("lightboxStage"),
    lightboxImg: $("lightboxImg"),

    syncModal: $("syncModal"),
    closeSyncModalBtn: $("closeSyncModalBtn"),
    syncStatusBox: $("syncStatusBox"),
    syncStatusTitle: $("syncStatusTitle"),
    syncStatusDetail: $("syncStatusDetail"),
    syncNowBtn: $("syncNowBtn"),
    syncTokenInput: $("syncTokenInput"),
    toggleTokenVisBtn: $("toggleTokenVisBtn"),
    syncGistIdInput: $("syncGistIdInput"),
    saveSyncBtn: $("saveSyncBtn"),
    createGistBtn: $("createGistBtn"),
    disconnectSyncBtn: $("disconnectSyncBtn"),
    pairSection: $("pairSection"),
    pairPasscodeRow: $("pairPasscodeRow"),
    pairIncludePasscode: $("pairIncludePasscode"),
    generatePairQrBtn: $("generatePairQrBtn"),
    copyPairLinkBtn: $("copyPairLinkBtn"),
    pairQrBox: $("pairQrBox"),
    pairQrCanvas: $("pairQrCanvas"),
    modalExportBtn: $("modalExportBtn"),
    modalImportBtn: $("modalImportBtn"),
    modalClearAllBtn: $("modalClearAllBtn"),
    lockAppBtn: $("lockAppBtn"),

    toast: $("toast")
  };

  // =========================================================================
  // Persistence, Smart Merge & Cloud Sync (localStorage + server.py + GitHub Gist)
  // =========================================================================

  function createEmptyStore() {
    return {
      version: 1,
      updatedAt: 0,
      clearedAllAt: 0,
      clearedWrongAt: 0,
      records: {},
      chapterRuns: {},
      prefs: {
        selectedChapters: [],
        scope: "all",
        order: "sequential",
        wrongOrder: "sequential"
      }
    };
  }

  function normalizeChapterRuns(raw) {
    const out = {};
    if (!raw || typeof raw !== "object") return out;
    Object.keys(raw).forEach((cid) => {
      const n = Math.max(0, Math.floor(Number(raw[cid]) || 0));
      if (n > 0) out[cid] = n;
    });
    return out;
  }

  function normalizeRecord(rec) {
    if (!rec || typeof rec !== "object") {
      return {
        attemptCount: 0,
        correctCount: 0,
        wrongCount: 0,
        lastWrongAt: 0,
        lastAttemptAt: 0,
        bookmarked: false,
        bookmarkedAt: null,
        wrongClearedAt: 0,
        updatedAt: 0
      };
    }
    const isBookmarked = Boolean(rec.bookmarked);
    const lastAttemptAt = Math.max(0, Number(rec.lastAttemptAt) || 0);
    const lastWrongAt = Math.max(0, Number(rec.lastWrongAt) || 0);
    const bookmarkedAt = isBookmarked && rec.bookmarkedAt ? Math.max(0, Number(rec.bookmarkedAt) || 0) : null;
    const wrongClearedAt = Math.max(0, Number(rec.wrongClearedAt) || 0);
    const updatedAt = Math.max(
      Number(rec.updatedAt) || 0,
      lastAttemptAt,
      lastWrongAt,
      bookmarkedAt || 0,
      wrongClearedAt
    );
    return {
      attemptCount: Math.max(0, Number(rec.attemptCount) || 0),
      correctCount: Math.max(0, Number(rec.correctCount) || 0),
      wrongCount: Math.max(0, Number(rec.wrongCount) || 0),
      lastWrongAt,
      lastAttemptAt,
      bookmarked: isBookmarked,
      bookmarkedAt,
      wrongClearedAt,
      updatedAt
    };
  }

  function normalizeStore(parsed) {
    if (!parsed || typeof parsed !== "object") return createEmptyStore();
    const prefs = parsed.prefs && typeof parsed.prefs === "object" ? parsed.prefs : {};
    const records = {};
    if (parsed.records && typeof parsed.records === "object") {
      Object.keys(parsed.records).forEach((qid) => {
        if (parsed.records[qid] && typeof parsed.records[qid] === "object") {
          records[qid] = normalizeRecord(parsed.records[qid]);
        }
      });
    }
    return {
      version: 1,
      updatedAt: Math.max(0, Number(parsed.updatedAt) || 0),
      clearedAllAt: Math.max(0, Number(parsed.clearedAllAt) || 0),
      clearedWrongAt: Math.max(0, Number(parsed.clearedWrongAt) || 0),
      records,
      chapterRuns: normalizeChapterRuns(parsed.chapterRuns),
      prefs: {
        selectedChapters: Array.isArray(prefs.selectedChapters) ? prefs.selectedChapters : [],
        scope: ["all", "textbook", "supplement"].includes(prefs.scope) ? prefs.scope : "all",
        order: ["sequential", "random"].includes(prefs.order) ? prefs.order : "sequential",
        wrongOrder: ["sequential", "random", "wrongDesc"].includes(prefs.wrongOrder)
          ? prefs.wrongOrder
          : "sequential"
      }
    };
  }

  function recordTimestamp(rec) {
    if (!rec) return 0;
    return Math.max(
      Number(rec.updatedAt) || 0,
      Number(rec.lastAttemptAt) || 0,
      Number(rec.lastWrongAt) || 0,
      Number(rec.bookmarkedAt) || 0,
      Number(rec.wrongClearedAt) || 0
    );
  }

  function mergeSingleRecord(a, b, clearedWrongAt) {
    if (!a) return normalizeRecord(b);
    if (!b) return normalizeRecord(a);
    const na = normalizeRecord(a);
    const nb = normalizeRecord(b);
    const ta = recordTimestamp(na);
    const tb = recordTimestamp(nb);
    const newer = tb > ta ? nb : na;
    const older = tb > ta ? na : nb;

    const lastAttemptAt = Math.max(na.lastAttemptAt, nb.lastAttemptAt);
    const lastWrongAt = Math.max(na.lastWrongAt, nb.lastWrongAt);
    const wrongClearedAt = Math.max(na.wrongClearedAt, nb.wrongClearedAt, clearedWrongAt || 0);
    const attemptCount = Math.max(na.attemptCount, nb.attemptCount);
    const correctCount = Math.max(na.correctCount, nb.correctCount);

    let wrongCount;
    if (wrongClearedAt > lastWrongAt) {
      wrongCount = 0;
    } else if (newer.wrongClearedAt > older.lastWrongAt) {
      wrongCount = newer.wrongCount;
    } else if (older.wrongClearedAt > newer.lastWrongAt) {
      wrongCount = older.wrongCount;
    } else {
      wrongCount = Math.max(na.wrongCount, nb.wrongCount);
    }

    let bookmarked = newer.bookmarked;
    let bookmarkedAt = newer.bookmarkedAt;
    if ((clearedWrongAt || 0) > Math.max(newer.bookmarkedAt || 0, newer.updatedAt || 0)) {
      bookmarked = false;
      bookmarkedAt = null;
    }

    return {
      attemptCount,
      correctCount,
      wrongCount,
      lastWrongAt,
      lastAttemptAt,
      bookmarked,
      bookmarkedAt: bookmarked ? (bookmarkedAt || Math.max(ta, tb) || Date.now()) : null,
      wrongClearedAt,
      updatedAt: Math.max(ta, tb, wrongClearedAt)
    };
  }

  function mergeStores(localRaw, remoteRaw) {
    const a = normalizeStore(localRaw);
    const b = normalizeStore(remoteRaw);
    const clearedAllAt = Math.max(a.clearedAllAt || 0, b.clearedAllAt || 0);
    const clearedWrongAt = Math.max(a.clearedWrongAt || 0, b.clearedWrongAt || 0);

    const records = {};
    const allQids = new Set([...Object.keys(a.records), ...Object.keys(b.records)]);
    allQids.forEach((qid) => {
      let ra = a.records[qid] || null;
      let rb = b.records[qid] || null;
      if (clearedAllAt > 0) {
        if (ra && recordTimestamp(ra) <= clearedAllAt) ra = null;
        if (rb && recordTimestamp(rb) <= clearedAllAt) rb = null;
      }
      if (!ra && !rb) return;
      const merged = mergeSingleRecord(ra, rb, clearedWrongAt);
      if (merged.attemptCount > 0 || merged.wrongCount > 0 || merged.bookmarked || merged.wrongClearedAt > 0) {
        records[qid] = merged;
      }
    });

    const chapterRuns = {};
    const aStale = clearedAllAt > 0 && (a.updatedAt || 0) <= clearedAllAt;
    const bStale = clearedAllAt > 0 && (b.updatedAt || 0) <= clearedAllAt;
    const allCids = new Set([
      ...(aStale ? [] : Object.keys(a.chapterRuns)),
      ...(bStale ? [] : Object.keys(b.chapterRuns))
    ]);
    allCids.forEach((cid) => {
      const va = aStale ? 0 : (a.chapterRuns[cid] || 0);
      const vb = bStale ? 0 : (b.chapterRuns[cid] || 0);
      const m = Math.max(va, vb);
      if (m > 0) chapterRuns[cid] = m;
    });

    const prefsSource = (b.updatedAt || 0) > (a.updatedAt || 0) ? b.prefs : a.prefs;
    return {
      version: 1,
      updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0, clearedAllAt, clearedWrongAt),
      clearedAllAt,
      clearedWrongAt,
      records,
      chapterRuns,
      prefs: {
        selectedChapters: Array.isArray(prefsSource.selectedChapters) ? prefsSource.selectedChapters.slice() : [],
        scope: prefsSource.scope || "all",
        order: prefsSource.order || "sequential",
        wrongOrder: prefsSource.wrongOrder || "sequential"
      }
    };
  }

  function storesSemanticallyEqual(s1, s2) {
    const a = normalizeStore(s1);
    const b = normalizeStore(s2);
    if ((a.clearedAllAt || 0) !== (b.clearedAllAt || 0)) return false;
    if ((a.clearedWrongAt || 0) !== (b.clearedWrongAt || 0)) return false;
    const aKeys = Object.keys(a.records).sort();
    const bKeys = Object.keys(b.records).sort();
    if (aKeys.length !== bKeys.length) return false;
    for (let i = 0; i < aKeys.length; i++) {
      if (aKeys[i] !== bKeys[i]) return false;
      const ra = a.records[aKeys[i]];
      const rb = b.records[bKeys[i]];
      if (
        ra.attemptCount !== rb.attemptCount ||
        ra.correctCount !== rb.correctCount ||
        ra.wrongCount !== rb.wrongCount ||
        ra.bookmarked !== rb.bookmarked ||
        ra.lastAttemptAt !== rb.lastAttemptAt ||
        ra.lastWrongAt !== rb.lastWrongAt ||
        ra.wrongClearedAt !== rb.wrongClearedAt
      ) {
        return false;
      }
    }
    const aRuns = Object.keys(a.chapterRuns).sort();
    const bRuns = Object.keys(b.chapterRuns).sort();
    if (aRuns.length !== bRuns.length) return false;
    for (let i = 0; i < aRuns.length; i++) {
      if (aRuns[i] !== bRuns[i] || a.chapterRuns[aRuns[i]] !== b.chapterRuns[bRuns[i]]) return false;
    }
    return true;
  }

  function hasAnyRecords(storeObj) {
    if (!storeObj || typeof storeObj !== "object") return false;
    if (storeObj.chapterRuns && typeof storeObj.chapterRuns === "object") {
      if (Object.values(storeObj.chapterRuns).some((n) => Number(n) > 0)) return true;
    }
    if (!storeObj.records || typeof storeObj.records !== "object") return false;
    return Object.keys(storeObj.records).some((qid) => {
      const r = storeObj.records[qid];
      return r && (Number(r.attemptCount) > 0 || Number(r.wrongCount) > 0 || Boolean(r.bookmarked));
    });
  }

  function loadStore() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return createEmptyStore();
      return normalizeStore(JSON.parse(raw));
    } catch (_err) {
      return createEmptyStore();
    }
  }

  function writeLocalStorageOnly(payload) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (_err) {
      // Ignore storage quota / private mode failures gracefully
    }
  }

  function loadSyncConfig() {
    try {
      const raw = window.localStorage.getItem(SYNC_CFG_KEY);
      if (!raw) return { token: "", gistId: "", lastSyncAt: 0 };
      const parsed = JSON.parse(raw);
      return {
        token: typeof parsed.token === "string" ? parsed.token.trim() : "",
        gistId: typeof parsed.gistId === "string" ? parsed.gistId.trim() : "",
        lastSyncAt: Math.max(0, Number(parsed.lastSyncAt) || 0)
      };
    } catch (_err) {
      return { token: "", gistId: "", lastSyncAt: 0 };
    }
  }

  function saveSyncConfig(cfg) {
    syncConfig = {
      token: String(cfg.token || "").trim(),
      gistId: String(cfg.gistId || "").trim(),
      lastSyncAt: Math.max(0, Number(cfg.lastSyncAt) || 0)
    };
    try {
      window.localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(syncConfig));
    } catch (_err) {
      // Ignore storage failures
    }
  }

  function isCloudSyncConfigured() {
    return Boolean(syncConfig.token && syncConfig.gistId);
  }

  function formatShortTime(ts) {
    if (!ts) return "从未";
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function updateSyncUi() {
    const configured = isCloudSyncConfigured();
    if (dom.syncModalBtn) {
      dom.syncModalBtn.className = "sync-pill-btn";
      if (!configured) {
        dom.syncLabel.textContent = "云同步";
      } else if (syncState.status === "syncing") {
        dom.syncModalBtn.classList.add("is-syncing");
        dom.syncLabel.textContent = "同步中…";
      } else if (syncState.status === "ok") {
        dom.syncModalBtn.classList.add("is-ok");
        dom.syncLabel.textContent = "已同步";
      } else if (syncState.status === "pending") {
        dom.syncModalBtn.classList.add("is-pending");
        dom.syncLabel.textContent = "待同步";
      } else if (syncState.status === "error") {
        dom.syncModalBtn.classList.add("is-error");
        dom.syncLabel.textContent = "同步重试";
      } else {
        dom.syncLabel.textContent = "云同步";
      }
    }

    if (dom.syncStatusBox) {
      dom.syncStatusBox.className = "sync-status-box";
      if (!configured) {
        dom.syncStatusTitle.textContent = "尚未配置云端同步";
        dom.syncStatusDetail.textContent = "配置 GitHub 私人 Gist 后，iPhone 与 Mac 自动共享错题本、收藏和刷题记录";
      } else if (syncState.status === "syncing") {
        dom.syncStatusTitle.textContent = "正在与 GitHub Gist 同步…";
        dom.syncStatusDetail.textContent = `Gist ID：${syncConfig.gistId}`;
      } else if (syncState.status === "ok") {
        dom.syncStatusBox.classList.add("is-ok");
        dom.syncStatusTitle.textContent = "已连接 GitHub 私人 Gist 同步";
        dom.syncStatusDetail.textContent = `上次同步：${formatShortTime(syncConfig.lastSyncAt)} · iPhone 与 Mac 自动合并记录`;
      } else if (syncState.status === "pending") {
        dom.syncStatusBox.classList.add("is-error");
        dom.syncStatusTitle.textContent = "有本地更改等待上传";
        dom.syncStatusDetail.textContent = "恢复联网后将自动合并同步到云端";
      } else if (syncState.status === "error") {
        dom.syncStatusBox.classList.add("is-error");
        dom.syncStatusTitle.textContent = "同步遇到网络或权限问题";
        dom.syncStatusDetail.textContent = syncState.lastError || "请检查网络或 Token 是否有效";
      } else {
        dom.syncStatusTitle.textContent = "已配置 GitHub 私人 Gist";
        dom.syncStatusDetail.textContent = `上次同步：${formatShortTime(syncConfig.lastSyncAt)}`;
      }
    }

    if (dom.syncNowBtn) dom.syncNowBtn.hidden = !configured;
    if (dom.disconnectSyncBtn) dom.disconnectSyncBtn.hidden = !configured;
    if (dom.pairSection) dom.pairSection.hidden = !configured;
    if (dom.pairPasscodeRow) dom.pairPasscodeRow.hidden = !(encryptedMode && activePasscode);
    if (dom.lockAppBtn) dom.lockAppBtn.hidden = !encryptedMode;
    refreshFooterStatus();
  }

  function refreshFooterStatus() {
    if (isCloudSyncConfigured()) {
      if (syncState.status === "ok") {
        const suffix = serverPersistenceEnabled ? " + 本地 progress.json" : "";
        setFooterStatus(`云端已同步（${formatShortTime(syncConfig.lastSyncAt)}）${suffix} · iPhone / Mac 共享记录`, "ok");
        return;
      }
      if (syncState.status === "syncing") {
        setFooterStatus("正在同步云端刷题记录…", "");
        return;
      }
      if (syncState.status === "pending" || syncState.status === "error") {
        setFooterStatus("记录已保存在本机 · 待联网后自动同步到 GitHub Gist", "warn");
        return;
      }
    }
    if (serverPersistenceEnabled) {
      setFooterStatus("已自动保存到本地文件 progress.json · 可点右上角「云同步」与 iPhone 共享", "ok");
    } else if (window.location.protocol === "http:" || window.location.protocol === "https:") {
      setFooterStatus("已开启本地离线保存 · 点右上角「云同步」即可与 Mac / iPhone 自动同步", "");
    } else {
      setFooterStatus(
        "当前为直接打开网页模式（记录存于浏览器本地；推荐配置「云同步」或双击「双击启动刷题.command」）",
        "warn"
      );
    }
  }

  function pushStoreToServer(payload) {
    try {
      window
        .fetch("/api/progress", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          keepalive: true
        })
        .catch(() => {});
    } catch (_err) {
      // Silent fallback when offline or file://
    }
  }

  function scheduleCloudSync() {
    if (!isCloudSyncConfigured()) return;
    syncState.pendingPush = true;
    if (syncState.status !== "syncing") {
      syncState.status = "pending";
      updateSyncUi();
    }
    if (syncState.debounceTimer) clearTimeout(syncState.debounceTimer);
    syncState.debounceTimer = setTimeout(() => {
      syncState.debounceTimer = null;
      syncWithGist({ reason: "auto" });
    }, 1200);
  }

  function saveStore(options) {
    const opts = options || {};
    store.updatedAt = Date.now();
    store.prefs = {
      selectedChapters: Array.from(ui.selectedChapters),
      scope: ui.chapterScope,
      order: ui.chapterOrder,
      wrongOrder: ui.wrongOrder
    };
    writeLocalStorageOnly(store);
    if (serverPersistenceEnabled) {
      pushStoreToServer(store);
    }
    if (!opts.skipCloud) {
      scheduleCloudSync();
    }
  }

  function setFooterStatus(text, variant) {
    if (!dom.footerStatus) return;
    dom.footerStatus.textContent = text;
    dom.footerStatus.className = variant ? `footer-status-${variant}` : "";
  }

  function applyStorePrefsToUi() {
    if (!data) return;
    ui.selectedChapters.clear();
    const validChapterIds = (store.prefs.selectedChapters || []).filter((id) => chapterMap.has(id));
    if (validChapterIds.length > 0) {
      validChapterIds.forEach((id) => ui.selectedChapters.add(id));
    } else if (data.chapters.length > 0) {
      ui.selectedChapters.add(data.chapters[0].id);
    }

    if (["all", "textbook", "supplement"].includes(store.prefs.scope)) {
      ui.chapterScope = store.prefs.scope;
    }
    if (["sequential", "random"].includes(store.prefs.order)) {
      ui.chapterOrder = store.prefs.order;
    }
    if (["sequential", "random", "wrongDesc"].includes(store.prefs.wrongOrder)) {
      ui.wrongOrder = store.prefs.wrongOrder;
    }
    syncSegmentedControls();
  }

  function refreshUiAfterExternalStoreUpdate() {
    if (!appBooted || !data) return;
    if (ui.view === "home") {
      applyStorePrefsToUi();
      renderAllHome();
    } else {
      renderHeaderStats();
      if (ui.view === "quiz" && session) renderCurrentQuestion();
    }
  }

  async function hydrateFromServer() {
    try {
      const res = await window.fetch("/api/progress", { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const payload = await res.json();
      if (!payload || !payload.ok) throw new Error("Invalid progress payload");

      serverPersistenceEnabled = true;

      if (payload.exists && payload.data) {
        const serverStore = normalizeStore(payload.data);
        const merged = mergeStores(store, serverStore);
        const localChanged = !storesSemanticallyEqual(store, merged);
        const serverChanged = !storesSemanticallyEqual(serverStore, merged);
        if (localChanged) {
          store = merged;
          writeLocalStorageOnly(store);
          refreshUiAfterExternalStoreUpdate();
        }
        if (serverChanged) {
          pushStoreToServer(store);
        }
      } else if (hasAnyRecords(store)) {
        if (!store.updatedAt) store.updatedAt = Date.now();
        pushStoreToServer(store);
      }
      refreshFooterStatus();
    } catch (_err) {
      serverPersistenceEnabled = false;
      refreshFooterStatus();
    }
  }

  function gistHeaders(token) {
    return {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    };
  }

  async function syncWithGist(options) {
    const opts = options || {};
    if (!isCloudSyncConfigured()) return false;
    if (syncState.inFlight) {
      if (opts.reason === "auto" || opts.forcePush) syncState.pendingPush = true;
      return false;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      syncState.status = "pending";
      syncState.lastError = "当前设备离线，联网后将自动同步";
      updateSyncUi();
      return false;
    }

    syncState.inFlight = true;
    syncState.status = "syncing";
    syncState.lastError = "";
    updateSyncUi();

    const { token, gistId } = syncConfig;
    try {
      const getRes = await window.fetch(
        `https://api.github.com/gists/${encodeURIComponent(gistId)}`,
        { method: "GET", headers: gistHeaders(token), cache: "no-store" }
      );
      if (getRes.status === 401 || getRes.status === 403) {
        throw new Error("GitHub Token 无效或缺少 gist 权限 (HTTP " + getRes.status + ")");
      }
      if (getRes.status === 404) {
        throw new Error("未找到对应的 Gist ID，请检查 ID 或新建私人 Gist");
      }
      if (!getRes.ok) {
        throw new Error("读取 Gist 失败 (HTTP " + getRes.status + ")");
      }

      const gist = await getRes.json();
      const fileObj = gist && gist.files ? gist.files[GIST_FILENAME] : null;
      let remoteStore = null;
      if (fileObj) {
        let content = fileObj.content || "";
        if (fileObj.truncated && fileObj.raw_url) {
          const rawRes = await window.fetch(fileObj.raw_url, { cache: "no-store" });
          if (rawRes.ok) content = await rawRes.text();
        }
        try {
          const parsed = JSON.parse(content);
          if (parsed && typeof parsed === "object") {
            remoteStore = normalizeStore(parsed);
          }
        } catch (_parseErr) {
          remoteStore = null;
        }
      }

      const merged = remoteStore ? mergeStores(store, remoteStore) : normalizeStore(store);
      const localChanged = !storesSemanticallyEqual(store, merged);
      const remoteNeedsPush =
        !remoteStore ||
        opts.forcePush ||
        syncState.pendingPush ||
        !storesSemanticallyEqual(remoteStore, merged);

      if (localChanged) {
        store = merged;
        writeLocalStorageOnly(store);
        if (serverPersistenceEnabled) pushStoreToServer(store);
        refreshUiAfterExternalStoreUpdate();
      }

      if (remoteNeedsPush) {
        const patchRes = await window.fetch(
          `https://api.github.com/gists/${encodeURIComponent(gistId)}`,
          {
            method: "PATCH",
            headers: {
              ...gistHeaders(token),
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              files: {
                [GIST_FILENAME]: {
                  content: JSON.stringify(store, null, 2)
                }
              }
            })
          }
        );
        if (!patchRes.ok) {
          throw new Error("写入 Gist 失败 (HTTP " + patchRes.status + ")");
        }
      }

      syncState.pendingPush = false;
      syncState.status = "ok";
      syncState.lastPullAt = Date.now();
      saveSyncConfig({ ...syncConfig, lastSyncAt: Date.now() });
      updateSyncUi();

      if (opts.notify) {
        showToast(localChanged ? "同步成功，已合并最新云端记录" : "云端同步成功");
      }
      return true;
    } catch (err) {
      syncState.status = "error";
      syncState.lastError = err && err.message ? err.message : "网络连接失败";
      updateSyncUi();
      if (opts.notify) {
        showToast("同步失败：" + syncState.lastError);
      }
      return false;
    } finally {
      syncState.inFlight = false;
      if (syncState.pendingPush && syncState.status === "ok") {
        scheduleCloudSync();
      }
    }
  }

  async function createSecretGist(token) {
    const res = await window.fetch("https://api.github.com/gists", {
      method: "POST",
      headers: {
        ...gistHeaders(token),
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        description: "电工学实验 · 预习检测刷题同步记录（私人）",
        public: false,
        files: {
          [GIST_FILENAME]: {
            content: JSON.stringify(store, null, 2)
          }
        }
      })
    });
    if (!res.ok) {
      throw new Error("创建私人 Gist 失败 (HTTP " + res.status + ")，请确认 Token 拥有 gist 权限");
    }
    const created = await res.json();
    if (!created || !created.id) {
      throw new Error("GitHub 未返回 Gist ID");
    }
    return created.id;
  }

  // =========================================================================
  // Encrypted Deployment Mode (Web Crypto PBKDF2 + AES-256-GCM) & Pairing
  // =========================================================================

  function base64ToBytes(b64) {
    const bin = window.atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function utf8ToBase64Url(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return window.btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function base64UrlToUtf8(b64url) {
    let b64 = b64url.replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4 !== 0) b64 += "=";
    return new TextDecoder().decode(base64ToBytes(b64));
  }

  async function deriveAesKey(passcode, saltBytes, iterations) {
    const keyMaterial = await window.crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(passcode),
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    return window.crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: saltBytes,
        iterations: iterations || 200000,
        hash: "SHA-256"
      },
      keyMaterial,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"]
    );
  }

  async function unlockWithPasscode(passcode, remember) {
    if (!window.crypto || !window.crypto.subtle) {
      throw new Error("当前环境不支持 Web Crypto（请通过 HTTPS 或 localhost 访问）");
    }
    if (!cachedEncPayload) {
      const res = await window.fetch("questions.enc", { cache: "no-store" });
      if (!res.ok) throw new Error("未能加载加密题库文件 questions.enc");
      cachedEncPayload = await res.json();
    }
    const salt = base64ToBytes(cachedEncPayload.salt);
    const iv = base64ToBytes(cachedEncPayload.iv);
    const ct = base64ToBytes(cachedEncPayload.ct);
    const key = await deriveAesKey(passcode, salt, cachedEncPayload.iter || 200000);
    let plainBuf;
    try {
      plainBuf = await window.crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    } catch (_err) {
      throw new Error("口令不正确，请重新输入");
    }
    const parsed = JSON.parse(new TextDecoder().decode(plainBuf));
    activeCryptoKey = key;
    activePasscode = passcode;
    if (remember) {
      try {
        window.localStorage.setItem(PASSCODE_KEY, passcode);
      } catch (_e) {}
    } else {
      try {
        window.localStorage.removeItem(PASSCODE_KEY);
      } catch (_e) {}
    }
    return parsed;
  }

  function guessMimeType(relPath) {
    const lower = String(relPath || "").toLowerCase();
    if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
    if (lower.endsWith(".webp")) return "image/webp";
    if (lower.endsWith(".gif")) return "image/gif";
    if (lower.endsWith(".svg")) return "image/svg+xml";
    return "image/png";
  }

  async function resolveImageUrl(relPath) {
    if (!encryptedMode || !activeCryptoKey || !relPath || !relPath.startsWith("images/")) {
      return relPath;
    }
    if (encImgUrlCache.has(relPath)) return encImgUrlCache.get(relPath);
    if (encImgInFlight.has(relPath)) return encImgInFlight.get(relPath);

    const filename = relPath.slice("images/".length);
    const promise = (async () => {
      const res = await window.fetch("enc_images/" + encodeURIComponent(filename) + ".enc");
      if (!res.ok) throw new Error("Failed to fetch encrypted image: " + relPath);
      const buf = await res.arrayBuffer();
      const iv = new Uint8Array(buf, 0, 12);
      const ct = new Uint8Array(buf, 12);
      const plain = await window.crypto.subtle.decrypt({ name: "AES-GCM", iv }, activeCryptoKey, ct);
      const blobUrl = URL.createObjectURL(new Blob([plain], { type: guessMimeType(relPath) }));
      encImgUrlCache.set(relPath, blobUrl);
      encImgInFlight.delete(relPath);
      return blobUrl;
    })().catch((err) => {
      encImgInFlight.delete(relPath);
      throw err;
    });

    encImgInFlight.set(relPath, promise);
    return promise;
  }

  function prepareHtmlMedia(html) {
    if (!html) return "";
    if (!encryptedMode) return html;
    return String(html).replace(
      /(\s)src=(["'])(images\/[^"']+)\2/g,
      `$1src="${TRANSPARENT_PIXEL}" data-enc-src="$3"`
    );
  }

  function hydrateEncryptedImages(container) {
    if (!encryptedMode || !container) return;
    container.querySelectorAll("img[data-enc-src]").forEach((imgEl) => {
      const relPath = imgEl.getAttribute("data-enc-src");
      if (!relPath) return;
      resolveImageUrl(relPath)
        .then((blobUrl) => {
          if (imgEl.getAttribute("data-enc-src") === relPath) {
            imgEl.src = blobUrl;
          }
        })
        .catch(() => {
          imgEl.dispatchEvent(new Event("error"));
        });
    });
  }

  function consumePairingHash() {
    const hash = window.location.hash || "";
    if (!hash.startsWith("#pair=")) return null;
    const raw = hash.slice("#pair=".length);
    try {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    } catch (_err) {
      window.location.hash = "";
    }
    try {
      const parsed = JSON.parse(base64UrlToUtf8(raw));
      if (!parsed || typeof parsed !== "object") return null;
      if (parsed.t && parsed.g) {
        saveSyncConfig({ token: parsed.t, gistId: parsed.g, lastSyncAt: 0 });
        syncState.status = "idle";
      }
      if (parsed.p) {
        try {
          window.localStorage.setItem(PASSCODE_KEY, String(parsed.p));
        } catch (_e) {}
      }
      return parsed;
    } catch (_err) {
      return null;
    }
  }

  function buildPairingUrl() {
    if (!isCloudSyncConfigured()) return "";
    const payload = { t: syncConfig.token, g: syncConfig.gistId };
    if (encryptedMode && activePasscode && dom.pairIncludePasscode && dom.pairIncludePasscode.checked) {
      payload.p = activePasscode;
    }
    const base = window.location.origin + window.location.pathname;
    return `${base}#pair=${utf8ToBase64Url(JSON.stringify(payload))}`;
  }

  function getRecord(questionId) {
    return normalizeRecord(store.records[questionId]);
  }

  function isInWrongBook(rec) {
    return rec.wrongCount > 0 || rec.bookmarked === true;
  }

  function updateRecord(questionId, updater) {
    const current = getRecord(questionId);
    const next = normalizeRecord(updater(current));
    next.updatedAt = Date.now();
    store.records[questionId] = next;
    saveStore();
    return next;
  }

  function toggleBookmark(questionId) {
    const now = Date.now();
    return updateRecord(questionId, (rec) => {
      const nextBookmarked = !rec.bookmarked;
      return {
        ...rec,
        bookmarked: nextBookmarked,
        bookmarkedAt: nextBookmarked ? now : null,
        updatedAt: now
      };
    });
  }

  function unbookmarkQuestion(questionId) {
    if (!store.records[questionId]) return;
    const now = Date.now();
    store.records[questionId].bookmarked = false;
    store.records[questionId].bookmarkedAt = null;
    store.records[questionId].updatedAt = now;
    saveStore();
  }

  function clearQuestionWrongCount(questionId) {
    if (!store.records[questionId]) return;
    const now = Date.now();
    store.records[questionId].wrongCount = 0;
    store.records[questionId].wrongClearedAt = now;
    store.records[questionId].updatedAt = now;
    saveStore();
  }

  function clearWrongBook() {
    const now = Date.now();
    store.clearedWrongAt = now;
    Object.keys(store.records).forEach((qid) => {
      if (store.records[qid]) {
        store.records[qid].wrongCount = 0;
        store.records[qid].bookmarked = false;
        store.records[qid].bookmarkedAt = null;
        store.records[qid].wrongClearedAt = now;
        store.records[qid].updatedAt = now;
      }
    });
    saveStore();
  }

  function getChapterRunCount(chapterId) {
    if (!store.chapterRuns || typeof store.chapterRuns !== "object") return 0;
    return Math.max(0, Math.floor(Number(store.chapterRuns[chapterId]) || 0));
  }

  function clearAllRecords() {
    const now = Date.now();
    store.records = {};
    store.chapterRuns = {};
    store.clearedAllAt = now;
    store.clearedWrongAt = now;
    saveStore();
  }

  // =========================================================================
  // Helpers
  // =========================================================================

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function htmlToSnippet(html, maxLen) {
    const box = document.createElement("div");
    box.innerHTML = html || "";
    // Make stacked fractions readable in plain-text preview
    box.querySelectorAll(".frac").forEach((el) => {
      const numEl = el.querySelector(".num") || el.firstElementChild;
      const denEl = el.querySelector(".den") || el.lastElementChild;
      if (numEl && denEl && numEl !== denEl) {
        el.textContent = "(" + numEl.textContent.trim() + "/" + denEl.textContent.trim() + ")";
      }
    });
    // Replace tables with compact indicator
    box.querySelectorAll("table").forEach((tbl) => {
      tbl.textContent = " [数据表] ";
    });
    const text = (box.textContent || "").replace(/\s+/g, " ").trim();
    if (!maxLen || text.length <= maxLen) return text;
    return text.slice(0, maxLen).trim() + "…";
  }

  function showToast(message) {
    dom.toast.textContent = message;
    dom.toast.hidden = false;
    if (ui.toastTimer) clearTimeout(ui.toastTimer);
    ui.toastTimer = setTimeout(() => {
      dom.toast.hidden = true;
    }, 2400);
  }

  function getAllWrongBookQuestions() {
    return data.questions.filter((q) => isInWrongBook(getRecord(q.id)));
  }

  function getFilteredChapterQuestions() {
    return data.questions.filter((q) => {
      if (!ui.selectedChapters.has(q.chapterId)) return false;
      if (ui.chapterScope === "textbook") return !q.isSupplement;
      if (ui.chapterScope === "supplement") return !!q.isSupplement;
      return true;
    });
  }

  function matchesWrongBuckets(rec) {
    if (!isInWrongBook(rec)) return false;
    if (ui.wrongBuckets.has("all")) return true;
    for (const bucket of WRONG_BUCKETS) {
      if (bucket.key !== "all" && ui.wrongBuckets.has(bucket.key) && bucket.match(rec)) {
        return true;
      }
    }
    return false;
  }

  function getFilteredWrongQuestions() {
    const list = data.questions.filter((q) => {
      const rec = getRecord(q.id);
      if (!matchesWrongBuckets(rec)) return false;
      if (ui.wrongChapterFilter !== "all" && q.chapterId !== ui.wrongChapterFilter) return false;
      return true;
    });

    if (ui.wrongOrder === "wrongDesc") {
      return list.slice().sort((a, b) => {
        const ra = getRecord(a.id);
        const rb = getRecord(b.id);
        if (rb.wrongCount !== ra.wrongCount) return rb.wrongCount - ra.wrongCount;
        if (rb.bookmarked !== ra.bookmarked) return rb.bookmarked ? 1 : -1;
        const ta = Math.max(ra.lastWrongAt || 0, ra.bookmarkedAt || 0);
        const tb = Math.max(rb.lastWrongAt || 0, rb.bookmarkedAt || 0);
        if (tb !== ta) return tb - ta;
        return questionOrderMap.get(a.id) - questionOrderMap.get(b.id);
      });
    }
    if (ui.wrongOrder === "sequential") {
      return list.slice().sort((a, b) => questionOrderMap.get(a.id) - questionOrderMap.get(b.id));
    }
    return list;
  }

  // =========================================================================
  // Initialization & Encrypted Boot
  // =========================================================================

  function registerServiceWorkerIfHttps() {
    if (
      typeof navigator !== "undefined" &&
      "serviceWorker" in navigator &&
      window.location.protocol === "https:"
    ) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  function showLockView(statusText, errorText) {
    document.body.classList.add("is-locked");
    dom.dataErrorView.hidden = true;
    dom.homeView.hidden = true;
    dom.quizView.hidden = true;
    dom.summaryView.hidden = true;
    dom.lockView.hidden = false;
    dom.appSubtitle.textContent = "已启用口令加密保护";
    if (dom.unlockStatus && statusText) dom.unlockStatus.textContent = statusText;
    if (dom.unlockError) {
      if (errorText) {
        dom.unlockError.textContent = errorText;
        dom.unlockError.hidden = false;
      } else {
        dom.unlockError.hidden = true;
      }
    }
    updateSyncUi();
  }

  function bindLockEvents() {
    if (!dom.unlockForm || dom.unlockForm.dataset.bound) return;
    dom.unlockForm.dataset.bound = "1";
    dom.unlockForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const passcode = (dom.unlockPasscodeInput.value || "").trim();
      if (!passcode) return;
      dom.unlockBtn.disabled = true;
      dom.unlockBtn.textContent = "正在解密题库…";
      dom.unlockError.hidden = true;
      try {
        const raw = await unlockWithPasscode(passcode, Boolean(dom.rememberPasscodeCheck && dom.rememberPasscodeCheck.checked));
        dom.unlockPasscodeInput.value = "";
        dom.lockView.hidden = true;
        bootApp(raw);
      } catch (err) {
        dom.unlockError.textContent = (err && err.message) || "解锁失败，请检查口令";
        dom.unlockError.hidden = false;
      } finally {
        dom.unlockBtn.disabled = false;
        dom.unlockBtn.textContent = "解锁题库";
      }
    });
  }

  function bootApp(raw) {
    document.body.classList.remove("is-locked");
    if (!raw || !Array.isArray(raw.chapters) || !Array.isArray(raw.questions) || raw.questions.length === 0) {
      dom.dataErrorView.hidden = false;
      dom.appSubtitle.textContent = "未加载题库";
      return;
    }

    data = raw;
    chapterMap = new Map(data.chapters.map((ch) => [ch.id, ch]));
    questionMap = new Map(data.questions.map((q) => [q.id, q]));
    questionOrderMap = new Map(data.questions.map((q, idx) => [q.id, idx]));

    // Restore preferences safely (without calling saveStore on startup)
    applyStorePrefsToUi();

    // Header metadata
    const totalChapters = data.chapters.length;
    const totalQuestions = data.questions.length;
    const textbookCount = data.questions.filter((q) => !q.isSupplement).length;
    const supplementCount = totalQuestions - textbookCount;

    dom.appTitle.textContent = (data.meta && data.meta.title) || "电工学实验 · 预习检测刷题";
    dom.appSubtitle.textContent =
      `共 ${totalChapters} 章 · ${totalQuestions} 题（教材原题 ${textbookCount} + 在线补充 ${supplementCount}）`;

    if (!eventsBound) {
      bindEvents();
      eventsBound = true;
    }
    appBooted = true;
    syncSegmentedControls();
    switchView("home");
    renderAllHome();
    updateSyncUi();

    // Hydrate from local server progress.json when served over HTTP(S), then sync cloud Gist
    if (window.location.protocol === "http:" || window.location.protocol === "https:") {
      hydrateFromServer().finally(() => {
        if (isCloudSyncConfigured()) {
          syncWithGist({ reason: "startup" });
        }
      });
    } else if (isCloudSyncConfigured()) {
      syncWithGist({ reason: "startup" });
    }
  }

  async function init() {
    registerServiceWorkerIfHttps();
    const paired = consumePairingHash();
    updateSyncUi();

    if (window.QUIZ_DATA) {
      encryptedMode = false;
      bootApp(window.QUIZ_DATA);
      if (paired) showToast("已完成云同步配对，正在拉取最新记录…");
      return;
    }

    // Encrypted static deployment mode (GitHub Pages)
    const encMeta = document.querySelector('meta[name="quiz-encrypted"]');
    if (encMeta || window.location.protocol === "http:" || window.location.protocol === "https:") {
      encryptedMode = true;
      bindLockEvents();
      let savedPass = "";
      try {
        savedPass = window.localStorage.getItem(PASSCODE_KEY) || "";
      } catch (_e) {}

      if (savedPass) {
        showLockView("正在使用本机口令自动解密题库…");
        try {
          const raw = await unlockWithPasscode(savedPass, true);
          dom.lockView.hidden = true;
          bootApp(raw);
          if (paired) showToast("扫码配对成功，正在同步云端记录…");
          return;
        } catch (_err) {
          try {
            window.localStorage.removeItem(PASSCODE_KEY);
          } catch (_e) {}
          showLockView("题库与电路图已开启口令加密保护，请输入访问口令解锁", "本机记住的口令已失效，请重新输入");
          return;
        }
      }

      showLockView("题库与电路图已开启口令加密保护，请输入访问口令解锁");
      if (dom.unlockPasscodeInput) {
        setTimeout(() => dom.unlockPasscodeInput.focus(), 80);
      }
      return;
    }

    dom.dataErrorView.hidden = false;
    dom.appSubtitle.textContent = "未加载题库";
  }

  // =========================================================================
  // View Switching & Header Rendering
  // =========================================================================

  function applyQuizLayoutClass() {
    const isStacked = ui.quizLayout === "stacked";
    document.body.classList.toggle("quiz-layout-stacked", isStacked);
    if (dom.quizLayoutToggleBtn) {
      dom.quizLayoutToggleBtn.classList.toggle("is-random", isStacked);
      dom.quizLayoutToggleBtn.textContent = isStacked ? "布局：上下 ⇄" : "布局：左右 ⇄";
    }
  }

  function toggleQuizLayout() {
    ui.quizLayout = ui.quizLayout === "stacked" ? "split" : "stacked";
    saveLayoutPreference(ui.quizLayout);
    applyQuizLayoutClass();
    showToast(ui.quizLayout === "stacked" ? "已切换为上下排版" : "已切换为左右分栏");
  }

  function switchView(viewName) {
    ui.view = viewName;
    document.body.classList.toggle("is-quiz-view", viewName === "quiz");
    applyQuizLayoutClass();
    dom.homeView.hidden = viewName !== "home";
    dom.quizView.hidden = viewName !== "quiz";
    dom.summaryView.hidden = viewName !== "summary";

    if (viewName === "home") {
      renderAllHome();
    }
    window.scrollTo(0, 0);
  }

  function renderHeaderStats() {
    const total = data.questions.length;
    let attempted = 0;
    let wrongTotal = 0;
    let bookmarkedTotal = 0;
    let wrongBookTotal = 0;

    for (const q of data.questions) {
      const rec = getRecord(q.id);
      if (rec.attemptCount > 0) attempted++;
      if (rec.wrongCount > 0) wrongTotal++;
      if (rec.bookmarked) bookmarkedTotal++;
      if (isInWrongBook(rec)) wrongBookTotal++;
    }

    dom.headerStats.innerHTML =
      `<span class="header-stat-pill">已刷 <strong>${attempted}</strong> / ${total}</span>` +
      `<span class="header-stat-pill ${wrongTotal > 0 ? "has-wrong" : ""}">错题 <strong>${wrongTotal}</strong></span>` +
      `<span class="header-stat-pill ${bookmarkedTotal > 0 ? "has-bookmark" : ""}">★ 收藏 <strong>${bookmarkedTotal}</strong></span>`;

    dom.tabChaptersBadge.textContent = `${data.chapters.length} 章`;
    dom.tabWrongBadge.textContent = `${wrongBookTotal} 题`;
  }

  function renderAllHome() {
    renderHeaderStats();
    renderChapterTab();
    renderWrongTab();
  }

  function setActiveTab(tab) {
    ui.activeTab = tab;
    const isChapters = tab === "chapters";
    dom.tabChapters.classList.toggle("is-active", isChapters);
    dom.tabChapters.setAttribute("aria-selected", String(isChapters));
    dom.tabWrong.classList.toggle("is-active", !isChapters);
    dom.tabWrong.setAttribute("aria-selected", String(!isChapters));

    dom.panelChapters.hidden = !isChapters;
    dom.panelWrong.hidden = isChapters;

    if (!isChapters) {
      renderWrongTab();
    } else {
      renderChapterTab();
    }
  }

  function syncSegmentedControls() {
    dom.scopeControl.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.scope === ui.chapterScope);
    });
    dom.orderControl.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.order === ui.chapterOrder);
    });
    dom.wrongOrderControl.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.order === ui.wrongOrder);
    });
    dom.summaryOrderControl.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.order === ui.summaryOrder);
    });
  }

  // =========================================================================
  // Tab 1: Chapter Quiz Rendering
  // =========================================================================

  function renderChapterTab() {
    const chapterStats = new Map();
    for (const ch of data.chapters) {
      chapterStats.set(ch.id, { total: 0, supplement: 0, attempted: 0, wrong: 0, bookmarked: 0 });
    }
    for (const q of data.questions) {
      const st = chapterStats.get(q.chapterId);
      if (!st) continue;
      st.total++;
      if (q.isSupplement) st.supplement++;
      const rec = getRecord(q.id);
      if (rec.attemptCount > 0) st.attempted++;
      if (rec.wrongCount > 0) st.wrong++;
      if (rec.bookmarked) st.bookmarked++;
    }

    let wrongBookChapterCount = 0;
    let keyChapterCount = 0;
    const cardsHtml = data.chapters
      .map((ch) => {
        const st = chapterStats.get(ch.id);
        if (st.wrong > 0 || st.bookmarked > 0) wrongBookChapterCount++;
        const keyChapter = isKeyChapter(ch);
        if (keyChapter) keyChapterCount++;
        const selected = ui.selectedChapters.has(ch.id);
        const keyBadge = keyChapter
          ? `<span class="pill pill-purple chapter-key-pill">重点</span>`
          : "";
        const supBadge =
          st.supplement > 0
            ? `<span class="pill pill-teal">含 ${st.supplement} 补充</span>`
            : "";

        const statusBadges = [];
        if (st.bookmarked > 0) {
          statusBadges.push(`<span class="pill pill-bookmark">★ ${st.bookmarked}</span>`);
        }
        if (st.wrong > 0) {
          statusBadges.push(`<span class="pill pill-danger">错 ${st.wrong} 题</span>`);
        }
        const rightStatusHtml =
          statusBadges.length > 0
            ? `<span class="chapter-stats-badges">${statusBadges.join("")}</span>`
            : `<span class="chapter-done-hint">${st.attempted === st.total && st.total > 0 ? "已刷完" : "无错题"}</span>`;

        const runs = getChapterRunCount(ch.id);
        const runBadgeHtml = `<span class="chapter-run-badge ${runs > 0 ? "has-runs" : ""}">已刷 ${runs} 次</span>`;

        const cardClasses = [
          "chapter-card",
          selected ? "is-selected" : "",
          keyChapter ? "is-key-chapter" : ""
        ]
          .filter(Boolean)
          .join(" ");

        return `
          <button type="button" class="${cardClasses}" data-chapter-id="${escapeHtml(ch.id)}" aria-pressed="${selected}">
            <div class="chapter-card-top">
              <div class="chapter-code-wrap">
                <span class="chapter-check" aria-hidden="true">✓</span>
                <span class="chapter-code">${escapeHtml(ch.code)}</span>
                ${keyBadge}
              </div>
              <div class="chapter-counts">
                <span class="pill pill-neutral">${st.total} 题</span>
                ${supBadge}
              </div>
            </div>
            <div class="chapter-title">${escapeHtml(ch.title)}</div>
            <div class="chapter-stats">
              <span class="chapter-stats-left">
                ${runBadgeHtml}
                <span>已做 ${st.attempted} / ${st.total}</span>
              </span>
              ${rightStatusHtml}
            </div>
          </button>
        `;
      })
      .join("");

    dom.chapterGrid.innerHTML = cardsHtml;
    if (dom.selectKeyChaptersBtn) {
      dom.selectKeyChaptersBtn.textContent =
        keyChapterCount > 0 ? `仅选重点章节 (${keyChapterCount})` : "仅选重点章节";
      dom.selectKeyChaptersBtn.disabled = keyChapterCount === 0;
    }
    dom.selectWrongChaptersBtn.textContent =
      wrongBookChapterCount > 0
        ? `仅选含错题/收藏章节 (${wrongBookChapterCount})`
        : "仅选含错题/收藏章节";
    dom.selectWrongChaptersBtn.disabled = wrongBookChapterCount === 0;

    updateChapterCta();
  }

  function updateChapterCta() {
    const selectedCount = ui.selectedChapters.size;
    const matched = getFilteredChapterQuestions();
    const total = matched.length;

    dom.startChapterQuizBtn.disabled = total === 0;
    dom.startChapterQuizBtn.textContent = `开始刷题（已选 ${selectedCount} 章，共 ${total} 题）`;

    if (selectedCount === 0) {
      dom.chapterCtaSummary.innerHTML = "请点击下方章节卡片选择要练习的章节（支持单选或多选）";
    } else if (total === 0) {
      dom.chapterCtaSummary.innerHTML = `已选 <strong>${selectedCount}</strong> 章，但当前题目范围内暂无符合条件的题目`;
    } else {
      const supCount = matched.filter((q) => q.isSupplement).length;
      const scopeNote =
        ui.chapterScope === "all" && supCount > 0
          ? `（含 ${supCount} 道在线补充题）`
          : "";
      dom.chapterCtaSummary.innerHTML = `已选 <strong>${selectedCount}</strong> 个章节，共 <strong>${total}</strong> 题${scopeNote}`;
    }
  }

  // =========================================================================
  // Tab 2: Wrong-Question Bank Rendering
  // =========================================================================

  function renderWrongTab() {
    const allWrongBook = getAllWrongBookQuestions();
    dom.clearAllWrongBtn.hidden = allWrongBook.length === 0;

    // Build chapter dropdown options with per-chapter counts
    const countByChapter = new Map();
    for (const q of allWrongBook) {
      countByChapter.set(q.chapterId, (countByChapter.get(q.chapterId) || 0) + 1);
    }

    if (ui.wrongChapterFilter !== "all" && !countByChapter.has(ui.wrongChapterFilter)) {
      ui.wrongChapterFilter = "all";
    }

    const chapterOptions = [`<option value="all">全部章节 (${allWrongBook.length} 题)</option>`];
    for (const ch of data.chapters) {
      const cnt = countByChapter.get(ch.id) || 0;
      if (cnt > 0) {
        chapterOptions.push(
          `<option value="${escapeHtml(ch.id)}" ${ui.wrongChapterFilter === ch.id ? "selected" : ""}>${escapeHtml(ch.code)} ${escapeHtml(ch.title)} (${cnt})</option>`
        );
      }
    }
    dom.wrongChapterSelect.innerHTML = chapterOptions.join("");
    dom.wrongChapterSelect.value = ui.wrongChapterFilter;

    // Pool for chip counts (respects chapter filter so numbers match the filtered preview)
    const chapterScoped =
      ui.wrongChapterFilter === "all"
        ? allWrongBook
        : allWrongBook.filter((q) => q.chapterId === ui.wrongChapterFilter);

    const chipsHtml = WRONG_BUCKETS.map((bucket) => {
      const count = chapterScoped.filter((q) => bucket.match(getRecord(q.id))).length;
      const active = ui.wrongBuckets.has(bucket.key);
      const extraCls = bucket.isBookmark ? "filter-chip-bookmark" : "";
      return `
        <button type="button" class="filter-chip ${extraCls} ${active ? "is-active" : ""} ${count === 0 && !active ? "is-empty" : ""}" data-bucket="${bucket.key}" aria-pressed="${active}">
          <span>${bucket.label}</span>
          <span class="chip-count">${count}</span>
        </button>
      `;
    }).join("");
    dom.wrongCountChips.innerHTML = chipsHtml;

    const filtered = getFilteredWrongQuestions();
    dom.startWrongQuizBtn.disabled = filtered.length === 0;
    dom.startWrongQuizBtn.textContent = `开始刷错题（共 ${filtered.length} 题）`;

    if (allWrongBook.length === 0) {
      dom.wrongCtaSummary.textContent = "目前错题本为空，答错的题目或刷题时手动「☆ 收藏」的题目都会收入这里";
    } else if (filtered.length === 0) {
      dom.wrongCtaSummary.innerHTML = `错题本共有 <strong>${allWrongBook.length}</strong> 题，当前筛选条件下无匹配题目`;
    } else {
      const bucketLabels = ui.wrongBuckets.has("all")
        ? "全部（错题 + 收藏）"
        : WRONG_BUCKETS.filter((b) => ui.wrongBuckets.has(b.key))
            .map((b) => b.label)
            .join(" + ");
      dom.wrongCtaSummary.innerHTML = `筛选：<strong>${escapeHtml(bucketLabels)}</strong> · 匹配 <strong>${filtered.length}</strong> 题`;
    }

    dom.wrongListSubtitle.textContent =
      filtered.length > 0
        ? `共匹配 ${filtered.length} 题（带「★ 手动收藏」标注为你主动加入的题目，支持单题重练、取消收藏或清零错次）`
        : "当前筛选条件下没有题目";

    if (allWrongBook.length === 0) {
      dom.wrongListBody.innerHTML = `
        <div class="empty-state">
          <h3>错题本暂时为空</h3>
          <p>刷题时答错的题目会自动累计错题次数，也可以点击右上角「☆ 收藏到错题本」把重点题手动加入「★ 收藏」分类。</p>
          <button type="button" class="btn btn-primary btn-sm" id="goChaptersEmptyBtn">去章节题库刷题</button>
        </div>
      `;
      const goBtn = $("goChaptersEmptyBtn");
      if (goBtn) goBtn.addEventListener("click", () => setActiveTab("chapters"));
      return;
    }

    if (filtered.length === 0) {
      dom.wrongListBody.innerHTML = `
        <div class="empty-state">
          <h3>当前筛选条件没有匹配的题目</h3>
          <p>你可以切换「★ 收藏」或其他错题次数标签，或重置为查看全部。</p>
          <button type="button" class="btn btn-soft btn-sm" id="resetWrongFilterBtn">查看全部</button>
        </div>
      `;
      const resetBtn = $("resetWrongFilterBtn");
      if (resetBtn) {
        resetBtn.addEventListener("click", () => {
          ui.wrongBuckets = new Set(["all"]);
          ui.wrongChapterFilter = "all";
          renderWrongTab();
        });
      }
      return;
    }

    dom.wrongListBody.innerHTML = filtered
      .map((q) => {
        const rec = getRecord(q.id);
        const snippet = htmlToSnippet(q.stemHtml, 95);
        const supTag = q.isSupplement ? `<span class="pill pill-teal">在线补充</span>` : "";
        const bookmarkTag = rec.bookmarked ? `<span class="pill pill-bookmark">★ 手动收藏</span>` : "";
        const wrongTag = rec.wrongCount > 0 ? `<span class="pill pill-danger">错 ${rec.wrongCount} 次</span>` : "";
        const unbookmarkBtn = rec.bookmarked
          ? `<button type="button" class="btn btn-ghost btn-sm btn-amber-text" data-action="unbookmark-one" data-qid="${escapeHtml(q.id)}">取消收藏</button>`
          : "";
        const clearWrongBtn = rec.wrongCount > 0
          ? `<button type="button" class="btn btn-ghost btn-sm btn-danger-text" data-action="clear-one" data-qid="${escapeHtml(q.id)}">清零错次</button>`
          : "";

        return `
          <div class="wrong-item ${rec.bookmarked ? "is-bookmarked" : ""}" data-qid="${escapeHtml(q.id)}">
            <div class="wrong-item-main">
              <div class="wrong-item-meta">
                <span class="pill pill-primary">${escapeHtml(q.chapterCode)}</span>
                <span class="pill pill-neutral">${escapeHtml(q.numberLabel)}</span>
                ${supTag}
                ${bookmarkTag}
                ${wrongTag}
              </div>
              <div class="wrong-item-snippet">${escapeHtml(snippet)}</div>
            </div>
            <div class="wrong-item-actions">
              <button type="button" class="btn btn-soft btn-sm" data-action="practice-one" data-qid="${escapeHtml(q.id)}">单题练</button>
              ${unbookmarkBtn}
              ${clearWrongBtn}
            </div>
          </div>
        `;
      })
      .join("");
  }

  // =========================================================================
  // Option Shuffling & Explanation Remapping
  // =========================================================================

  // Questions whose static explanation circuit PNGs contain hardcoded option-letter
  // annotations (e.g. "选 A", "正确（B）", "A 正确", "排 B、C"). Keep their original
  // option order so options, text explanations, and PNG diagrams stay 100% aligned.
  const FIXED_OPTION_ORDER_QUESTION_IDS = new Set([
    "ch_1_t5",
    "ch_2_t6",
    "ch_7_t2",
    "ch_8_t2",
    "ch_8_t3",
    "ch_8_t4",
    "ch_9_t1",
    "ch_11_t2",
    "ch_11_t3",
    "ch_11_t4",
    "ch_11_t6",
    "ch_11_t7",
    "ch_11_t8",
    "ch_11_t9",
    "ch_11_t10",
    "ch_11_t11",
    "ch_11_t12",
    "ch_11_t13",
    "ch_11_s1",
    "ch_12_t2",
    "ch_12_t3",
    "ch_12_t4",
    "ch_12_t6",
    "ch_12_t10",
    "ch_13_t2",
    "ch_13_t3",
    "ch_13_t4",
    "ch_14_t3",
    "ch_14_t8",
    "ch_14_s1",
    "ch_16_t2",
    "ch_16_t3",
    "ch_16_t8",
    "ch_16_t9",
    "ch_16_t10",
    "ch_16_s2",
    "ch_16_s5",
    "ch_16_s6",
    "ch_16_s9"
  ]);

  function isTailPinnedOption(opt) {
    if (!opt || !opt.html) return false;
    const plain = htmlToSnippet(opt.html, 80).trim();
    return /^(?:以上|上述|A\s*[、,，和与及]\s*B\s*两)/.test(plain);
  }

  function remapLetterList(listStr, origToDisplay, displayKeys) {
    const letters = listStr.match(/[A-D]/g) || [];
    const mapped = letters.map((ch) => origToDisplay[ch] || ch);
    if (mapped.length > 1 && /^[A-D](?:\s*[、/]\s*[A-D])+$/.test(listStr.trim())) {
      const sep = listStr.includes("/") ? "/" : "、";
      const sorted = mapped
        .slice()
        .sort((a, b) => displayKeys.indexOf(a) - displayKeys.indexOf(b));
      return sorted.join(sep);
    }
    let idx = 0;
    return listStr.replace(/[A-D]/g, () => mapped[idx++]);
  }

  function remapOptionLettersInText(text, origToDisplay, displayKeys, hasSchemeInOptions) {
    if (!text) return text;
    let out = text;

    // 1. 选项 A / 选项 A、B / 选 A
    out = out.replace(
      /(选项|选)(\s*)([A-D](?:\s*[、,，/和与及]\s*[A-D])*)(?![A-Za-z0-9_])/g,
      (_m, p1, sp, list) => p1 + sp + remapLetterList(list, origToDisplay, displayKeys)
    );

    // 2. A、B 两项 / A 项 / A 正确 / B、C 错误 / A 最合理 / B 法可调 (skip 原题 A 项)
    out = out.replace(
      /(原题\s*|[A-Za-z0-9_])?([A-D](?:\s*[、,，和与及]\s*[A-D])*)(?=\s*(?:两?项|正确|错误|最合理|法可调))/g,
      (match, prefix, list) => {
        if (prefix) return match;
        return remapLetterList(list, origToDisplay, displayKeys);
      }
    );

    // 3. 正确 B / 错误 C / 与 A 完全重图
    out = out.replace(
      /(正确|错误|与)(\s*)([A-D])(?![A-Za-z0-9_])/g,
      (_m, p1, sp, ch) => p1 + sp + (origToDisplay[ch] || ch)
    );

    // 4. vs B / vs C / vs D
    out = out.replace(
      /(vs\s+)([A-D])(?![A-Za-z0-9_])/g,
      (_m, p1, ch) => p1 + (origToDisplay[ch] || ch)
    );

    // 5. 不对称 B/C
    out = out.replace(
      /(不对称\s*)([A-D]\/[A-D])(?![A-Za-z0-9_])/g,
      (_m, p1, list) => p1 + remapLetterList(list, origToDisplay, displayKeys)
    );

    // 6. 图 A / 图 B (exclude 图 3-1 etc.)
    out = out.replace(
      /(图\s*)([A-D])(?![A-Za-z0-9_\-])/g,
      (_m, p1, ch) => p1 + (origToDisplay[ch] || ch)
    );

    // 7. 方案 A (only when options themselves do not refer to diagram 方案 A/B)
    if (!hasSchemeInOptions) {
      out = out.replace(
        /(方案\s*)([A-D])(?![A-Za-z0-9_])/g,
        (_m, p1, ch) => p1 + (origToDisplay[ch] || ch)
      );
    }

    return out;
  }

  function remapExplanationHtml(html, origToDisplay, displayKeys, hasSchemeInOptions) {
    if (!html) return html;
    const container = document.createElement("div");
    container.innerHTML = html;

    // 1. Remap .oa-badge letters and reorder .oa-item entries to match displayed A/B/C/D order
    container.querySelectorAll(".oa-list").forEach((listEl) => {
      const items = Array.from(listEl.children).filter(
        (el) => el.classList && el.classList.contains("oa-item")
      );
      if (items.length === 0) return;

      const decorated = items.map((item, origIdx) => {
        const badge = item.querySelector(".oa-badge");
        let rank = 999;
        if (badge) {
          const m = String(badge.textContent || "").match(/^\s*([A-D])(\s*·\s*[\s\S]*)$/);
          if (m && origToDisplay[m[1]]) {
            const newKey = origToDisplay[m[1]];
            badge.textContent = newKey + m[2];
            const pos = displayKeys.indexOf(newKey);
            rank = pos >= 0 ? pos : 998;
          }
        }
        return { item, rank, origIdx };
      });

      decorated.sort((a, b) => a.rank - b.rank || a.origIdx - b.origIdx);
      decorated.forEach(({ item }) => listEl.appendChild(item));
    });

    // 2. Remap option-letter references in prose text nodes (skip .oa-badge and .math)
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let currentNode = walker.nextNode();
    while (currentNode) {
      const parentEl = currentNode.parentElement;
      if (!parentEl || !parentEl.closest(".oa-badge, .math")) {
        textNodes.push(currentNode);
      }
      currentNode = walker.nextNode();
    }
    textNodes.forEach((node) => {
      const updated = remapOptionLettersInText(
        node.nodeValue,
        origToDisplay,
        displayKeys,
        hasSchemeInOptions
      );
      if (updated !== node.nodeValue) {
        node.nodeValue = updated;
      }
    });

    // 3. Remap lightbox captions and image alt attributes
    container.querySelectorAll("[data-lightbox-caption]").forEach((el) => {
      const cap = el.getAttribute("data-lightbox-caption");
      if (cap) {
        el.setAttribute(
          "data-lightbox-caption",
          remapOptionLettersInText(cap, origToDisplay, displayKeys, hasSchemeInOptions)
        );
      }
    });
    container.querySelectorAll("img[alt]").forEach((img) => {
      const alt = img.getAttribute("alt");
      if (alt) {
        img.setAttribute(
          "alt",
          remapOptionLettersInText(alt, origToDisplay, displayKeys, hasSchemeInOptions)
        );
      }
    });

    return container.innerHTML;
  }

  function buildShuffledQuestion(rawQ) {
    const q = (rawQ && questionMap.get(rawQ.id)) || rawQ;
    if (!q || FIXED_OPTION_ORDER_QUESTION_IDS.has(q.id)) return q;
    const origOptions = Array.isArray(q.options) ? q.options : [];
    if (origOptions.length <= 1) return q;

    const pinLast =
      origOptions.length >= 3 && isTailPinnedOption(origOptions[origOptions.length - 1]);
    const shuffledRaw = pinLast
      ? shuffleArray(origOptions.slice(0, -1)).concat(origOptions[origOptions.length - 1])
      : shuffleArray(origOptions);

    const displayKeys = origOptions.map((o) => o.key);
    const origToDisplay = {};
    const newOptions = shuffledRaw.map((opt, idx) => {
      const newKey = displayKeys[idx];
      origToDisplay[opt.key] = newKey;
      return {
        ...opt,
        key: newKey,
        origKey: opt.key
      };
    });

    const newAnswer = q.answer && origToDisplay[q.answer] ? origToDisplay[q.answer] : q.answer;
    let newAnswerDisplay = q.answerDisplay || newAnswer;
    if (q.answerDisplay && origToDisplay[q.answerDisplay]) {
      newAnswerDisplay = origToDisplay[q.answerDisplay];
    } else if (
      q.answerDisplay &&
      q.answer &&
      origToDisplay[q.answer] &&
      q.answerDisplay.startsWith(q.answer)
    ) {
      newAnswerDisplay = origToDisplay[q.answer] + q.answerDisplay.slice(q.answer.length);
    }

    const hasSchemeInOptions = origOptions.some((o) => /方案\s*[A-D]/.test(o.html || ""));
    const newExplanationHtml = remapExplanationHtml(
      q.explanationHtml || "",
      origToDisplay,
      displayKeys,
      hasSchemeInOptions
    );

    return {
      ...q,
      options: newOptions,
      answer: newAnswer,
      answerDisplay: newAnswerDisplay,
      explanationHtml: newExplanationHtml,
      optionMap: origToDisplay
    };
  }

  // =========================================================================
  // Quiz Session Lifecycle
  // =========================================================================

  function startQuizSession(questions, metaConfig) {
    if (!questions || questions.length === 0) {
      showToast("当前没有可练习的题目");
      return;
    }

    const baseQuestions = questions.map((q) => questionMap.get(q.id) || q);
    const ordered = metaConfig.order === "random" ? shuffleArray(baseQuestions) : baseQuestions.slice();
    const prepared = ordered.map((q) => buildShuffledQuestion(q));

    session = {
      mode: metaConfig.mode, // "chapters" | "wrong" | "single" | "retryWrong"
      modeLabel: metaConfig.modeLabel,
      order: metaConfig.order,
      sourceQuestionIds: baseQuestions.map((q) => q.id),
      questions: prepared,
      index: 0,
      countedChapters: new Set(),
      // Map questionIndex -> { selectedKey, isCorrect, isPrintViewed, wrongCountBefore, clearedMastered }
      answers: new Map()
    };

    switchView("quiz");
    renderCurrentQuestion();
    dom.questionCard.scrollTop = 0;
    dom.answerPanel.scrollTop = 0;
  }

  function getRoundStats() {
    let answered = 0;
    let correct = 0;
    let wrong = 0;
    let printViewed = 0;

    session.answers.forEach((ans) => {
      if (ans.isPrintViewed) {
        printViewed++;
      } else {
        answered++;
        if (ans.isCorrect) correct++;
        else wrong++;
      }
    });

    const totalCompleted = answered + printViewed;
    const accuracy = answered > 0 ? Math.round((correct / answered) * 100) : null;
    return { answered, correct, wrong, printViewed, totalCompleted, accuracy };
  }

  function renderCurrentQuestion() {
    const q = session.questions[session.index];
    const total = session.questions.length;
    const currentNum = session.index + 1;
    const ans = session.answers.get(session.index) || null;
    const rec = getRecord(q.id);
    const stats = getRoundStats();

    // Top bar
    dom.quizModePill.textContent = session.modeLabel;
    if (total > 1) {
      dom.quizOrderToggleBtn.hidden = false;
      const isRandom = session.order === "random";
      dom.quizOrderToggleBtn.classList.toggle("is-random", isRandom);
      dom.quizOrderToggleBtn.textContent = isRandom ? "顺序：随机 ⇄" : "顺序：默认 ⇄";
    } else {
      dom.quizOrderToggleBtn.hidden = true;
    }
    dom.quizProgressText.textContent = `第 ${currentNum} / ${total} 题`;
    dom.quizProgressBar.style.width = `${Math.round((currentNum / total) * 100)}%`;

    if (stats.answered > 0) {
      dom.quizAccuracyText.textContent = `本轮 ✓ ${stats.correct} · ✗ ${stats.wrong}（${stats.accuracy}%）`;
    } else if (stats.printViewed > 0) {
      dom.quizAccuracyText.textContent = `已查看 ${stats.printViewed} 道勘误题`;
    } else {
      dom.quizAccuracyText.textContent = "本轮暂未作答";
    }

    // Meta badges
    const chapterRuns = getChapterRunCount(q.chapterId);
    const metaPills = [
      `<span class="pill pill-primary">${escapeHtml(q.chapterCode)} · ${escapeHtml(q.chapterTitle)}</span>`,
      `<span class="pill pill-neutral">${escapeHtml(q.numberLabel)}</span>`,
      `<span class="pill pill-run ${chapterRuns > 0 ? "has-runs" : ""}">本章已刷 ${chapterRuns} 次</span>`
    ];
    if (q.isSupplement) {
      metaPills.push(`<span class="pill pill-teal">在线补充题</span>`);
    }
    if (q.isPrintError) {
      metaPills.push(`<span class="pill pill-amber">教材原图印刷异常题</span>`);
    }
    if (rec.wrongCount > 0) {
      metaPills.push(`<span class="pill pill-danger" id="liveWrongBadge">累计错 ${rec.wrongCount} 次</span>`);
    }
    dom.questionMeta.innerHTML = metaPills.join("");
    renderBookmarkButton(rec);

    // Stem
    dom.questionStem.innerHTML = prepareHtmlMedia(q.stemHtml || "");
    hydrateEncryptedImages(dom.questionStem);

    // Figures
    if (Array.isArray(q.images) && q.images.length > 0) {
      dom.questionFigures.hidden = false;
      dom.questionFigures.innerHTML = q.images
        .map(
          (img, i) => `
          <figure class="figure-item" data-img-index="${i}" tabindex="0" role="button" aria-label="放大查看${escapeHtml(img.caption || "附图")}">
            <img ${encryptedMode ? `src="${TRANSPARENT_PIXEL}" data-enc-src="${escapeHtml(img.src)}"` : `src="${escapeHtml(img.src)}"`} alt="${escapeHtml(img.caption || "电路附图")}" loading="eager">
            <figcaption class="figure-caption">
              <span>${escapeHtml(img.caption || "附图")}</span>
              <span class="figure-zoom-hint">点击放大</span>
            </figcaption>
          </figure>
        `
        )
        .join("");

      // Handle broken image fallback gracefully
      dom.questionFigures.querySelectorAll("img").forEach((imgEl) => {
        imgEl.addEventListener("error", () => {
          const fig = imgEl.closest(".figure-item");
          if (!fig) return;
          const caption = imgEl.alt || "附图";
          imgEl.remove();
          const fallback = document.createElement("div");
          fallback.className = "figure-fallback";
          fallback.textContent = `图片暂不可用：${caption}`;
          fig.insertBefore(fallback, fig.firstChild);
        });
      });
      hydrateEncryptedImages(dom.questionFigures);
    } else {
      dom.questionFigures.hidden = true;
      dom.questionFigures.innerHTML = "";
    }

    // Print-error notice bar (visible before answering)
    dom.printErrorBar.hidden = !(q.isPrintError && !ans);

    // Options
    const isLocked = !!ans;
    dom.optionsList.innerHTML = (q.options || [])
      .map((opt) => {
        let cls = "option-btn";
        let statusText = "";

        if (isLocked) {
          if (q.isPrintError) {
            if (ans.selectedKey === opt.key) {
              cls += " is-amber-selected";
              statusText = "你的选择";
            } else {
              cls += " is-muted";
            }
          } else {
            const isTrueAnswer = opt.key === q.answer;
            const isSelected = opt.key === ans.selectedKey;
            if (isTrueAnswer) {
              cls += " is-correct";
              statusText = isSelected ? "✓ 回答正确" : "✓ 正确答案";
            } else if (isSelected) {
              cls += " is-wrong";
              statusText = "✗ 你的选择";
            } else {
              cls += " is-muted";
            }
          }
        }

        return `
          <button type="button" class="${cls}" data-option-key="${escapeHtml(opt.key)}" ${isLocked ? "disabled" : ""}>
            <span class="option-key">${escapeHtml(opt.key)}</span>
            <span class="option-content">${prepareHtmlMedia(opt.html || "")}</span>
            ${statusText ? `<span class="option-status">${statusText}</span>` : ""}
          </button>
        `;
      })
      .join("");
    hydrateEncryptedImages(dom.optionsList);

    // Feedback & Explanation
    dom.answerPanel.classList.toggle("is-answered", Boolean(ans));
    dom.answerPlaceholder.hidden = Boolean(ans);
    if (ans) {
      renderFeedbackAndExplanation(q, ans);
    } else {
      dom.feedbackWrap.hidden = true;
    }

    // Bottom navigation
    dom.prevQuestionBtn.disabled = session.index === 0;
    const isLast = session.index === total - 1;
    const nextLabel = isLast ? "查看本轮总结 →" : "下一题 →";
    dom.nextQuestionBtn.textContent = nextLabel;
    if (dom.quickNextQuestionBtn) dom.quickNextQuestionBtn.textContent = nextLabel;
  }

  function renderBookmarkButton(rec) {
    const isBookmarked = Boolean(rec && rec.bookmarked);
    dom.bookmarkToggleBtn.classList.toggle("is-bookmarked", isBookmarked);
    dom.bookmarkToggleBtn.setAttribute("aria-pressed", String(isBookmarked));
    dom.bookmarkToggleBtn.textContent = isBookmarked ? "★ 已收藏（在错题本）" : "☆ 收藏到错题本";
  }

  function renderFeedbackAndExplanation(q, ans) {
    const rec = getRecord(q.id);
    dom.feedbackWrap.hidden = false;

    // Retrigger reveal animation smoothly on new answer
    dom.feedbackWrap.style.animation = "none";
    void dom.feedbackWrap.offsetHeight;
    dom.feedbackWrap.style.animation = "";

    if (ans.isPrintViewed) {
      dom.feedbackBanner.className = "feedback-banner is-amber";
      dom.feedbackBanner.innerHTML = `
        <span>教材原图印刷异常题 · 已展开解析（本题不计入错题统计）</span>
      `;
    } else if (ans.isCorrect) {
      dom.feedbackBanner.className = "feedback-banner is-correct";
      const showMasterBtn = rec.wrongCount > 0;
      const masterActionHtml = showMasterBtn
        ? `<button type="button" class="btn btn-success-soft btn-sm" id="markMasteredBtn">标记已掌握（清零错 ${rec.wrongCount} 次）</button>`
        : ans.clearedMastered
          ? `<span class="pill pill-success">已标记掌握 · 错次已清零</span>`
          : "";

      dom.feedbackBanner.innerHTML = `
        <span>✓ 回答正确！</span>
        ${masterActionHtml}
      `;

      const masterBtn = $("markMasteredBtn");
      if (masterBtn) {
        masterBtn.addEventListener("click", () => {
          clearQuestionWrongCount(q.id);
          ans.clearedMastered = true;
          renderHeaderStats();
          renderCurrentQuestion();
          showToast("已清零本题错题次数");
        });
      }
    } else {
      dom.feedbackBanner.className = "feedback-banner is-wrong";
      dom.feedbackBanner.innerHTML = `
        <span>✗ 回答错误 · 累计错 ${rec.wrongCount} 次</span>
        <span class="pill pill-danger">正确答案：${escapeHtml(q.answerDisplay || q.answer)}</span>
      `;
    }

    // Explanation card
    const badges = [
      `<span class="pill pill-primary">参考答案：${escapeHtml(q.answerDisplay || q.answer)}</span>`
    ];
    if (Array.isArray(q.explanationCircuits) && q.explanationCircuits.length > 0) {
      badges.push(`<span class="pill pill-teal">含解析电路图</span>`);
    }
    if (q.hasPrintNote || q.isPrintError) {
      badges.push(`<span class="pill pill-amber">含勘误/印刷说明</span>`);
    }
    dom.explanationBadges.innerHTML = badges.join("");
    dom.explanationBody.innerHTML = prepareHtmlMedia(q.explanationHtml || "<p>暂无解析。</p>");
    attachFigureErrorFallback(dom.explanationBody);
    hydrateEncryptedImages(dom.explanationBody);
    dom.answerPanel.scrollTop = 0;
  }

  function handleOptionSelect(optionKey) {
    if (!session || ui.view !== "quiz") return;
    if (session.answers.has(session.index)) return;

    const q = session.questions[session.index];
    const now = Date.now();
    const prevRec = getRecord(q.id);

    if (q.isPrintError) {
      // Do not penalize / increment wrongCount for printing-error questions
      updateRecord(q.id, (rec) => ({
        ...rec,
        attemptCount: rec.attemptCount + 1,
        lastAttemptAt: now
      }));

      session.answers.set(session.index, {
        selectedKey: optionKey,
        isCorrect: false,
        isPrintViewed: true,
        wrongCountBefore: prevRec.wrongCount,
        clearedMastered: false
      });
    } else {
      const isCorrect = optionKey === q.answer;
      updateRecord(q.id, (rec) => ({
        ...rec,
        attemptCount: rec.attemptCount + 1,
        correctCount: rec.correctCount + (isCorrect ? 1 : 0),
        wrongCount: rec.wrongCount + (isCorrect ? 0 : 1),
        lastWrongAt: isCorrect ? rec.lastWrongAt : now,
        lastAttemptAt: now
      }));

      session.answers.set(session.index, {
        selectedKey: optionKey,
        isCorrect,
        isPrintViewed: false,
        wrongCountBefore: prevRec.wrongCount,
        clearedMastered: false
      });
    }

    checkAndRecordChapterRuns(false);
    renderHeaderStats();
    renderCurrentQuestion();

    // On mobile / stacked layout, bring the feedback banner smoothly into view
    if (window.innerWidth < 1080 || ui.quizLayout === "stacked") {
      requestAnimationFrame(() => {
        if (dom.answerPanel && !dom.answerPanel.hidden) {
          const rect = dom.answerPanel.getBoundingClientRect();
          if (rect.top > window.innerHeight * 0.72) {
            dom.answerPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
          }
        }
      });
    }
  }

  function checkAndRecordChapterRuns(finalizeRound) {
    if (!session || session.mode !== "chapters") return;
    if (!session.countedChapters) session.countedChapters = new Set();

    const perChapter = new Map();
    session.questions.forEach((q, idx) => {
      let info = perChapter.get(q.chapterId);
      if (!info) {
        info = { total: 0, done: 0 };
        perChapter.set(q.chapterId, info);
      }
      info.total++;
      if (session.answers.has(idx)) info.done++;
    });

    let changed = false;
    perChapter.forEach((info, chapterId) => {
      if (session.countedChapters.has(chapterId)) return;
      const completedAll = info.total > 0 && info.done >= info.total;
      const completedOnFinish = finalizeRound && info.done > 0;
      if (completedAll || completedOnFinish) {
        session.countedChapters.add(chapterId);
        if (!store.chapterRuns || typeof store.chapterRuns !== "object") {
          store.chapterRuns = {};
        }
        store.chapterRuns[chapterId] = getChapterRunCount(chapterId) + 1;
        changed = true;
      }
    });

    if (changed) {
      saveStore();
    }
  }

  function goToQuestion(idx) {
    if (!session) return;
    if (idx < 0 || idx >= session.questions.length) return;
    if (document.activeElement && typeof document.activeElement.blur === "function") {
      document.activeElement.blur();
    }
    session.index = idx;
    renderCurrentQuestion();
    dom.questionCard.scrollTop = 0;
    dom.answerPanel.scrollTop = 0;
    // Scroll card smoothly into view if user scrolled down
    if (window.scrollY > 90) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  function toggleCurrentSessionOrder() {
    if (!session || session.questions.length <= 1) return;
    const nextOrder = session.order === "random" ? "sequential" : "random";
    session.order = nextOrder;

    const sortDefault = (arr) =>
      arr.slice().sort((a, b) => questionOrderMap.get(a.id) - questionOrderMap.get(b.id));

    if (session.answers.size === 0) {
      session.questions =
        nextOrder === "random" ? shuffleArray(session.questions) : sortDefault(session.questions);
      session.index = 0;
      renderCurrentQuestion();
      showToast(nextOrder === "random" ? "已切换为随机顺序（题目已打乱）" : "已切换为默认顺序");
      return;
    }

    // Preserve already-answered questions and current index; reorder remaining unanswered questions after current
    const remainingSlots = [];
    const remainingQuestions = [];
    for (let i = session.index + 1; i < session.questions.length; i++) {
      if (!session.answers.has(i)) {
        remainingSlots.push(i);
        remainingQuestions.push(session.questions[i]);
      }
    }

    if (remainingSlots.length > 0) {
      const reordered =
        nextOrder === "random" ? shuffleArray(remainingQuestions) : sortDefault(remainingQuestions);
      remainingSlots.forEach((slotIdx, k) => {
        session.questions[slotIdx] = reordered[k];
      });
    }

    renderCurrentQuestion();
    if (remainingSlots.length > 0) {
      showToast(
        nextOrder === "random"
          ? "已切换为随机顺序（后续未做题已打乱）"
          : "已切换为默认顺序（后续未做题已重排）"
      );
    } else {
      showToast(nextOrder === "random" ? "已切换为随机顺序" : "已切换为默认顺序");
    }
  }

  function goNextOrFinish() {
    if (!session) return;
    if (session.index < session.questions.length - 1) {
      goToQuestion(session.index + 1);
    } else {
      openSummaryView();
    }
  }

  // =========================================================================
  // Round Summary View
  // =========================================================================

  function openSummaryView() {
    if (!session) return;
    checkAndRecordChapterRuns(true);
    const stats = getRoundStats();
    const total = session.questions.length;
    const unanswered = total - stats.totalCompleted;

    dom.summaryModePill.textContent = session.modeLabel;
    ui.summaryOrder = session.order === "random" ? "random" : "sequential";
    syncSegmentedControls();

    const subtitleParts = [`共 ${total} 题`, `已作答 ${stats.answered} 题`];
    if (stats.printViewed > 0) subtitleParts.push(`勘误题 ${stats.printViewed} 题`);
    if (unanswered > 0) subtitleParts.push(`未作答 ${unanswered} 题`);
    dom.summarySubtitle.textContent = subtitleParts.join(" · ");

    const pct = stats.accuracy === null ? "--" : `${stats.accuracy}%`;
    dom.summaryAccuracyNum.textContent = pct;
    dom.summaryAccuracyBadge.className = "accuracy-badge";
    if (stats.accuracy !== null) {
      if (stats.accuracy >= 85) dom.summaryAccuracyBadge.classList.add("is-high");
      else if (stats.accuracy < 60) dom.summaryAccuracyBadge.classList.add("is-low");
    }

    dom.summaryMetrics.innerHTML = `
      <div class="metric-box">
        <div class="metric-value">${total}</div>
        <div class="metric-label">本轮题数</div>
      </div>
      <div class="metric-box">
        <div class="metric-value">${stats.answered}</div>
        <div class="metric-label">有效作答</div>
      </div>
      <div class="metric-box">
        <div class="metric-value is-success">${stats.correct}</div>
        <div class="metric-label">答对</div>
      </div>
      <div class="metric-box">
        <div class="metric-value is-danger">${stats.wrong}</div>
        <div class="metric-label">答错</div>
      </div>
    `;

    // Collect wrong questions from this round
    const roundWrongs = [];
    session.questions.forEach((q, idx) => {
      const ans = session.answers.get(idx);
      if (ans && !ans.isPrintViewed && !ans.isCorrect) {
        roundWrongs.push({ q, ans });
      }
    });

    if (roundWrongs.length > 0) {
      dom.retryWrongRoundBtn.hidden = false;
      dom.retryWrongRoundBtn.textContent = `重刷本轮错题（${roundWrongs.length} 题）`;
      dom.summaryWrongCard.hidden = false;
      dom.summaryWrongList.innerHTML = roundWrongs
        .map(({ q, ans }) => {
          const rec = getRecord(q.id);
          const snippet = htmlToSnippet(q.stemHtml, 110);
          return `
            <details class="summary-wrong-item">
              <summary>
                <div class="summary-wrong-top">
                  <div class="wrong-item-meta">
                    <span class="pill pill-primary">${escapeHtml(q.chapterCode)}</span>
                    <span class="pill pill-neutral">${escapeHtml(q.numberLabel)}</span>
                    <span class="pill pill-danger">你的选择：${escapeHtml(ans.selectedKey)}</span>
                    <span class="pill pill-success">参考答案：${escapeHtml(q.answerDisplay || q.answer)}</span>
                  </div>
                  <div class="wrong-item-meta">
                    <button type="button" class="bookmark-btn bookmark-btn-sm ${rec.bookmarked ? "is-bookmarked" : ""}" data-summary-bookmark="${escapeHtml(q.id)}" aria-pressed="${rec.bookmarked}">
                      ${rec.bookmarked ? "★ 已收藏" : "☆ 收藏"}
                    </button>
                    <span class="pill pill-danger">累计错 ${rec.wrongCount} 次</span>
                  </div>
                </div>
                <div class="wrong-item-snippet">${escapeHtml(snippet)}</div>
              </summary>
              <div class="summary-wrong-detail">
                ${prepareHtmlMedia(q.explanationHtml || "<p>暂无解析。</p>")}
              </div>
            </details>
          `;
        })
        .join("");
      attachFigureErrorFallback(dom.summaryWrongList);
      hydrateEncryptedImages(dom.summaryWrongList);
    } else {
      dom.retryWrongRoundBtn.hidden = true;
      dom.summaryWrongCard.hidden = true;
      dom.summaryWrongList.innerHTML = "";
    }

    switchView("summary");
  }

  // =========================================================================
  // Modals: Answer Sheet & Image Lightbox
  // =========================================================================

  function openSheetModal() {
    if (!session) return;
    dom.sheetGrid.innerHTML = session.questions
      .map((_q, idx) => {
        const ans = session.answers.get(idx);
        let cls = "sheet-cell";
        if (ans) {
          if (ans.isPrintViewed) cls += " is-amber";
          else if (ans.isCorrect) cls += " is-correct";
          else cls += " is-wrong";
        }
        if (idx === session.index) cls += " is-current";
        return `<button type="button" class="${cls}" data-jump-idx="${idx}">${idx + 1}</button>`;
      })
      .join("");

    dom.sheetModal.hidden = false;
  }

  function closeSheetModal() {
    dom.sheetModal.hidden = true;
  }

  function attachFigureErrorFallback(container) {
    if (!container) return;
    container.querySelectorAll(".figure-item img").forEach((imgEl) => {
      if (imgEl.dataset.fallbackBound) return;
      imgEl.dataset.fallbackBound = "1";
      imgEl.addEventListener("error", () => {
        const fig = imgEl.closest(".figure-item");
        if (!fig) return;
        const caption = imgEl.alt || "电路图";
        imgEl.remove();
        const fallback = document.createElement("div");
        fallback.className = "figure-fallback";
        fallback.textContent = `图片暂不可用：${caption}`;
        fig.insertBefore(fallback, fig.firstChild);
      });
    });
  }

  function openLightbox(src, caption) {
    dom.lightboxImg.alt = caption || "电路附图";
    dom.lightboxCaption.textContent = caption || "附图大图";
    dom.lightboxStage.classList.remove("is-zoomed");
    dom.lightboxZoomBtn.textContent = "放大查看";
    dom.lightboxModal.hidden = false;
    if (encryptedMode && src && src.startsWith("images/")) {
      dom.lightboxImg.src = TRANSPARENT_PIXEL;
      resolveImageUrl(src)
        .then((blobUrl) => {
          if (!dom.lightboxModal.hidden) dom.lightboxImg.src = blobUrl;
        })
        .catch(() => {
          showToast("图片解密加载失败");
        });
    } else {
      dom.lightboxImg.src = src;
    }
  }

  function closeLightbox() {
    dom.lightboxModal.hidden = true;
    dom.lightboxImg.src = "";
  }

  function toggleLightboxZoom() {
    const zoomed = dom.lightboxStage.classList.toggle("is-zoomed");
    dom.lightboxZoomBtn.textContent = zoomed ? "适配屏幕" : "放大查看";
  }

  function openSyncModal() {
    if (dom.syncTokenInput) dom.syncTokenInput.value = syncConfig.token || "";
    if (dom.syncGistIdInput) dom.syncGistIdInput.value = syncConfig.gistId || "";
    if (dom.pairQrBox) dom.pairQrBox.hidden = true;
    updateSyncUi();
    dom.syncModal.hidden = false;
  }

  function closeSyncModal() {
    dom.syncModal.hidden = true;
  }

  function renderPairingQr() {
    const url = buildPairingUrl();
    if (!url) {
      showToast("请先完成 GitHub Gist 同步配置");
      return;
    }
    if (!window.SimpleQR || !dom.pairQrCanvas) {
      showToast("二维码模块未加载");
      return;
    }
    try {
      window.SimpleQR.renderToCanvas(dom.pairQrCanvas, url, { size: 220, quiet: 4 });
      dom.pairQrBox.hidden = false;
      showToast("配对二维码已生成，请用 iPhone 相机扫码");
    } catch (err) {
      showToast("二维码生成失败：" + (err && err.message ? err.message : "内容过长"));
    }
  }

  // =========================================================================
  // Export / Import Records
  // =========================================================================

  function exportRecords() {
    const payload = {
      app: "电工学实验预习检测刷题",
      version: 1,
      exportedAt: new Date().toISOString(),
      records: store.records,
      chapterRuns: store.chapterRuns
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    a.href = url;
    a.download = `电工学实验刷题记录_${today}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast("已导出刷题记录 JSON");
  }

  function importRecordsFromFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ""));
        const incoming = parsed && typeof parsed.records === "object" ? parsed.records : null;
        if (!incoming) {
          showToast("文件格式不正确，未找到 records 字段");
          return;
        }
        let importedCount = 0;
        const cleanRecords = {};
        Object.keys(incoming).forEach((qid) => {
          if (!questionMap.has(qid)) return;
          const r = incoming[qid];
          if (!r || typeof r !== "object") return;
          const isBookmarked = Boolean(r.bookmarked);
          cleanRecords[qid] = {
            attemptCount: Math.max(0, Number(r.attemptCount) || 0),
            correctCount: Math.max(0, Number(r.correctCount) || 0),
            wrongCount: Math.max(0, Number(r.wrongCount) || 0),
            lastWrongAt: Math.max(0, Number(r.lastWrongAt) || 0),
            lastAttemptAt: Math.max(0, Number(r.lastAttemptAt) || 0),
            bookmarked: isBookmarked,
            bookmarkedAt: isBookmarked ? (Number(r.bookmarkedAt) || Date.now()) : null
          };
          importedCount++;
        });

        store.records = cleanRecords;
        if (parsed.chapterRuns && typeof parsed.chapterRuns === "object") {
          const cleanRuns = {};
          Object.keys(parsed.chapterRuns).forEach((cid) => {
            if (!chapterMap.has(cid)) return;
            const n = Math.max(0, Math.floor(Number(parsed.chapterRuns[cid]) || 0));
            if (n > 0) cleanRuns[cid] = n;
          });
          store.chapterRuns = cleanRuns;
        }
        saveStore();
        renderAllHome();
        if (ui.view === "quiz" && session) renderCurrentQuestion();
        showToast(`成功导入 ${importedCount} 条题目记录`);
      } catch (_err) {
        showToast("JSON 解析失败，请检查导入文件");
      }
    };
    reader.readAsText(file, "utf-8");
  }

  // =========================================================================
  // Event Binding
  // =========================================================================

  function bindEvents() {
    // Brand returns home
    const goHome = () => {
      closeSheetModal();
      closeLightbox();
      switchView("home");
    };
    dom.brandHomeBtn.addEventListener("click", goHome);
    dom.brandHomeBtn.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        goHome();
      }
    });

    // Header tools
    dom.exportBtn.addEventListener("click", exportRecords);
    dom.importBtn.addEventListener("click", () => {
      dom.importFileInput.value = "";
      dom.importFileInput.click();
    });
    dom.importFileInput.addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) importRecordsFromFile(file);
    });
    dom.clearAllBtn.addEventListener("click", () => {
      const ok = window.confirm("确定要清空全部刷题进度与错题记录吗？此操作无法撤销。");
      if (!ok) return;
      clearAllRecords();
      renderAllHome();
      if (ui.view === "quiz" && session) renderCurrentQuestion();
      showToast("已清空全部刷题记录");
    });

    // Mode tabs
    dom.tabChapters.addEventListener("click", () => setActiveTab("chapters"));
    dom.tabWrong.addEventListener("click", () => setActiveTab("wrong"));

    // Chapter quick-select
    dom.selectAllChaptersBtn.addEventListener("click", () => {
      data.chapters.forEach((ch) => ui.selectedChapters.add(ch.id));
      saveStore();
      renderChapterTab();
    });

    dom.clearChaptersBtn.addEventListener("click", () => {
      ui.selectedChapters.clear();
      saveStore();
      renderChapterTab();
    });

    if (dom.selectKeyChaptersBtn) {
      dom.selectKeyChaptersBtn.addEventListener("click", () => {
        ui.selectedChapters.clear();
        data.chapters.forEach((ch) => {
          if (isKeyChapter(ch)) {
            ui.selectedChapters.add(ch.id);
          }
        });
        saveStore();
        renderChapterTab();
      });
    }

    dom.selectWrongChaptersBtn.addEventListener("click", () => {
      ui.selectedChapters.clear();
      for (const q of data.questions) {
        if (isInWrongBook(getRecord(q.id))) {
          ui.selectedChapters.add(q.chapterId);
        }
      }
      saveStore();
      renderChapterTab();
    });

    // Chapter card selection (event delegation)
    dom.chapterGrid.addEventListener("click", (e) => {
      const card = e.target.closest(".chapter-card");
      if (!card) return;
      const chId = card.dataset.chapterId;
      if (!chId) return;
      if (ui.selectedChapters.has(chId)) {
        ui.selectedChapters.delete(chId);
      } else {
        ui.selectedChapters.add(chId);
      }
      saveStore();
      renderChapterTab();
    });

    // Chapter scope & order
    dom.scopeControl.addEventListener("click", (e) => {
      const btn = e.target.closest(".seg-btn");
      if (!btn || !btn.dataset.scope) return;
      ui.chapterScope = btn.dataset.scope;
      syncSegmentedControls();
      saveStore();
      updateChapterCta();
    });

    dom.orderControl.addEventListener("click", (e) => {
      const btn = e.target.closest(".seg-btn");
      if (!btn || !btn.dataset.order) return;
      ui.chapterOrder = btn.dataset.order;
      syncSegmentedControls();
      saveStore();
    });

    // Start Chapter Quiz
    dom.startChapterQuizBtn.addEventListener("click", () => {
      const qs = getFilteredChapterQuestions();
      startQuizSession(qs, {
        mode: "chapters",
        modeLabel: `章节刷题（${ui.selectedChapters.size} 章）`,
        order: ui.chapterOrder
      });
    });

    // Wrong-count filter chips
    dom.wrongCountChips.addEventListener("click", (e) => {
      const chip = e.target.closest(".filter-chip");
      if (!chip) return;
      const key = chip.dataset.bucket;
      if (!key) return;

      if (key === "all") {
        ui.wrongBuckets = new Set(["all"]);
      } else {
        ui.wrongBuckets.delete("all");
        if (ui.wrongBuckets.has(key)) {
          ui.wrongBuckets.delete(key);
        } else {
          ui.wrongBuckets.add(key);
        }
        if (ui.wrongBuckets.size === 0) {
          ui.wrongBuckets.add("all");
        }
      }
      renderWrongTab();
    });

    dom.wrongChapterSelect.addEventListener("change", (e) => {
      ui.wrongChapterFilter = e.target.value;
      renderWrongTab();
    });

    dom.wrongOrderControl.addEventListener("click", (e) => {
      const btn = e.target.closest(".seg-btn");
      if (!btn || !btn.dataset.order) return;
      ui.wrongOrder = btn.dataset.order;
      syncSegmentedControls();
      saveStore();
      renderWrongTab();
    });

    // Start Wrong-Question Quiz
    dom.startWrongQuizBtn.addEventListener("click", () => {
      const qs = getFilteredWrongQuestions();
      startQuizSession(qs, {
        mode: "wrong",
        modeLabel: "错题本刷题",
        order: ui.wrongOrder === "random" ? "random" : "sequential"
      });
    });

    dom.clearAllWrongBtn.addEventListener("click", () => {
      const ok = window.confirm("确定要清空错题本（清零全部错次并取消全部收藏）吗？（已刷题进度会保留）");
      if (!ok) return;
      clearWrongBook();
      renderAllHome();
      showToast("已清空错题本（含错次与收藏）");
    });

    // Wrong preview list item actions
    dom.wrongListBody.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-action]");
      if (!btn) return;
      const qid = btn.dataset.qid;
      const action = btn.dataset.action;
      if (!qid) return;

      if (action === "clear-one") {
        clearQuestionWrongCount(qid);
        renderAllHome();
        showToast("已清零该题错次");
      } else if (action === "unbookmark-one") {
        unbookmarkQuestion(qid);
        renderAllHome();
        showToast("已取消收藏");
      } else if (action === "practice-one") {
        const q = questionMap.get(qid);
        if (!q) return;
        startQuizSession([q], {
          mode: "single",
          modeLabel: "错题单题重练",
          order: "sequential"
        });
      }
    });

    // Quiz View controls
    dom.backHomeBtn.addEventListener("click", goHome);
    dom.quizOrderToggleBtn.addEventListener("click", toggleCurrentSessionOrder);
    dom.quizLayoutToggleBtn.addEventListener("click", toggleQuizLayout);
    dom.openSheetBtn.addEventListener("click", openSheetModal);
    if (dom.mobileSheetBtn) dom.mobileSheetBtn.addEventListener("click", openSheetModal);
    dom.prevQuestionBtn.addEventListener("click", () => goToQuestion(session.index - 1));
    dom.nextQuestionBtn.addEventListener("click", goNextOrFinish);
    if (dom.quickNextQuestionBtn) dom.quickNextQuestionBtn.addEventListener("click", goNextOrFinish);

    // Touch swipe left/right to navigate questions on mobile
    if (dom.quizWorkspace) {
      let swipeStartX = 0;
      let swipeStartY = 0;
      let swipeEligible = false;
      dom.quizWorkspace.addEventListener(
        "touchstart",
        (e) => {
          if (e.touches.length !== 1 || ui.view !== "quiz" || !session) {
            swipeEligible = false;
            return;
          }
          const t = e.target;
          if (t && t.closest && t.closest("table, .math-block, .mini-tables, input, select, textarea")) {
            swipeEligible = false;
            return;
          }
          swipeStartX = e.touches[0].clientX;
          swipeStartY = e.touches[0].clientY;
          swipeEligible = true;
        },
        { passive: true }
      );
      dom.quizWorkspace.addEventListener(
        "touchend",
        (e) => {
          if (!swipeEligible || !e.changedTouches || e.changedTouches.length !== 1) return;
          swipeEligible = false;
          if (!dom.lightboxModal.hidden || !dom.sheetModal.hidden || !dom.syncModal.hidden) return;
          const dx = e.changedTouches[0].clientX - swipeStartX;
          const dy = e.changedTouches[0].clientY - swipeStartY;
          if (Math.abs(dx) < 68 || Math.abs(dx) < Math.abs(dy) * 1.8) return;
          if (dx < 0) {
            goNextOrFinish();
          } else if (session && session.index > 0) {
            goToQuestion(session.index - 1);
          }
        },
        { passive: true }
      );
    }

    dom.bookmarkToggleBtn.addEventListener("click", () => {
      if (!session || ui.view !== "quiz") return;
      const q = session.questions[session.index];
      if (!q) return;
      const nextRec = toggleBookmark(q.id);
      renderBookmarkButton(nextRec);
      renderHeaderStats();
      showToast(nextRec.bookmarked ? "已收藏到错题本「★ 收藏」" : "已取消收藏");
    });

    dom.revealPrintErrorBtn.addEventListener("click", () => {
      handleOptionSelect(null);
    });

    dom.optionsList.addEventListener("click", (e) => {
      const btn = e.target.closest(".option-btn");
      if (!btn || btn.disabled) return;
      const key = btn.dataset.optionKey;
      if (key) handleOptionSelect(key);
    });

    // Click figures to open Lightbox
    const openFigureFromEvent = (target) => {
      const fig = target.closest(".figure-item");
      if (!fig || !session) return;
      const q = session.questions[session.index];
      const idx = Number(fig.dataset.imgIndex);
      const imgObj = q && q.images && q.images[idx];
      if (!imgObj) return;
      openLightbox(imgObj.src, imgObj.caption);
    };

    dom.questionFigures.addEventListener("click", (e) => openFigureFromEvent(e.target));
    dom.questionFigures.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openFigureFromEvent(e.target);
      }
    });

    // Click answer circuit diagrams inside explanation / summary wrong list to open Lightbox
    const openInlineFigureFromEvent = (target) => {
      const fig = target.closest(".figure-item[data-lightbox-src]");
      if (!fig) return;
      const src = fig.dataset.lightboxSrc;
      const caption = fig.dataset.lightboxCaption || "解析电路图";
      if (src) openLightbox(src, caption);
    };

    [dom.explanationBody, dom.summaryWrongList].forEach((container) => {
      if (!container) return;
      container.addEventListener("click", (e) => openInlineFigureFromEvent(e.target));
      container.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          const fig = e.target.closest(".figure-item[data-lightbox-src]");
          if (fig) {
            e.preventDefault();
            openInlineFigureFromEvent(fig);
          }
        }
      });
    });

    // Summary View actions
    dom.summaryOrderControl.addEventListener("click", (e) => {
      const btn = e.target.closest(".seg-btn");
      if (!btn || !btn.dataset.order) return;
      ui.summaryOrder = btn.dataset.order;
      syncSegmentedControls();
    });

    dom.retryWrongRoundBtn.addEventListener("click", () => {
      if (!session) return;
      const wrongQs = [];
      session.questions.forEach((q, idx) => {
        const ans = session.answers.get(idx);
        if (ans && !ans.isPrintViewed && !ans.isCorrect) wrongQs.push(q);
      });
      if (wrongQs.length === 0) return;
      const baseList =
        ui.summaryOrder === "sequential"
          ? wrongQs.slice().sort((a, b) => questionOrderMap.get(a.id) - questionOrderMap.get(b.id))
          : wrongQs;
      startQuizSession(baseList, {
        mode: "retryWrong",
        modeLabel: "重刷本轮错题",
        order: ui.summaryOrder
      });
    });

    dom.retrySameRoundBtn.addEventListener("click", () => {
      if (!session) return;
      const qs = session.sourceQuestionIds.map((id) => questionMap.get(id)).filter(Boolean);
      const baseList =
        ui.summaryOrder === "sequential"
          ? qs.slice().sort((a, b) => questionOrderMap.get(a.id) - questionOrderMap.get(b.id))
          : qs;
      startQuizSession(baseList, {
        mode: session.mode,
        modeLabel: session.modeLabel,
        order: ui.summaryOrder
      });
    });

    dom.summaryHomeBtn.addEventListener("click", goHome);

    dom.summaryWrongList.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-summary-bookmark]");
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const qid = btn.dataset.summaryBookmark;
      if (!qid) return;
      const nextRec = toggleBookmark(qid);
      btn.classList.toggle("is-bookmarked", nextRec.bookmarked);
      btn.setAttribute("aria-pressed", String(nextRec.bookmarked));
      btn.textContent = nextRec.bookmarked ? "★ 已收藏" : "☆ 收藏";
      renderHeaderStats();
      showToast(nextRec.bookmarked ? "已收藏到错题本「★ 收藏」" : "已取消收藏");
    });

    // Answer Sheet modal events
    dom.closeSheetBtn.addEventListener("click", closeSheetModal);
    dom.sheetModal.addEventListener("click", (e) => {
      if (e.target === dom.sheetModal) closeSheetModal();
    });
    dom.sheetGrid.addEventListener("click", (e) => {
      const cell = e.target.closest(".sheet-cell");
      if (!cell) return;
      const idx = Number(cell.dataset.jumpIdx);
      closeSheetModal();
      goToQuestion(idx);
    });

    // Lightbox events
    dom.closeLightboxBtn.addEventListener("click", closeLightbox);
    dom.lightboxZoomBtn.addEventListener("click", toggleLightboxZoom);
    dom.lightboxImg.addEventListener("click", toggleLightboxZoom);
    dom.lightboxModal.addEventListener("click", (e) => {
      if (e.target === dom.lightboxModal) closeLightbox();
    });

    // Cloud Sync & Pairing Modal events
    if (dom.syncModalBtn) dom.syncModalBtn.addEventListener("click", openSyncModal);
    if (dom.closeSyncModalBtn) dom.closeSyncModalBtn.addEventListener("click", closeSyncModal);
    if (dom.syncModal) {
      dom.syncModal.addEventListener("click", (e) => {
        if (e.target === dom.syncModal) closeSyncModal();
      });
    }
    if (dom.toggleTokenVisBtn && dom.syncTokenInput) {
      dom.toggleTokenVisBtn.addEventListener("click", () => {
        const isPwd = dom.syncTokenInput.type === "password";
        dom.syncTokenInput.type = isPwd ? "text" : "password";
        dom.toggleTokenVisBtn.textContent = isPwd ? "隐藏" : "显示";
      });
    }
    if (dom.syncNowBtn) {
      dom.syncNowBtn.addEventListener("click", () => {
        syncWithGist({ reason: "manual", notify: true });
      });
    }
    if (dom.saveSyncBtn) {
      dom.saveSyncBtn.addEventListener("click", async () => {
        const token = (dom.syncTokenInput.value || "").trim();
        let gistId = (dom.syncGistIdInput.value || "").trim();
        if (!token) {
          showToast("请先填写 GitHub Token");
          return;
        }
        dom.saveSyncBtn.disabled = true;
        dom.saveSyncBtn.textContent = "连接中…";
        try {
          if (!gistId) {
            gistId = await createSecretGist(token);
            dom.syncGistIdInput.value = gistId;
          }
          saveSyncConfig({ token, gistId, lastSyncAt: syncConfig.lastSyncAt });
          syncState.status = "idle";
          const ok = await syncWithGist({ reason: "connect", notify: true, forcePush: true });
          if (ok) {
            updateSyncUi();
          }
        } catch (err) {
          showToast((err && err.message) || "连接失败");
        } finally {
          dom.saveSyncBtn.disabled = false;
          dom.saveSyncBtn.textContent = "保存并连接";
        }
      });
    }
    if (dom.createGistBtn) {
      dom.createGistBtn.addEventListener("click", async () => {
        const token = (dom.syncTokenInput.value || "").trim();
        if (!token) {
          showToast("请先填写 GitHub Token");
          return;
        }
        dom.createGistBtn.disabled = true;
        dom.createGistBtn.textContent = "创建中…";
        try {
          const gistId = await createSecretGist(token);
          dom.syncGistIdInput.value = gistId;
          saveSyncConfig({ token, gistId, lastSyncAt: Date.now() });
          syncState.status = "ok";
          updateSyncUi();
          showToast("已新建私人 Gist 并完成初始同步");
        } catch (err) {
          showToast((err && err.message) || "新建私人 Gist 失败");
        } finally {
          dom.createGistBtn.disabled = false;
          dom.createGistBtn.textContent = "一键新建私人 Gist";
        }
      });
    }
    if (dom.disconnectSyncBtn) {
      dom.disconnectSyncBtn.addEventListener("click", () => {
        const ok = window.confirm("确定要断开当前设备的云端同步吗？（本机记录和云端 Gist 数据都会保留）");
        if (!ok) return;
        saveSyncConfig({ token: "", gistId: "", lastSyncAt: 0 });
        syncState.status = "unconfigured";
        syncState.lastError = "";
        syncState.pendingPush = false;
        if (dom.syncTokenInput) dom.syncTokenInput.value = "";
        if (dom.syncGistIdInput) dom.syncGistIdInput.value = "";
        if (dom.pairQrBox) dom.pairQrBox.hidden = true;
        updateSyncUi();
        showToast("已断开云端同步");
      });
    }
    if (dom.generatePairQrBtn) {
      dom.generatePairQrBtn.addEventListener("click", renderPairingQr);
    }
    if (dom.pairIncludePasscode) {
      dom.pairIncludePasscode.addEventListener("change", () => {
        if (dom.pairQrBox && !dom.pairQrBox.hidden) renderPairingQr();
      });
    }
    if (dom.copyPairLinkBtn) {
      dom.copyPairLinkBtn.addEventListener("click", async () => {
        const url = buildPairingUrl();
        if (!url) {
          showToast("请先完成云同步配置");
          return;
        }
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(url);
            showToast("已复制手机配对链接");
            return;
          }
        } catch (_e) {}
        window.prompt("请复制下方配对链接并在 iPhone Safari 打开：", url);
      });
    }
    if (dom.modalExportBtn) dom.modalExportBtn.addEventListener("click", exportRecords);
    if (dom.modalImportBtn) {
      dom.modalImportBtn.addEventListener("click", () => {
        dom.importFileInput.value = "";
        dom.importFileInput.click();
      });
    }
    if (dom.modalClearAllBtn) {
      dom.modalClearAllBtn.addEventListener("click", () => {
        const ok = window.confirm("确定要清空全部刷题进度与错题记录吗？此操作无法撤销。");
        if (!ok) return;
        clearAllRecords();
        renderAllHome();
        if (ui.view === "quiz" && session) renderCurrentQuestion();
        closeSyncModal();
        showToast("已清空全部刷题记录");
      });
    }
    if (dom.lockAppBtn) {
      dom.lockAppBtn.addEventListener("click", () => {
        try {
          window.localStorage.removeItem(PASSCODE_KEY);
        } catch (_e) {}
        activePasscode = "";
        activeCryptoKey = null;
        closeSyncModal();
        window.location.reload();
      });
    }

    // Automatic background cloud pull when switching back to app or reconnecting
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && isCloudSyncConfigured()) {
        const elapsed = Date.now() - (syncState.lastPullAt || 0);
        if (elapsed > 15000 || syncState.pendingPush) {
          syncWithGist({ reason: "resume" });
        }
      }
    });
    window.addEventListener("online", () => {
      if (isCloudSyncConfigured()) {
        syncWithGist({ reason: "online" });
      }
    });

    // Keyboard Shortcuts
    document.addEventListener("keydown", (e) => {
      // Escape closes open modals first
      if (e.key === "Escape") {
        if (!dom.lightboxModal.hidden) {
          closeLightbox();
          return;
        }
        if (dom.syncModal && !dom.syncModal.hidden) {
          closeSyncModal();
          return;
        }
        if (!dom.sheetModal.hidden) {
          closeSheetModal();
          return;
        }
        return;
      }

      // Ignore shortcuts while modal open or typing in form inputs
      if (!dom.lightboxModal.hidden || !dom.sheetModal.hidden || (dom.syncModal && !dom.syncModal.hidden)) return;
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (ui.view !== "quiz" || !session) return;

      const q = session.questions[session.index];
      const opts = q.options || [];
      const keyUpper = e.key.toUpperCase();

      // Answer selection via A/B/C/D or 1/2/3/4
      const numIndexMap = { "1": 0, "2": 1, "3": 2, "4": 3 };
      if (!session.answers.has(session.index)) {
        if (["A", "B", "C", "D"].includes(keyUpper)) {
          const match = opts.find((o) => o.key === keyUpper);
          if (match) {
            e.preventDefault();
            handleOptionSelect(match.key);
            return;
          }
        } else if (Object.prototype.hasOwnProperty.call(numIndexMap, e.key)) {
          const opt = opts[numIndexMap[e.key]];
          if (opt) {
            e.preventDefault();
            handleOptionSelect(opt.key);
            return;
          }
        }
      }

      // Navigation shortcuts
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (session.index > 0) goToQuestion(session.index - 1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNextOrFinish();
      } else if (e.key === "Enter" && session.answers.has(session.index)) {
        e.preventDefault();
        goNextOrFinish();
      }
    });
  }

  // Start once DOM is ready
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
