(function () {
  const STORAGE_KEY = 'zerog_remote_session_v1';
  const ACCOUNT_STORAGE_KEY = 'zerog_remote_account_v1';
  const ENDPOINTS_STORAGE_KEY = 'zerog_remote_endpoints_v1';
  const SERVER_HISTORY_KEY = 'zerog_remote_server_history_v2';
  const POST_REPLY_STALL_MS = 15000;
  const NET_RESTRICTED_CODES = new Set(['CN', 'HK', 'MO', 'RU', 'BY', 'IR', 'KP', 'SY', 'CU']);
  const LOCAL_TOOL_NAMES = new Set([
    'read_file', 'write_file', 'edit_file', 'list_dir', 'find_files', 'grep_search',
    'run_command', 'get_context', 'web_subagent', 'update_plan', 'mcp_call', 'list_mcp_tools',
  ]);

  // ─── DOM Elements ───
  const pairView = document.getElementById('pairView');
  const pairAutoStatus = document.getElementById('pairAutoStatus');
  const accountLoginPane = document.getElementById('accountLoginPane');
  const keyLoginPane = document.getElementById('keyLoginPane');
  const openLoginPane = document.getElementById('openLoginPane');
  const accountLoginForm = document.getElementById('accountLoginForm');
  const accountUserInput = document.getElementById('accountUserInput');
  const accountPassInput = document.getElementById('accountPassInput');
  const accountDeviceLabelInput = document.getElementById('accountDeviceLabelInput');
  const accountSubmitBtn = document.getElementById('accountSubmitBtn');
  const keyLoginForm = document.getElementById('keyLoginForm');
  const accessKeyInput = document.getElementById('accessKeyInput');
  const keyDeviceLabelInput = document.getElementById('keyDeviceLabelInput');
  const keySubmitBtn = document.getElementById('keySubmitBtn');
  const openDeviceLabelInput = document.getElementById('openDeviceLabelInput');
  const openEnterBtn = document.getElementById('openEnterBtn');
  const authModeSwitchWrap = document.getElementById('authModeSwitchWrap');
  const authModeSwitchBtn = document.getElementById('authModeSwitchBtn');
  const pairError = document.getElementById('pairError');
  const pairSubText = document.getElementById('pairSubText');
  const pairTransportBtn = document.getElementById('pairTransportBtn');
  const nativeServerBar = document.getElementById('nativeServerBar');
  const nativeServerBtn = document.getElementById('nativeServerBtn');
  const nativeBridge = window.ZeroGNative || null;

  // All Devices Hub (DSH Overview)
  const devicesHubView = document.getElementById('devicesHubView');
  const hubSubTitle = document.getElementById('hubSubTitle');
  const hubTransportBtn = document.getElementById('hubTransportBtn');
  const hubTransportLabel = document.getElementById('hubTransportLabel');
  const hubRefreshBtn = document.getElementById('hubRefreshBtn');
  const hubLogoutBtn = document.getElementById('hubLogoutBtn');
  const hubStatsRow = document.getElementById('hubStatsRow');
  const hubFilterBar = document.getElementById('hubFilterBar');
  const hubDevicesList = document.getElementById('hubDevicesList');
  const hubEmptyState = document.getElementById('hubEmptyState');
  const hubEmptySub = document.getElementById('hubEmptySub');

  // DSH Sidebar Drawer
  const drawerMask = document.getElementById('drawerMask');
  const dshDrawer = document.getElementById('dshDrawer');
  const drawerToggleBtn = document.getElementById('drawerToggleBtn');
  const drawerCloseBtn = document.getElementById('drawerCloseBtn');
  const drawerTransportBtn = document.getElementById('drawerTransportBtn');
  const drawerTransportLabel = document.getElementById('drawerTransportLabel');
  const drawerNewTabBtn = document.getElementById('drawerNewTabBtn');
  const drawerRefreshDevicesBtn = document.getElementById('drawerRefreshDevicesBtn');
  const drawerDevicesList = document.getElementById('drawerDevicesList');
  const drawerWorkspaceBtn = document.getElementById('drawerWorkspaceBtn');
  const drawerWorkspaceLabel = document.getElementById('drawerWorkspaceLabel');
  const drawerFilesBtn = document.getElementById('drawerFilesBtn');
  const drawerHistoryBtn = document.getElementById('drawerHistoryBtn');
  const drawerTabsList = document.getElementById('drawerTabsList');
  const drawerSwitchTransportBtn = document.getElementById('drawerSwitchTransportBtn');
  const drawerConnBtn = document.getElementById('drawerConnBtn');
  const heroWorkspaceBtn = document.getElementById('heroWorkspaceBtn');
  const heroWorkspaceLabel = document.getElementById('heroWorkspaceLabel');

  const appView = document.getElementById('appView');
  const backToHubBtn = document.getElementById('backToHubBtn');
  const hubOtherAlertBadge = document.getElementById('hubOtherAlertBadge');
  const deviceSwitcherPill = document.getElementById('deviceSwitcherPill');
  const instanceDot = document.getElementById('instanceDot');
  const instanceName = document.getElementById('instanceName');
  const instanceTypeBadge = document.getElementById('instanceTypeBadge');
  const deviceCountBadge = document.getElementById('deviceCountBadge');
  const workspacePillBtn = document.getElementById('workspacePillBtn');
  const workspacePillLabel = document.getElementById('workspacePillLabel');
  const tabSwitcherBtn = document.getElementById('tabSwitcherBtn');
  const connDot = document.getElementById('connDot');
  const headerTitle = document.getElementById('headerTitle');
  const headerSub = document.getElementById('headerSub');
  const globalPermBadge = document.getElementById('globalPermBadge');
  const findBtn = document.getElementById('findBtn');
  const toolsBtn = document.getElementById('toolsBtn');
  const newTabBtn = document.getElementById('newTabBtn');
  const connBtn = document.getElementById('connBtn');
  const offlineBanner = document.getElementById('offlineBanner');
  const readOnlyBanner = document.getElementById('readOnlyBanner');

  const findBar = document.getElementById('findBar');
  const findInput = document.getElementById('findInput');
  const findCount = document.getElementById('findCount');
  const findPrevBtn = document.getElementById('findPrevBtn');
  const findNextBtn = document.getElementById('findNextBtn');
  const findCloseBtn = document.getElementById('findCloseBtn');

  const pinnedPromptBar = document.getElementById('pinnedPromptBar');
  const pinnedPromptJump = document.getElementById('pinnedPromptJump');
  const pinnedPromptText = document.getElementById('pinnedPromptText');
  const pinnedTurnIdx = document.getElementById('pinnedTurnIdx');
  const pinnedPrevBtn = document.getElementById('pinnedPrevBtn');
  const pinnedNextBtn = document.getElementById('pinnedNextBtn');

  const streamScroll = document.getElementById('streamScroll');
  const emptyState = document.getElementById('emptyState');
  const emptySub = document.getElementById('emptySub');
  const messagesList = document.getElementById('messagesList');
  const planBanner = document.getElementById('planBanner');
  const workingRow = document.getElementById('workingRow');
  const workingText = document.getElementById('workingText');
  const workingTimer = document.getElementById('workingTimer');
  const workingActions = document.getElementById('workingActions');
  const workingLocateBtn = document.getElementById('workingLocateBtn');
  const workingFinishBtn = document.getElementById('workingFinishBtn');
  const scrollBottomBtn = document.getElementById('scrollBottomBtn');
  const permTray = document.getElementById('permTray');
  const elicitTray = document.getElementById('elicitTray');

  const acPopup = document.getElementById('acPopup');
  const attachPreviewBar = document.getElementById('attachPreviewBar');
  const imagePreviewBar = document.getElementById('imagePreviewBar');
  const modelChipBtn = document.getElementById('modelChipBtn');
  const modelChipLabel = document.getElementById('modelChipLabel');
  const modeChipBtn = document.getElementById('modeChipBtn');
  const modeDot = document.getElementById('modeDot');
  const modeChipLabel = document.getElementById('modeChipLabel');
  const tpsChip = document.getElementById('tpsChip');
  const tpsChipVal = document.getElementById('tpsChipVal');
  const usageChip = document.getElementById('usageChip');
  const imageFileInput = document.getElementById('imageFileInput');
  const anyFileInput = document.getElementById('anyFileInput');
  const dirUploadInput = document.getElementById('dirUploadInput');
  const promptInput = document.getElementById('promptInput');
  const voiceBtn = document.getElementById('voiceBtn');
  const voiceRecordBar = document.getElementById('voiceRecordBar');
  const voiceRecLabel = document.getElementById('voiceRecLabel');
  const voiceWave = document.getElementById('voiceWave');
  const voiceModeSwitchBtn = document.getElementById('voiceModeSwitchBtn');
  const voiceCancelBtn = document.getElementById('voiceCancelBtn');
  const voiceKeepBtn = document.getElementById('voiceKeepBtn');
  const voiceSendNowBtn = document.getElementById('voiceSendNowBtn');
  const altBusyBtn = document.getElementById('altBusyBtn');
  const sendOrStopBtn = document.getElementById('sendOrStopBtn');
  const sendIcon = document.getElementById('sendIcon');
  const steerIcon = document.getElementById('steerIcon');
  const stopIcon = document.getElementById('stopIcon');

  const toastEl = document.getElementById('toast');
  const sheetBackdrop = document.getElementById('sheetBackdrop');
  const sheetModal = document.getElementById('sheetModal');
  const sheetTitle = document.getElementById('sheetTitle');
  const sheetHeaderActions = document.getElementById('sheetHeaderActions');
  const sheetCloseBtn = document.getElementById('sheetCloseBtn');
  const sheetBody = document.getElementById('sheetBody');

  const imgLightbox = document.getElementById('imgLightbox');
  const imgLightboxClose = document.getElementById('imgLightboxClose');
  const imgLightboxImg = document.getElementById('imgLightboxImg');
  const imgLightboxCaption = document.getElementById('imgLightboxCaption');

  // ─── State ───
  let session = null; // { roomId, clientId, clientToken, deviceName, workspaceName, hostType, readOnly, authSource }
  let account = null; // { username, accountToken, mode, label, preferredRoomId }
  let accountRooms = [];
  let serverAuthCaps = { authRequired: true, supportsUsers: true, supportsKey: false };
  let serverTransport = 'vps'; // 'lan' | 'vps'
  let serverLanAddresses = [];
  let drawerOpen = false;
  let activeLoginMode = 'user'; // 'user' | 'key' | 'open'
  let currentView = 'login'; // 'login' | 'hub' | 'chat'
  let hubFilter = 'all'; // 'all' | 'online' | 'cli' | 'vscode'
  let pendingTargetTabId = '';
  let roomsHubSse = null;
  let roomsHubReconnectTimer = null;
  let waitingForAccountHost = false;
  let accountPollTimer = null;
  let eventSource = null;
  let lastSeq = 0;
  let hostOnline = false;
  let sseConnected = false;
  let reconnectTimer = null;
  let timerHandle = null;
  let tpsDecayTimer = null;
  let toastTimer = null;
  let stickToBottom = true;

  let uiPrefs = {
    defaultShowThinking: false,
    busySendMode: 'steer',
    autoApproveAll: true,
    cliAutoCompactOverride: '',
  };

  let tabs = []; // summary list of desktop tabs
  let selectedTabId = '';
  let tabDataMap = new Map(); // tabId -> full tab state
  let tabStreamMeta = new Map(); // tabId -> { lastStreamAt, hasAssistant }
  let userDetailsToggles = new Map(); // itemId -> boolean (true=open, false=closed)
  let lastStalledToolId = '';

  let pastSessions = [];
  let pastSessionsLoading = false;
  let historyAllWorkspaces = false;
  let historySearchQuery = '';
  let historySearchResults = null;
  let historySearchTimer = null;
  let historySearchSeq = 0;

  let webConvState = { loading: false, error: '', conversations: [], currentWebChatUrl: '', pendingCliCount: 0 };
  let usageState = { loading: false, quota: null, webUsage: null, tokenMeter: null, contextUsage: null, webContextBudget: null, sessionStats: null };
  let storageState = { expanded: false, loading: false, busyAction: '', data: null, error: '', cleanPreview: null };
  let workspaceState = {
    mode: 'list', // 'list' | 'browse'
    loading: false,
    busy: false,
    error: '',
    currentCwd: '',
    workspaceName: '',
    canSwitch: true,
    workspaces: [],
    browseDir: '',
    browseParent: '',
    quickRoots: [],
    directories: [],
    dirLoading: false,
    dirError: '',
    dirReqSeq: 0,
  };
  let filesState = {
    loading: false,
    uploading: false,
    downloadingPath: '',
    progressText: '',
    progressPct: 0,
    readyLinkUrl: '',
    readyLinkName: '',
    error: '',
    dir: '',
    parent: '',
    quickRoots: [],
    directories: [],
    files: [],
    reqSeq: 0,
  };
  let tokenPanelState = {
    loading: false,
    data: null,
    speedScope: 'tab', // 'tab' | 'all'
    speedView: '1h', // '1h' | '60s'
    range: '5h', // '1h' | '5h' | 'today' | '7d' | '30d' | 'all'
    mergeEfforts: true,
    showSessions: false,
  };
  let netDiagState = { loading: false, reconnecting: false, data: null, reportText: '', error: '' };
  let mcpState = { loading: false, busy: false, servers: [], error: '' };
  let fileSnippetState = { loading: false, reqId: 0, snippet: null };

  let pendingAttachments = []; // { fsPath, relativePath, fileName }
  let pendingImages = []; // { name, mimeType, data, thumbData, thumbMimeType }
  let acState = null; // { kind: 'file'|'slash', start, end, reqId, items }
  let acReqSeq = 0;
  let snippetReqSeq = 0;

  let activeSheet = ''; // '' | 'tabs' | 'model' | 'mode' | 'conn' | 'tools' | 'usage' | 'tokenpanel' | 'net' | 'mcp' | 'file'
  let tabsSheetSegment = 'open'; // 'open' | 'history' | 'web'

  let findOpen = false;
  let findMatches = [];
  let findCurrentIdx = -1;
  let pinnedUserIdx = -1;

  function getModeDefs() {
    const autoDesc = uiPrefs.autoApproveAll !== false
      ? '自动批准该标签页内所有工具调用（免确认）'
      : '使用 CLI 原生沙箱自动批准模式';
    const autoLabel = uiPrefs.autoApproveAll !== false ? '⚡ Auto' : '⚡ Auto (Sandboxed)';
    return [
      { id: 'default', label: 'Ask', desc: '修改文件或执行命令前先弹窗确认' },
      { id: 'accept-edits', label: 'Accept edits', desc: '自动允许编辑工作区文件，命令仍需确认' },
      { id: 'plan', label: 'Plan', desc: '先规划对齐方案再动手执行' },
      { id: 'auto', label: autoLabel, desc: autoDesc },
    ];
  }

  const SLASH_COMMANDS = [
    { name: '/model', desc: '切换模型与思考深度' },
    { name: '/effort', desc: '切换思考深度 (Effort)' },
    { name: '/web', desc: '快速切换到 🌐 Gemini Web 模型' },
    { name: '/cli', desc: '快速切换回本地 agy CLI 模型' },
    { name: '/usage', desc: '查看官方额度、上下文占用与本地存储' },
    { name: '/tokenpanel', desc: 'Token 实时速度曲线与消耗看板' },
    { name: '/tps', desc: '打开 Token 生成速度看板' },
    { name: '/ip', desc: '检测电脑 agy 出口 IP 与网络连通性' },
    { name: '/net', desc: '网络诊断与一键重连 agy' },
    { name: '/mcp', desc: '查看并启停电脑端 MCP 服务器' },
    { name: '/files', desc: '浏览电脑文件、下载到手机或上传文件到电脑' },
    { name: '/storage', desc: '管理本地 agy 对话磁盘存储' },
    { name: '/sync', desc: '把本地 CLI 轮次同步到网页会话' },
    { name: '/pull', desc: '从 Gemini 网页拉取历史对话' },
    { name: '/compact', desc: '压缩当前 CLI 会话上下文（agy /compact）' },
    { name: '/restart-bridge', desc: '重启电脑端本地 Web Bridge' },
    { name: '/fork', desc: '从当前对话分支出新标签页' },
    { name: '/rewind', desc: '非破坏性回滚到上一轮提问' },
    { name: '/find', desc: '在当前对话内搜索关键词' },
    { name: '/resume', desc: '浏览与全文搜索历史对话' },
    { name: '/thinking', desc: '切换默认展开/折叠思考过程' },
    { name: '/steer', desc: '切换流式发送默认模式 (Steer / Queue)' },
    { name: '/new', desc: '在当前标签页开启新对话' },
    { name: '/newtab', desc: '在电脑新建一个对话标签页' },
    { name: '/plan', desc: '发送 /plan 先规划方案再执行' },
    { name: '/goal', desc: '发送 /goal 持续推进直至目标达成' },
    { name: '/grill-me', desc: '发送 /grill-me 交互式追问对齐方案' },
    { name: '/boost', desc: '发送 /boost 深度思考与严格验证' },
  ];

  // ─── Utilities ───
  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(text, ms = 2800) {
    if (!text) return;
    toastEl.textContent = text;
    toastEl.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), ms);
  }

  function copyToClipboard(text, toastMsg = '已复制') {
    const str = String(text ?? '');
    if (!str) return;
    if (nativeBridge && typeof nativeBridge.copyText === 'function') {
      try { nativeBridge.copyText(str); return; } catch (_) {}
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(str).then(() => showToast(toastMsg)).catch(() => {});
      return;
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(toastMsg);
    } catch (_) {}
  }

  function vibrateAlert() {
    if (nativeBridge && typeof nativeBridge.vibrate === 'function') {
      try { nativeBridge.vibrate(); return; } catch (_) {}
    }
    if (navigator.vibrate) {
      try { navigator.vibrate([120, 60, 120]); } catch (_) {}
    }
  }

  function showPairError(msg) {
    if (!msg) {
      pairError.classList.add('hidden');
      pairError.textContent = '';
      return;
    }
    pairError.textContent = msg;
    pairError.classList.remove('hidden');
  }

  function saveSession(s) {
    session = s;
    try {
      if (s) localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
      else localStorage.removeItem(STORAGE_KEY);
    } catch (_) {}
  }

  function loadStoredSession() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (obj && obj.roomId && obj.clientToken) return obj;
    } catch (_) {}
    return null;
  }

  function saveAccount(a) {
    account = a;
    try {
      if (a) localStorage.setItem(ACCOUNT_STORAGE_KEY, JSON.stringify(a));
      else localStorage.removeItem(ACCOUNT_STORAGE_KEY);
    } catch (_) {}
  }

  function loadStoredAccount() {
    try {
      const raw = localStorage.getItem(ACCOUNT_STORAGE_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (obj && obj.username && obj.accountToken) return obj;
    } catch (_) {}
    return null;
  }

  function isAccountSession() {
    return Boolean(account && (!session || session.authSource === 'account'));
  }

  function formatDuration(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
  }

  function formatTokens(n) {
    const v = Number(n || 0);
    if (!v || v <= 0) return '0';
    if (v >= 1e9) return (v / 1e9).toFixed(2).replace(/\.?0+$/, '') + 'B';
    if (v >= 1e6) return (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(Math.round(v));
  }

  function formatBytes(bytes) {
    const b = Number(bytes || 0);
    if (!Number.isFinite(b) || b <= 0) return '0 B';
    if (b >= 1024 ** 3) return (b / 1024 ** 3).toFixed(2).replace(/\.?0+$/, '') + ' GB';
    if (b >= 1024 ** 2) return (b / 1024 ** 2).toFixed(1).replace(/\.0$/, '') + ' MB';
    if (b >= 1024) return (b / 1024).toFixed(1).replace(/\.0$/, '') + ' KB';
    return `${Math.round(b)} B`;
  }

  function formatTpsNum(v) {
    const n = Number(v || 0);
    if (!Number.isFinite(n) || n <= 0) return '0';
    return n >= 100 ? String(Math.round(n)) : n.toFixed(1).replace(/\.0$/, '');
  }

  function formatResetIn(iso) {
    if (!iso) return '';
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts) || ts < 1000000000000) return '';
    const diff = ts - Date.now();
    if (diff <= 0) return '即将重置';
    const mins = Math.floor(diff / 60000);
    const d = Math.floor(mins / 1440);
    const h = Math.floor((mins % 1440) / 60);
    const m = mins % 60;
    if (d > 0) return `${d}d ${h}h ${m}m 后重置`;
    if (h > 0) return `${h}h ${m}m 后重置`;
    return `${m}m 后重置`;
  }

  function formatClock(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  // ─── Code Location Parsing & Enhanced Safe Markdown Renderer ───
  function parseCodeLocationToken(raw) {
    const s = String(raw || '').trim();
    if (!s || /^https?:\/\//i.test(s) || /\s/.test(s)) return null;
    // Match path:line(-end) or path#Lline(-Lend)
    let m = s.match(/^([^:#?]+\.[a-zA-Z0-9_+-]{1,10})(?:#L(\d+)(?:-L?(\d+))?|:(\d+)(?:-(\d+))?)$/);
    if (m) {
      const p = m[1].replace(/^file:\/\/\/?/i, '');
      const st = Number(m[2] || m[4] || 0);
      const ed = Number(m[3] || m[5] || st || 0);
      return { path: p, startLine: st, endLine: ed };
    }
    return null;
  }

  const DOWNLOADABLE_BIN_EXTS = /\.(apk|vsix|zip|7z|rar|tar|gz|tgz|pdf|exe|dmg|pkg|msi|deb|rpm|png|jpg|jpeg|webp|gif|mp4|mov|mkv|webm|mp3|wav|m4a|docx|xlsx|pptx)$/i;

  function normalizeFileHrefPath(rawHref) {
    let s = String(rawHref || '').trim();
    try { s = decodeURIComponent(s); } catch (_) {}
    if (/^file:\/\/\/[A-Za-z]:/i.test(s)) return s.replace(/^file:\/\/\//i, '');
    if (/^file:\/\//i.test(s)) return s.replace(/^file:\/\//i, '');
    return s;
  }

  function buildCodeLinkHtml(loc, label) {
    const shortBase = (loc.path.split(/[\\/]/).pop() || loc.path);
    if (!loc.startLine && DOWNLOADABLE_BIN_EXTS.test(loc.path)) {
      return `<button type="button" class="code-link-chip" data-direct-download="${escHtml(loc.path)}" data-download-name="${escHtml(shortBase)}" title="点击直接从电脑下载到手机">⬇ ${escHtml(label || shortBase)}</button>`;
    }
    const autoLabel = loc.startLine
      ? (loc.endLine && loc.endLine !== loc.startLine ? `${shortBase}:${loc.startLine}-${loc.endLine}` : `${shortBase}:${loc.startLine}`)
      : shortBase;
    return `<button type="button" class="code-link-chip" data-open-snippet="${escHtml(loc.path)}" data-line-start="${loc.startLine || 0}" data-line-end="${loc.endLine || 0}">${escHtml(label || autoLabel)}</button>`;
  }

  function isHiddenLocalToolFence(lang, content) {
    const l = String(lang || '').trim().toLowerCase();
    if (l.includes('local-tool') || l.includes('local-agent')) return true;
    const body = String(content || '').trim();
    if ((body.startsWith('[') && body.endsWith(']')) || (body.startsWith('{') && body.endsWith('}'))) {
      try {
        const parsed = JSON.parse(body);
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        if (arr.length > 0 && arr.every((x) => x && typeof x === 'object' && LOCAL_TOOL_NAMES.has(x.tool || x.name))) {
          return true;
        }
      } catch (_) {}
    }
    return false;
  }

  function renderCodeHeadLabel(rawLang) {
    const lang = String(rawLang || '').trim();
    if (!lang) return '<span>code</span>';
    const cursorMatch = lang.match(/^(\d+):(\d+):(.+)$/);
    if (cursorMatch) {
      const loc = { path: cursorMatch[3].trim(), startLine: Number(cursorMatch[1]), endLine: Number(cursorMatch[2]) };
      return buildCodeLinkHtml(loc);
    }
    const parts = lang.split(/[\s]+/);
    if (parts.length >= 2) {
      const loc = parseCodeLocationToken(parts.slice(1).join(' '));
      if (loc) return `<span>${escHtml(parts[0])} · </span>` + buildCodeLinkHtml(loc);
    }
    const direct = parseCodeLocationToken(lang);
    if (direct) return buildCodeLinkHtml(direct);
    return `<span>${escHtml(lang)}</span>`;
  }

  function renderInlineMd(raw) {
    let s = escHtml(raw);
    const slots = [];
    const putSlot = (html) => {
      const idx = slots.length;
      slots.push(html);
      return `\x00IS${idx}\x00`;
    };

    // Inline code (detect clickable file:line tokens)
    s = s.replace(/`([^`\n]+)`/g, (_, code) => {
      const unesc = code.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
      const loc = parseCodeLocationToken(unesc);
      if (loc) return putSlot(buildCodeLinkHtml(loc));
      return putSlot(`<code>${code}</code>`);
    });

    // Markdown links: external http(s) OR local file paths
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, rawHref) => {
      const href = rawHref.replace(/&amp;/g, '&');
      if (/^https?:\/\//i.test(href)) {
        return putSlot(`<a href="${escHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
      }
      const cleaned = normalizeFileHrefPath(href);
      const loc = parseCodeLocationToken(cleaned);
      if (loc) {
        return putSlot(buildCodeLinkHtml(loc, label.replace(/&amp;/g, '&')));
      }
      if (/^[^#?]+\.[a-zA-Z0-9_+-]{1,10}$/.test(cleaned)) {
        return putSlot(buildCodeLinkHtml({ path: cleaned, startLine: 0, endLine: 0 }, label.replace(/&amp;/g, '&')));
      }
      return label;
    });

    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/\x00IS(\d+)\x00/g, (_, idx) => slots[Number(idx)] || '');
    return s;
  }

  function renderMarkdown(text) {
    const src = String(text || '').replace(/\r\n/g, '\n');
    const segments = [];
    // Streaming-friendly fenced code parser (handles unclosed trailing fence)
    const fenceRe = /```([^\n`]*)\n([\s\S]*?)(?:```|$)/g;
    let last = 0;
    let fm;
    while ((fm = fenceRe.exec(src)) !== null) {
      if (fm.index > last) segments.push({ type: 'prose', content: src.slice(last, fm.index) });
      segments.push({ type: 'code', lang: (fm[1] || '').trim(), content: fm[2] });
      last = fenceRe.lastIndex;
    }
    if (last < src.length) segments.push({ type: 'prose', content: src.slice(last) });

    const out = [];
    const hrRe = /^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/;
    const parseListLine = (ln) => {
      if (!ln || hrRe.test(ln)) return null;
      const ul = ln.match(/^(\s*)[-*+]\s+(.*)$/);
      if (ul) return { type: 'ul', indent: ul[1].replace(/\t/g, '    ').length, num: null, text: ul[2] };
      const ol = ln.match(/^(\s*)(\d+)\.\s+(.*)$/);
      if (ol) return { type: 'ol', indent: ol[1].replace(/\t/g, '    ').length, num: Number(ol[2]), text: ol[3] };
      return null;
    };

    for (const seg of segments) {
      if (seg.type === 'code') {
        if (isHiddenLocalToolFence(seg.lang, seg.content)) continue;
        const headHtml = renderCodeHeadLabel(seg.lang);
        const safeCode = escHtml(seg.content.replace(/\n$/, ''));
        out.push(
          `<pre><div class="code-head"><div>${headHtml}</div><button type="button" class="code-copy-btn" data-copy-code="1">Copy</button></div><code>${safeCode}</code></pre>`
        );
        continue;
      }

      const lines = seg.content.split('\n');
      let i = 0;
      while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) { i++; continue; }
        if (hrRe.test(line)) { out.push('<hr/>'); i++; continue; }

        const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
        if (hMatch) {
          out.push(`<h${hMatch[1].length}>${renderInlineMd(hMatch[2])}</h${hMatch[1].length}>`);
          i++;
          continue;
        }

        // GFM Table
        if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
          const parseRow = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
          const headers = parseRow(line);
          i += 2;
          let tbody = '';
          while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
            const cells = parseRow(lines[i]);
            tbody += '<tr>' + headers.map((_, ci) => `<td>${renderInlineMd(cells[ci] ?? '')}</td>`).join('') + '</tr>';
            i++;
          }
          const thead = '<tr>' + headers.map((h) => `<th>${renderInlineMd(h)}</th>`).join('') + '</tr>';
          out.push(`<div class="md-table-wrap"><table><thead>${thead}</thead><tbody>${tbody}</tbody></table></div>`);
          continue;
        }

        // Consecutive blockquotes
        if (/^\s*>\s?/.test(line)) {
          const qLines = [];
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
            qLines.push(lines[i].replace(/^\s*>\s?/, ''));
            i++;
          }
          out.push(`<blockquote>${qLines.map(renderInlineMd).join('<br/>')}</blockquote>`);
          continue;
        }

        // Nested UL/OL list
        const firstListItem = parseListLine(line);
        if (firstListItem) {
          const stack = [];
          let listHtml = '';
          const openList = (item) => {
            const startAttr = item.type === 'ol' && item.num !== 1 ? ` start="${item.num}"` : '';
            listHtml += `<${item.type}${startAttr}>`;
            stack.push({ type: item.type, indent: item.indent, hasOpenLi: false });
          };
          const closeTopList = () => {
            const top = stack.pop();
            if (!top) return;
            if (top.hasOpenLi) listHtml += '</li>';
            listHtml += `</${top.type}>`;
          };
          const appendItem = (item) => {
            const top = stack[stack.length - 1];
            if (top.hasOpenLi) listHtml += '</li>';
            const valAttr = item.type === 'ol' ? ` value="${item.num}"` : '';
            listHtml += `<li${valAttr}>${renderInlineMd(item.text)}`;
            top.hasOpenLi = true;
          };

          openList(firstListItem);
          appendItem(firstListItem);
          i++;

          while (i < lines.length) {
            let ln = lines[i];
            let sawBlank = false;
            if (!ln.trim()) {
              let peek = i;
              while (peek < lines.length && !lines[peek].trim()) peek++;
              if (peek >= lines.length) break;
              const peekItem = parseListLine(lines[peek]);
              if (!peekItem) break;
              if (peekItem.type === 'ol' && peekItem.num === 1 && stack.length >= 1 && peekItem.indent <= stack[0].indent && stack[0].type === 'ol') {
                break;
              }
              i = peek;
              ln = lines[i];
              sawBlank = true;
            }
            const item = parseListLine(ln);
            if (item) {
              let top = stack[stack.length - 1];
              if (item.indent > top.indent) {
                openList(item);
                appendItem(item);
              } else {
                while (stack.length > 1 && item.indent <= stack[stack.length - 2].indent) closeTopList();
                top = stack[stack.length - 1];
                if (item.type !== top.type) {
                  if (item.indent <= top.indent) closeTopList();
                  openList(item);
                  appendItem(item);
                } else {
                  if (item.indent < top.indent && stack.length === 1) top.indent = item.indent;
                  appendItem(item);
                }
              }
              i++;
              continue;
            }
            const leadIndent = (ln.match(/^(\s*)/)[1] || '').replace(/\t/g, '    ').length;
            const top = stack[stack.length - 1];
            if (
              !sawBlank &&
              leadIndent > top.indent &&
              !hrRe.test(ln) &&
              !/^\s*(#{1,4})\s+/.test(ln) &&
              !/^\s*>\s?/.test(ln) &&
              !(ln.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1]))
            ) {
              listHtml += `<br/>${renderInlineMd(ln.trim())}`;
              i++;
              continue;
            }
            break;
          }
          while (stack.length > 0) closeTopList();
          out.push(listHtml);
          continue;
        }

        // Paragraph
        const pLines = [];
        while (
          i < lines.length &&
          lines[i].trim() &&
          !hrRe.test(lines[i]) &&
          !/^(#{1,4})\s+/.test(lines[i]) &&
          !/^\s*[-*+]\s+/.test(lines[i]) &&
          !/^\s*\d+\.\s+/.test(lines[i]) &&
          !/^\s*>\s?/.test(lines[i]) &&
          !(lines[i].includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1]))
        ) {
          pLines.push(renderInlineMd(lines[i]));
          i++;
        }
        if (pLines.length) out.push(`<p>${pLines.join('<br/>')}</p>`);
      }
    }
    return out.join('');
  }

  function setLoginMode(mode) {
    activeLoginMode = mode;
    accountLoginPane?.classList.toggle('hidden', mode !== 'user');
    keyLoginPane?.classList.toggle('hidden', mode !== 'key');
    openLoginPane?.classList.toggle('hidden', mode !== 'open');
    if (authModeSwitchWrap && authModeSwitchBtn) {
      const canSwitch = serverAuthCaps.supportsUsers && serverAuthCaps.supportsKey;
      authModeSwitchWrap.classList.toggle('hidden', !canSwitch);
      authModeSwitchBtn.textContent = mode === 'user' ? '改用 Access Key 登录' : '返回账号密码登录';
    }
    showPairError('');
  }

  // ─── API Calls ───
  async function apiGet(url, token) {
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(url, { method: 'GET', headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function apiPost(url, body, token) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function sendCommand(command, allowRetry = true) {
    if (!session) return false;
    try {
      await apiPost(
        '/api/client/command',
        { roomId: session.roomId, command },
        session.clientToken
      );
      return true;
    } catch (err) {
      // P0-4: Also handle 404 (relay restart or room rebuilt) with automatic account reattach + single retry
      if ((err.status === 401 || err.status === 404) && isAccountSession()) {
        if (allowRetry) {
          showToast('中继连接已重建，正在自动重连…', 2500);
          const ok = await attachAccountRoom(account.preferredRoomId || '', true);
          if (ok && session && !waitingForAccountHost) {
            return await sendCommand(command, false);
          }
          return false;
        }
        triggerAccountReattach();
        return false;
      }
      showToast(`操作失败: ${err.message}`, 3400);
      return false;
    }
  }

  // ─── Pairing & Account Dual-Mode Auth Flow ───
  function stopAccountPoll() {
    if (accountPollTimer) {
      clearTimeout(accountPollTimer);
      accountPollTimer = null;
    }
  }

  function scheduleAccountPoll(delayMs = 3000) {
    stopAccountPoll();
    if (!account) return;
    accountPollTimer = setTimeout(() => {
      accountPollTimer = null;
      if (isAccountSession() && (!session || waitingForAccountHost || !sseConnected)) {
        attachAccountRoom(account.preferredRoomId || '', true);
      }
    }, delayMs);
  }

  function clearRoomWorkspaceState() {
    tabs = [];
    selectedTabId = '';
    tabDataMap.clear();
    tabStreamMeta.clear();
    pastSessions = [];
    historySearchResults = null;
    webConvState = { loading: false, error: '', conversations: [], currentWebChatUrl: '', pendingCliCount: 0 };
  }

  function disconnectRoomsHubSse() {
    if (roomsHubReconnectTimer) {
      clearTimeout(roomsHubReconnectTimer);
      roomsHubReconnectTimer = null;
    }
    if (roomsHubSse) {
      try { roomsHubSse.close(); } catch (_) {}
      roomsHubSse = null;
    }
  }

  function connectRoomsHubSse() {
    disconnectRoomsHubSse();
    if (!account?.accountToken) return;
    const qs = new URLSearchParams({ token: account.accountToken });
    const es = new EventSource(`/api/client/rooms-events?${qs.toString()}`);
    roomsHubSse = es;

    es.addEventListener('rooms', (ev) => {
      try {
        const d = JSON.parse(ev.data || '{}');
        if (Array.isArray(d.rooms)) {
          accountRooms = d.rooms;
          renderDevicesHub();
          updateInstanceBar();
          if (activeSheet === 'devices') renderDeviceSwitcherSheet();
          if (activeSheet === 'conn') renderConnSheet(true);
        }
      } catch (_) {}
    });

    es.onerror = () => {
      try { es.close(); } catch (_) {}
      if (roomsHubSse === es) roomsHubSse = null;
      if (account?.accountToken) {
        roomsHubReconnectTimer = setTimeout(() => {
          roomsHubReconnectTimer = null;
          connectRoomsHubSse();
        }, 3500);
      }
    };
  }

  async function refreshAccountRooms(silent = true) {
    if (!account?.accountToken) return [];
    try {
      const res = await apiGet('/api/client/account-rooms', account.accountToken);
      if (res.configuredVpsUrl) noteConfiguredVpsUrl(res.configuredVpsUrl);
      if (Array.isArray(res.rooms)) {
        accountRooms = res.rooms;
        renderDevicesHub();
        updateInstanceBar();
        if (activeSheet === 'devices') renderDeviceSwitcherSheet();
      }
      return accountRooms;
    } catch (err) {
      if (err.status === 401) {
        leaveApp(err.message || '登录已失效，请重新登录。', true);
      } else if (!silent) {
        showToast(`刷新设备列表失败：${err.message}`);
      }
      return accountRooms;
    }
  }

  function showDevicesHub() {
    currentView = 'hub';
    closeSheet();
    closeFindBar();
    pairView.classList.add('hidden');
    appView.classList.add('hidden');
    devicesHubView.classList.remove('hidden');
    renderDevicesHub();
    refreshAccountRooms(true);
    if (!roomsHubSse && account?.accountToken) {
      connectRoomsHubSse();
    }
  }

  function loadSavedEndpoints() {
    try {
      const parsed = JSON.parse(localStorage.getItem(ENDPOINTS_STORAGE_KEY) || '{}');
      return {
        vpsUrl: typeof parsed.vpsUrl === 'string' ? parsed.vpsUrl : '',
        lanUrls: Array.isArray(parsed.lanUrls) ? parsed.lanUrls.filter((x) => typeof x === 'string' && x) : [],
      };
    } catch (_) {
      return { vpsUrl: '', lanUrls: [] };
    }
  }

  function saveSavedEndpoints(patch = {}) {
    const cur = loadSavedEndpoints();
    const next = {
      vpsUrl: typeof patch.vpsUrl === 'string' ? patch.vpsUrl.replace(/\/+$/, '') : cur.vpsUrl,
      lanUrls: Array.isArray(patch.lanUrls)
        ? [...new Set(patch.lanUrls.map((u) => String(u || '').trim().replace(/\/+$/, '')).filter(Boolean))].slice(0, 8)
        : cur.lanUrls,
    };
    try { localStorage.setItem(ENDPOINTS_STORAGE_KEY, JSON.stringify(next)); } catch (_) {}
    return next;
  }

  function normalizeHttpUrl(raw, defaultPort = '') {
    let s = String(raw || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
    try {
      const u = new URL(s);
      if (!u.port && defaultPort && u.protocol === 'http:' && !raw.includes(':80')) {
        u.port = String(defaultPort);
      }
      return `${u.protocol}//${u.host}`;
    } catch (_) {
      return '';
    }
  }

  function loadServerHistory() {
    let list = [];
    try {
      const parsed = JSON.parse(localStorage.getItem(SERVER_HISTORY_KEY) || '[]');
      if (Array.isArray(parsed)) list = parsed.filter((x) => x && typeof x.url === 'string' && x.url);
    } catch (_) {}

    const legacy = loadSavedEndpoints();
    const byUrl = new Map();
    const put = (item) => {
      const norm = normalizeHttpUrl(item?.url || '', item?.transport === 'lan' ? '18768' : '');
      if (!norm) return;
      const prev = byUrl.get(norm);
      const transport = item?.transport === 'lan' ? 'lan' : 'vps';
      const label = String(item?.label || '').trim() || norm.replace(/^https?:\/\//, '');
      const lastUsedAt = Number(item?.lastUsedAt || 0);
      if (!prev) {
        byUrl.set(norm, { url: norm, transport, label, lastUsedAt });
      } else {
        if (lastUsedAt > prev.lastUsedAt) prev.lastUsedAt = lastUsedAt;
        if (label && prev.label === norm.replace(/^https?:\/\//, '')) prev.label = label;
      }
    };

    for (const it of list) put(it);
    if (legacy.vpsUrl) put({ url: legacy.vpsUrl, transport: 'vps', label: 'VPS 中继', lastUsedAt: 1 });
    for (const u of legacy.lanUrls || []) put({ url: u, transport: 'lan', label: u.replace(/^https?:\/\//, ''), lastUsedAt: 1 });

    // Merge Android native persistent server cache when running inside ZeroG Remote APK v1.1.1+
    if (nativeBridge && typeof nativeBridge.getServerHistory === 'function') {
      try {
        const nativeList = JSON.parse(nativeBridge.getServerHistory() || '[]');
        if (Array.isArray(nativeList)) {
          for (const it of nativeList) put(it);
        }
      } catch (_) {}
    }

    return [...byUrl.values()].sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0)).slice(0, 12);
  }

  function saveServerHistory(list) {
    const clean = (Array.isArray(list) ? list : []).slice(0, 12);
    try { localStorage.setItem(SERVER_HISTORY_KEY, JSON.stringify(clean)); } catch (_) {}
    return clean;
  }

  function recordServerHistory({ url, transport, label = '', touch = true }) {
    const isLan = transport === 'lan';
    const norm = normalizeHttpUrl(url, isLan ? '18768' : '');
    if (!norm) return;
    const list = loadServerHistory();
    const idx = list.findIndex((x) => x.url === norm);
    const nextLabel = String(label || '').trim() || (idx >= 0 ? list[idx].label : '') || (isLan ? norm.replace(/^https?:\/\//, '') : 'VPS 中继');
    const nextTs = touch ? Date.now() : (idx >= 0 ? list[idx].lastUsedAt : 1);
    const entry = { url: norm, transport: isLan ? 'lan' : 'vps', label: nextLabel, lastUsedAt: nextTs };
    if (idx >= 0) list.splice(idx, 1);
    list.unshift(entry);
    list.sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
    saveServerHistory(list);

    const legacy = loadSavedEndpoints();
    if (isLan) {
      saveSavedEndpoints({ lanUrls: [norm, ...legacy.lanUrls] });
      try { nativeBridge?.reportLanCandidates?.(JSON.stringify([norm])); } catch (_) {}
    } else {
      saveSavedEndpoints({ vpsUrl: norm });
      try { nativeBridge?.reportVpsCandidate?.(norm, nextLabel); } catch (_) {}
    }
  }

  function removeServerHistory(rawUrl) {
    const norm = normalizeHttpUrl(rawUrl) || String(rawUrl || '').trim().replace(/\/+$/, '');
    const list = loadServerHistory().filter((x) => x.url !== norm);
    saveServerHistory(list);
    const legacy = loadSavedEndpoints();
    saveSavedEndpoints({
      vpsUrl: legacy.vpsUrl === norm ? '' : legacy.vpsUrl,
      lanUrls: (legacy.lanUrls || []).filter((u) => u !== norm),
    });
    try { nativeBridge?.removeCachedServer?.(norm); } catch (_) {}
  }

  function consumeUrlHandoffParams() {
    const rawHash = String(window.location.hash || '').replace(/^#/, '');
    if (!rawHash || (!rawHash.includes('vps=') && !rawHash.includes('lan=') && !rawHash.includes('hist='))) return;
    const params = new URLSearchParams(rawHash);
    const vps = normalizeHttpUrl(params.get('vps') || '');
    const lan = normalizeHttpUrl(params.get('lan') || '', '18768');
    if (vps) recordServerHistory({ url: vps, transport: 'vps', label: 'VPS 中继', touch: false });
    if (lan) recordServerHistory({ url: lan, transport: 'lan', touch: false });
    const histRaw = params.get('hist') || '';
    if (histRaw) {
      for (const token of histRaw.split(',')) {
        const sep = token.indexOf('|');
        if (sep <= 0) continue;
        const kind = token.slice(0, sep) === 'l' ? 'lan' : 'vps';
        const u = token.slice(sep + 1);
        if (u) recordServerHistory({ url: u, transport: kind, touch: false });
      }
    }
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch (_) {}
  }

  function noteConfiguredVpsUrl(vpsUrl) {
    const norm = normalizeHttpUrl(vpsUrl || '');
    if (!norm) return;
    recordServerHistory({ url: norm, transport: 'vps', label: 'VPS 中继', touch: false });
  }

  function reportDiscoveredLanCandidates() {
    const cur = loadSavedEndpoints();
    const found = [];
    for (const r of accountRooms || []) {
      if (Array.isArray(r.lanUrls)) {
        for (const u of r.lanUrls) {
          const norm = normalizeHttpUrl(u, '18768');
          if (norm && !found.includes(norm)) found.push(norm);
        }
      }
    }
    if (serverTransport === 'lan') {
      const origin = window.location.origin;
      if (origin && !found.includes(origin)) found.unshift(origin);
    }
    if (found.length) {
      saveSavedEndpoints({ lanUrls: [...found, ...cur.lanUrls] });
      try {
        nativeBridge?.reportLanCandidates?.(JSON.stringify(found));
      } catch (_) {}
    }
  }

  function updateTransportUI() {
    const isLan = serverTransport === 'lan';
    const fullLabel = isLan ? '局域网直连' : 'VPS 中转';
    const shortLabel = isLan ? '局域网' : 'VPS';
    if (hubTransportBtn) hubTransportBtn.classList.toggle('is-lan', isLan);
    if (hubTransportLabel) hubTransportLabel.textContent = fullLabel;
    if (drawerTransportBtn) drawerTransportBtn.classList.toggle('is-lan', isLan);
    if (drawerTransportLabel) drawerTransportLabel.textContent = shortLabel;
    if (pairSubText) {
      pairSubText.textContent = isLan
        ? '已连接到局域网 ZeroG CLI，免密直连本机及同网段设备'
        : '登录 VPS 中继服务器，随时切换查看所有在线的 ZeroG 设备';
    }
  }

  function openDrawer() {
    drawerOpen = true;
    if (dshDrawer) dshDrawer.style.transform = '';
    if (drawerMask) drawerMask.style.opacity = '';
    appView?.classList.remove('drawer-dragging');
    appView?.classList.add('drawer-open');
    renderDrawer();
  }

  function closeDrawer() {
    drawerOpen = false;
    if (dshDrawer) dshDrawer.style.transform = '';
    if (drawerMask) drawerMask.style.opacity = '';
    appView?.classList.remove('drawer-dragging');
    appView?.classList.remove('drawer-open');
  }

  // Mobile Touch Swipe Gestures for DSH Left Sidebar Drawer:
  // Strictly physical single-direction gestures:
  //   - Drawer CLOSED: ONLY Left->Right (→) drag pulls the left drawer open (never Left swipe ←)
  //   - Drawer OPEN:   ONLY Right->Left (←) drag pushes the left drawer closed back to chat
  // Strongly guarded against composer/input/clipboard/code/tool-output/horizontal-scroll & text selection.
  (function initDrawerSwipeGestures() {
    if (!appView || !dshDrawer) return;
    let tracking = false;
    let lockedAxis = ''; // '' | 'h' | 'v'
    let dragMode = '';   // '' | 'pull-open' | 'push-close'
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let startAt = 0;
    let drawerW = 288;

    function shouldIgnoreSwipeTarget(node) {
      try {
        const sel = window.getSelection?.();
        if (sel && !sel.isCollapsed && String(sel.toString() || '').length > 0) return true;
      } catch (_) {}

      let el = node && node.nodeType === 1 ? node : node?.parentElement;
      while (el && el !== appView && el !== document.body) {
        const tag = el.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'PRE' ||
          tag === 'CODE' ||
          tag === 'TABLE' ||
          el.isContentEditable
        ) {
          return true;
        }
        const cl = el.classList;
        if (
          cl && (
            cl.contains('composer') ||
            cl.contains('dsh-composer-wrap') ||
            cl.contains('dsh-composer-card') ||
            cl.contains('perm-tray') ||
            cl.contains('elicit-tray') ||
            cl.contains('find-bar') ||
            cl.contains('pinned-prompt-bar') ||
            cl.contains('topbar') ||
            cl.contains('tool-output-box') ||
            cl.contains('perm-desc') ||
            cl.contains('md-table-wrap') ||
            cl.contains('inline-diff') ||
            cl.contains('code-viewer') ||
            cl.contains('img-preview-bar') ||
            cl.contains('attach-preview-bar')
          )
        ) {
          return true;
        }
        // Any ancestor that actually scrolls horizontally (e.g. long code/clipboard text blocks)
        if (el.scrollWidth > el.clientWidth + 4) {
          try {
            const ox = window.getComputedStyle(el).overflowX;
            if (ox === 'auto' || ox === 'scroll') return true;
          } catch (_) {}
        }
        el = el.parentElement;
      }
      return false;
    }

    function resetDragVisuals() {
      appView.classList.remove('drawer-dragging');
      dshDrawer.style.transform = '';
      if (drawerMask) drawerMask.style.opacity = '';
    }

    appView.addEventListener('touchstart', (ev) => {
      if (window.innerWidth >= 900) return;
      if (currentView !== 'chat' || activeSheet) return;
      if (imgLightbox && !imgLightbox.classList.contains('hidden')) return;
      if (!ev.touches || ev.touches.length !== 1) return;
      if (!drawerOpen && shouldIgnoreSwipeTarget(ev.target)) return;

      const t = ev.touches[0];
      tracking = true;
      lockedAxis = '';
      dragMode = '';
      startX = t.clientX;
      startY = t.clientY;
      lastX = t.clientX;
      startAt = Date.now();
      drawerW = Math.max(220, dshDrawer.getBoundingClientRect().width || 288);
    }, { passive: true });

    appView.addEventListener('touchmove', (ev) => {
      if (!tracking || !ev.touches || ev.touches.length !== 1) return;
      const t = ev.touches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;
      lastX = t.clientX;

      if (!lockedAxis) {
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx) * 0.75) {
          lockedAxis = 'v';
          tracking = false;
          return;
        }
        if (!drawerOpen) {
          // Drawer closed: ONLY deliberate Left->Right pull (dx > 0) opens left panel; ignore Left swipe (dx < 0)
          if (dx < -10) {
            lockedAxis = 'v';
            tracking = false;
            return;
          }
          if (dx > 22 && dx > Math.abs(dy) * 2.0) {
            lockedAxis = 'h';
            dragMode = 'pull-open';
            appView.classList.add('drawer-dragging');
            renderDrawer();
          } else {
            return;
          }
        } else {
          // Drawer open: ONLY Right->Left push (dx < 0) closes left panel back to chat
          if (dx > 12) {
            lockedAxis = 'v';
            tracking = false;
            return;
          }
          if (dx < -16 && Math.abs(dx) > Math.abs(dy) * 1.6) {
            lockedAxis = 'h';
            dragMode = 'push-close';
            appView.classList.add('drawer-dragging');
          } else {
            return;
          }
        }
      }

      if (lockedAxis === 'h') {
        if (dragMode === 'pull-open') {
          const clamped = Math.max(0, Math.min(drawerW, dx));
          dshDrawer.style.transform = `translateX(${clamped - drawerW}px)`;
          if (drawerMask) drawerMask.style.opacity = String((clamped / drawerW).toFixed(3));
        } else if (dragMode === 'push-close') {
          const clamped = Math.min(0, Math.max(-drawerW, dx));
          dshDrawer.style.transform = `translateX(${clamped}px)`;
          if (drawerMask) drawerMask.style.opacity = String(((drawerW + clamped) / drawerW).toFixed(3));
        }
      }
    }, { passive: true });

    const finishTouch = () => {
      if (!tracking) return;
      const dx = lastX - startX;
      const dt = Math.max(1, Date.now() - startAt);
      const velocity = Math.abs(dx) / dt; // px/ms
      const mode = dragMode;
      const axis = lockedAxis;
      tracking = false;
      lockedAxis = '';
      dragMode = '';

      if (axis !== 'h') return;
      resetDragVisuals();

      if (mode === 'pull-open') {
        if (dx > drawerW * 0.30 || (dx > 52 && velocity > 0.42)) openDrawer();
        else closeDrawer();
      } else if (mode === 'push-close') {
        if (dx < -drawerW * 0.25 || (dx < -40 && velocity > 0.35)) closeDrawer();
        else openDrawer();
      }
    };

    appView.addEventListener('touchend', finishTouch, { passive: true });
    appView.addEventListener('touchcancel', () => {
      if (!tracking) return;
      tracking = false;
      lockedAxis = '';
      dragMode = '';
      resetDragVisuals();
    }, { passive: true });
  })();

  function renderDrawer() {
    const list = Array.isArray(accountRooms) ? accountRooms : [];
    const curRoom = session ? list.find((r) => r.roomId === session.roomId) : null;
    const wsName = curRoom?.workspaceName || session?.workspaceName || '选择工作区';

    if (drawerWorkspaceLabel) drawerWorkspaceLabel.textContent = wsName;
    if (heroWorkspaceLabel) heroWorkspaceLabel.textContent = wsName;

    if (drawerDevicesList) {
      if (!list.length) {
        drawerDevicesList.innerHTML = '<div style="font-size:12px;color:var(--caption);padding:6px 10px">暂无在线设备</div>';
      } else {
        drawerDevicesList.innerHTML = list
          .map((r) => {
            const isCur = Boolean(session && session.roomId === r.roomId);
            const badges = [];
            if (r.streamingCount > 0) badges.push(`<span class="dsh-nav-badge live">● ${r.streamingCount}</span>`);
            if (r.pendingActionCount > 0) badges.push(`<span class="dsh-nav-badge alert">!${r.pendingActionCount}</span>`);
            return `
              <button type="button" class="dsh-nav-row ${isCur ? 'active' : ''} ${r.hostOnline ? '' : 'offline'}" data-drawer-device="${escHtml(r.roomId)}">
                <span class="conn-dot mini ${r.hostOnline ? 'online' : 'offline'}"></span>
                <span class="dsh-nav-place">
                  <span class="dsh-nav-host">${escHtml(r.deviceName || r.roomId)}</span>
                  ${r.workspaceName ? `<span class="dsh-nav-dir">${escHtml(r.workspaceName)}</span>` : ''}
                </span>
                ${badges.join('')}
              </button>`;
          })
          .join('');
      }
    }

    if (drawerTabsList) {
      const openTabs = Array.isArray(tabs) ? tabs : [];
      if (!openTabs.length) {
        drawerTabsList.innerHTML = '<div style="font-size:12px;color:var(--caption);padding:6px 10px">暂无打开的会话</div>';
      } else {
        drawerTabsList.innerHTML = openTabs
          .map((t) => {
            const isCur = t.tabId === selectedTabId;
            const alertN = Number(t.pendingActionCount ?? ((t.pendingPermCount || 0) + (t.pendingElicitCount || 0)));
            return `
              <button type="button" class="dsh-nav-row ${isCur ? 'active' : ''}" data-drawer-tab="${escHtml(t.tabId)}">
                <span class="dsh-nav-icon">${t.isStreaming ? '🔵' : (alertN > 0 ? '🔴' : '💬')}</span>
                <span class="dsh-nav-text">${escHtml(t.title || 'New Conversation')}</span>
                ${alertN > 0 ? `<span class="dsh-nav-badge alert">${alertN}</span>` : ''}
              </button>`;
          })
          .join('');
      }
    }
  }

  function navigateToEndpoint(rawUrl, targetIsLan, label = '') {
    const clean = normalizeHttpUrl(rawUrl, targetIsLan ? '18768' : '');
    if (!clean) {
      showToast('请输入有效的服务器地址');
      return;
    }
    recordServerHistory({
      url: window.location.origin,
      transport: serverTransport,
      label: serverTransport === 'lan' ? (session?.deviceName || window.location.host) : 'VPS 中继',
      touch: false,
    });
    recordServerHistory({ url: clean, transport: targetIsLan ? 'lan' : 'vps', label, touch: true });

    const history = loadServerHistory();
    const vpsEntry = history.find((x) => x.transport === 'vps');
    const lanEntry = history.find((x) => x.transport === 'lan');
    const handoff = new URLSearchParams();
    if (vpsEntry?.url) handoff.set('vps', vpsEntry.url);
    if (lanEntry?.url) handoff.set('lan', lanEntry.url);
    const compactHist = history.slice(0, 6).map((x) => `${x.transport === 'lan' ? 'l' : 'v'}|${x.url}`).join(',');
    if (compactHist) handoff.set('hist', compactHist);
    const hash = handoff.toString() ? `#${handoff.toString()}` : '';

    if (targetIsLan) {
      const targetUrl = `${clean}/mobile${hash}`;
      if (nativeBridge && typeof nativeBridge.connectLanUrl === 'function') {
        try { nativeBridge.connectLanUrl(clean); return; } catch (_) {}
      }
      if (nativeBridge && typeof nativeBridge.openPairingUrl === 'function') {
        try { nativeBridge.openPairingUrl(targetUrl); return; } catch (_) {}
      }
      window.location.href = targetUrl;
    } else {
      const targetUrl = `${clean}/${hash}`;
      if (nativeBridge && typeof nativeBridge.connectVpsUrl === 'function') {
        try { nativeBridge.connectVpsUrl(clean); return; } catch (_) {}
      }
      if (nativeBridge && typeof nativeBridge.openPairingUrl === 'function') {
        try { nativeBridge.openPairingUrl(targetUrl); return; } catch (_) {}
      }
      window.location.href = targetUrl;
    }
  }

  function renderTransportSheet() {
    openSheet('transport', '📡 连接通道（局域网 / VPS 中转）');
    const history = loadServerHistory();
    const isLan = serverTransport === 'lan';
    let nativeInfo = null;
    if (nativeBridge?.getConnectionInfo) {
      try { nativeInfo = JSON.parse(nativeBridge.getConnectionInfo() || 'null'); } catch (_) {}
    }

    const lanItems = [];
    const seenLan = new Set();
    for (const r of accountRooms || []) {
      const rawUrls = Array.isArray(r.lanUrls) ? r.lanUrls : [];
      const hasPrimaryLan = rawUrls.some((u) => /^https?:\/\/(192\.168\.|10\.)/.test(u));
      const filtered = hasPrimaryLan ? rawUrls.filter((u) => /^https?:\/\/(192\.168\.|10\.)/.test(u)) : rawUrls;
      for (const u of filtered) {
        const norm = normalizeHttpUrl(u, '18768');
        if (norm && !seenLan.has(norm)) {
          seenLan.add(norm);
          lanItems.push({ url: norm, label: r.deviceName || norm, online: Boolean(r.hostOnline) });
        }
      }
    }

    const firstVps = history.find((x) => x.transport === 'vps')?.url || '';
    const firstLan = history.find((x) => x.transport === 'lan')?.url || '';
    const vpsVal = (nativeInfo?.vpsUrl || (!isLan ? window.location.origin : firstVps) || '');
    const lanVal = (nativeInfo?.lanUrl || (isLan ? window.location.origin : (lanItems[0]?.url || firstLan)) || '');

    let nativeModeHtml = '';
    if (nativeBridge && typeof nativeBridge.openServerPicker === 'function') {
      nativeModeHtml = `
        <div class="transport-card">
          <div class="transport-card-head">
            <span class="transport-card-title">📱 客户端服务器选择列表</span>
          </div>
          <button type="button" class="primary-btn" style="width:100%" data-native-picker>📋 打开客户端服务器列表（实时检测 + 局域网扫描）</button>
        </div>`;
    } else if (nativeBridge && typeof nativeBridge.switchMode === 'function') {
      const curMode = nativeInfo?.mode || 'auto';
      nativeModeHtml = `
        <div class="transport-card">
          <div class="transport-card-head">
            <span class="transport-card-title">📱 客户端智能切换模式</span>
          </div>
          <div class="transport-mode-row">
            <button type="button" class="transport-mode-btn ${curMode === 'auto' ? 'active' : ''}" data-native-mode="auto">⚡ 自动优先局域网</button>
            <button type="button" class="transport-mode-btn ${curMode === 'lan' ? 'active' : ''}" data-native-mode="lan">📡 仅局域网</button>
            <button type="button" class="transport-mode-btn ${curMode === 'vps' ? 'active' : ''}" data-native-mode="vps">☁ 仅 VPS</button>
          </div>
          <button type="button" class="secondary-btn" style="width:100%;margin-top:2px" data-conn-server>🔍 打开客户端扫描器（UDP 局域网自动发现）</button>
        </div>`;
    }

    const cachedHtml = history.length
      ? `
        <div class="transport-card">
          <div class="transport-card-head">
            <span class="transport-card-title">🕘 已缓存的连接服务器（${history.length}）</span>
          </div>
          ${history
            .map((h) => {
              const isCur = window.location.origin === h.url;
              const isItemLan = h.transport === 'lan';
              const tag = isItemLan
                ? '<span class="device-badge cur" style="margin-left:4px">⚡ 局域网</span>'
                : '<span class="device-badge cli" style="margin-left:4px">☁ VPS</span>';
              return `
                <div class="mob-ws-row ${isCur ? 'active' : ''}" style="margin-bottom:5px;padding:8px 10px">
                  <div class="mob-ws-main" data-switch-server="${escHtml(h.url)}" data-switch-transport="${isItemLan ? 'lan' : 'vps'}" data-switch-label="${escHtml(h.label)}">
                    <div class="mob-ws-name">
                      <span>${escHtml(h.label || h.url.replace(/^https?:\/\//, ''))}</span>
                      ${tag}
                    </div>
                    <div class="mob-ws-path">${escHtml(h.url)}</div>
                  </div>
                  <div class="mob-ws-acts">
                    ${isCur ? '<span style="font-size:11.5px;color:var(--green);padding:0 4px">当前</span>' : `<button type="button" class="mob-ws-btn" data-switch-server="${escHtml(h.url)}" data-switch-transport="${isItemLan ? 'lan' : 'vps'}" data-switch-label="${escHtml(h.label)}">连接</button>`}
                    ${!isCur ? `<button type="button" class="mob-ws-btn" data-del-cached-server="${escHtml(h.url)}" title="从缓存移除">✕</button>` : ''}
                  </div>
                </div>`;
            })
            .join('')}
        </div>`
      : '';

    const lanListHtml = lanItems.length
      ? lanItems
          .map(
            (it) => `
          <button type="button" class="list-item ${isLan && window.location.origin === it.url ? 'active' : ''}" data-switch-lan="${escHtml(it.url)}" data-switch-label="${escHtml(it.label)}">
            <div class="list-main">
              <div class="list-title">⚡ ${escHtml(it.label)}</div>
              <div class="list-sub">${escHtml(it.url)}</div>
            </div>
            <span style="color:var(--green);font-size:12px">${isLan && window.location.origin === it.url ? '当前' : '直连 →'}</span>
          </button>`
          )
          .join('')
      : '<div style="font-size:12px;color:var(--caption);padding:4px 2px">可在下方输入电脑局域网 IP:18768 直连，连接后会自动存入上方缓存</div>';

    sheetBody.innerHTML = `
      <div class="dash-card" style="margin-bottom:10px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
          <span style="font-size:12px;color:var(--muted)">当前连接通道</span>
          <span class="transport-pill sm ${isLan ? 'is-lan' : ''}"><span class="tp-dot"></span>${isLan ? '局域网直连' : 'VPS 中转'}</span>
        </div>
        <div style="font-size:12px;font-family:var(--font-mono);color:var(--fg-secondary);word-break:break-all;margin-top:4px">${escHtml(window.location.origin)}</div>
      </div>

      ${nativeModeHtml}
      ${cachedHtml}

      <div class="transport-card ${isLan ? 'active-lan' : ''}">
        <div class="transport-card-head">
          <span class="transport-card-title">⚡ 局域网直连（同 Wi-Fi 零延迟）</span>
        </div>
        ${lanListHtml}
        <form id="switchLanForm" class="pair-link-form" style="margin-top:4px">
          <input id="switchLanInput" class="text-input" type="text" placeholder="例如：192.168.1.50:18768" value="${escHtml(lanVal)}" />
          <button type="submit" class="primary-btn" style="padding:0 14px;height:40px;margin:0">直连</button>
        </form>
      </div>

      <div class="transport-card ${!isLan ? 'active' : ''}">
        <div class="transport-card-head">
          <span class="transport-card-title">☁ VPS 远程中转（外出 4G/5G 可用）</span>
        </div>
        <form id="switchVpsForm" class="pair-link-form">
          <input id="switchVpsInput" class="text-input" type="url" placeholder="https://remote.example.com 或 http://ip:18766" value="${escHtml(vpsVal)}" />
          <button type="submit" class="primary-btn" style="padding:0 14px;height:40px;margin:0">中转</button>
        </form>
      </div>
    `;

    sheetBody.querySelector('#switchLanForm')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const val = sheetBody.querySelector('#switchLanInput')?.value.trim();
      if (val) navigateToEndpoint(val, true);
    });
    sheetBody.querySelector('#switchVpsForm')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const val = sheetBody.querySelector('#switchVpsInput')?.value.trim();
      if (val) navigateToEndpoint(val, false, 'VPS 中继');
    });
  }

  function renderDevicesHub() {
    if (!devicesHubView) return;
    const list = Array.isArray(accountRooms) ? accountRooms : [];
    const onlineCount = list.filter((r) => r.hostOnline).length;
    const runningCount = list.reduce((acc, r) => acc + Number(r.streamingCount || 0), 0);
    const alertCount = list.reduce((acc, r) => acc + Number(r.pendingActionCount || 0), 0);

    if (hubSubTitle) {
      const modeTag = serverTransport === 'lan' ? '局域网直连' : (account?.username || 'VPS 中转');
      hubSubTitle.textContent = `${modeTag} · ${onlineCount}/${list.length} 台在线`;
    }
    reportDiscoveredLanCandidates();
    renderDrawer();

    if (hubStatsRow) {
      hubStatsRow.innerHTML = `
        <div class="hub-stat-card">
          <div class="hub-stat-val green">${onlineCount}</div>
          <div class="hub-stat-label">在线设备</div>
        </div>
        <div class="hub-stat-card">
          <div class="hub-stat-val accent">${runningCount}</div>
          <div class="hub-stat-label">运行中任务</div>
        </div>
        <div class="hub-stat-card">
          <div class="hub-stat-val ${alertCount > 0 ? 'red' : ''}">${alertCount}</div>
          <div class="hub-stat-label">待审批请求</div>
        </div>
      `;
    }

    const filtered = list.filter((r) => {
      if (hubFilter === 'online') return Boolean(r.hostOnline);
      if (hubFilter === 'cli') return (r.hostType || 'vscode') === 'cli';
      if (hubFilter === 'vscode') return (r.hostType || 'vscode') !== 'cli';
      return true;
    });

    if (!filtered.length) {
      hubDevicesList.innerHTML = '';
      hubEmptyState.classList.remove('hidden');
      if (hubEmptySub) {
        hubEmptySub.textContent = list.length
          ? '当前筛选条件下没有匹配的设备，可切回「全部设备」查看。'
          : '在电脑端 VS Code 插件或独立终端运行 zerog --remote 后，设备将自动实时出现在此处。';
      }
      return;
    }

    hubEmptyState.classList.add('hidden');
    hubDevicesList.innerHTML = filtered
      .map((r) => {
        const isCur = Boolean(session && session.roomId === r.roomId);
        const isCli = r.hostType === 'cli';
        const hostBadge = isCli
          ? '<span class="device-badge cli">⚡ CLI</span>'
          : '<span class="device-badge vscode">💻 VS Code</span>';
        const previews = Array.isArray(r.tabsPreview) ? r.tabsPreview.slice(0, 3) : [];
        const previewHtml = previews.length
          ? `<div class="device-tabs-preview">${previews
              .map(
                (t) => `
              <button type="button" class="preview-tab-row" data-open-device="${escHtml(r.roomId)}" data-open-tab="${escHtml(t.tabId || '')}">
                <span>${t.isStreaming ? '🔵' : (t.pendingActionCount > 0 ? '🔴' : '💬')}</span>
                <span class="preview-tab-title">${escHtml(t.title || 'New Conversation')}</span>
                <span class="preview-tab-meta">${escHtml(t.modelLabel || t.cliBackend || '')}</span>
              </button>`
              )
              .join('')}</div>`
          : '';
        return `
          <div class="device-card ${isCur ? 'current' : ''} ${r.hostOnline ? '' : 'offline'}" data-open-device="${escHtml(r.roomId)}">
            <div class="device-card-head">
              <span class="device-dot ${r.hostOnline ? 'online' : 'offline'}"></span>
              <span class="device-name">${escHtml(r.deviceName || r.roomId)}</span>
              ${hostBadge}
              ${isCur ? '<span class="device-badge cur">当前</span>' : ''}
            </div>
            <div class="device-sub">${escHtml(r.workspaceName || r.cwd || r.roomId)}${r.readOnly ? ' · 仅查看' : ''}</div>
            <div class="device-metrics">
              <span class="metric-chip">${r.hostOnline ? '在线' : '离线'}</span>
              <span class="metric-chip">${Number(r.tabsCount || 0)} 个对话</span>
              ${r.streamingCount > 0 ? `<span class="metric-chip live">● ${r.streamingCount} 运行中</span>` : ''}
              ${r.pendingActionCount > 0 ? `<span class="metric-chip warn">! ${r.pendingActionCount} 待审批</span>` : ''}
            </div>
            ${previewHtml}
          </div>`;
      })
      .join('');
  }

  function updateInstanceBar() {
    if (!instanceName) return;
    const list = Array.isArray(accountRooms) ? accountRooms : [];
    const onlineCount = list.filter((r) => r.hostOnline).length;
    const curRoom = session ? list.find((r) => r.roomId === session.roomId) : null;
    const isCli = (curRoom?.hostType || session?.hostType) === 'cli';

    instanceDot.className = 'conn-dot ' + (sseConnected && hostOnline ? 'online' : (sseConnected ? 'warn' : 'offline'));
    instanceName.textContent = session?.deviceName || (waitingForAccountHost ? '等待设备上线…' : '选择设备');
    if (instanceTypeBadge) {
      instanceTypeBadge.textContent = isCli ? 'CLI' : 'VS Code';
    }
    if (deviceCountBadge) {
      deviceCountBadge.textContent = `${onlineCount} 台在线`;
    }
    if (workspacePillLabel) {
      const wsLabel = curRoom?.workspaceName || session?.workspaceName || '工作区';
      workspacePillLabel.textContent = wsLabel;
    }
    renderDrawer();
    if (hubOtherAlertBadge) {
      const otherAlerts = list
        .filter((r) => !session || r.roomId !== session.roomId)
        .reduce((acc, r) => acc + Number(r.pendingActionCount || 0), 0);
      if (otherAlerts > 0) {
        hubOtherAlertBadge.textContent = String(otherAlerts);
        hubOtherAlertBadge.classList.remove('hidden');
      } else {
        hubOtherAlertBadge.classList.add('hidden');
      }
    }
  }

  function renderDeviceSwitcherSheet() {
    openSheet('devices', '切换 ZeroG 设备');
    const list = Array.isArray(accountRooms) ? accountRooms : [];
    const rows = list.length
      ? list
          .map((r) => {
            const isCur = session && session.roomId === r.roomId;
            const hostTag = r.hostType === 'cli' ? '⚡ CLI' : '💻 VS Code';
            const badges = [
              `${Number(r.tabsCount || 0)} 标签`,
              r.streamingCount > 0 ? `${r.streamingCount} 运行中` : '',
              r.pendingActionCount > 0 ? `!${r.pendingActionCount} 待审批` : '',
            ]
              .filter(Boolean)
              .join(' · ');
            return `
              <button type="button" class="list-item ${isCur ? 'active' : ''}" data-attach-room="${escHtml(r.roomId)}">
                <div class="list-main">
                  <div class="list-title">${r.hostOnline ? '🟢 ' : '⚪ '}${escHtml(r.deviceName || r.roomId)} <span class="device-badge ${r.hostType === 'cli' ? 'cli' : 'vscode'}" style="margin-left:4px">${hostTag}</span></div>
                  <div class="list-sub">${escHtml(r.workspaceName || r.roomId)} · ${escHtml(badges)}</div>
                </div>
                ${isCur ? '<span style="color:var(--accent);font-weight:600">当前</span>' : ''}
              </button>`;
          })
          .join('')
      : '<div style="font-size:12.5px;color:var(--muted);padding:10px 4px">暂无在线设备</div>';

    sheetBody.innerHTML = `
      ${rows}
      <button type="button" class="secondary-btn" style="margin-top:8px;width:100%" data-go-hub>⊞ 打开所有设备总览大厅 (All Devices)</button>
    `;
  }

  async function performAccountLogin(username, password, label) {
    showPairError('');
    if (accountSubmitBtn) accountSubmitBtn.disabled = true;
    try {
      const res = await apiPost('/api/client/account-login', { username, password, label: label || undefined });
      saveAccount({
        username: res.username,
        accountToken: res.accountToken,
        mode: res.mode || 'user',
        label: label || '',
        preferredRoomId: '',
      });
      accountRooms = Array.isArray(res.rooms) ? res.rooms : [];
      connectRoomsHubSse();
      showDevicesHub();
      return true;
    } catch (err) {
      showPairError(err.message || '账号登录失败');
      return false;
    } finally {
      if (accountSubmitBtn) accountSubmitBtn.disabled = false;
    }
  }

  async function performKeyOrOpenLogin(accessKey, label) {
    showPairError('');
    if (keySubmitBtn) keySubmitBtn.disabled = true;
    if (openEnterBtn) openEnterBtn.disabled = true;
    try {
      const res = await apiPost('/api/client/key-login', {
        accessKey: accessKey || undefined,
        label: label || undefined,
      });
      if (res.configuredVpsUrl) noteConfiguredVpsUrl(res.configuredVpsUrl);
      saveAccount({
        username: res.username || 'ZeroG User',
        accountToken: res.accountToken,
        mode: res.mode || 'key',
        label: label || '',
        preferredRoomId: '',
      });
      accountRooms = Array.isArray(res.rooms) ? res.rooms : [];
      connectRoomsHubSse();
      showDevicesHub();
      return true;
    } catch (err) {
      showPairError(err.message || '登录失败');
      return false;
    } finally {
      if (keySubmitBtn) keySubmitBtn.disabled = false;
      if (openEnterBtn) openEnterBtn.disabled = false;
    }
  }

  async function attachAccountRoom(targetRoomId = '', silent = false, targetTabId = '') {
    if (!account) return false;
    const prevRoomId = session?.roomId || '';
    const sameRoom = Boolean(targetRoomId && targetRoomId === prevRoomId);
    if (targetTabId) pendingTargetTabId = targetTabId;
    try {
      const res = await apiPost(
        '/api/client/attach-room',
        {
          roomId: targetRoomId || undefined,
          label: account.label || undefined,
          prevClientId: sameRoom ? session?.clientId : undefined,
        },
        account.accountToken
      );
      accountRooms = Array.isArray(res.rooms) ? res.rooms : [];
      if (res.waitingForHost) {
        waitingForAccountHost = true;
        hostOnline = false;
        sseConnected = false;
        disconnectSse();
        saveSession(null);
        clearRoomWorkspaceState();
        showDevicesHub();
        scheduleAccountPoll(3500);
        return true;
      }

      if (prevRoomId && res.roomId !== prevRoomId) {
        clearRoomWorkspaceState();
      }

      waitingForAccountHost = false;
      stopAccountPoll();
      lastSeq = 0;
      account.preferredRoomId = res.roomId;
      saveAccount(account);
      saveSession({
        roomId: res.roomId,
        clientId: res.clientId,
        clientToken: res.clientToken,
        deviceName: res.deviceName || 'ZeroG Desktop',
        workspaceName: res.workspaceName || '',
        hostType: res.hostType || 'vscode',
        readOnly: Boolean(res.readOnly),
        authSource: 'account',
      });
      historyAllWorkspaces = (res.hostType || 'vscode') === 'cli';
      hostOnline = Boolean(res.hostOnline);
      enterApp();
      return true;
    } catch (err) {
      if (err.status === 401) {
        saveAccount(null);
        leaveApp(err.message || '账号登录已失效，请重新登录。', true);
        return false;
      }
      if (!silent) {
        showPairError(err.message || '连接服务器失败');
      } else if (account) {
        waitingForAccountHost = true;
        sseConnected = false;
        hostOnline = false;
        updateConnectionUI();
        scheduleAccountPoll(3500);
      }
      return false;
    }
  }

  function triggerAccountReattach() {
    if (!isAccountSession()) return;
    disconnectSse();
    waitingForAccountHost = true;
    hostOnline = false;
    sseConnected = false;
    updateConnectionUI();
    attachAccountRoom(account.preferredRoomId || '', true);
  }

  function enterApp() {
    currentView = 'chat';
    pairView.classList.add('hidden');
    devicesHubView.classList.add('hidden');
    appView.classList.remove('hidden');
    updateConnectionUI();
    updateInstanceBar();
    connectSse();
  }

  function leaveApp(reasonText = '', clearAccountToo = true) {
    currentView = 'login';
    disconnectSse();
    disconnectRoomsHubSse();
    stopAccountPoll();
    waitingForAccountHost = false;
    saveSession(null);
    if (clearAccountToo) {
      saveAccount(null);
      accountRooms = [];
    }
    clearRoomWorkspaceState();
    closeSheet();
    closeFindBar();
    appView.classList.add('hidden');
    devicesHubView.classList.add('hidden');
    pairView.classList.remove('hidden');
    pairAutoStatus.classList.add('hidden');
    if (reasonText) showPairError(reasonText);
  }

  // ─── SSE Connection ───
  function disconnectSse() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (eventSource) {
      try { eventSource.close(); } catch (_) {}
      eventSource = null;
    }
    sseConnected = false;
  }

  function connectSse() {
    if (!session) return;
    disconnectSse();
    updateConnectionUI();

    const qs = new URLSearchParams({
      roomId: session.roomId,
      token: session.clientToken,
      since: String(lastSeq || 0),
    });
    const es = new EventSource(`/api/client/events?${qs.toString()}`);
    eventSource = es;

    es.addEventListener('init', (ev) => {
      sseConnected = true;
      const d = JSON.parse(ev.data || '{}');
      hostOnline = Boolean(d.hostOnline);
      if (d.deviceName) session.deviceName = d.deviceName;
      if (typeof d.workspaceName === 'string') session.workspaceName = d.workspaceName;
      if (typeof d.readOnly === 'boolean') session.readOnly = d.readOnly;
      saveSession(session);
      updateConnectionUI();
    });

    es.addEventListener('hostStatus', (ev) => {
      const d = JSON.parse(ev.data || '{}');
      hostOnline = Boolean(d.online);
      if (typeof d.readOnly === 'boolean') session.readOnly = d.readOnly;
      if (d.deviceName) session.deviceName = d.deviceName;
      if (typeof d.workspaceName === 'string' && d.workspaceName) session.workspaceName = d.workspaceName;
      updateConnectionUI();
    });

    es.addEventListener('snapshot', (ev) => {
      const d = JSON.parse(ev.data || '{}');
      if (typeof d.seq === 'number' && d.seq > lastSeq) lastSeq = d.seq;
      applySnapshot(d.snapshot);
    });

    es.addEventListener('events', (ev) => {
      const d = JSON.parse(ev.data || '{}');
      const items = Array.isArray(d.items) ? d.items : [];
      for (const item of items) {
        if (typeof item.seq === 'number' && item.seq > lastSeq) lastSeq = item.seq;
        if (item.event) applyLiveEvent(item.event);
      }
    });

    es.addEventListener('kicked', (ev) => {
      const d = JSON.parse(ev.data || '{}');
      // Survive transient Relay restarts / PC restarts when signed in with account
      if (isAccountSession() && (d.reason === 'relay_shutdown' || d.reason === 'host_timeout' || d.reason === 'host_stopped')) {
        showToast(d.reason === 'relay_shutdown' ? '中继服务器重启中，正在自动重连…' : '电脑端已断开，正在等待重新上线…', 3500);
        triggerAccountReattach();
        return;
      }
      const reasonMap = {
        host_stopped: '电脑端已关闭 Remote 远程控制。',
        token_rotated: '电脑端已重置配对密钥并断开旧设备，请重新登录或扫码。',
        kicked_by_host: '电脑端已断开此手机连接，请重新登录或扫码。',
        host_timeout: '电脑端离线超时，房间已关闭。',
        relay_shutdown: '中继服务器已重启，请重新连接。',
      };
      // P0-2: Explicit host kick or token rotation always clears local account credentials too
      const hardKick = d.reason === 'kicked_by_host' || d.reason === 'token_rotated';
      leaveApp(reasonMap[d.reason] || '连接已断开，请重新配对。', hardKick || !isAccountSession());
    });

    es.onerror = () => {
      sseConnected = false;
      updateConnectionUI();
      try { es.close(); } catch (_) {}
      eventSource = null;
      if (isAccountSession()) {
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          if (isAccountSession()) attachAccountRoom(account.preferredRoomId || '', true);
        }, 2500);
        return;
      }
      if (!session) return;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        if (session) connectSse();
      }, 2500);
    };
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (isAccountSession() && (!session || waitingForAccountHost)) {
        attachAccountRoom(account.preferredRoomId || '', true);
      } else if (session) {
        if (!eventSource || eventSource.readyState === EventSource.CLOSED) {
          if (isAccountSession()) attachAccountRoom(account.preferredRoomId || '', true);
          else connectSse();
        } else {
          sendCommand({ type: 'requestSnapshot', tabId: selectedTabId || undefined });
        }
      }
    }
  });

  // ─── State Application ───
  function getCurrentTab() {
    return tabDataMap.get(selectedTabId) || null;
  }

  function noteTabActivity(tabId, isAssistant = false) {
    let sm = tabStreamMeta.get(tabId);
    if (!sm) {
      sm = { lastStreamAt: Date.now(), hasAssistant: false };
      tabStreamMeta.set(tabId, sm);
    }
    sm.lastStreamAt = Date.now();
    if (isAssistant) sm.hasAssistant = true;
  }

  function applySnapshot(snap) {
    if (!snap || typeof snap !== 'object') return;
    if (typeof snap.readOnly === 'boolean' && session) {
      session.readOnly = snap.readOnly;
    }
    if (snap.uiPrefs && typeof snap.uiPrefs === 'object') {
      Object.assign(uiPrefs, snap.uiPrefs);
    }
    if (Array.isArray(snap.tabs)) {
      tabs = snap.tabs;
    }
    if (snap.tabStates && typeof snap.tabStates === 'object') {
      const nextIds = new Set(Object.keys(snap.tabStates));
      for (const [tid, st] of Object.entries(snap.tabStates)) {
        tabDataMap.set(tid, st);
      }
      for (const tid of [...tabDataMap.keys()]) {
        if (!nextIds.has(tid)) tabDataMap.delete(tid);
      }
    }
    if (pendingTargetTabId && tabDataMap.has(pendingTargetTabId)) {
      selectedTabId = pendingTargetTabId;
      pendingTargetTabId = '';
    } else if (!selectedTabId || !tabDataMap.has(selectedTabId)) {
      selectedTabId = snap.activeTabId || (tabs[0] && tabs[0].tabId) || '';
    }
    updateConnectionUI();
    updateInstanceBar();
    renderCurrentTab();
    if (activeSheet === 'tabs') renderTabsSheet();
    if (activeSheet === 'model') renderModelSheet();
    if (activeSheet === 'tools') renderToolsSheet();
  }

  function applyLiveEvent(ev) {
    if (!ev || !ev.type) return;
    switch (ev.type) {
      case 'uiPrefs': {
        if (ev.prefs && typeof ev.prefs === 'object') {
          Object.assign(uiPrefs, ev.prefs);
          updateComposerControls();
          renderMessages(false);
          if (activeSheet === 'tools') renderToolsSheet();
          if (activeSheet === 'mode') renderModeSheet();
        }
        break;
      }

      case 'focusTab': {
        if (ev.tabId) {
          selectedTabId = ev.tabId;
          renderCurrentTab();
          sendCommand({ type: 'selectTab', tabId: ev.tabId });
        }
        break;
      }

      case 'rewindDraft': {
        if (ev.draft && (!ev.tabId || ev.tabId === selectedTabId)) {
          promptInput.value = ev.draft;
          autoResizeInput();
          updateComposerControls();
          promptInput.focus();
        }
        break;
      }

      case 'tabsSummary': {
        if (Array.isArray(ev.tabs)) tabs = ev.tabs;
        if (ev.activeTabId && (!selectedTabId || !tabs.some((t) => t.tabId === selectedTabId))) {
          selectedTabId = ev.activeTabId;
        }
        updateHeader();
        renderDrawer();
        if (activeSheet === 'tabs') renderTabsSheet();
        break;
      }

      case 'tabSnapshot': {
        if (ev.tab && ev.tab.tabId) {
          tabDataMap.set(ev.tab.tabId, ev.tab);
          if (!selectedTabId) selectedTabId = ev.tab.tabId;
          if (ev.tab.tabId === selectedTabId) renderCurrentTab();
        }
        break;
      }

      case 'tabMeta': {
        const t = tabDataMap.get(ev.tabId);
        if (t && ev.patch) {
          const wasStreaming = Boolean(t.isStreaming);
          Object.assign(t, ev.patch);
          if (!wasStreaming && t.isStreaming) {
            tabStreamMeta.set(ev.tabId, { lastStreamAt: Date.now(), hasAssistant: false });
          } else if (wasStreaming && !t.isStreaming) {
            tabStreamMeta.delete(ev.tabId);
          }
          if (ev.tabId === selectedTabId) {
            updateHeader();
            updateComposerControls();
            updateTpsChip();
            updateWorkingRow();
          }
        }
        break;
      }

      case 'tabTps': {
        const t = tabDataMap.get(ev.tabId);
        if (t && ev.tps) {
          t.tps = ev.tps;
          // Append into live 60s ticker if tokenpanel is open
          if (ev.tabId === selectedTabId) {
            updateTpsChip();
            if (activeSheet === 'tokenpanel' && tokenPanelState.data) {
              const secTs = Math.floor((ev.tps.updatedAt || Date.now()) / 1000) * 1000;
              const arr = tokenPanelState.data.speed1h?.recent60s;
              if (Array.isArray(arr) && arr.length) {
                const last = arr[arr.length - 1];
                if (last && last.startTs === secTs) {
                  last.tps = ev.tps.liveTps || last.tps;
                } else {
                  arr.push({ startTs: secTs, tps: ev.tps.liveTps || 0, tokens: 0 });
                  if (arr.length > 60) arr.shift();
                }
              }
              if (tokenPanelState.data.speed1h) {
                tokenPanelState.data.speed1h.currentTps = ev.tps.isActive ? ev.tps.liveTps : 0;
                tokenPanelState.data.speed1h.isActive = Boolean(ev.tps.isActive);
                if (ev.tps.lastTps > 0) tokenPanelState.data.speed1h.lastTps = ev.tps.lastTps;
              }
              renderTokenPanelSheet(true);
            }
          }
        }
        break;
      }

      case 'tabItemAppend': {
        const t = tabDataMap.get(ev.tabId);
        if (t && ev.item) {
          if (!Array.isArray(t.items)) t.items = [];
          t.items.push(ev.item);
          noteTabActivity(ev.tabId, ev.item.kind === 'assistant');
          if (ev.tabId === selectedTabId) {
            renderMessages(true);
            updateWorkingRow();
          }
        }
        break;
      }

      case 'tabItemDelta': {
        const t = tabDataMap.get(ev.tabId);
        if (t && Array.isArray(t.items)) {
          const item = t.items.find((x) => x.id === ev.itemId);
          if (item) {
            if (ev.replace) item.text = ev.text || '';
            else item.text = (item.text || '') + (ev.delta || '');
            noteTabActivity(ev.tabId, item.kind === 'assistant');
            if (ev.tabId === selectedTabId) renderMessages(true);
          }
        }
        break;
      }

      case 'tabItemPatch': {
        const t = tabDataMap.get(ev.tabId);
        if (t && Array.isArray(t.items) && ev.patch) {
          const item = t.items.find((x) => x.id === ev.itemId);
          if (item) {
            Object.assign(item, ev.patch);
            if (ev.tabId === selectedTabId) renderMessages(true);
          }
        }
        break;
      }

      case 'tabToolUpsert': {
        const t = tabDataMap.get(ev.tabId);
        if (t && ev.tool) {
          if (!Array.isArray(t.items)) t.items = [];
          const existing = t.items.find((x) => x.kind === 'tool' && x.toolCallId === ev.tool.toolCallId);
          if (existing) Object.assign(existing, ev.tool);
          else t.items.push(ev.tool);
          noteTabActivity(ev.tabId, false);
          if (ev.tabId === selectedTabId) renderMessages(true);
        }
        break;
      }

      case 'tabPlan': {
        const t = tabDataMap.get(ev.tabId);
        if (t) {
          t.plan = Array.isArray(ev.entries) ? ev.entries : [];
          if (ev.tabId === selectedTabId) renderPlan();
        }
        break;
      }

      case 'tabReset': {
        const t = tabDataMap.get(ev.tabId);
        if (t) {
          t.items = [];
          t.plan = [];
          t.pendingPermissions = [];
          t.pendingElicitations = [];
          t.isStreaming = false;
          if (ev.title) t.title = ev.title;
          if (ev.tabId === selectedTabId) renderCurrentTab();
        }
        break;
      }

      case 'permissionRequest': {
        const t = tabDataMap.get(ev.tabId);
        if (t && ev.permission) {
          if (!Array.isArray(t.pendingPermissions)) t.pendingPermissions = [];
          if (!t.pendingPermissions.some((p) => p.requestId === ev.permission.requestId)) {
            t.pendingPermissions.push(ev.permission);
          }
          vibrateAlert();
          showToast(`需要审批：${ev.permission.toolCall?.title || ev.permission.toolCall?.name || '工具调用'}`, 4000);
          updateHeader();
          if (ev.tabId === selectedTabId) renderPermTray();
          if (activeSheet === 'tabs') renderTabsSheet();
        }
        break;
      }

      case 'permissionResolved': {
        const t = tabDataMap.get(ev.tabId);
        if (t && Array.isArray(t.pendingPermissions)) {
          t.pendingPermissions = t.pendingPermissions.filter((p) => p.requestId !== ev.requestId);
          updateHeader();
          if (ev.tabId === selectedTabId) renderPermTray();
          if (activeSheet === 'tabs') renderTabsSheet();
        }
        break;
      }

      case 'elicitationRequest': {
        const t = tabDataMap.get(ev.tabId);
        if (t && ev.elicitation) {
          if (!Array.isArray(t.pendingElicitations)) t.pendingElicitations = [];
          if (!t.pendingElicitations.some((e) => e.requestId === ev.elicitation.requestId)) {
            t.pendingElicitations.push(ev.elicitation);
          }
          vibrateAlert();
          showToast(`Agent 需要你回答问题：${ev.elicitation.message || '请填写表单'}`, 4500);
          updateHeader();
          if (ev.tabId === selectedTabId) renderElicitTray();
          if (activeSheet === 'tabs') renderTabsSheet();
        }
        break;
      }

      case 'elicitationResolved': {
        const t = tabDataMap.get(ev.tabId);
        if (t && Array.isArray(t.pendingElicitations)) {
          t.pendingElicitations = t.pendingElicitations.filter((e) => e.requestId !== ev.requestId);
          updateHeader();
          if (ev.tabId === selectedTabId) renderElicitTray();
          if (activeSheet === 'tabs') renderTabsSheet();
        }
        break;
      }

      case 'sessionsList': {
        pastSessions = Array.isArray(ev.sessions) ? ev.sessions : [];
        pastSessionsLoading = false;
        if (activeSheet === 'tabs' && tabsSheetSegment === 'history') renderTabsSheet();
        break;
      }

      case 'sessionsSearchResults': {
        if (ev.requestId === historySearchSeq) {
          historySearchResults = Array.isArray(ev.sessions) ? ev.sessions : [];
          if (activeSheet === 'tabs' && tabsSheetSegment === 'history') renderTabsSheet(true);
        }
        break;
      }

      case 'webConversationsList': {
        webConvState = {
          loading: false,
          error: ev.error || '',
          conversations: Array.isArray(ev.conversations) ? ev.conversations : [],
          currentWebChatUrl: ev.currentWebChatUrl || '',
          pendingCliCount: Number(ev.pendingCliCount || 0),
        };
        if (activeSheet === 'tabs' && tabsSheetSegment === 'web') renderTabsSheet();
        break;
      }

      case 'usageBundle': {
        usageState = {
          loading: false,
          quota: ev.quota || null,
          webUsage: ev.webUsage || null,
          tokenMeter: ev.tokenMeter || null,
          contextUsage: ev.contextUsage || null,
          webContextBudget: ev.webContextBudget || null,
          sessionStats: ev.sessionStats || null,
        };
        if (ev.tokenMeter) tokenPanelState.data = ev.tokenMeter;
        if (ev.uiPrefs) Object.assign(uiPrefs, ev.uiPrefs);
        if (activeSheet === 'usage') renderUsageSheet();
        break;
      }

      case 'tokenMeterData': {
        tokenPanelState.loading = false;
        tokenPanelState.data = ev.data || null;
        if (activeSheet === 'tokenpanel') renderTokenPanelSheet(true);
        break;
      }

      case 'storageSummary': {
        storageState.loading = false;
        storageState.data = ev.summary || null;
        storageState.error = ev.summary?.ok === false ? (ev.summary.error || '读取失败') : '';
        if (activeSheet === 'usage') renderUsageSheet();
        break;
      }

      case 'storageActionResult': {
        storageState.busyAction = '';
        const res = ev.result || {};
        if (res.action === 'cleanDryRun' && res.ok) {
          storageState.cleanPreview = res;
        } else {
          storageState.cleanPreview = null;
          if (res.ok) showToast(res.message || '存储操作已完成', 3200);
          else showToast(`操作失败: ${res.error || '未知错误'}`, 3600);
        }
        if (activeSheet === 'usage') renderUsageSheet();
        break;
      }

      case 'networkDiagData': {
        netDiagState.loading = false;
        netDiagState.reconnecting = false;
        netDiagState.data = ev.data || null;
        netDiagState.reportText = ev.reportText || '';
        netDiagState.error = ev.error || '';
        if (ev.reconnected) showToast('✓ agy 已重连并刷新网络诊断', 3200);
        if (activeSheet === 'net') renderNetDiagSheet();
        break;
      }

      case 'mcpData': {
        mcpState.loading = false;
        mcpState.busy = false;
        mcpState.servers = Array.isArray(ev.servers) ? ev.servers : [];
        mcpState.error = ev.error || '';
        if (activeSheet === 'mcp') renderMcpSheet();
        break;
      }

      case 'fileSnippet': {
        if (ev.requestId === fileSnippetState.reqId) {
          fileSnippetState.loading = false;
          fileSnippetState.snippet = ev.snippet || { ok: false, error: '无法读取文件内容' };
          if (activeSheet === 'file') renderFileSnippetSheet();
        }
        break;
      }

      case 'fileSearchResults': {
        if (acState && acState.kind === 'file' && acState.reqId === ev.requestId) {
          acState.items = (ev.items || []).slice(0, 12);
          renderAutocomplete();
        }
        break;
      }

      case 'workspacesData': {
        workspaceState.loading = false;
        workspaceState.busy = false;
        workspaceState.error = ev.ok === false ? (ev.error || '加载工作区失败') : '';
        if (ev.currentCwd) workspaceState.currentCwd = ev.currentCwd;
        if (ev.workspaceName) {
          workspaceState.workspaceName = ev.workspaceName;
          if (session) {
            session.workspaceName = ev.workspaceName;
            saveSession(session);
          }
          updateInstanceBar();
        }
        if (typeof ev.canSwitch === 'boolean') workspaceState.canSwitch = ev.canSwitch;
        if (Array.isArray(ev.workspaces)) workspaceState.workspaces = ev.workspaces;
        if (activeSheet === 'workspace') renderWorkspaceSheet();
        break;
      }

      case 'workspaceResult': {
        workspaceState.busy = false;
        if (ev.ok) {
          if (ev.workspaceName && session) {
            session.workspaceName = ev.workspaceName;
            saveSession(session);
            updateInstanceBar();
          }
          showToast(`已切换工作区：${ev.workspaceName || ev.currentCwd || ''}`, 2800);
          if (activeSheet === 'workspace') closeSheet();
        } else {
          workspaceState.error = ev.error || '切换工作区失败';
          showToast(`切换失败：${workspaceState.error}`, 3600);
          if (activeSheet === 'workspace') renderWorkspaceSheet();
        }
        break;
      }

      case 'directoryListing': {
        if (!ev.requestId || ev.requestId === workspaceState.dirReqSeq) {
          workspaceState.dirLoading = false;
          workspaceState.dirError = ev.ok === false ? (ev.error || '无法读取目录') : '';
          if (ev.dir) workspaceState.browseDir = ev.dir;
          workspaceState.browseParent = ev.parent || '';
          if (Array.isArray(ev.quickRoots)) workspaceState.quickRoots = ev.quickRoots;
          workspaceState.directories = Array.isArray(ev.directories) ? ev.directories : [];
          if (activeSheet === 'workspace' && workspaceState.mode === 'browse') renderWorkspaceSheet();
        }
        break;
      }

      case 'directoryCreated': {
        workspaceState.busy = false;
        if (ev.ok && ev.path) {
          showToast(`已创建文件夹：${ev.name || ev.path}`, 2400);
          requestDirectoryListing(ev.path);
        } else {
          showToast(`创建失败：${ev.error || '未知错误'}`, 3200);
          if (activeSheet === 'workspace') renderWorkspaceSheet();
        }
        break;
      }

      case 'directoryFilesListing': {
        if (!ev.requestId || ev.requestId === filesState.reqSeq) {
          filesState.loading = false;
          filesState.error = ev.ok === false ? (ev.error || '无法读取目录') : '';
          if (ev.dir) filesState.dir = ev.dir;
          filesState.parent = ev.parent || '';
          if (Array.isArray(ev.quickRoots)) filesState.quickRoots = ev.quickRoots;
          filesState.directories = Array.isArray(ev.directories) ? ev.directories : [];
          filesState.files = Array.isArray(ev.files) ? ev.files : [];
          if (activeSheet === 'files') renderFilesSheet();
        }
        break;
      }

      case 'notice': {
        if (!ev.tabId || ev.tabId === selectedTabId) {
          showToast(ev.text, ev.durationMs || 3200);
        }
        break;
      }

      case 'error': {
        const t = tabDataMap.get(ev.tabId);
        if (t && ev.message) {
          if (!Array.isArray(t.items)) t.items = [];
          t.items.push({ kind: 'error', id: 'err_' + Date.now(), text: ev.message });
          if (ev.tabId === selectedTabId) renderMessages(true);
        }
        break;
      }
    }
  }

  // ─── Rendering: Header, Composer, TPS, Working Row ───
  function updateConnectionUI() {
    if (!session && !account) return;
    const isOnline = sseConnected && hostOnline && !waitingForAccountHost;
    connDot.className = 'conn-dot ' + (isOnline ? 'online' : (sseConnected || waitingForAccountHost) ? 'reconnecting' : 'offline');
    offlineBanner.classList.toggle('hidden', isOnline);
    if (!isOnline) {
      let msg = '电脑端 VS Code 暂时离线，等待恢复…';
      if (waitingForAccountHost && account) {
        msg = `已登录账号 ${account.username} · 等待电脑端上线（自动重连中…）`;
      } else if (!sseConnected) {
        msg = serverTransport === 'lan'
          ? '局域网连接已断开（若已切换网络请点切换服务器）'
          : (isAccountSession() ? '中继连接中断，正在自动重连…' : '与服务器连接中断，正在重连…');
      }
      offlineBanner.innerHTML =
        `<span>${escHtml(msg)}</span>` +
        `<button type="button" class="banner-switch-btn" data-offline-switch>切换服务器</button>`;
    }
    readOnlyBanner.classList.toggle('hidden', !session?.readOnly);
    updateHeader();
    updateInstanceBar();
    updateComposerControls();
  }

  function updateHeader() {
    const cur = getCurrentTab();
    const totalAlerts = tabs.reduce((acc, t) => acc + (t.pendingActionCount ?? ((t.pendingPermCount || 0) + (t.pendingElicitCount || 0))), 0);
    if (totalAlerts > 0) {
      globalPermBadge.textContent = String(totalAlerts);
      globalPermBadge.classList.remove('hidden');
    } else {
      globalPermBadge.classList.add('hidden');
    }
    if (waitingForAccountHost && account) {
      headerTitle.textContent = '等待电脑上线…';
      headerSub.textContent = `账号：${account.username} · 自动检测中`;
      return;
    }
    headerTitle.textContent = cur?.title || (tabs.length ? 'ZeroG Code' : '暂无打开的标签页');
    const tabCountStr = tabs.length ? `${tabs.length} 标签` : '点 + 新建';
    const transportTag = serverTransport === 'lan' ? '局域网' : 'VPS';
    headerSub.textContent = `· ${transportTag} · ${tabCountStr}`;
  }

  function getModelDisplay(t) {
    if (!t || !Array.isArray(t.configOptions)) return 'Model';
    const mOpt = t.configOptions.find((c) => c.id === 'model');
    const eOpt = t.configOptions.find((c) => c.id === 'thought_level');
    let mName = mOpt?.currentValue || 'Model';
    if (mOpt && Array.isArray(mOpt.options)) {
      const found = mOpt.options.find((o) => o.value === mOpt.currentValue);
      if (found?.name) mName = found.name;
    }
    let eName = '';
    if (eOpt && Array.isArray(eOpt.options)) {
      const found = eOpt.options.find((o) => o.value === eOpt.currentValue);
      if (found?.name) eName = found.name;
    }
    return eName ? `${mName} · ${eName}` : mName;
  }

  function updateTpsChip() {
    const t = getCurrentTab();
    const tps = t?.tps;
    const now = Date.now();
    const freshActive = Boolean(tps?.isActive && tps?.updatedAt && now - tps.updatedAt <= 3400);
    const liveVal = freshActive ? Number(tps.liveTps || 0) : 0;
    const lastVal = Number(tps?.lastTps || 0);
    const isLive = freshActive && liveVal > 0;
    const isThinking = !isLive && Boolean(t?.isStreaming);

    tpsChip.classList.toggle('is-live', isLive);
    tpsChip.classList.toggle('is-thinking', isThinking);

    if (isLive) {
      tpsChipVal.textContent = `${formatTpsNum(liveVal)} tok/s`;
    } else if (lastVal > 0) {
      tpsChipVal.textContent = `${formatTpsNum(lastVal)} tok/s`;
    } else if (isThinking) {
      tpsChipVal.textContent = '… tok/s';
    } else {
      tpsChipVal.textContent = '-- tok/s';
    }

    if (freshActive && !tpsDecayTimer) {
      tpsDecayTimer = setInterval(() => {
        const cur = getCurrentTab();
        if (!cur?.tps?.isActive || Date.now() - (cur.tps.updatedAt || 0) > 3400) {
          if (cur?.tps) {
            cur.tps.isActive = false;
            cur.tps.liveTps = 0;
          }
          clearInterval(tpsDecayTimer);
          tpsDecayTimer = null;
          updateTpsChip();
        }
      }, 500);
    } else if (!freshActive && tpsDecayTimer) {
      clearInterval(tpsDecayTimer);
      tpsDecayTimer = null;
    }
  }

  function updateComposerControls() {
    const t = getCurrentTab();
    const readOnly = Boolean(session?.readOnly);
    modelChipLabel.textContent = getModelDisplay(t);
    const mode = t?.uiMode || 'accept-edits';
    const modeDefs = getModeDefs();
    const modeDef = modeDefs.find((m) => m.id === mode) || modeDefs[1];
    modeChipLabel.textContent = modeDef.label;
    modeDot.className = `mode-dot m-${modeDef.id}`;

    // Context usage pill (FIXED: supports webContextBudget.pct AND CLI contextUsage)
    usageChip.classList.remove('is-warn', 'is-crit');
    const wb = t?.webContextBudget;
    const wbPct = wb ? Number(wb.pct ?? wb.percent ?? -1) : -1;
    if (t?.useWebBrain && wb && (wb.approxChars > 0 || wb.stepCount > 0 || wb.turnCount > 0 || wbPct >= 0)) {
      const pct = Math.min(100, Math.max(0, Math.round(wbPct >= 0 ? wbPct : 0)));
      usageChip.textContent = `🌐 ${formatTokens(wb.approxChars || 0)} (${pct}%)`;
      if (pct >= 90) usageChip.classList.add('is-crit');
      else if (pct >= 75) usageChip.classList.add('is-warn');
      usageChip.classList.remove('hidden');
    } else if (t?.contextUsage?.size > 0) {
      const pct = Math.min(100, Math.round((t.contextUsage.used / t.contextUsage.size) * 100));
      usageChip.textContent = `${formatTokens(t.contextUsage.used)}/${formatTokens(t.contextUsage.size)} (${pct}%)`;
      if (pct >= 90) usageChip.classList.add('is-crit');
      else if (pct >= 80) usageChip.classList.add('is-warn');
      usageChip.classList.remove('hidden');
    } else {
      usageChip.classList.add('hidden');
    }

    const streaming = Boolean(t?.isStreaming);
    const hasContent = Boolean(promptInput.value.trim() || pendingImages.length || pendingAttachments.length);
    const showStop = streaming && !hasContent;
    const isSteerDefault = uiPrefs.busySendMode !== 'queue';
    const showPrimarySteer = streaming && hasContent && isSteerDefault && !readOnly;

    sendIcon.classList.toggle('hidden', showStop || showPrimarySteer);
    steerIcon.classList.toggle('hidden', !showPrimarySteer);
    stopIcon.classList.toggle('hidden', !showStop);
    sendOrStopBtn.classList.toggle('stop-mode', showStop);
    sendOrStopBtn.classList.toggle('steer-mode', showPrimarySteer);
    sendOrStopBtn.title = showStop
      ? '停止当前回复'
      : showPrimarySteer
      ? '⚡ 立即中途纠偏 (Steer)'
      : streaming && hasContent
      ? '⏳ 加入排队发送'
      : '发送消息';

    const showAltBusy = streaming && hasContent && !readOnly;
    altBusyBtn.classList.toggle('hidden', !showAltBusy);
    if (showAltBusy) {
      altBusyBtn.textContent = isSteerDefault ? '⏳' : '⚡';
      altBusyBtn.title = isSteerDefault ? '改为加入发送队列 (Queue)' : '立即中途纠偏 (⚡ Steer)';
    }

    promptInput.disabled = readOnly;
    sendOrStopBtn.disabled = readOnly;
    modelChipBtn.disabled = readOnly;
    modeChipBtn.disabled = readOnly;
    newTabBtn.disabled = readOnly;
  }

  function findLingeringBackgroundTool(t) {
    const items = Array.isArray(t?.items) ? t.items : [];
    const isPending = (st) => st !== 'completed' && st !== 'failed' && st !== 'cancelled';
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.kind === 'tool' && !it.fromHistory && isPending(it.status || 'in_progress')) {
        return { id: it.toolCallId, label: String(it.title || it.name || 'Background task').slice(0, 32) };
      }
    }
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.kind === 'tool' && !it.fromHistory && /Tool is running as a background task/i.test(String(it.outputText || ''))) {
        return { id: it.toolCallId, label: String(it.title || it.name || 'Background task').slice(0, 32) };
      }
    }
    return null;
  }

  function updateWorkingRow() {
    const t = getCurrentTab();
    if (timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
    if (!t || !t.isStreaming) {
      workingRow.classList.add('hidden');
      workingRow.classList.remove('is-stalled');
      workingActions.classList.add('hidden');
      lastStalledToolId = '';
      return;
    }
    workingRow.classList.remove('hidden');

    const tick = () => {
      const cur = getCurrentTab();
      if (!cur || !cur.isStreaming) return;
      const now = Date.now();
      const totalSec = cur.turnStartTime ? Math.max(0, Math.floor((now - cur.turnStartTime) / 1000)) : 0;
      const sm = tabStreamMeta.get(cur.tabId);
      const idleMs = sm?.lastStreamAt ? now - sm.lastStreamAt : 0;

      if (sm?.hasAssistant && idleMs >= POST_REPLY_STALL_MS) {
        const lingering = findLingeringBackgroundTool(cur);
        workingRow.classList.add('is-stalled');
        if (lingering) {
          lastStalledToolId = lingering.id;
          workingText.textContent = `回复已输出 · 等待后台任务（${lingering.label}）`;
          workingLocateBtn.classList.remove('hidden');
        } else {
          lastStalledToolId = '';
          workingText.textContent = '回复已输出 · 等待会话结束…';
          workingLocateBtn.classList.add('hidden');
        }
        workingTimer.textContent = `静默 ${Math.floor(idleMs / 1000)}s · 总 ${totalSec}s`;
        workingActions.classList.toggle('hidden', Boolean(session?.readOnly));
        return;
      }

      workingRow.classList.remove('is-stalled');
      workingActions.classList.add('hidden');
      workingText.textContent = cur.workingLabel || 'Working…';
      workingTimer.textContent = cur.turnStartTime ? formatDuration(now - cur.turnStartTime) : '';
    };
    tick();
    timerHandle = setInterval(tick, 1000);
  }

  function renderPlan() {
    const t = getCurrentTab();
    const entries = Array.isArray(t?.plan) ? t.plan : [];
    if (!entries.length) {
      planBanner.classList.add('hidden');
      planBanner.innerHTML = '';
      return;
    }
    const doneCount = entries.filter((e) => e.status === 'completed' || e.status === 'done' || e.status === 'skipped').length;
    if (!t.isStreaming && doneCount === entries.length) {
      planBanner.classList.add('hidden');
      return;
    }
    planBanner.classList.remove('hidden');
    planBanner.innerHTML =
      `<div class="plan-head"><span>📋 Plan</span><span class="plan-progress-pill">${doneCount}/${entries.length}</span></div>` +
      entries
        .map((e) => {
          const st = e.status || 'pending';
          const icon = st === 'completed' || st === 'done' ? '✅' : st === 'in_progress' ? '⏳' : st === 'failed' ? '❌' : st === 'skipped' ? '⏭' : '○';
          return `<div class="plan-item"><span>${icon}</span><span>${escHtml(e.content || e.title || '')}</span></div>`;
        })
        .join('');
  }

  function renderPermTray() {
    const t = getCurrentTab();
    const perms = Array.isArray(t?.pendingPermissions) ? t.pendingPermissions : [];
    if (!perms.length) {
      permTray.classList.add('hidden');
      permTray.innerHTML = '';
      return;
    }
    const readOnly = Boolean(session?.readOnly);
    permTray.classList.remove('hidden');
    permTray.innerHTML = perms
      .map((p) => {
        const tc = p.toolCall || {};
        const title = tc.title || tc.name || '工具调用审批';
        const argsStr =
          typeof tc.args === 'string'
            ? tc.args
            : tc.args && Object.keys(tc.args).length
            ? JSON.stringify(tc.args, null, 2)
            : (tc.locations || []).map((l) => l.path || l).join('\n');
        const options = Array.isArray(p.options) ? p.options : [];
        const allowOpt = options.find((o) => o.kind === 'allow_once') || options.find((o) => o.kind?.startsWith('allow')) || options[0] || { optionId: 'allow', name: '允许' };
        const denyOpt = options.find((o) => o.kind?.startsWith('reject')) || options[1] || { optionId: 'deny', name: '拒绝' };
        return `
          <div class="perm-card" data-req-id="${escHtml(p.requestId)}">
            <div class="perm-title">⚠ 权限请求：${escHtml(title)}</div>
            ${argsStr ? `<div class="perm-desc">${escHtml(argsStr.slice(0, 600))}</div>` : ''}
            ${
              readOnly
                ? `<div style="font-size:12px;color:#fde68a">当前为仅查看模式，请在电脑端操作</div>`
                : `<div class="perm-actions">
                    <button type="button" class="perm-btn allow" data-perm-act="allow" data-opt="${escHtml(allowOpt.optionId)}">✓ ${escHtml(allowOpt.name || '允许')}</button>
                    <button type="button" class="perm-btn auto" data-perm-act="auto" data-opt="${escHtml(allowOpt.optionId)}">⚡ 全部自动</button>
                    <button type="button" class="perm-btn deny" data-perm-act="deny" data-opt="${escHtml(denyOpt.optionId)}">✕ ${escHtml(denyOpt.name || '拒绝')}</button>
                  </div>`
            }
          </div>`;
      })
      .join('');
  }

  // ─── Sticky Interactive ACP Elicitation Form Tray (v0.7.13 parity) ───
  function getEnumChoices(prop) {
    if (!prop || typeof prop !== 'object') return null;
    if (Array.isArray(prop.oneOf) && prop.oneOf.length) {
      return prop.oneOf.map((o) => ({ value: o.const ?? o.value ?? '', label: o.title || String(o.const ?? o.value ?? '') }));
    }
    if (Array.isArray(prop.anyOf) && prop.anyOf.length) {
      return prop.anyOf.map((o) => ({ value: o.const ?? o.value ?? '', label: o.title || String(o.const ?? o.value ?? '') }));
    }
    if (Array.isArray(prop.enum) && prop.enum.length) {
      const names = Array.isArray(prop.enumNames) ? prop.enumNames : null;
      return prop.enum.map((v, i) => ({ value: v, label: names?.[i] || String(v) }));
    }
    return null;
  }

  let renderedElicitSig = '';
  function renderElicitTray(force = false) {
    const t = getCurrentTab();
    const list = Array.isArray(t?.pendingElicitations) ? t.pendingElicitations : [];
    const sig = list.map((e) => e.requestId).join(',') + '|' + Boolean(session?.readOnly);
    if (!force && sig === renderedElicitSig) return;
    renderedElicitSig = sig;

    if (!list.length) {
      elicitTray.classList.add('hidden');
      elicitTray.innerHTML = '';
      return;
    }

    const readOnly = Boolean(session?.readOnly);
    elicitTray.classList.remove('hidden');
    elicitTray.innerHTML = '';

    for (const el of list) {
      const card = document.createElement('div');
      card.className = 'elicit-card';
      card.setAttribute('data-elicit-id', el.requestId);

      const title = document.createElement('div');
      title.className = 'elicit-title';
      title.textContent = `❓ ${el.message || 'Agent 需要你确认或补充信息'}`;
      card.appendChild(title);

      const schema = el.requestedSchema || {};
      const props = schema && typeof schema.properties === 'object' ? schema.properties : {};
      const requiredSet = new Set(Array.isArray(schema.required) ? schema.required : []);
      const readers = [];

      for (const [key, rawProp] of Object.entries(props)) {
        const p = rawProp && typeof rawProp === 'object' ? rawProp : {};
        const isReq = requiredSet.has(key);
        const wrap = document.createElement('div');
        wrap.className = 'elicit-field';

        const lbl = document.createElement('div');
        lbl.className = 'elicit-label';
        lbl.innerHTML =
          `<span>${escHtml(p.title || key)}${isReq ? ' <span class="elicit-req">*</span>' : ''}</span>` +
          (p.description ? `<span class="elicit-desc">${escHtml(p.description)}</span>` : '');
        wrap.appendChild(lbl);

        const singleChoices = getEnumChoices(p);
        const multiChoices = p.type === 'array' ? getEnumChoices(p.items) : null;

        if (multiChoices) {
          const box = document.createElement('div');
          box.className = 'elicit-choices';
          const defaults = new Set(Array.isArray(p.default) ? p.default.map(String) : []);
          const inputs = [];
          for (const ch of multiChoices) {
            const optLbl = document.createElement('label');
            optLbl.className = 'elicit-choice';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.disabled = readOnly;
            cb.checked = defaults.has(String(ch.value));
            inputs.push({ el: cb, rawVal: ch.value });
            optLbl.append(cb, document.createTextNode(ch.label));
            box.appendChild(optLbl);
          }
          wrap.appendChild(box);
          readers.push({ key, label: p.title || key, required: isReq, read: () => inputs.filter((x) => x.el.checked).map((x) => x.rawVal) });
        } else if (singleChoices && singleChoices.length <= 6) {
          const box = document.createElement('div');
          box.className = 'elicit-choices';
          const rName = `el_${el.requestId}_${key}`;
          const inputs = [];
          singleChoices.forEach((ch, idx) => {
            const optLbl = document.createElement('label');
            optLbl.className = 'elicit-choice';
            const rb = document.createElement('input');
            rb.type = 'radio';
            rb.name = rName;
            rb.disabled = readOnly;
            if (p.default !== undefined ? String(p.default) === String(ch.value) : idx === 0 && isReq) {
              rb.checked = true;
            }
            inputs.push({ el: rb, rawVal: ch.value });
            optLbl.append(rb, document.createTextNode(ch.label));
            box.appendChild(optLbl);
          });
          wrap.appendChild(box);
          readers.push({ key, label: p.title || key, required: isReq, read: () => inputs.find((x) => x.el.checked)?.rawVal });
        } else if (singleChoices) {
          const sel = document.createElement('select');
          sel.className = 'elicit-input';
          sel.disabled = readOnly;
          if (!isReq) {
            const empty = document.createElement('option');
            empty.value = '';
            empty.textContent = '-- 请选择 --';
            sel.appendChild(empty);
          }
          singleChoices.forEach((ch, idx) => {
            const opt = document.createElement('option');
            opt.value = String(idx);
            opt.textContent = ch.label;
            if (p.default !== undefined && String(p.default) === String(ch.value)) opt.selected = true;
            sel.appendChild(opt);
          });
          wrap.appendChild(sel);
          readers.push({ key, label: p.title || key, required: isReq, read: () => (sel.value === '' ? undefined : singleChoices[Number(sel.value)]?.value) });
        } else if (p.type === 'boolean') {
          const optLbl = document.createElement('label');
          optLbl.className = 'elicit-choice';
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.disabled = readOnly;
          cb.checked = Boolean(p.default);
          optLbl.append(cb, document.createTextNode(p.title || '是'));
          wrap.appendChild(optLbl);
          readers.push({ key, label: p.title || key, required: false, read: () => cb.checked });
        } else if (p.type === 'number' || p.type === 'integer') {
          const inp = document.createElement('input');
          inp.type = 'number';
          inp.className = 'elicit-input';
          inp.disabled = readOnly;
          if (p.type === 'integer') inp.step = '1';
          if (p.default !== undefined) inp.value = String(p.default);
          wrap.appendChild(inp);
          readers.push({
            key,
            label: p.title || key,
            required: isReq,
            read: () => {
              if (inp.value === '') return undefined;
              const n = Number(inp.value);
              return Number.isFinite(n) ? (p.type === 'integer' ? Math.trunc(n) : n) : undefined;
            },
          });
        } else {
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.className = 'elicit-input';
          inp.disabled = readOnly;
          if (p.default !== undefined) inp.value = String(p.default);
          if (p.description) inp.placeholder = p.description;
          wrap.appendChild(inp);
          readers.push({ key, label: p.title || key, required: isReq, read: () => (inp.value.trim() ? inp.value : undefined) });
        }
        card.appendChild(wrap);
      }

      const errEl = document.createElement('div');
      errEl.className = 'elicit-error hidden';
      card.appendChild(errEl);

      if (readOnly) {
        const ro = document.createElement('div');
        ro.style.cssText = 'font-size:12px;color:#fde68a';
        ro.textContent = '当前为仅查看模式，请在电脑端填写提交';
        card.appendChild(ro);
      } else {
        const actions = document.createElement('div');
        actions.className = 'perm-actions';

        const subBtn = document.createElement('button');
        subBtn.type = 'button';
        subBtn.className = 'perm-btn allow';
        subBtn.textContent = '✓ 提交';
        subBtn.addEventListener('click', async () => {
          const content = {};
          const missing = [];
          for (const fr of readers) {
            const val = fr.read();
            const empty = val === undefined || val === '' || (Array.isArray(val) && val.length === 0);
            if (empty) {
              if (fr.required) missing.push(fr.label);
            } else {
              content[fr.key] = val;
            }
          }
          if (missing.length) {
            errEl.textContent = `请填写必填项：${missing.join('、')}`;
            errEl.classList.remove('hidden');
            return;
          }
          errEl.classList.add('hidden');
          await sendCommand({ type: 'elicitationDecision', tabId: selectedTabId, requestId: el.requestId, action: 'accept', content });
          showToast('✓ 已提交回答');
        });

        const decBtn = document.createElement('button');
        decBtn.type = 'button';
        decBtn.className = 'perm-btn deny';
        decBtn.textContent = '✕ 拒绝';
        decBtn.addEventListener('click', async () => {
          await sendCommand({ type: 'elicitationDecision', tabId: selectedTabId, requestId: el.requestId, action: 'decline' });
          showToast('已拒绝该请求');
        });

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'perm-btn';
        cancelBtn.textContent = '取消';
        cancelBtn.addEventListener('click', async () => {
          await sendCommand({ type: 'elicitationDecision', tabId: selectedTabId, requestId: el.requestId, action: 'cancel' });
          showToast('已取消');
        });

        actions.append(subBtn, decBtn, cancelBtn);
        card.appendChild(actions);
      }
      elicitTray.appendChild(card);
    }
  }

  // ─── Rich Tool Body Rendering ───
  function renderToolBodyHtml(item) {
    const parts = [];
    if (item.errorText) {
      parts.push(`<div class="tool-error-box">${escHtml(item.errorText)}</div>`);
    }
    if (item.subagent) {
      const a = item.subagent;
      const meta = [];
      if (a.model) meta.push(`${a.model}${a.effort ? ` (${a.effort})` : ''}`);
      meta.push(a.readOnly ? 'Read-only' : 'Read/Write');
      if (a.step) meta.push(`Step ${a.step}${a.maxSteps ? `/${a.maxSteps}` : ''}`);
      if (a.elapsedSec > 0) meta.push(`${a.elapsedSec}s`);
      parts.push(`<div class="subagent-meta">${escHtml(meta.join(' · '))}</div>`);
      if (a.task) parts.push(`<div class="tool-section-label">Task</div><div style="white-space:pre-wrap;font-size:12px">${escHtml(a.task)}</div>`);
      if (Array.isArray(a.subTools) && a.subTools.length) {
        parts.push(
          `<div class="tool-section-label">Sub-tools (${a.subTools.length})</div>` +
          a.subTools.map((st) => {
            const icon = st.status === 'completed' ? '✓' : st.status === 'failed' || st.status === 'cancelled' ? '✕' : '◐';
            const cls = st.status === 'completed' ? 'ok' : st.status === 'failed' || st.status === 'cancelled' ? 'err' : 'run';
            return `<div class="subagent-subtool ${cls}"><span>${icon}</span><span>${escHtml(st.name)}${st.title ? ` · ${escHtml(st.title)}` : ''}</span></div>`;
          }).join('')
        );
      }
      if (a.summaryPreview) {
        parts.push(`<div class="tool-section-label">Summary</div><div class="tool-output-box">${escHtml(a.summaryPreview)}</div>`);
      }
    }
    if (Array.isArray(item.locations) && item.locations.length) {
      const chips = item.locations
        .map((p) => buildCodeLinkHtml({ path: p, startLine: 0, endLine: 0 }))
        .join(' ');
      parts.push(`<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:5px">${chips}</div>`);
    }
    if (item.diff && (item.diff.oldText || item.diff.newText)) {
      const maxL = 40;
      let diffHtml = '<div class="inline-diff">';
      if (item.diff.oldText) {
        for (const l of item.diff.oldText.split('\n').slice(0, maxL)) {
          diffHtml += `<span class="diff-line-del">- ${escHtml(l)}</span>`;
        }
      }
      if (item.diff.newText) {
        for (const l of item.diff.newText.split('\n').slice(0, maxL)) {
          diffHtml += `<span class="diff-line-add">+ ${escHtml(l)}</span>`;
        }
      }
      diffHtml += '</div>';
      parts.push(diffHtml);
    }
    if (item.outputText) {
      parts.push(`<div class="tool-section-label">Output</div><div class="tool-output-box">${escHtml(item.outputText)}</div>`);
    }
    if (item.argsText && !item.diff && !item.subagent) {
      parts.push(`<div class="tool-section-label">Arguments</div><div class="tool-output-box">${escHtml(item.argsText)}</div>`);
    } else if (!parts.length && item.summary) {
      parts.push(`<div class="tool-output-box">${escHtml(item.summary)}</div>`);
    }
    return parts.join('');
  }

  function isNetworkOrRegionError(msg) {
    return /location is not supported|Detected location|ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|network|timeout|socket hang up|HTTP 403|HTTP 502|HTTP 503/i.test(String(msg || ''));
  }

  // ─── Message Stream Rendering ───
  let renderScheduled = false;
  function renderMessages(coalesce = false) {
    if (coalesce) {
      if (renderScheduled) return;
      renderScheduled = true;
      requestAnimationFrame(() => {
        renderScheduled = false;
        renderMessagesNow();
      });
      return;
    }
    renderMessagesNow();
  }

  function renderMessagesNow() {
    const t = getCurrentTab();
    const items = Array.isArray(t?.items) ? t.items : [];
    emptyState.classList.toggle('hidden', items.length > 0);
    if (!items.length) {
      emptySub.textContent = t
        ? `${t.cwd || ''} · 发消息即可实时同步到电脑执行`
        : '电脑端当前没有打开 ZeroG 标签页，点击右上角 + 即可新建';
    }

    const htmlParts = [];
    const readOnly = Boolean(session?.readOnly);
    let normalUserTurnIdx = 0;

    for (const item of items) {
      if (item.kind === 'user') {
        const isSteer = Boolean(item.steer);
        const turnIdx = isSteer ? -1 : normalUserTurnIdx++;
        const chips = Array.isArray(item.attachments)
          ? item.attachments
              .map((a) => {
                const p = a.relativePath || a.fileName || a.name || 'file';
                return `<span class="file-chip" data-open-snippet="${escHtml(p)}" data-line-start="0" data-line-end="0" style="cursor:pointer">${escHtml(a.fileName || a.name || p)}</span>`;
              })
              .join('')
          : '';
        const previews = Array.isArray(item.imagePreviews) ? item.imagePreviews : [];
        const thumbsHtml = previews.length
          ? `<div class="msg-user-thumbs">` +
            previews
              .map(
                (img) =>
                  `<img class="msg-user-thumb" src="data:${escHtml(img.mimeType || 'image/jpeg')};base64,${img.data}" alt="${escHtml(img.name || 'image')}" data-lightbox-src="data:${escHtml(img.mimeType || 'image/jpeg')};base64,${img.data}" data-lightbox-cap="${escHtml(img.name || '图片预览')}" />`
              )
              .join('') +
            `</div>`
          : '';
        const audioClips = Array.isArray(item.audioClips) ? item.audioClips : [];
        const audioHtml = audioClips.length
          ? `<div class="msg-audio-list">` +
            audioClips
              .map(
                (ac) =>
                  `<div class="msg-audio-item">` +
                    `<span>🎙</span>` +
                    (ac.data
                      ? `<audio controls preload="none" src="data:${escHtml(ac.mimeType || 'audio/mp4')};base64,${ac.data}"></audio>`
                      : `<span>${escHtml(ac.name || '语音消息')}</span>`) +
                  `</div>`
              )
              .join('') +
            `</div>`
          : '';
        const extraImgCount = Math.max(0, (item.imageCount || 0) - previews.length);
        const imgTag = extraImgCount > 0 ? `<span class="file-chip">🖼 ${previews.length ? `+${extraImgCount}` : item.imageCount} 张图片</span>` : '';
        const srcTag = item.source === 'remote' ? '📱 手机' : '💻 电脑';
        const steerTag = isSteer ? `<span class="steer-badge">⚡ Steer</span>` : '';
        const actionsHtml =
          `<div class="msg-actions-row">` +
            `<button type="button" class="msg-mini-btn" data-copy-item="${escHtml(item.id)}">复制</button>` +
            (!readOnly && turnIdx >= 0
              ? `<button type="button" class="msg-mini-btn" data-rewind-turn="${turnIdx}" data-item-id="${escHtml(item.id)}">↩ 回滚</button>` +
                `<button type="button" class="msg-mini-btn" data-fork-turn="${turnIdx}" data-item-id="${escHtml(item.id)}">⑂ 分支</button>`
              : '') +
          `</div>`;

        htmlParts.push(
          `<div class="msg-user${isSteer ? ' is-steer' : ''}" data-user-turn="${turnIdx}" data-item-id="${escHtml(item.id)}">` +
            `<div class="msg-user-meta"><span>${srcTag}</span>${steerTag}</div>` +
            (chips || imgTag ? `<div class="msg-user-chips">${chips}${imgTag}</div>` : '') +
            thumbsHtml +
            audioHtml +
            `<div class="msg-user-text">${escHtml(item.text || '')}</div>` +
            actionsHtml +
          `</div>`
        );
      } else if (item.kind === 'thought') {
        const userPref = userDetailsToggles.has(item.id) ? userDetailsToggles.get(item.id) : Boolean(uiPrefs.defaultShowThinking);
        const isOpen = userPref ? ' open' : '';
        const len = (item.text || '').length;
        const label = item.streaming
          ? '💭 思考中…'
          : item.durationSec > 0
          ? `💭 思考了 ${item.durationSec}s`
          : '💭 思考过程';
        htmlParts.push(
          `<details class="thought-card" data-item-id="${escHtml(item.id)}"${isOpen}>` +
            `<summary><span>${escHtml(label)}</span><span style="margin-left:auto;font-size:11px">${len} 字</span></summary>` +
            `<div class="thought-body">${escHtml(item.text || '')}</div>` +
          `</details>`
        );
      } else if (item.kind === 'assistant') {
        htmlParts.push(
          `<div class="msg-assistant-wrap" data-item-id="${escHtml(item.id)}">` +
            `<div class="msg-assistant md">${renderMarkdown(item.text || '')}</div>` +
            `<div class="msg-assistant-foot"><button type="button" class="msg-mini-btn" data-copy-item="${escHtml(item.id)}">复制全文</button></div>` +
          `</div>`
        );
      } else if (item.kind === 'tool') {
        const isOpen = userDetailsToggles.get(item.toolCallId) === true ? ' open' : '';
        const st = item.status || 'in_progress';
        const title = item.title || item.name || 'Tool';
        const kindBadge = item.subagent
          ? 'Subagent'
          : item.toolKind
          ? item.toolKind
          : /^(read|view)/i.test(item.name || '')
          ? 'Read'
          : /^(edit|write|replace)/i.test(item.name || '')
          ? 'Edit'
          : /^(run|bash|exec)/i.test(item.name || '')
          ? 'Run'
          : /^(mcp)/i.test(item.name || '')
          ? 'MCP'
          : '';
        const diffStat = item.diff
          ? `<span class="tool-diff-stat">${item.diff.addedLines ? `<span class="diff-add">+${item.diff.addedLines}</span>` : ''}${item.diff.removedLines ? `<span class="diff-del">-${item.diff.removedLines}</span>` : ''}</span>`
          : '';
        const bodyHtml = renderToolBodyHtml(item);
        htmlParts.push(
          `<details class="tool-card" data-item-id="${escHtml(item.toolCallId)}"${isOpen}>` +
            `<summary>` +
              `<span class="tool-status ${escHtml(st)}"></span>` +
              (kindBadge ? `<span class="tool-kind-badge">${escHtml(kindBadge)}</span>` : '') +
              `<span class="tool-title">${escHtml(title)}</span>` +
              diffStat +
            `</summary>` +
            (bodyHtml ? `<div class="tool-body" style="white-space:normal;font-family:var(--font-sans)">${bodyHtml}</div>` : '') +
          `</details>`
        );
      } else if (item.kind === 'compact') {
        htmlParts.push(`<div class="compact-card">🗜️ ${escHtml(item.text || '上下文已压缩并切入新窗口')}</div>`);
      } else if (item.kind === 'error') {
        const isNetErr = isNetworkOrRegionError(item.text);
        const quickActs = isNetErr
          ? `<div class="error-actions">` +
              `<button type="button" class="error-act-btn" data-err-ip="1">🌐 检测出口 IP (/ip)</button>` +
              (!readOnly ? `<button type="button" class="error-act-btn" data-err-reconnect="1">↻ 重连 agy</button>` : '') +
            `</div>`
          : '';
        htmlParts.push(`<div class="error-card">❌ ${escHtml(item.text || '')}${quickActs}</div>`);
      }
    }

    messagesList.innerHTML = htmlParts.join('');
    if (findOpen && findInput.value.trim()) {
      runInChatFind(findInput.value.trim(), false);
    }
    if (stickToBottom) {
      streamScroll.scrollTop = streamScroll.scrollHeight;
    }
    updatePinnedPromptBar();
  }

  function renderCurrentTab() {
    updateHeader();
    updateComposerControls();
    updateTpsChip();
    renderMessages(false);
    renderPlan();
    renderPermTray();
    renderElicitTray(true);
    updateWorkingRow();
  }

  // ─── Sticky Pinned Prompt Bar & Turn Navigation ───
  function getUserCards() {
    return Array.from(messagesList.querySelectorAll('.msg-user'));
  }

  function updatePinnedPromptBar() {
    const cards = getUserCards();
    if (!cards.length) {
      pinnedPromptBar.classList.add('hidden');
      pinnedUserIdx = -1;
      return;
    }
    const scrollTop = streamScroll.scrollTop;
    let activeIdx = -1;
    for (let i = 0; i < cards.length; i++) {
      if (cards[i].offsetTop + cards[i].offsetHeight - 16 <= scrollTop) {
        activeIdx = i;
      } else {
        break;
      }
    }
    if (activeIdx < 0) {
      pinnedPromptBar.classList.add('hidden');
      pinnedUserIdx = -1;
      return;
    }
    pinnedUserIdx = activeIdx;
    const textEl = cards[activeIdx].querySelector('.msg-user-text');
    pinnedPromptText.textContent = (textEl?.textContent || '').replace(/\s+/g, ' ').trim() || '(附件/图片消息)';
    pinnedTurnIdx.textContent = `${activeIdx + 1}/${cards.length}`;
    pinnedPrevBtn.disabled = activeIdx <= 0;
    pinnedNextBtn.disabled = activeIdx >= cards.length - 1;
    pinnedPromptBar.classList.remove('hidden');
  }

  function jumpToUserCard(idx) {
    const cards = getUserCards();
    if (!cards.length) return;
    const clamped = Math.max(0, Math.min(cards.length - 1, idx));
    stickToBottom = false;
    cards[clamped].scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ─── In-Conversation Search (/find) ───
  function openFindBar() {
    findOpen = true;
    findBar.classList.remove('hidden');
    findBtn.classList.add('active');
    findInput.focus();
    if (findInput.value.trim()) runInChatFind(findInput.value.trim(), true);
  }

  function closeFindBar() {
    findOpen = false;
    findBar.classList.add('hidden');
    findBtn.classList.remove('active');
    findMatches = [];
    findCurrentIdx = -1;
    findCount.textContent = '0/0';
    clearFindHighlights();
  }

  function clearFindHighlights() {
    messagesList.querySelectorAll('mark.find-hit').forEach((m) => {
      const parent = m.parentNode;
      if (parent) {
        parent.replaceChild(document.createTextNode(m.textContent || ''), m);
        parent.normalize();
      }
    });
  }

  function runInChatFind(rawQuery, scrollToFirst = true) {
    clearFindHighlights();
    findMatches = [];
    findCurrentIdx = -1;
    const q = String(rawQuery || '').trim();
    if (!q) {
      findCount.textContent = '0/0';
      return;
    }
    const lowerQ = q.toLowerCase();
    const walker = document.createTreeWalker(messagesList, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let n;
    while ((n = walker.nextNode())) {
      if (n.nodeValue && n.nodeValue.toLowerCase().includes(lowerQ)) {
        textNodes.push(n);
      }
    }
    for (const node of textNodes) {
      const val = node.nodeValue || '';
      const low = val.toLowerCase();
      let pos = 0;
      const frag = document.createDocumentFragment();
      let idx;
      while ((idx = low.indexOf(lowerQ, pos)) !== -1) {
        if (idx > pos) frag.appendChild(document.createTextNode(val.slice(pos, idx)));
        const mark = document.createElement('mark');
        mark.className = 'find-hit';
        mark.textContent = val.slice(idx, idx + q.length);
        frag.appendChild(mark);
        findMatches.push(mark);
        pos = idx + q.length;
        if (findMatches.length >= 200) break;
      }
      if (pos < val.length) frag.appendChild(document.createTextNode(val.slice(pos)));
      node.parentNode?.replaceChild(frag, node);
      if (findMatches.length >= 200) break;
    }
    if (findMatches.length) {
      findCurrentIdx = 0;
      focusFindMatch(0, scrollToFirst);
    } else {
      findCount.textContent = '0/0';
    }
  }

  function focusFindMatch(idx, doScroll = true) {
    if (!findMatches.length) {
      findCount.textContent = '0/0';
      return;
    }
    findMatches.forEach((m) => m.classList.remove('is-current'));
    findCurrentIdx = ((idx % findMatches.length) + findMatches.length) % findMatches.length;
    const cur = findMatches[findCurrentIdx];
    cur.classList.add('is-current');
    // Auto-open parent details if match is inside thought/tool card
    const det = cur.closest('details');
    if (det && !det.open) det.open = true;
    findCount.textContent = `${findCurrentIdx + 1}/${findMatches.length}`;
    if (doScroll) {
      stickToBottom = false;
      cur.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  // ─── Image Lightbox & Thumbnail Compression ───
  function openLightbox(src, caption = '') {
    imgLightboxImg.src = src;
    imgLightboxCaption.textContent = caption;
    imgLightbox.classList.remove('hidden');
  }

  function closeLightbox() {
    imgLightbox.classList.add('hidden');
    imgLightboxImg.src = '';
  }

  const MAX_ORIGINAL_IMAGE_BYTES = 16 * 1024 * 1024;

  function buildOriginalImageEntry(file, dataUrl) {
    const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
    if (!base64) return null;
    const mime = file.type || 'image/png';
    // Send true original resolution with zero canvas downscale; mirror original directly for crisp previews
    const keepInlineThumb = base64.length <= 4 * 1024 * 1024;
    return {
      name: file.name || 'image.png',
      mimeType: mime,
      data: base64,
      thumbData: keepInlineThumb ? base64 : '',
      thumbMimeType: keepInlineThumb ? mime : '',
    };
  }

  // ─── Composer, Attachments & Slash Execution ───
  function autoResizeInput() {
    promptInput.style.height = 'auto';
    promptInput.style.height = Math.min(120, Math.max(38, promptInput.scrollHeight)) + 'px';
  }

  function renderAttachmentPreviews() {
    if (!pendingAttachments.length) {
      attachPreviewBar.classList.add('hidden');
      attachPreviewBar.innerHTML = '';
      return;
    }
    attachPreviewBar.classList.remove('hidden');
    attachPreviewBar.innerHTML = pendingAttachments
      .map(
        (att, i) =>
          `<span class="attach-chip">` +
            `<span>📄 ${escHtml(att.fileName || att.relativePath)}</span>` +
            `<button type="button" data-rm-att="${i}">×</button>` +
          `</span>`
      )
      .join('');
  }

  function renderImagePreviews() {
    if (!pendingImages.length) {
      imagePreviewBar.classList.add('hidden');
      imagePreviewBar.innerHTML = '';
      return;
    }
    imagePreviewBar.classList.remove('hidden');
    imagePreviewBar.innerHTML = pendingImages
      .map((img, i) => {
        const isAudio = String(img.mimeType || '').startsWith('audio/') || img.mediaKind === 'audio';
        if (isAudio) {
          return (
            `<div class="voice-preview-chip">` +
              `<span>🎙 ${escHtml(img.name || '语音')}</span>` +
              `<audio controls preload="metadata" src="data:${escHtml(img.mimeType || 'audio/mp4')};base64,${img.data}"></audio>` +
              `<button type="button" data-rm-img="${i}">×</button>` +
            `</div>`
          );
        }
        return (
          `<div class="img-thumb">` +
            `<img src="data:${escHtml(img.mimeType)};base64,${img.data}" alt="${escHtml(img.name)}" data-preview-img="${i}" />` +
            `<button type="button" data-rm-img="${i}">×</button>` +
          `</div>`
        );
      })
      .join('');
  }

  async function switchChannel(target) {
    const t = getCurrentTab();
    const mOpt = (t?.configOptions || []).find((c) => c.id === 'model');
    if (!mOpt || !Array.isArray(mOpt.options)) {
      showToast('当前会话无可用模型列表');
      return;
    }
    const wantWeb = target === 'web';
    const picked = mOpt.options.find((o) => wantWeb ? String(o.value).startsWith('web:') : !String(o.value).startsWith('web:'));
    if (!picked) {
      showToast(wantWeb ? '未发现可用 🌐 Web 模型' : '未发现可用 CLI 模型');
      return;
    }
    await sendCommand({ type: 'setConfig', tabId: selectedTabId, configId: 'model', value: picked.value });
    showToast(`正在切换到 ${picked.name || picked.value}…`);
  }

  async function triggerCompactCommand(arg = '') {
    const t = getCurrentTab();
    if (t?.useWebBrain) {
      showToast('Gemini 网页任务模式无需手动压缩上下文；如需开启新任务请发送 /new', 3800);
      return;
    }
    const cleanFocus = String(arg || '').replace(/--(now|eager|ai|local)/gi, '').trim();
    const baseCmd = t?.cliBackend === 'hermes' ? '/compress' : '/compact';
    const text = cleanFocus ? `${baseCmd} ${cleanFocus}` : baseCmd;
    await sendCommand({
      type: 'sendPrompt',
      tabId: selectedTabId,
      text,
      attachments: [],
      images: [],
      forceQueue: false,
    });
    showToast(`已发送 ${baseCmd} 到本地 CLI 压缩上下文…`);
  }

  async function handleSlashShortcut(trimmed) {
    const parts = trimmed.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const arg = trimmed.slice(parts[0].length).trim();

    if (cmd === '/new' || cmd === '/clear') {
      await sendCommand({ type: 'newConversation', tabId: selectedTabId });
      return true;
    }
    if (cmd === '/newtab') {
      await sendCommand({ type: 'newTab' });
      return true;
    }
    if (cmd === '/model' || cmd === '/effort') {
      renderModelSheet();
      return true;
    }
    if (cmd === '/web') {
      await switchChannel('web');
      return true;
    }
    if (cmd === '/cli') {
      await switchChannel('cli');
      return true;
    }
    if (cmd === '/usage') {
      openUsageSheet(false);
      return true;
    }
    if (cmd === '/storage') {
      storageState.expanded = true;
      openUsageSheet(false);
      return true;
    }
    if (cmd === '/tokenpanel' || cmd === '/tps' || cmd === '/tokens' || cmd === '/meter') {
      openTokenPanelSheet(false);
      return true;
    }
    if (cmd === '/ip' || cmd === '/net') {
      openNetDiagSheet(true);
      return true;
    }
    if (cmd === '/mcp') {
      openMcpSheet();
      return true;
    }
    if (cmd === '/files' || cmd === '/download' || cmd === '/upload') {
      openFilesSheet(arg || '');
      return true;
    }
    if (cmd === '/sync') {
      await sendCommand({ type: 'syncToWeb', tabId: selectedTabId });
      showToast('正在同步本地轮次到网页会话…');
      return true;
    }
    if (cmd === '/pull') {
      if (arg && (/gemini\.google\.com\/app\//.test(arg) || /^[a-zA-Z0-9_-]{10,32}$/.test(arg))) {
        await sendCommand({ type: 'pullFromWeb', tabId: selectedTabId, webChatUrl: arg, openInNewTab: false });
        showToast('正在从网页拉取对话…');
      } else {
        tabsSheetSegment = 'web';
        openWebConversationsTab();
      }
      return true;
    }
    if (cmd === '/compact' || cmd === '/compact-web') {
      if (cmd === '/compact-web') {
        showToast('Gemini 网页任务模式无需手动压缩上下文；如需开启新任务请发送 /new', 3800);
        return true;
      }
      await triggerCompactCommand(arg);
      return true;
    }
    if (cmd === '/restart-bridge') {
      await sendCommand({ type: 'restartWebBridge', tabId: selectedTabId });
      showToast('正在重启电脑端 Web Bridge…');
      return true;
    }
    if (cmd === '/fork') {
      await sendCommand({ type: 'forkSession', tabId: selectedTabId });
      showToast('正在分支到新标签页…');
      return true;
    }
    if (cmd === '/rewind') {
      const t = getCurrentTab();
      const userItems = (t?.items || []).filter((x) => x.kind === 'user' && !x.steer);
      if (!userItems.length) {
        showToast('当前对话没有可回滚的提问轮次');
        return true;
      }
      const lastIdx = userItems.length - 1;
      await sendCommand({ type: 'rewindSession', tabId: selectedTabId, beforeUserTurn: lastIdx, draft: userItems[lastIdx].text || '' });
      showToast('正在回滚上一轮提问…');
      return true;
    }
    if (cmd === '/find') {
      openFindBar();
      if (arg) {
        findInput.value = arg;
        runInChatFind(arg, true);
      }
      return true;
    }
    if (cmd === '/resume' || cmd === '/history') {
      tabsSheetSegment = 'history';
      if (!pastSessions.length) {
        pastSessionsLoading = true;
        sendCommand({ type: 'listSessions', tabId: selectedTabId, allWorkspaces: historyAllWorkspaces });
      }
      renderTabsSheet();
      return true;
    }
    if (cmd === '/thinking') {
      const next = arg === 'on' ? true : arg === 'off' ? false : !uiPrefs.defaultShowThinking;
      await sendCommand({ type: 'setShowThinking', enabled: next });
      showToast(next ? '已开启默认展开思考过程' : '已切换为默认折叠思考过程');
      return true;
    }
    if (cmd === '/steer') {
      const next = arg === 'off' || arg === 'queue' ? 'queue' : arg === 'on' || arg === 'steer' ? 'steer' : uiPrefs.busySendMode === 'queue' ? 'steer' : 'queue';
      await sendCommand({ type: 'setBusySendMode', mode: next });
      showToast(next === 'steer' ? '流式发送默认模式：⚡ Steer 立即纠偏' : '流式发送默认模式：⏳ Queue 排队发送');
      return true;
    }
    return false;
  }

  async function submitPrompt(modeOverride = '') {
    if (session?.readOnly) return;
    const raw = promptInput.value;
    const trimmed = raw.trim();
    const t = getCurrentTab();

    if (!trimmed && !pendingImages.length && !pendingAttachments.length) {
      if (t?.isStreaming) {
        await sendCommand({ type: 'cancelPrompt', tabId: selectedTabId });
        showToast('已发送停止指令');
      }
      return;
    }

    const streaming = Boolean(t?.isStreaming);
    const useSteer = streaming && (modeOverride === 'steer' || (!modeOverride && uiPrefs.busySendMode !== 'queue'));
    const forceQueue = streaming && (modeOverride === 'queue' || (!modeOverride && uiPrefs.busySendMode === 'queue'));

    // Handle local slash shortcuts when not steering mid-turn
    if (!useSteer && trimmed.startsWith('/') && !pendingImages.length && !pendingAttachments.length) {
      const handled = await handleSlashShortcut(trimmed);
      if (handled) {
        promptInput.value = '';
        autoResizeInput();
        closeAutocomplete();
        updateComposerControls();
        return;
      }
    }

    const attachmentsToSend = pendingAttachments.map((a) => ({
      fsPath: a.fsPath || '',
      relativePath: a.relativePath || '',
      fileName: a.fileName || '',
    }));
    const imagesToSend = pendingImages.map((x) => ({
      name: x.name,
      mimeType: x.mimeType,
      data: x.data,
      thumbData: x.thumbData || '',
      thumbMimeType: x.thumbMimeType || '',
    }));

    promptInput.value = '';
    pendingAttachments = [];
    pendingImages = [];
    autoResizeInput();
    renderAttachmentPreviews();
    renderImagePreviews();
    closeAutocomplete();
    updateComposerControls();
    stickToBottom = true;

    if (useSteer) {
      await sendCommand({
        type: 'steerPrompt',
        tabId: selectedTabId,
        text: trimmed,
        attachments: attachmentsToSend,
        images: imagesToSend,
      });
      showToast('⚡ 已注入中途纠偏指令');
      return;
    }

    await sendCommand({
      type: 'sendPrompt',
      tabId: selectedTabId,
      text: trimmed,
      attachments: attachmentsToSend,
      images: imagesToSend,
      forceQueue,
    });
  }

  // ─── Autocomplete (@ files & / commands) ───
  function closeAutocomplete() {
    acState = null;
    acPopup.classList.add('hidden');
    acPopup.innerHTML = '';
  }

  function renderAutocomplete() {
    if (!acState || !acState.items.length) {
      acPopup.classList.add('hidden');
      acPopup.innerHTML = '';
      return;
    }
    acPopup.classList.remove('hidden');
    acPopup.innerHTML = acState.items
      .map((it, idx) => {
        const label = acState.kind === 'slash' ? it.name : it.fileName;
        const desc = acState.kind === 'slash' ? it.desc : it.relativePath;
        return `<div class="ac-item" data-ac-idx="${idx}"><span class="ac-label">${escHtml(label)}</span><span class="ac-desc">${escHtml(desc)}</span></div>`;
      })
      .join('');
  }

  function updateAutocomplete() {
    const val = promptInput.value;
    const caret = promptInput.selectionStart || 0;
    const before = val.slice(0, caret);

    if (/^\/[a-zA-Z0-9_-]*$/.test(before)) {
      const q = before.toLowerCase();
      const matched = SLASH_COMMANDS.filter((c) => c.name.startsWith(q));
      acState = { kind: 'slash', start: 0, end: caret, items: matched.slice(0, 14) };
      renderAutocomplete();
      return;
    }

    const atMatch = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (atMatch) {
      const q = atMatch[1] || '';
      const reqId = ++acReqSeq;
      acState = { kind: 'file', start: caret - q.length - 1, end: caret, reqId, items: [] };
      sendCommand({ type: 'searchFiles', tabId: selectedTabId, query: q, requestId: reqId });
      return;
    }

    closeAutocomplete();
  }

  // ─── Bottom Sheets Framework ───
  function openSheet(name, title, headerBtnsHtml = '') {
    activeSheet = name;
    sheetTitle.textContent = title;
    sheetHeaderActions.innerHTML = headerBtnsHtml;
    sheetBackdrop.classList.remove('hidden');
    sheetModal.classList.remove('hidden');
  }

  function closeSheet() {
    activeSheet = '';
    sheetBackdrop.classList.add('hidden');
    sheetModal.classList.add('hidden');
    sheetBody.innerHTML = '';
    sheetHeaderActions.innerHTML = '';
    delete sheetBody.dataset.roomsSig;
  }

  // ─── Sheet 1: Tabs + History (FTS5 Search) + Web Conversations ───
  function openWebConversationsTab() {
    webConvState.loading = true;
    webConvState.error = '';
    renderTabsSheet();
    sendCommand({ type: 'listWebConversations', tabId: selectedTabId });
  }

  function renderTabsSheet(preserveFocus = false) {
    openSheet('tabs', '标签页 · 历史 · 网页同步');
    const segHtml =
      `<div class="sheet-tabs">` +
        `<button type="button" class="sheet-tab-btn ${tabsSheetSegment === 'open' ? 'active' : ''}" data-seg="open">已打开 (${tabs.length})</button>` +
        `<button type="button" class="sheet-tab-btn ${tabsSheetSegment === 'history' ? 'active' : ''}" data-seg="history">历史搜索</button>` +
        `<button type="button" class="sheet-tab-btn ${tabsSheetSegment === 'web' ? 'active' : ''}" data-seg="web">🌐 网页</button>` +
      `</div>`;

    if (tabsSheetSegment === 'open') {
      const itemsHtml = tabs.length
        ? tabs
            .map((t) => {
              const isSel = t.tabId === selectedTabId;
              const statusBits = [];
              if (t.isStreaming) statusBits.push('🟢 运行中');
              if (t.pendingPermCount > 0) statusBits.push(`⚠ ${t.pendingPermCount} 审批`);
              if (t.pendingElicitCount > 0) statusBits.push(`❓ ${t.pendingElicitCount} 提问`);
              if (t.modelLabel) statusBits.push(t.modelLabel);
              if (t.uiMode) statusBits.push(t.uiMode);
              return `
                <div class="list-item ${isSel ? 'active' : ''}" data-pick-tab="${escHtml(t.tabId)}">
                  <div class="list-main">
                    <div class="list-title">${escHtml(t.title || 'New Conversation')}</div>
                    <div class="list-sub">${escHtml(statusBits.join(' · ') || t.cwd || '')}</div>
                  </div>
                  ${!session?.readOnly ? `<button type="button" class="secondary-btn" style="padding:5px 9px;font-size:12px" data-close-tab="${escHtml(t.tabId)}">关闭</button>` : ''}
                </div>`;
            })
            .join('')
        : `<div style="text-align:center;color:var(--muted);padding:18px 0">电脑端暂无打开的对话标签页</div>`;

      sheetBody.innerHTML =
        segHtml +
        itemsHtml +
        (!session?.readOnly ? `<button type="button" class="primary-btn" data-sheet-newtab>+ 在电脑新建标签页</button>` : '');
      return;
    }

    if (tabsSheetSegment === 'history') {
      const activeList = historySearchQuery.trim() ? (historySearchResults || []) : pastSessions;
      const listHtml = pastSessionsLoading
        ? `<div style="text-align:center;color:var(--muted);padding:20px 0">正在加载电脑历史记录…</div>`
        : activeList.length
        ? activeList
            .slice(0, 45)
            .map((s) => {
              const when = s.updatedAt ? new Date(s.updatedAt).toLocaleString() : '';
              const snippetHtml = s.snippet
                ? `<div class="search-snippet">${escHtml(s.snippet).replace(/&lt;mark&gt;/g, '<mark>').replace(/&lt;\/mark&gt;/g, '</mark>')}</div>`
                : '';
              return `
                <div class="list-item" data-load-sid="${escHtml(s.sessionId)}" data-load-title="${escHtml(s.title || '')}">
                  <div class="list-main">
                    <div class="list-title">${s.isWebOnly ? '🌐 ' : ''}${escHtml(s.title || 'Untitled Conversation')}</div>
                    <div class="list-sub">${escHtml(when)}${s.cwd ? ' · ' + escHtml(s.cwd) : ''}</div>
                    ${snippetHtml}
                  </div>
                  ${!session?.readOnly ? `<button type="button" class="secondary-btn" style="padding:5px 8px;font-size:11.5px" data-load-newtab-sid="${escHtml(s.sessionId)}" data-load-title="${escHtml(s.title || '')}">新标签</button>` : ''}
                </div>`;
            })
            .join('')
        : `<div style="text-align:center;color:var(--muted);padding:20px 0">${historySearchQuery.trim() ? '没有匹配的历史对话' : '暂无历史对话'}</div>`;

      const existingInput = preserveFocus ? sheetBody.querySelector('#historySearchInput') : null;
      if (existingInput) {
        const container = sheetBody.querySelector('#historyListContainer');
        if (container) {
          container.innerHTML = listHtml;
          return;
        }
      }

      sheetBody.innerHTML =
        segHtml +
        `<input id="historySearchInput" class="sheet-search-input" type="search" value="${escHtml(historySearchQuery)}" placeholder="全文搜索历史对话（标题 / 提问 / 回复）…" autocomplete="off" />` +
        `<div style="display:flex;gap:8px">` +
          `<button type="button" class="tp-seg-btn ${!historyAllWorkspaces ? 'active' : ''}" style="flex:1" data-reload-history="false">当前工作区</button>` +
          `<button type="button" class="tp-seg-btn ${historyAllWorkspaces ? 'active' : ''}" style="flex:1" data-reload-history="true">全部工作区</button>` +
        `</div>` +
        `<div id="historyListContainer" style="display:flex;flex-direction:column;gap:8px">${listHtml}</div>`;

      const inp = sheetBody.querySelector('#historySearchInput');
      if (inp) {
        inp.addEventListener('input', () => {
          historySearchQuery = inp.value;
          if (historySearchTimer) clearTimeout(historySearchTimer);
          const q = historySearchQuery.trim();
          if (!q) {
            historySearchResults = null;
            renderTabsSheet(true);
            return;
          }
          historySearchTimer = setTimeout(() => {
            const reqId = ++historySearchSeq;
            sendCommand({ type: 'searchSessions', tabId: selectedTabId, query: q, allWorkspaces: historyAllWorkspaces, requestId: reqId });
          }, 220);
        });
      }
      return;
    }

    // Segment 3: 🌐 Web Sync & Pull
    const ro = Boolean(session?.readOnly);
    const list = webConvState.conversations || [];
    const listHtml = webConvState.loading
      ? `<div style="text-align:center;color:var(--muted);padding:20px 0">正在读取 Gemini 网页历史对话…</div>`
      : webConvState.error
      ? `<div class="error-card">❌ ${escHtml(webConvState.error)}</div>`
      : list.length
      ? list
          .slice(0, 25)
          .map((c) => `
            <div class="list-item ${c.isCurrentBound ? 'active' : ''}">
              <div class="list-main">
                <div class="list-title">${c.isCurrentBound ? '🔗 ' : ''}${escHtml(c.title || c.chatId || 'Gemini Chat')}</div>
                <div class="list-sub">${escHtml(c.url || '')}${c.boundSessionId ? ' · 已绑定本地' : ''}</div>
              </div>
              ${!ro ? `<div style="display:flex;gap:5px;flex:0 0 auto">` +
                `<button type="button" class="secondary-btn" style="padding:5px 8px;font-size:11.5px" data-pull-url="${escHtml(c.url)}" data-pull-new="0">拉取</button>` +
                `<button type="button" class="secondary-btn" style="padding:5px 8px;font-size:11.5px" data-pull-url="${escHtml(c.url)}" data-pull-new="1">新标签</button>` +
              `</div>` : ''}
            </div>`)
          .join('')
      : `<div style="text-align:center;color:var(--muted);padding:16px 0">未获取到网页对话，请确认电脑 Chrome 已打开 Gemini 并连接 Web Bridge。</div>`;

    sheetBody.innerHTML =
      segHtml +
      `<div style="display:flex;gap:6px;flex-wrap:wrap">` +
        (!ro ? `<button type="button" class="secondary-btn" style="flex:1" data-web-sync>📤 推送到网页${webConvState.pendingCliCount ? ` (${webConvState.pendingCliCount})` : ''}</button>` : '') +
        `<button type="button" class="secondary-btn" data-web-refresh>⟳ 刷新列表</button>` +
        (!ro ? `<button type="button" class="secondary-btn" data-web-restart-bridge>↻ 重启 Bridge</button>` : '') +
      `</div>` +
      (!ro
        ? `<form id="pullUrlForm" class="pair-link-form">` +
            `<input id="pullUrlInput" class="text-input" type="url" placeholder="粘贴 gemini.google.com/app/... 链接拉取" />` +
            `<button type="submit" class="secondary-btn">拉取</button>` +
          `</form>`
        : '') +
      listHtml;

    const pullForm = sheetBody.querySelector('#pullUrlForm');
    if (pullForm) {
      pullForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const urlVal = sheetBody.querySelector('#pullUrlInput')?.value.trim();
        if (!urlVal) return;
        closeSheet();
        await sendCommand({ type: 'pullFromWeb', tabId: selectedTabId, webChatUrl: urlVal, openInNewTab: false });
        showToast('正在从网页拉取对话…');
      });
    }
  }

  // ─── Sheet 2: Model & Effort Sheet (Grouped CLI / Web + Sync Web Models) ───
  function renderModelSheet() {
    const t = getCurrentTab();
    if (!t) return;
    const ro = Boolean(session?.readOnly);
    openSheet('model', '模型与思考深度', !ro ? `<button type="button" class="sheet-hdr-btn" data-sync-web-models>🌐 ⟳</button>` : '');
    const mOpt = (t.configOptions || []).find((c) => c.id === 'model');
    const eOpt = (t.configOptions || []).find((c) => c.id === 'thought_level');

    let html =
      `<div class="tp-seg-row" style="margin-bottom:4px">` +
        `<button type="button" class="tp-seg-btn ${!t.useWebBrain ? 'active' : ''}" style="flex:1" data-switch-channel="cli">⚡ 本地 CLI</button>` +
        `<button type="button" class="tp-seg-btn ${t.useWebBrain ? 'active' : ''}" style="flex:1" data-switch-channel="web">🌐 Gemini Web</button>` +
      `</div>`;

    if (eOpt && Array.isArray(eOpt.options) && eOpt.options.length) {
      html += `<div class="field-label">思考深度 (Effort)</div><div class="pill-row">`;
      for (const o of eOpt.options) {
        const active = o.value === eOpt.currentValue ? 'active' : '';
        html += `<button type="button" class="effort-pill ${active}" data-set-effort="${escHtml(o.value)}">${escHtml(o.name || o.value)}</button>`;
      }
      html += `</div>`;
    }

    if (mOpt && Array.isArray(mOpt.options) && mOpt.options.length) {
      const cliOpts = mOpt.options.filter((o) => !String(o.value).startsWith('web:'));
      const webOpts = mOpt.options.filter((o) => String(o.value).startsWith('web:'));
      const renderGroup = (label, arr) => {
        if (!arr.length) return '';
        return `<div class="dash-section-label">${escHtml(label)}</div>` + arr.map((o) => {
          const active = o.value === mOpt.currentValue ? 'active' : '';
          return `
            <button type="button" class="list-item ${active}" data-set-model="${escHtml(o.value)}">
              <div class="list-main">
                <div class="list-title">${escHtml(o.name || o.value)}</div>
                ${o.description ? `<div class="list-sub">${escHtml(o.description)}</div>` : ''}
              </div>
              ${active ? '<span style="color:var(--accent)">✓</span>' : ''}
            </button>`;
        }).join('');
      };
      html += renderGroup('本地 Antigravity CLI', cliOpts) + renderGroup('🌐 Gemini Web 外置大脑', webOpts);
    } else {
      html += `<div style="color:var(--muted);padding:12px 0">当前会话暂无可切换模型列表</div>`;
    }
    sheetBody.innerHTML = html;
  }

  // ─── Sheet 3: Execution Mode Sheet ───
  function renderModeSheet() {
    const t = getCurrentTab();
    const curMode = t?.uiMode || 'accept-edits';
    openSheet('mode', '权限与执行模式');
    sheetBody.innerHTML = getModeDefs().map((m) => {
      const active = m.id === curMode ? 'active' : '';
      return `
        <button type="button" class="list-item ${active}" data-set-mode="${escHtml(m.id)}">
          <div class="list-main">
            <div class="list-title">${escHtml(m.label)}</div>
            <div class="list-sub">${escHtml(m.desc)}</div>
          </div>
          ${active ? '<span style="color:var(--accent)">✓</span>' : ''}
        </button>`;
    }).join('');
  }

  // ─── Sheet 4: Tools & Quick Preferences Hub ───
  function renderToolsSheet() {
    const ro = Boolean(session?.readOnly);
    const t = getCurrentTab();
    openSheet('tools', 'ZeroG 工具箱与仪表盘');
    sheetBody.innerHTML = `
      <div class="tools-grid">
        <button type="button" class="tool-tile" data-tool-open="transport">
          <span class="tool-tile-icon">📡</span>
          <span class="tool-tile-title">局域网 / VPS 通道</span>
          <span class="tool-tile-sub">${serverTransport === 'lan' ? '当前：局域网直连' : '当前：VPS 中转'}</span>
        </button>
        <button type="button" class="tool-tile" data-tool-open="workspace">
          <span class="tool-tile-icon">📁</span>
          <span class="tool-tile-title">工作区与目录</span>
          <span class="tool-tile-sub">切换项目 · 浏览文件夹</span>
        </button>
        <button type="button" class="tool-tile" data-tool-open="files">
          <span class="tool-tile-icon">📦</span>
          <span class="tool-tile-title">文件传输</span>
          <span class="tool-tile-sub">下载电脑文件 · 上传到电脑</span>
        </button>
        <button type="button" class="tool-tile" data-tool-open="usage">
          <span class="tool-tile-icon">📊</span>
          <span class="tool-tile-title">额度与存储</span>
          <span class="tool-tile-sub">/usage · /storage</span>
        </button>
        <button type="button" class="tool-tile" data-tool-open="tokenpanel">
          <span class="tool-tile-icon">⚡</span>
          <span class="tool-tile-title">Token 速度看板</span>
          <span class="tool-tile-sub">/tokenpanel · 1h 曲线</span>
        </button>
        <button type="button" class="tool-tile" data-tool-open="net">
          <span class="tool-tile-icon">🌐</span>
          <span class="tool-tile-title">出口 IP 诊断</span>
          <span class="tool-tile-sub">/ip · 一键重连 agy</span>
        </button>
        <button type="button" class="tool-tile" data-tool-open="web">
          <span class="tool-tile-icon">🔄</span>
          <span class="tool-tile-title">网页同步 / 拉取</span>
          <span class="tool-tile-sub">/sync · /pull · Bridge</span>
        </button>
        <button type="button" class="tool-tile" data-tool-open="mcp">
          <span class="tool-tile-icon">🔌</span>
          <span class="tool-tile-title">MCP 服务器</span>
          <span class="tool-tile-sub">/mcp · 启停与重连</span>
        </button>
        <button type="button" class="tool-tile" data-tool-open="compact" ${ro ? 'disabled' : ''}>
          <span class="tool-tile-icon">🗜️</span>
          <span class="tool-tile-title">压缩上下文</span>
          <span class="tool-tile-sub">/compact 换新窗</span>
        </button>
        <button type="button" class="tool-tile" data-tool-open="fork" ${ro || !t ? 'disabled' : ''}>
          <span class="tool-tile-icon">⑂</span>
          <span class="tool-tile-title">分支当前对话</span>
          <span class="tool-tile-sub">/fork 新建分支标签</span>
        </button>
        <button type="button" class="tool-tile" data-tool-open="newconv" ${ro || !t ? 'disabled' : ''}>
          <span class="tool-tile-icon">✨</span>
          <span class="tool-tile-title">当前页开新对话</span>
          <span class="tool-tile-sub">/new 清空重置</span>
        </button>
      </div>
      <div class="dash-section-label">同步偏好设置</div>
      <div class="pref-toggle-row">
        <div>
          <div style="font-size:13px;font-weight:600">默认展开思考过程</div>
          <div style="font-size:11px;color:var(--muted)">/thinking · 与电脑端实时同步</div>
        </div>
        <button type="button" class="pref-toggle-btn ${uiPrefs.defaultShowThinking ? 'on' : ''}" data-pref-thinking ${ro ? 'disabled' : ''}>
          ${uiPrefs.defaultShowThinking ? '已展开' : '已折叠'}
        </button>
      </div>
      <div class="pref-toggle-row">
        <div>
          <div style="font-size:13px;font-weight:600">流式期间默认发送方式</div>
          <div style="font-size:11px;color:var(--muted)">/steer · 默认中途立即纠偏或排队</div>
        </div>
        <button type="button" class="pref-toggle-btn ${uiPrefs.busySendMode !== 'queue' ? 'on' : ''}" data-pref-steer ${ro ? 'disabled' : ''}>
          ${uiPrefs.busySendMode !== 'queue' ? '⚡ Steer' : '⏳ Queue'}
        </button>
      </div>
    `;
  }

  // ─── Sheet 5: Steam-Style Token Speed & Usage Dashboard (/tokenpanel) ───
  function buildSpeedSvg(series, is60s) {
    const W = 320;
    const H = 96;
    const padL = 4, padR = 4, padT = 10, padB = 18;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const n = series.length || 60;
    let maxVal = 10;
    for (const b of series) {
      const v = is60s ? Number(b.tps || 0) : Math.max(Number(b.peakTps || 0), Number(b.avgTps || 0));
      if (v > maxVal) maxVal = v;
    }
    const barW = Math.max(2, plotW / n - 1.2);
    let bars = '';
    const pts = [];
    for (let i = 0; i < n; i++) {
      const b = series[i] || {};
      const avg = is60s ? Number(b.tps || 0) : Number(b.avgTps || 0);
      const peak = is60s ? avg : Number(b.peakTps || avg || 0);
      const x = padL + (i / n) * plotW;
      if (avg > 0) {
        const bh = Math.max(2, (avg / maxVal) * plotH);
        const y = padT + plotH - bh;
        bars += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="1" fill="#38bdf8" opacity="0.72"/>`;
      }
      if (peak > 0) {
        const py = padT + plotH - (peak / maxVal) * plotH;
        pts.push(`${(x + barW / 2).toFixed(1)},${py.toFixed(1)}`);
      }
    }
    const linePath = pts.length >= 2 ? `<polyline fill="none" stroke="#34d399" stroke-width="1.6" points="${pts.join(' ')}"/>` : '';
    const leftLbl = is60s ? '-60s' : '-60m';
    return (
      `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="display:block">` +
        `<line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="rgba(255,255,255,0.06)"/>` +
        `<line x1="${padL}" y1="${padT + plotH / 2}" x2="${W - padR}" y2="${padT + plotH / 2}" stroke="rgba(255,255,255,0.06)"/>` +
        `<line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="rgba(255,255,255,0.12)"/>` +
        bars + linePath +
        `<text x="${padL}" y="${H - 4}" fill="#64748b" font-size="9">${leftLbl}</text>` +
        `<text x="${W - padR}" y="${H - 4}" fill="#64748b" font-size="9" text-anchor="end">Now · max ${formatTpsNum(maxVal)} tok/s</text>` +
      `</svg>`
    );
  }

  function openTokenPanelSheet(force = false) {
    tokenPanelState.loading = true;
    renderTokenPanelSheet(false);
    sendCommand({ type: 'getTokenMeter', tabId: selectedTabId, force });
  }

  function renderTokenPanelSheet(keepScroll = false) {
    const prevScroll = keepScroll ? sheetBody.scrollTop : 0;
    openSheet(
      'tokenpanel',
      '⚡ Token 速度与消耗看板',
      `<button type="button" class="sheet-hdr-btn" data-tp-to-usage>📊 /usage</button>` +
      `<button type="button" class="sheet-hdr-btn" data-tp-refresh>${tokenPanelState.loading ? '…' : '⟳'}</button>`
    );
    const d = tokenPanelState.data;
    if (!d && tokenPanelState.loading) {
      sheetBody.innerHTML = `<div style="text-align:center;color:var(--muted);padding:24px 0">正在扫描电脑端 Token 日志与速度曲线…</div>`;
      return;
    }
    if (!d || d.ok === false) {
      sheetBody.innerHTML = `<div class="error-card">❌ ${escHtml(d?.error || '未能获取 Token 统计数据')}</div>`;
      return;
    }

    const sp = tokenPanelState.speedScope === 'all' ? (d.speed1hGlobal || d.speed1h) : (d.speed1h || d.speed1hGlobal);
    const curTabTps = getCurrentTab()?.tps;
    const curVal = curTabTps?.isActive ? curTabTps.liveTps : (sp?.currentTps || sp?.lastTps || 0);
    const is60s = tokenPanelState.speedView === '60s';
    const chartSeries = is60s ? (sp?.recent60s || []) : (sp?.buckets || []);

    let html =
      `<div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap">` +
        `<div class="tp-seg-row">` +
          `<button type="button" class="tp-seg-btn ${tokenPanelState.speedScope === 'tab' ? 'active' : ''}" data-tp-scope="tab">当前窗口</button>` +
          `<button type="button" class="tp-seg-btn ${tokenPanelState.speedScope === 'all' ? 'active' : ''}" data-tp-scope="all">全部窗口</button>` +
        `</div>` +
        `<div class="tp-seg-row">` +
          `<button type="button" class="tp-seg-btn ${!is60s ? 'active' : ''}" data-tp-view="1h">1h</button>` +
          `<button type="button" class="tp-seg-btn ${is60s ? 'active' : ''}" data-tp-view="60s">60s</button>` +
        `</div>` +
      `</div>` +
      `<div class="tp-kpi-grid">` +
        `<div class="tp-kpi"><div class="tp-kpi-val" style="color:var(--green)">${formatTpsNum(curVal)}</div><div class="tp-kpi-lbl">当前 tok/s</div></div>` +
        `<div class="tp-kpi"><div class="tp-kpi-val">${formatTpsNum(sp?.peakTps || 0)}</div><div class="tp-kpi-lbl">1h 峰值</div></div>` +
        `<div class="tp-kpi"><div class="tp-kpi-val">${formatTpsNum(sp?.avgTps || 0)}</div><div class="tp-kpi-lbl">1h 均速</div></div>` +
        `<div class="tp-kpi"><div class="tp-kpi-val">${formatTokens(sp?.totalOutputTokens1h || 0)}</div><div class="tp-kpi-lbl">1h 输出</div></div>` +
      `</div>` +
      `<div class="tp-svg-wrap">${buildSpeedSvg(chartSeries, is60s)}</div>`;

    const ranges = [
      ['1h', '1h'], ['5h', '5h'], ['today', '今日'], ['7d', '7天'], ['30d', '30天'], ['all', '全部'],
    ];
    const win = d.windows?.[tokenPanelState.range] || d.windows?.['5h'] || {};
    html +=
      `<div class="dash-section-label"><span>Token 流量计</span><span>${win.calls || 0} 次调用 · 缓存命中 ${Math.round((win.cacheHitRate || 0) * 100)}%</span></div>` +
      `<div class="tp-seg-row">` +
        ranges.map(([k, lbl]) => `<button type="button" class="tp-seg-btn ${tokenPanelState.range === k ? 'active' : ''}" data-tp-range="${k}">${lbl}</button>`).join('') +
      `</div>` +
      `<div class="tp-kpi-grid">` +
        `<div class="tp-kpi"><div class="tp-kpi-val">${formatTokens(win.totalTokens)}</div><div class="tp-kpi-lbl">总 Token</div></div>` +
        `<div class="tp-kpi"><div class="tp-kpi-val" style="color:var(--accent)">${formatTokens(win.uncachedTokens)}</div><div class="tp-kpi-lbl">非缓存</div></div>` +
        `<div class="tp-kpi"><div class="tp-kpi-val">${formatTokens(win.cacheReadTokens)}</div><div class="tp-kpi-lbl">缓存读</div></div>` +
        `<div class="tp-kpi"><div class="tp-kpi-val">${formatTokens(win.outputTokens)}</div><div class="tp-kpi-lbl">输出</div></div>` +
      `</div>`;

    // Model breakdown (optionally merge efforts)
    const rawModels = Array.isArray(win.models) ? win.models : [];
    let displayModels = rawModels;
    if (tokenPanelState.mergeEfforts && rawModels.length) {
      const map = new Map();
      for (const m of rawModels) {
        const k = m.baseModel || m.model;
        let agg = map.get(k);
        if (!agg) {
          agg = { model: k, calls: 0, totalTokens: 0, uncachedTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
          map.set(k, agg);
        }
        agg.calls += m.calls || 0;
        agg.totalTokens += m.totalTokens || 0;
        agg.uncachedTokens += m.uncachedTokens || 0;
        agg.cacheReadTokens += m.cacheReadTokens || 0;
        agg.outputTokens += m.outputTokens || 0;
      }
      displayModels = [...map.values()].sort((a, b) => b.totalTokens - a.totalTokens);
    }
    const maxTok = Math.max(1, ...displayModels.map((m) => m.totalTokens || 0));

    html +=
      `<div class="dash-section-label"><span>按模型统计</span><button type="button" class="sheet-hdr-btn" data-tp-merge>${tokenPanelState.mergeEfforts ? '✓ 合并档位' : '展开档位'}</button></div>` +
      `<div class="dash-card">` +
      (displayModels.length
        ? displayModels.slice(0, 8).map((m) => {
            const uncPct = Math.round(((m.uncachedTokens || 0) / maxTok) * 100);
            const cacPct = Math.round(((m.cacheReadTokens || 0) / maxTok) * 100);
            return `
              <div class="tp-model-row">
                <div class="tp-model-top">
                  <span style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(m.model)}</span>
                  <span style="font-family:var(--font-mono);color:var(--muted);white-space:nowrap">${formatTokens(m.totalTokens)} · ${m.calls}次</span>
                </div>
                <div class="tp-model-bar">
                  <div class="tp-bar-uncached" style="width:${uncPct}%"></div>
                  <div class="tp-bar-cached" style="width:${cacPct}%"></div>
                </div>
              </div>`;
          }).join('')
        : `<div style="color:var(--muted);font-size:12px;text-align:center;padding:8px 0">该时间窗口暂无调用记录</div>`) +
      `</div>`;

    const topSes = Array.isArray(win.topSessions) ? win.topSessions : [];
    if (topSes.length) {
      html +=
        `<div class="dash-section-label"><span style="cursor:pointer" data-tp-toggle-ses>${tokenPanelState.showSessions ? '▾' : '▸'} 热门对话 (${topSes.length})</span></div>`;
      if (tokenPanelState.showSessions) {
        html += topSes.map((s) => `
          <button type="button" class="list-item" data-load-sid="${escHtml(s.sessionId)}" data-load-title="${escHtml(s.title || '')}" ${s.isSubagent ? 'disabled' : ''}>
            <div class="list-main">
              <div class="list-title">${s.isSubagent ? '↳ ' : ''}${escHtml(s.title || s.sessionId)}</div>
              <div class="list-sub">${formatTokens(s.totalTokens)} tok · ${s.calls} 次 · ${escHtml(s.topModel || '')}</div>
            </div>
          </button>`).join('');
      }
    }

    sheetBody.innerHTML = html;
    if (keepScroll) sheetBody.scrollTop = prevScroll;
  }

  // ─── Sheet 4b: Workspace Switcher & Folder Browser ───
  function openWorkspaceSheet(initialMode = 'list') {
    workspaceState.mode = initialMode === 'browse' ? 'browse' : 'list';
    workspaceState.loading = true;
    workspaceState.error = '';
    renderWorkspaceSheet();
    sendCommand({ type: 'listWorkspaces', tabId: selectedTabId });
    if (workspaceState.mode === 'browse') {
      requestDirectoryListing(workspaceState.browseDir || workspaceState.currentCwd || '');
    }
  }

  function requestDirectoryListing(dir = '') {
    workspaceState.dirLoading = true;
    workspaceState.dirError = '';
    const reqId = ++workspaceState.dirReqSeq;
    renderWorkspaceSheet();
    sendCommand({ type: 'listDirectory', tabId: selectedTabId, dir: dir || '', requestId: reqId });
  }

  function renderWorkspaceSheet() {
    const ro = Boolean(session?.readOnly);
    const devLabel = session?.deviceName || '设备';
    openSheet(
      'workspace',
      `📁 ${devLabel} · 工作区`,
      `<button type="button" class="sheet-hdr-btn" data-ws-refresh>${workspaceState.loading || workspaceState.dirLoading ? '…' : '⟳ 刷新'}</button>`
    );

    const segHtml =
      `<div class="tp-seg-row" style="margin-bottom:8px">` +
        `<button type="button" class="tp-seg-btn ${workspaceState.mode === 'list' ? 'active' : ''}" style="flex:1" data-ws-tab="list">📌 工作区列表</button>` +
        `<button type="button" class="tp-seg-btn ${workspaceState.mode === 'browse' ? 'active' : ''}" style="flex:1" data-ws-tab="browse">📂 浏览文件夹</button>` +
      `</div>`;

    let bodyHtml = '';
    if (workspaceState.error) {
      bodyHtml += `<div class="pair-error" style="margin-bottom:8px">${escHtml(workspaceState.error)}</div>`;
    }

    if (workspaceState.mode === 'list') {
      const curPath = workspaceState.currentCwd || '';
      const wsList = Array.isArray(workspaceState.workspaces) ? workspaceState.workspaces : [];
      const canSwitch = workspaceState.canSwitch !== false && !ro;

      bodyHtml +=
        `<div class="dash-card" style="margin-bottom:8px">` +
          `<div style="font-size:11.5px;color:var(--muted)">当前默认工作区</div>` +
          `<div style="font-size:13.5px;font-weight:700;margin-top:2px">${escHtml(workspaceState.workspaceName || session?.workspaceName || '未设置')}</div>` +
          (curPath ? `<div class="mob-ws-path">${escHtml(curPath)}</div>` : '') +
        `</div>`;

      if (canSwitch) {
        bodyHtml +=
          `<form id="mobWsDirectForm" class="pair-link-form" style="margin-bottom:10px">` +
            `<input id="mobWsDirectInput" class="text-input" type="text" placeholder="输入或粘贴目标设备上的文件夹绝对路径" value="" />` +
            `<button type="submit" class="secondary-btn" ${workspaceState.busy ? 'disabled' : ''}>切换</button>` +
          `</form>`;
      } else if (!ro && workspaceState.canSwitch === false) {
        bodyHtml += `<div style="font-size:12px;color:var(--muted);margin-bottom:8px">当前连接到 VS Code 宿主（仅展示当前窗口工作区）；独立 ZeroG CLI 设备支持远程切换任意工作区。</div>`;
      }

      if (workspaceState.loading && !wsList.length) {
        bodyHtml += `<div style="color:var(--muted);font-size:12.5px;padding:14px 4px;text-align:center">正在读取目标设备工作区…</div>`;
      } else if (!wsList.length) {
        bodyHtml += `<div style="color:var(--muted);font-size:12.5px;padding:14px 4px;text-align:center">暂无工作区记录，点击上方「📂 浏览文件夹」选择目录。</div>`;
      } else {
        bodyHtml += wsList
          .map((w) => {
            const isActive = Boolean(w.active);
            const isPinned = Boolean(w.pinned);
            const badge = w.sessionCount > 0 ? `<span class="device-badge">${w.sessionCount} 会话</span>` : '';
            return `
              <div class="mob-ws-row ${isActive ? 'active' : ''}">
                <div class="mob-ws-main" ${canSwitch ? `data-ws-select="${escHtml(w.path)}"` : ''}>
                  <div class="mob-ws-name">
                    <span>${isActive ? '🟢' : '📁'} ${escHtml(w.name || w.path)}</span>
                    ${badge}
                  </div>
                  <div class="mob-ws-path">${escHtml(w.path)}</div>
                </div>
                ${
                  canSwitch
                    ? `<div class="mob-ws-acts">
                        <button type="button" class="mob-ws-btn" data-ws-newtab="${escHtml(w.path)}" title="在此工作区新建对话标签" ${workspaceState.busy ? 'disabled' : ''}>+ 新标签</button>
                        <button type="button" class="mob-ws-btn ${isPinned ? 'pinned' : ''}" data-ws-pin="${escHtml(w.path)}" data-ws-pinned="${isPinned ? '1' : '0'}" title="${isPinned ? '取消置顶' : '置顶工作区'}">${isPinned ? '★' : '☆'}</button>
                      </div>`
                    : ''
                }
              </div>`;
          })
          .join('');
      }
    } else {
      const canSwitch = workspaceState.canSwitch !== false && !ro;
      const roots = Array.isArray(workspaceState.quickRoots) ? workspaceState.quickRoots : [];
      if (roots.length) {
        bodyHtml +=
          `<div class="mob-ws-roots">` +
          roots.map((r) => `<button type="button" class="mob-ws-root" data-dir-open="${escHtml(r.path)}">${escHtml(r.label || r.path)}</button>`).join('') +
          `</div>`;
      }

      bodyHtml +=
        `<div class="dash-card" style="margin-bottom:8px">` +
          `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px">` +
            `<div class="mob-ws-path" style="margin:0;flex:1">${escHtml(workspaceState.browseDir || '正在加载…')}</div>` +
            (workspaceState.browseParent ? `<button type="button" class="mob-ws-btn" data-dir-open="${escHtml(workspaceState.browseParent)}">⬆ 上级</button>` : '') +
          `</div>` +
          (canSwitch && workspaceState.browseDir
            ? `<div style="display:flex;gap:6px;margin-top:8px">` +
                `<button type="button" class="primary-btn" style="flex:1;padding:8px 10px;font-size:12.5px" data-ws-select="${escHtml(workspaceState.browseDir)}" ${workspaceState.busy ? 'disabled' : ''}>✓ 设为工作区</button>` +
                `<button type="button" class="secondary-btn" style="padding:8px 10px;font-size:12.5px" data-ws-newtab="${escHtml(workspaceState.browseDir)}" ${workspaceState.busy ? 'disabled' : ''}>+ 新标签打开</button>` +
                `<button type="button" class="secondary-btn" style="padding:8px 10px;font-size:12.5px" data-dir-mkdir ${workspaceState.busy ? 'disabled' : ''}>新建目录</button>` +
              `</div>`
            : '') +
        `</div>`;

      if (workspaceState.dirError) {
        bodyHtml += `<div class="pair-error" style="margin-bottom:8px">${escHtml(workspaceState.dirError)}</div>`;
      }

      if (workspaceState.dirLoading) {
        bodyHtml += `<div style="color:var(--muted);font-size:12.5px;padding:16px 4px;text-align:center">正在读取文件夹列表…</div>`;
      } else if (!workspaceState.directories.length) {
        bodyHtml += `<div style="color:var(--muted);font-size:12.5px;padding:16px 4px;text-align:center">此目录下没有子文件夹</div>`;
      } else {
        bodyHtml += workspaceState.directories
          .map(
            (d) =>
              `<button type="button" class="mob-dir-item" data-dir-open="${escHtml(d.path)}">` +
                `<span>📂</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(d.name)}</span><span style="color:var(--muted)">›</span>` +
              `</button>`
          )
          .join('');
      }
    }

    sheetBody.innerHTML = segHtml + bodyHtml;

    const directForm = sheetBody.querySelector('#mobWsDirectForm');
    if (directForm) {
      directForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const p = sheetBody.querySelector('#mobWsDirectInput')?.value.trim();
        if (!p) return;
        workspaceState.busy = true;
        renderWorkspaceSheet();
        await sendCommand({ type: 'setWorkspace', tabId: selectedTabId, path: p, openNewTab: false });
      });
    }
  }

  // ─── Sheet 6: Usage, Official Quota & Local Storage (/usage · /storage) ───
  function openUsageSheet(force = false) {
    usageState.loading = true;
    renderUsageSheet();
    sendCommand({ type: 'getUsage', tabId: selectedTabId, force });
    if (storageState.expanded && !storageState.data) {
      storageState.loading = true;
      sendCommand({ type: 'getStorageSummary', tabId: selectedTabId });
    }
  }

  function renderUsageSheet() {
    openSheet(
      'usage',
      '📊 额度 · 上下文 · 本地存储',
      `<button type="button" class="sheet-hdr-btn" data-usage-refresh>${usageState.loading ? '…' : '⟳ 刷新'}</button>`
    );
    const t = getCurrentTab();
    const ro = Boolean(session?.readOnly);
    let html = '';

    // 1. Official Plan Limits
    html += `<div class="dash-section-label">Antigravity 计划额度</div><div class="dash-card">`;
    const q = usageState.quota;
    if (q?.data?.groups?.length) {
      for (const g of q.data.groups) {
        html += `<div style="font-size:12.5px;font-weight:700;margin-top:2px">${escHtml(g.name)}</div>`;
        for (const b of g.buckets || []) {
          const rem = Math.max(0, Math.min(1, Number(b.remaining_fraction ?? 1)));
          const usedPct = Math.round((1 - rem) * 100);
          const cls = usedPct >= 90 ? 'crit' : usedPct >= 70 ? 'warn' : '';
          const lbl = b.window === '5h' ? '5 小时限额' : b.window === 'weekly' ? '每周限额' : (b.name || b.window);
          const resetLbl = formatResetIn(b.reset_time);
          html +=
            `<div class="quota-row"><span>${escHtml(lbl)}</span><span style="font-family:var(--font-mono)">${usedPct}% 已用</span></div>` +
            `<div class="quota-bar"><div class="quota-bar-fill ${cls}" style="width:${usedPct}%"></div></div>` +
            (resetLbl ? `<div class="quota-reset">${escHtml(resetLbl)}</div>` : '');
        }
      }
    } else if (usageState.loading) {
      html += `<div style="font-size:12px;color:var(--muted)">正在按需读取额度…</div>`;
    } else if (q?.error) {
      html += `<div style="font-size:12px;color:#fecaca">${escHtml(q.error)}</div>`;
    } else {
      html += `<div style="font-size:12px;color:var(--muted)">暂无官方额度数据（点击右上角刷新）</div>`;
    }
    html += `</div>`;

    // Quick Jump to Token Panel
    const sp = usageState.tokenMeter?.speed1h;
    const tpSub = sp && (sp.calls1h > 0 || sp.lastTps > 0)
      ? `1h 均速 ${formatTpsNum(sp.avgTps || sp.lastTps)} tok/s · 峰值 ${formatTpsNum(sp.peakTps)} tok/s`
      : '查看 1h Steam 速度曲线与多窗口用量走势';
    html += `
      <button type="button" class="list-item" data-usage-to-tp>
        <div class="list-main">
          <div class="list-title">⚡ Token 速度与消耗看板 (/tokenpanel)</div>
          <div class="list-sub">${escHtml(tpSub)}</div>
        </div>
        <span style="color:var(--accent)">打开 →</span>
      </button>`;

    // 2. Current Conversation Context & Web Budget
    const wb = usageState.webContextBudget || t?.webContextBudget;
    const cu = usageState.contextUsage || t?.contextUsage;
    const stats = usageState.sessionStats || t?.sessionStats || {};
    html += `<div class="dash-section-label">当前对话上下文</div><div class="dash-card">`;
    if (wb && (t?.useWebBrain || wb.approxChars > 0 || wb.stepCount > 0)) {
      const pct = Math.min(100, Math.max(0, Math.round(Number(wb.pct ?? wb.percent ?? 0))));
      const cls = pct >= 90 ? 'crit' : pct >= 75 ? 'warn' : '';
      html +=
        `<div class="quota-row"><span>🌐 Web 窗口上下文</span><span style="font-family:var(--font-mono)">${formatTokens(wb.approxChars || 0)} / ${formatTokens(wb.charThreshold || 60000)} (${pct}%)</span></div>` +
        `<div class="quota-bar"><div class="quota-bar-fill ${cls}" style="width:${pct}%"></div></div>` +
        `<div style="display:flex;justify-content:space-between;align-items:center;font-size:11.5px;color:var(--muted)">` +
          `<span>${wb.turnCount || 0} 轮 · ${wb.stepCount || 0}/${wb.stepThreshold || 8} 工具步</span>` +
          (!ro ? `<button type="button" class="sheet-hdr-btn" data-usage-compact>🗜️ /compact</button>` : '') +
        `</div>`;
    }
    if (cu?.size > 0) {
      const pct = Math.min(100, Math.round((cu.used / cu.size) * 100));
      const cls = pct >= 90 ? 'crit' : pct >= 80 ? 'warn' : '';
      html +=
        `<div class="quota-row"><span>CLI Context Window</span><span style="font-family:var(--font-mono)">${formatTokens(cu.used)} / ${formatTokens(cu.size)} (${pct}%)</span></div>` +
        `<div class="quota-bar"><div class="quota-bar-fill ${cls}" style="width:${pct}%"></div></div>`;
    }
    html += `<div style="font-size:11.5px;color:var(--muted)">本页统计：${stats.turns || 0} 轮 · 入 ${formatTokens(stats.input)} · 出 ${formatTokens(stats.output)} · 缓 ${formatTokens(stats.cached)} · 共 ${formatTokens(stats.total)}</div>`;
    const cs = usageState.tokenMeter?.currentSession;
    if (cs && cs.calls > 0) {
      html += `<div style="font-size:11.5px;color:var(--muted)">日志累计：${cs.calls} 次 · 共 ${formatTokens(cs.totalTokens)}${cs.subagentCalls > 0 ? `（含 ${cs.subagentCount} 子代理 +${formatTokens(cs.subagentTotalTokens)}）` : ''}</div>`;
    }
    html += `</div>`;

    // 3. Local Storage Management (agy conversations)
    const st = storageState;
    const sd = st.data;
    html +=
      `<div class="dash-section-label">` +
        `<span style="cursor:pointer" data-storage-toggle>${st.expanded ? '▾' : '▸'} 💾 本地会话存储 (agy conversations)</span>` +
        `<span style="font-family:var(--font-mono)">${sd?.ok ? `${sd.totalCount} 个 · ${formatBytes(sd.totalBytes)}` : ''}</span>` +
      `</div>`;
    if (st.expanded) {
      html += `<div class="dash-card">`;
      if (st.loading && !sd) {
        html += `<div style="font-size:12px;color:var(--muted)">正在扫描电脑端会话存储占用…</div>`;
      } else if (st.error) {
        html += `<div style="font-size:12px;color:#fecaca">${escHtml(st.error)}</div>`;
      } else if (sd?.ok) {
        const busy = Boolean(st.busyAction) || ro;
        html +=
          `<div class="kv-row"><span class="kv-key">已保存会话</span><span class="kv-val">${sd.totalCount} 个 · ${formatBytes(sd.totalBytes)}</span></div>` +
          `<div class="kv-row"><span class="kv-key">可压缩空闲会话</span><span class="kv-val">${sd.compactableCount} 个${sd.compactableBytes > 0 ? ` · ${formatBytes(sd.compactableBytes)}` : ''}</span></div>` +
          (sd.backupBytes > 0 ? `<div class="kv-row"><span class="kv-key">压缩前备份</span><span class="kv-val">${sd.backupFiles} 文件 · ${formatBytes(sd.backupBytes)}</span></div>` : '') +
          `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px">` +
            `<button type="button" class="secondary-btn" style="padding:6px 10px;font-size:12px" data-storage-act="compact" ${busy || sd.compactableCount <= 0 ? 'disabled' : ''}>${st.busyAction === 'compact' ? '压缩中…' : `🗜️ 压缩 (${sd.compactableCount})`}</button>` +
            (sd.backupBytes > 0 ? `<button type="button" class="secondary-btn" style="padding:6px 10px;font-size:12px" data-storage-act="undoCompact" ${busy ? 'disabled' : ''}>↩ 撤销</button><button type="button" class="danger-btn" style="padding:6px 10px;font-size:12px" data-storage-act="deleteBackups" ${busy ? 'disabled' : ''}>🗑 删备份</button>` : '') +
            `<button type="button" class="secondary-btn" style="padding:6px 10px;font-size:12px" data-storage-act="cleanDryRun" ${busy ? 'disabled' : ''}>🧹 预览清理</button>` +
          `</div>`;
        if (st.cleanPreview) {
          const cp = st.cleanPreview;
          html += `<div style="margin-top:6px;padding:8px;border-radius:8px;background:rgba(245,158,11,0.1);border:1px solid rgba(245,158,11,0.35);font-size:12px">` +
            (cp.matchedCount > 0
              ? `<div>将清理 <b>${cp.matchedCount}</b> 个超过 ${cp.olderDays} 天的旧会话（保留最近 ${cp.keepRecent} 个）</div>` +
                `<div style="display:flex;gap:6px;margin-top:6px"><button type="button" class="danger-btn" style="padding:5px 10px;font-size:12px" data-storage-act="cleanApply" ${busy ? 'disabled' : ''}>确认清理</button><button type="button" class="secondary-btn" style="padding:5px 10px;font-size:12px" data-storage-cancel-clean>取消</button></div>`
              : `<div>没有超过 ${cp.olderDays} 天的可清理旧会话。</div>`) +
            `</div>`;
        }
      }
      html += `</div>`;
    }

    sheetBody.innerHTML = html;
  }

  // ─── Sheet 7: Network Diagnostics (/ip · /net) ───
  function openNetDiagSheet(forceRefresh = true) {
    if (forceRefresh || !netDiagState.data) {
      netDiagState.loading = true;
      netDiagState.error = '';
      renderNetDiagSheet();
      sendCommand({ type: 'getNetworkDiag', tabId: selectedTabId });
    } else {
      renderNetDiagSheet();
    }
  }

  function renderNetDiagSheet() {
    const busy = netDiagState.loading || netDiagState.reconnecting;
    const ro = Boolean(session?.readOnly);
    openSheet(
      'net',
      '🌐 agy 出口 IP 与网络诊断',
      (netDiagState.reportText ? `<button type="button" class="sheet-hdr-btn" data-net-copy>复制</button>` : '') +
      (!ro ? `<button type="button" class="sheet-hdr-btn" data-net-reconnect ${busy ? 'disabled' : ''}>${netDiagState.reconnecting ? '…' : '↻ 换连接'}</button>` : '') +
      `<button type="button" class="sheet-hdr-btn" data-net-refresh ${busy ? 'disabled' : ''}>${netDiagState.loading ? '…' : '⟳'}</button>`
    );

    const d = netDiagState.data;
    if (busy && !d) {
      sheetBody.innerHTML = `<div style="text-align:center;color:var(--muted);padding:24px 0">${netDiagState.reconnecting ? '正在重启电脑端 agy 进程并重置长连接…' : '正在并发检测电脑端 AI/Google 出口 IP 与后端延迟…'}</div>`;
      return;
    }
    if (netDiagState.error && !d) {
      sheetBody.innerHTML = `<div class="error-card">❌ ${escHtml(netDiagState.error)}</div>`;
      return;
    }
    if (!d) {
      sheetBody.innerHTML = `<div style="text-align:center;color:var(--muted);padding:20px 0">点击右上角 ⟳ 开始检测</div>`;
      return;
    }

    const h = d.health || { status: 'ok', headline: '检测完成', reasons: [] };
    const hCls = h.status === 'err' ? 'err' : h.status === 'warn' ? 'warn' : 'ok';
    const ai = d.aiChannel || {};
    const aiCc = ai.geo?.countryCode || ai.loc || '';
    const aiBad = Boolean(aiCc && NET_RESTRICTED_CODES.has(aiCc));
    const aiPlace = ai.geo ? [ai.geo.countryCode, ai.geo.region, ai.geo.city, ai.geo.org].filter(Boolean).join(' · ') : (ai.coloHint || '');
    const gen = d.generalChannel || {};
    const genCc = gen.geo?.countryCode || gen.loc || '';
    const genPlace = gen.geo ? [gen.geo.countryCode, gen.geo.city, gen.geo.org].filter(Boolean).join(' · ') : (gen.coloHint || '');

    let html =
      `<div class="net-banner ${hCls}">` +
        `<div style="font-weight:700;display:flex;align-items:center;gap:6px"><span class="status-dot ${hCls}"></span><span>${escHtml(h.headline || '检测完成')}</span></div>` +
        (Array.isArray(h.reasons) && h.reasons.length ? `<div style="margin-top:4px;font-size:11.5px">${h.reasons.map((r) => `• ${escHtml(r)}`).join('<br/>')}</div>` : '') +
      `</div>`;

    html +=
      `<div class="dash-card">` +
        `<div style="display:flex;justify-content:space-between;align-items:center;gap:6px">` +
          `<span style="font-size:12.5px;font-weight:600">AI / Google 通道（agy 出口）</span>` +
          (ai.ok ? `<span class="pill-badge ${aiBad ? 'err' : 'ok'}">${escHtml(aiCc || '?')}${ai.colo ? ' · ' + escHtml(ai.colo) : ''} · ${ai.rttMs}ms</span>` : `<span class="pill-badge err">失败</span>`) +
        `</div>` +
        (ai.ok
          ? `<div class="net-ip-code" data-copy-ip="${escHtml(ai.ip)}">${escHtml(ai.ip)} <span style="font-size:10.5px;color:var(--muted)">(点按复制)</span></div><div style="font-size:11.5px;color:var(--muted)">${escHtml(aiPlace || '已连通')}</div>`
          : `<div style="font-size:12px;color:#fecaca">${escHtml(ai.error || '探测失败')}</div>`) +
      `</div>`;

    html +=
      `<div class="dash-card">` +
        `<div style="display:flex;justify-content:space-between;align-items:center;gap:6px">` +
          `<span style="font-size:12.5px;font-weight:600">普通海外通道（对照）</span>` +
          (gen.ok ? `<span class="pill-badge">${escHtml(genCc || '?')}${gen.colo ? ' · ' + escHtml(gen.colo) : ''} · ${gen.rttMs}ms</span>` : `<span class="pill-badge">未获取</span>`) +
        `</div>` +
        (gen.ok
          ? `<div class="net-ip-code" style="font-size:13px" data-copy-ip="${escHtml(gen.ip)}">${escHtml(gen.ip)}</div><div style="font-size:11.5px;color:var(--muted)">${escHtml(genPlace)}</div>`
          : `<div style="font-size:12px;color:var(--muted)">${escHtml(gen.error || '探测失败')}</div>`) +
      `</div>`;

    if (Array.isArray(d.endpoints) && d.endpoints.length) {
      html += `<div class="dash-section-label">Google 后端连通性</div><div class="dash-card">`;
      for (const ep of d.endpoints) {
        html += `<div class="kv-row" style="padding:5px 0"><span style="display:flex;align-items:center;gap:6px"><span class="status-dot ${ep.ok ? 'ok' : 'err'}"></span>${escHtml(ep.name)}</span><span class="kv-val" style="color:${ep.ok ? 'var(--green)' : 'var(--red)'}">${ep.ok ? `${ep.rttMs}ms` : escHtml(ep.error || '失败')}</span></div>`;
      }
      html += `</div>`;
    }

    const proxy = d.proxy || {};
    const proxyDesc = proxy.activeProxy ? `${proxy.mode} (${proxy.activeProxy})` : '直连 / 系统 VPN (TUN)';
    const ls = d.logScan;
    html +=
      `<div class="dash-card">` +
        `<div class="kv-row"><span class="kv-key">代理模式</span><span class="kv-val">${escHtml(proxyDesc)}</span></div>` +
        (d.directCn?.ok ? `<div class="kv-row"><span class="kv-key">国内直连</span><span class="kv-val">${escHtml(d.directCn.ip)}${d.directCn.location ? ' · ' + escHtml(d.directCn.location) : ''}</span></div>` : '') +
        (ls ? `<div class="kv-row"><span class="kv-key">24h 地区拦截</span><span class="kv-val" style="color:${ls.dayRegionErrors > 0 ? 'var(--amber)' : 'var(--green)'}">${ls.dayRegionErrors || 0} 次</span></div>` : '') +
      `</div>`;

    sheetBody.innerHTML = html;
  }

  // ─── Sheet 8: MCP Servers (/mcp) ───
  function openMcpSheet() {
    mcpState.loading = true;
    mcpState.error = '';
    renderMcpSheet();
    sendCommand({ type: 'getMcp', tabId: selectedTabId });
  }

  function renderMcpSheet() {
    const ro = Boolean(session?.readOnly);
    openSheet(
      'mcp',
      '🔌 MCP 服务器管理',
      (!ro ? `<button type="button" class="sheet-hdr-btn" data-mcp-reconnect ${mcpState.busy ? 'disabled' : ''}>↻ 重连</button>` : '') +
      `<button type="button" class="sheet-hdr-btn" data-mcp-refresh>${mcpState.loading ? '…' : '⟳'}</button>`
    );
    if (mcpState.loading && !mcpState.servers.length) {
      sheetBody.innerHTML = `<div style="text-align:center;color:var(--muted);padding:20px 0">正在加载电脑端 MCP 配置…</div>`;
      return;
    }
    if (mcpState.error) {
      sheetBody.innerHTML = `<div class="error-card">❌ ${escHtml(mcpState.error)}</div>`;
      return;
    }
    if (!mcpState.servers.length) {
      sheetBody.innerHTML = `<div style="text-align:center;color:var(--muted);padding:20px 0">电脑端暂未配置 MCP 服务器</div>`;
      return;
    }
    sheetBody.innerHTML = mcpState.servers.map((s) => {
      const enabled = !s.disabled;
      return `
        <div class="pref-toggle-row">
          <div style="min-width:0;flex:1">
            <div style="display:flex;align-items:center;gap:6px;font-size:13.5px;font-weight:600">
              <span class="status-dot ${enabled ? 'ok' : 'off'}"></span>
              <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(s.name)}</span>
            </div>
            <div style="font-size:11px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(s.transport || s.command || s.url || '')}${s.scope ? ` · ${s.scope}` : ''}</div>
          </div>
          <button type="button" class="pref-toggle-btn ${enabled ? 'on' : ''}" data-mcp-toggle="${escHtml(s.name)}" data-mcp-next-disabled="${enabled ? '1' : '0'}" ${ro || mcpState.busy ? 'disabled' : ''}>
            ${enabled ? '已启用' : '已禁用'}
          </button>
        </div>`;
    }).join('');
  }

  // ─── Sheet 9: Remote Code File Snippet Viewer ───
  function openFileSnippetSheet(filePath, startLine = 0, endLine = 0) {
    const reqId = ++snippetReqSeq;
    fileSnippetState = { loading: true, reqId, snippet: null };
    openSheet('file', `📄 ${filePath.split(/[\\/]/).pop() || filePath}`);
    sheetBody.innerHTML = `<div style="text-align:center;color:var(--muted);padding:24px 0">正在从电脑读取代码片段…</div>`;
    sendCommand({ type: 'readFileSnippet', tabId: selectedTabId, path: filePath, startLine, endLine, requestId: reqId });
  }

  // ─── Sheet 9b: Mobile File Manager (Download from PC & Upload to PC) ───
  function fileIconForExt(ext) {
    const e = String(ext || '').toLowerCase();
    if (e === '.apk' || e === '.vsix' || e === '.zip' || e === '.tar' || e === '.gz' || e === '.7z' || e === '.rar') return '📦';
    if (e === '.png' || e === '.jpg' || e === '.jpeg' || e === '.webp' || e === '.gif' || e === '.svg') return '🖼';
    if (e === '.mp4' || e === '.mov' || e === '.webm' || e === '.mkv') return '🎬';
    if (e === '.mp3' || e === '.wav' || e === '.m4a' || e === '.ogg' || e === '.flac') return '🎵';
    if (e === '.pdf' || e === '.doc' || e === '.docx' || e === '.xls' || e === '.xlsx' || e === '.ppt' || e === '.pptx') return '📕';
    if (e === '.md' || e === '.txt' || e === '.log' || e === '.json' || e === '.yaml' || e === '.yml') return '📝';
    return '📄';
  }

  function openFilesSheet(dir = '') {
    filesState.loading = true;
    filesState.error = '';
    filesState.reqSeq += 1;
    const reqId = filesState.reqSeq;
    const target = dir || filesState.dir || workspaceState.currentCwd || '';
    renderFilesSheet();
    sendCommand({ type: 'listDirectoryFiles', tabId: selectedTabId, dir: target, requestId: reqId });
  }

  function uploadFileToPc(file, { targetDir = '', mode = 'save', onProgress = null } = {}) {
    return new Promise((resolve, reject) => {
      if (!session?.roomId || !session?.clientToken) {
        reject(new Error('当前未连接到电脑设备'));
        return;
      }
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/client/file-upload', true);
      xhr.setRequestHeader('Authorization', `Bearer ${session.clientToken}`);
      xhr.setRequestHeader('X-Room-Id', session.roomId);
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name || 'upload.bin'));
      if (targetDir) xhr.setRequestHeader('X-Target-Dir', encodeURIComponent(targetDir));
      xhr.setRequestHeader('X-Upload-Mode', mode);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && typeof onProgress === 'function') {
          onProgress(ev.loaded, ev.total);
        }
      };
      xhr.onerror = () => reject(new Error('网络错误，上传失败'));
      xhr.ontimeout = () => reject(new Error('上传超时'));
      xhr.timeout = 180000;
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText || '{}'); } catch (_) {}
        if (xhr.status >= 200 && xhr.status < 300 && data.ok) {
          resolve(data);
        } else {
          reject(new Error(data.error || `上传失败 (HTTP ${xhr.status})`));
        }
      };
      xhr.send(file);
    });
  }

  async function downloadFileFromPc(remotePath, suggestedName = '') {
    if (!session?.roomId || !session?.clientToken) {
      showToast('请先连接到一台电脑设备');
      return;
    }
    if (!remotePath) return;
    const baseName = suggestedName || remotePath.split(/[\\/]/).pop() || 'file';
    filesState.downloadingPath = remotePath;
    filesState.progressText = `正在请求电脑准备 ${baseName}…`;
    filesState.progressPct = 10;
    filesState.readyLinkUrl = '';
    filesState.readyLinkName = '';
    filesState.error = '';
    if (activeSheet === 'files') renderFilesSheet();
    else showToast(`正在准备下载 ${baseName}…`, 2500);

    try {
      let info = await apiPost(
        '/api/client/file-download-init',
        { roomId: session.roomId, path: remotePath },
        session.clientToken
      );

      // Over VPS Relay, poll while PC streams file bytes to Relay temp store
      const deadline = Date.now() + 120000;
      while (info.status !== 'ready' && Date.now() < deadline) {
        if (info.status === 'error') {
          throw new Error(info.error || '电脑端准备文件失败');
        }
        const pct = info.size > 0
          ? Math.min(98, Math.max(12, Math.round((Number(info.receivedBytes || 0) / info.size) * 100)))
          : 25;
        filesState.progressPct = pct;
        filesState.progressText = info.size > 0
          ? `电脑正在传输 ${baseName} 至中继… ${formatBytes(info.receivedBytes || 0)} / ${formatBytes(info.size)} (${pct}%)`
          : `电脑正在读取并传输 ${baseName}…`;
        if (activeSheet === 'files') renderFilesSheet();
        await new Promise((r) => setTimeout(r, 350));
        info = await apiGet(`/api/client/file-transfer/${encodeURIComponent(info.transferId)}/status`, session.clientToken);
      }

      if (info.status !== 'ready' || !info.downloadUrl) {
        throw new Error(info.error || '等待电脑端传输超时');
      }

      const fileName = info.fileName || baseName;
      const fullUrl = new URL(info.downloadUrl, window.location.origin).href;
      filesState.downloadingPath = '';
      filesState.progressPct = 100;
      filesState.progressText = `✅ ${fileName}（${formatBytes(info.size || 0)}）已就绪`;
      filesState.readyLinkUrl = fullUrl;
      filesState.readyLinkName = fileName;
      if (activeSheet === 'files') renderFilesSheet();

      if (nativeBridge && typeof nativeBridge.downloadFile === 'function') {
        nativeBridge.downloadFile(fullUrl, fileName);
        showToast(`⬇ 已调用系统下载 ${fileName}`, 2800);
      } else if (nativeBridge) {
        // Legacy APK (v1.0.0–v1.1.1) WebView has no DownloadListener: copy signed 5-min URL for phone browser
        copyToClipboard(fullUrl, '已复制 5 分钟直链！旧版 APP 请粘贴到手机浏览器直接下载');
        if (activeSheet !== 'files') {
          showToast('旧版 APP 请将已复制的下载链接粘贴到手机浏览器下载', 4500);
        }
      } else {
        const a = document.createElement('a');
        a.href = fullUrl;
        a.download = fileName;
        a.rel = 'noopener';
        document.body.appendChild(a);
        a.click();
        a.remove();
        showToast(`⬇ 开始下载 ${fileName}`, 2500);
      }
    } catch (err) {
      filesState.downloadingPath = '';
      filesState.progressText = '';
      filesState.progressPct = 0;
      filesState.error = err?.message || '下载失败';
      if (activeSheet === 'files') renderFilesSheet();
      showToast(`下载失败：${filesState.error}`, 3800);
    }
  }

  function renderFilesSheet() {
    const ro = Boolean(session?.readOnly);
    openSheet(
      'files',
      '📦 文件传输（电脑 ↔ 手机）',
      `<button type="button" class="sheet-hdr-btn" data-files-refresh ${filesState.loading ? 'disabled' : ''}>${filesState.loading ? '…' : '⟳ 刷新'}</button>`
    );

    let html = '';

    // Quick root shortcuts
    const roots = Array.isArray(filesState.quickRoots) ? filesState.quickRoots : [];
    if (roots.length) {
      html +=
        `<div class="mob-ws-roots">` +
        roots.map((r) => `<button type="button" class="mob-ws-root" data-files-open="${escHtml(r.path)}">${escHtml(r.label || r.path)}</button>`).join('') +
        `</div>`;
    }

    // Current directory + Upload CTA
    html +=
      `<div class="dash-card" style="margin-bottom:8px">` +
        `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px">` +
          `<div class="mob-ws-path" style="margin:0;flex:1">${escHtml(filesState.dir || '正在加载电脑目录…')}</div>` +
          (filesState.parent ? `<button type="button" class="mob-ws-btn" data-files-open="${escHtml(filesState.parent)}">⬆ 上级</button>` : '') +
        `</div>` +
        (!ro
          ? `<div style="display:flex;gap:6px;margin-top:8px">` +
              `<button type="button" class="primary-btn" style="flex:1;padding:8px 10px;font-size:12.5px" data-files-upload ${filesState.uploading ? 'disabled' : ''}>${filesState.uploading ? '⬆ 上传中…' : '⬆ 上传手机文件到此目录'}</button>` +
            `</div>`
          : '') +
      `</div>`;

    // Active progress / Ready direct-link card
    if (filesState.progressText) {
      html +=
        `<div class="mob-xfer-banner">` +
          `<div style="word-break:break-all">${escHtml(filesState.progressText)}</div>` +
          (filesState.progressPct > 0 && filesState.progressPct < 100
            ? `<div class="mob-xfer-bar"><div class="mob-xfer-bar-fill" style="width:${filesState.progressPct}%"></div></div>`
            : '') +
          (filesState.readyLinkUrl
            ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">` +
                `<button type="button" class="secondary-btn" style="padding:6px 10px;font-size:12px" data-files-copy-dl="${escHtml(filesState.readyLinkUrl)}">🔗 复制 5 分钟下载直链</button>` +
                (!nativeBridge
                  ? `<a class="primary-btn" style="padding:6px 10px;font-size:12px;text-decoration:none;display:inline-flex;align-items:center" href="${escHtml(filesState.readyLinkUrl)}" download="${escHtml(filesState.readyLinkName || 'file')}">⬇ 重新下载</a>`
                  : '') +
              `</div>`
            : '') +
        `</div>`;
    }

    if (filesState.error) {
      html += `<div class="pair-error" style="margin-bottom:8px">${escHtml(filesState.error)}</div>`;
    }

    if (filesState.loading && !filesState.directories.length && !filesState.files.length) {
      html += `<div style="color:var(--muted);font-size:12.5px;padding:20px 4px;text-align:center">正在读取电脑目录…</div>`;
    } else {
      if (filesState.directories.length) {
        html += `<div class="dash-section-label">文件夹（${filesState.directories.length}）</div>`;
        html += filesState.directories
          .map(
            (d) =>
              `<button type="button" class="mob-dir-item" data-files-open="${escHtml(d.path)}">` +
                `<span>📂</span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(d.name)}</span><span style="color:var(--muted)">›</span>` +
              `</button>`
          )
          .join('');
      }

      if (filesState.files.length) {
        html += `<div class="dash-section-label">文件（${filesState.files.length} · 按最新修改排序）</div>`;
        html += filesState.files
          .map((f) => {
            const busyThis = filesState.downloadingPath === f.path;
            return `
              <div class="mob-file-item">
                <span class="mob-file-icon">${fileIconForExt(f.ext)}</span>
                <div class="mob-file-main">
                  <div class="mob-file-name">${escHtml(f.name)}</div>
                  <div class="mob-file-meta">${escHtml(formatBytes(f.size || 0))}</div>
                </div>
                <div class="mob-file-acts">
                  <button type="button" class="mob-ws-btn" data-files-attach="${escHtml(f.path)}" data-files-name="${escHtml(f.name)}" title="引用到对话">📎</button>
                  <button type="button" class="primary-btn" style="padding:5px 10px;font-size:12px;width:auto" data-files-download="${escHtml(f.path)}" data-files-name="${escHtml(f.name)}" ${busyThis ? 'disabled' : ''}>${busyThis ? '…' : '⬇ 下载'}</button>
                </div>
              </div>`;
          })
          .join('');
      }

      if (!filesState.directories.length && !filesState.files.length && !filesState.error) {
        html += `<div style="color:var(--muted);font-size:12.5px;padding:18px 4px;text-align:center">此目录为空</div>`;
      }
    }

    sheetBody.innerHTML = html;
  }

  function renderFileSnippetSheet() {
    const sn = fileSnippetState.snippet;
    if (!sn) return;
    const ro = Boolean(session?.readOnly);
    const rangeLabel = sn.startLine
      ? (sn.endLine && sn.endLine !== sn.startLine ? `:${sn.startLine}-${sn.endLine}` : `:${sn.startLine}`)
      : '';
    openSheet(
      'file',
      `📄 ${(sn.fileName || '文件预览') + rangeLabel}`,
      (sn.ok ? `<button type="button" class="sheet-hdr-btn" data-snippet-copy>复制</button>` : '') +
      (sn.fullPath ? `<button type="button" class="sheet-hdr-btn" data-snippet-download>⬇ 下载</button>` : '') +
      (!ro && sn.fullPath ? `<button type="button" class="sheet-hdr-btn" data-snippet-open-pc>电脑打开</button>` : '')
    );
    if (!sn.ok) {
      sheetBody.innerHTML = `<div class="error-card">❌ ${escHtml(sn.error || '无法读取文件')}</div>`;
      return;
    }
    const lines = String(sn.content || '').split('\n');
    const linesHtml = lines.map((line, i) => {
      const ln = (sn.windowStart || 1) + i;
      const hl = sn.startLine > 0 && ln >= sn.startLine && ln <= (sn.endLine || sn.startLine);
      return `<div class="code-line${hl ? ' hl' : ''}"><span class="code-ln">${ln}</span><span class="code-txt">${escHtml(line)}</span></div>`;
    }).join('');
    sheetBody.innerHTML =
      `<div style="font-size:11.5px;color:var(--muted);font-family:var(--font-mono);word-break:break-all">${escHtml(sn.relativePath || sn.fullPath || '')}（第 ${sn.windowStart}-${sn.windowEnd} / 共 ${sn.totalLines} 行）</div>` +
      `<div class="code-viewer">${linesHtml}</div>`;
  }

  // ─── Sheet 10: Connection & Multi-PC Switcher (P1-6 fixed: skipFetch) ───
  function renderConnSheet(skipFetch = false) {
    openSheet('conn', 'Remote 连接状态');
    const acctMode = isAccountSession();
    const loginModeStr = acctMode ? `固定账号 (${account.username})` : '扫码 / 配对码';
    let roomsHtml = '';
    if (acctMode) {
      const list = Array.isArray(accountRooms) ? accountRooms : [];
      roomsHtml =
        `<div class="field-label" style="margin-top:8px">账号下已连接的电脑（${list.length}）</div>` +
        (list.length
          ? list
              .map((r) => {
                const isCur = session && session.roomId === r.roomId;
                return `
                  <button type="button" class="list-item ${isCur ? 'active' : ''}" data-attach-room="${escHtml(r.roomId)}">
                    <div class="list-main">
                      <div class="list-title">${r.hostOnline ? '🟢 ' : '⚪ '}${escHtml(r.deviceName || r.roomId)}</div>
                      <div class="list-sub">${escHtml(r.workspaceName || r.roomId)}${r.readOnly ? ' · 仅查看' : ''}</div>
                    </div>
                    ${isCur ? '<span style="color:var(--accent)">当前</span>' : ''}
                  </button>`;
              })
              .join('')
          : `<div style="font-size:12px;color:var(--muted);padding:6px 2px">暂无在线电脑，请在电脑端 VS Code 用账号 <b>${escHtml(account.username)}</b> 开启 Remote。</div>`);
    }

    sheetBody.innerHTML = `
      <div class="kv-row"><span class="kv-key">登录方式</span><span class="kv-val">${escHtml(loginModeStr)}</span></div>
      <div class="kv-row"><span class="kv-key">电脑设备</span><span class="kv-val">${escHtml(session?.deviceName || (waitingForAccountHost ? '等待上线…' : '-'))}</span></div>
      <div class="kv-row"><span class="kv-key">工作区</span><span class="kv-val">${escHtml(session?.workspaceName || '-')}</span></div>
      <div class="kv-row"><span class="kv-key">房间 ID</span><span class="kv-val">${escHtml(session?.roomId || '-')}</span></div>
      <div class="kv-row"><span class="kv-key">中继状态</span><span class="kv-val">${sseConnected ? '🟢 已连接' : '🟡 重连中'}</span></div>
      <div class="kv-row"><span class="kv-key">电脑在线</span><span class="kv-val">${hostOnline ? '🟢 在线' : '🔴 离线'}</span></div>
      <div class="kv-row"><span class="kv-key">控制权限</span><span class="kv-val">${session?.readOnly ? '仅查看' : '完整双向操控'}</span></div>
      ${roomsHtml}
      <button type="button" class="secondary-btn" style="margin-top:8px" data-conn-refresh>${acctMode ? '刷新电脑列表与快照' : '刷新桌面状态快照'}</button>
      <button type="button" class="secondary-btn" data-open-transport>📡 切换局域网直连 / VPS 中转</button>
      ${nativeBridge ? `<button type="button" class="secondary-btn" data-conn-server>⚙ 打开客户端连接管理</button>` : ''}
      <button type="button" class="danger-btn" data-conn-logout>${acctMode ? '退出账号登录' : '断开并退出配对'}</button>
    `;

    if (acctMode && !skipFetch) {
      apiGet('/api/client/account-rooms', account.accountToken)
        .then((res) => {
          if (Array.isArray(res.rooms)) {
            accountRooms = res.rooms;
            if (activeSheet === 'conn') {
              const curText = JSON.stringify(res.rooms.map((r) => [r.roomId, r.hostOnline, r.deviceName]));
              if (sheetBody.dataset.roomsSig !== curText) {
                sheetBody.dataset.roomsSig = curText;
                renderConnSheet(true);
              }
            }
          }
        })
        .catch(() => {});
    }
  }

  // ─── Event Listeners ───
  if (authModeSwitchBtn) {
    authModeSwitchBtn.addEventListener('click', () => {
      setLoginMode(activeLoginMode === 'user' ? 'key' : 'user');
    });
  }

  if (accountLoginForm) {
    accountLoginForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const u = (accountUserInput?.value || '').trim();
      const p = accountPassInput?.value || '';
      const lbl = (accountDeviceLabelInput?.value || '').trim();
      if (!u || !p) {
        showPairError('请输入用户名和密码');
        return;
      }
      performAccountLogin(u, p, lbl);
    });
  }

  if (keyLoginForm) {
    keyLoginForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const k = (accessKeyInput?.value || '').trim();
      const lbl = (keyDeviceLabelInput?.value || '').trim();
      if (!k) {
        showPairError('请输入 Access Key');
        return;
      }
      performKeyOrOpenLogin(k, lbl);
    });
  }

  if (openEnterBtn) {
    openEnterBtn.addEventListener('click', () => {
      const lbl = (openDeviceLabelInput?.value || '').trim();
      performKeyOrOpenLogin('', lbl);
    });
  }

  if (hubRefreshBtn) {
    hubRefreshBtn.addEventListener('click', () => {
      refreshAccountRooms(false).then(() => showToast('设备列表已刷新', 1600));
    });
  }

  if (hubLogoutBtn) {
    hubLogoutBtn.addEventListener('click', () => leaveApp('', true));
  }

  if (hubFilterBar) {
    hubFilterBar.addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-hub-filter]');
      if (!btn) return;
      hubFilter = btn.getAttribute('data-hub-filter') || 'all';
      hubFilterBar.querySelectorAll('[data-hub-filter]').forEach((el) => {
        el.classList.toggle('active', el === btn);
      });
      renderDevicesHub();
    });
  }

  if (hubDevicesList) {
    hubDevicesList.addEventListener('click', async (ev) => {
      const tabRow = ev.target.closest('[data-open-tab]');
      if (tabRow) {
        ev.stopPropagation();
        const rid = tabRow.getAttribute('data-open-device');
        const tid = tabRow.getAttribute('data-open-tab');
        showToast('正在连接设备…', 1500);
        await attachAccountRoom(rid, false, tid);
        return;
      }
      const card = ev.target.closest('[data-open-device]');
      if (card) {
        const rid = card.getAttribute('data-open-device');
        showToast('正在连接设备…', 1500);
        await attachAccountRoom(rid, false);
      }
    });
  }

  if (backToHubBtn) {
    backToHubBtn.addEventListener('click', () => {
      closeDrawer();
      showDevicesHub();
    });
  }

  if (pairTransportBtn) {
    pairTransportBtn.addEventListener('click', () => renderTransportSheet());
  }

  if (hubTransportBtn) {
    hubTransportBtn.addEventListener('click', () => renderTransportSheet());
  }

  if (drawerToggleBtn) {
    drawerToggleBtn.addEventListener('click', () => {
      if (drawerOpen) closeDrawer();
      else openDrawer();
    });
  }

  if (drawerCloseBtn) {
    drawerCloseBtn.addEventListener('click', () => closeDrawer());
  }

  if (drawerMask) {
    drawerMask.addEventListener('click', () => closeDrawer());
  }

  if (drawerTransportBtn) {
    drawerTransportBtn.addEventListener('click', () => {
      closeDrawer();
      renderTransportSheet();
    });
  }

  if (drawerSwitchTransportBtn) {
    drawerSwitchTransportBtn.addEventListener('click', () => {
      closeDrawer();
      renderTransportSheet();
    });
  }

  if (drawerConnBtn) {
    drawerConnBtn.addEventListener('click', () => {
      closeDrawer();
      renderConnSheet();
    });
  }

  if (drawerNewTabBtn) {
    drawerNewTabBtn.addEventListener('click', async () => {
      closeDrawer();
      if (session?.readOnly) return;
      await sendCommand({ type: 'newTab' });
      showToast('已新建对话标签页');
    });
  }

  if (drawerRefreshDevicesBtn) {
    drawerRefreshDevicesBtn.addEventListener('click', () => {
      refreshAccountRooms(false).then(() => showToast('设备列表已刷新', 1500));
    });
  }

  if (drawerWorkspaceBtn) {
    drawerWorkspaceBtn.addEventListener('click', () => {
      closeDrawer();
      openWorkspaceSheet('list');
    });
  }

  if (drawerFilesBtn) {
    drawerFilesBtn.addEventListener('click', () => {
      closeDrawer();
      openFilesSheet('');
    });
  }

  if (heroWorkspaceBtn) {
    heroWorkspaceBtn.addEventListener('click', () => openWorkspaceSheet('list'));
  }

  if (drawerHistoryBtn) {
    drawerHistoryBtn.addEventListener('click', () => {
      closeDrawer();
      tabsSheetSegment = 'history';
      if (!pastSessions.length) {
        pastSessionsLoading = true;
        sendCommand({ type: 'listSessions', tabId: selectedTabId, allWorkspaces: historyAllWorkspaces });
      }
      renderTabsSheet();
    });
  }

  if (drawerDevicesList) {
    drawerDevicesList.addEventListener('click', async (ev) => {
      const btn = ev.target.closest('[data-drawer-device]');
      if (!btn) return;
      const rid = btn.getAttribute('data-drawer-device');
      closeDrawer();
      if (rid && rid !== session?.roomId) {
        showToast('正在切换设备…', 1500);
        await attachAccountRoom(rid, false);
      }
    });
  }

  if (drawerTabsList) {
    drawerTabsList.addEventListener('click', async (ev) => {
      const btn = ev.target.closest('[data-drawer-tab]');
      if (!btn) return;
      const tid = btn.getAttribute('data-drawer-tab');
      closeDrawer();
      if (tid) {
        selectedTabId = tid;
        renderCurrentTab();
        await sendCommand({ type: 'selectTab', tabId: tid });
      }
    });
  }

  if (deviceSwitcherPill) {
    deviceSwitcherPill.addEventListener('click', () => {
      renderDeviceSwitcherSheet();
      refreshAccountRooms(true);
    });
  }

  if (workspacePillBtn) {
    workspacePillBtn.addEventListener('click', () => openWorkspaceSheet('list'));
  }

  if (nativeBridge && nativeServerBar && nativeServerBtn) {
    nativeServerBar.classList.remove('hidden');
    try {
      const curUrl = nativeBridge.getServerUrl();
      if (curUrl) nativeServerBtn.textContent = `📋 返回服务器列表（当前：${curUrl.replace(/^https?:\/\//, '')}）`;
    } catch (_) {}
    nativeServerBtn.addEventListener('click', () => {
      try {
        if (typeof nativeBridge.openServerPicker === 'function') nativeBridge.openServerPicker();
        else nativeBridge.openServerSettings();
      } catch (_) {}
    });
  }

  if (offlineBanner) {
    offlineBanner.addEventListener('click', (ev) => {
      if (!ev.target.closest('[data-offline-switch]')) return;
      if (nativeBridge && typeof nativeBridge.openServerPicker === 'function') {
        try { nativeBridge.openServerPicker(); return; } catch (_) {}
      }
      renderTransportSheet();
    });
  }

  window.__zerogHandleBack = () => {
    if (!imgLightbox.classList.contains('hidden')) {
      closeLightbox();
      return true;
    }
    if (activeSheet) {
      closeSheet();
      return true;
    }
    if (findOpen) {
      closeFindBar();
      return true;
    }
    if (acState) {
      closeAutocomplete();
      return true;
    }
    if (drawerOpen) {
      closeDrawer();
      return true;
    }
    if (currentView === 'chat' && account) {
      showDevicesHub();
      return true;
    }
    return false;
  };

  tabSwitcherBtn.addEventListener('click', () => {
    tabsSheetSegment = 'open';
    renderTabsSheet();
  });

  findBtn.addEventListener('click', () => {
    if (findOpen) closeFindBar();
    else openFindBar();
  });

  toolsBtn.addEventListener('click', () => renderToolsSheet());

  newTabBtn.addEventListener('click', async () => {
    if (session?.readOnly) return;
    await sendCommand({ type: 'newTab' });
    showToast('已在电脑端新建标签页');
  });

  connBtn.addEventListener('click', () => renderConnSheet());
  modelChipBtn.addEventListener('click', () => renderModelSheet());
  modeChipBtn.addEventListener('click', () => renderModeSheet());
  tpsChip.addEventListener('click', () => openTokenPanelSheet(false));
  usageChip.addEventListener('click', () => openUsageSheet(false));
  sheetCloseBtn.addEventListener('click', closeSheet);
  sheetBackdrop.addEventListener('click', closeSheet);
  imgLightboxClose.addEventListener('click', closeLightbox);
  imgLightbox.addEventListener('click', (ev) => {
    if (ev.target === imgLightbox) closeLightbox();
  });

  // Find bar events
  findInput.addEventListener('input', () => runInChatFind(findInput.value, true));
  findInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      focusFindMatch(findCurrentIdx + (ev.shiftKey ? -1 : 1), true);
    } else if (ev.key === 'Escape') {
      closeFindBar();
    }
  });
  findPrevBtn.addEventListener('click', () => focusFindMatch(findCurrentIdx - 1, true));
  findNextBtn.addEventListener('click', () => focusFindMatch(findCurrentIdx + 1, true));
  findCloseBtn.addEventListener('click', closeFindBar);

  // Pinned prompt bar events
  pinnedPromptJump.addEventListener('click', () => {
    if (pinnedUserIdx >= 0) jumpToUserCard(pinnedUserIdx);
  });
  pinnedPrevBtn.addEventListener('click', () => jumpToUserCard(pinnedUserIdx - 1));
  pinnedNextBtn.addEventListener('click', () => jumpToUserCard(pinnedUserIdx + 1));

  // Working stall actions
  workingLocateBtn.addEventListener('click', () => {
    if (!lastStalledToolId) return;
    const card = messagesList.querySelector(`details.tool-card[data-item-id="${CSS.escape(lastStalledToolId)}"]`);
    if (!card) return;
    card.open = true;
    userDetailsToggles.set(lastStalledToolId, true);
    stickToBottom = false;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.add('bg-highlight');
    setTimeout(() => card.classList.remove('bg-highlight'), 2000);
  });

  workingFinishBtn.addEventListener('click', async () => {
    await sendCommand({ type: 'cancelPrompt', tabId: selectedTabId });
    showToast('已发送结束本轮指令');
  });

  // Sheet header buttons delegation
  sheetHeaderActions.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button');
    if (!btn) return;
    if (btn.hasAttribute('data-sync-web-models')) {
      showToast('正在刷新 Gemini 网页端模型列表…');
      await sendCommand({ type: 'syncWebModels', tabId: selectedTabId });
      return;
    }
    if (btn.hasAttribute('data-usage-refresh')) {
      openUsageSheet(true);
      return;
    }
    if (btn.hasAttribute('data-ws-refresh')) {
      if (workspaceState.mode === 'browse') requestDirectoryListing(workspaceState.browseDir || workspaceState.currentCwd || '');
      else openWorkspaceSheet('list');
      return;
    }
    if (btn.hasAttribute('data-files-refresh')) {
      openFilesSheet(filesState.dir || '');
      return;
    }
    if (btn.hasAttribute('data-tp-to-usage')) {
      openUsageSheet(false);
      return;
    }
    if (btn.hasAttribute('data-tp-refresh')) {
      openTokenPanelSheet(true);
      return;
    }
    if (btn.hasAttribute('data-net-refresh')) {
      openNetDiagSheet(true);
      return;
    }
    if (btn.hasAttribute('data-net-reconnect')) {
      netDiagState.reconnecting = true;
      renderNetDiagSheet();
      await sendCommand({ type: 'reconnectAgyNetwork', tabId: selectedTabId });
      return;
    }
    if (btn.hasAttribute('data-net-copy')) {
      copyToClipboard(netDiagState.reportText, '网络诊断报告已复制');
      return;
    }
    if (btn.hasAttribute('data-mcp-refresh')) {
      openMcpSheet();
      return;
    }
    if (btn.hasAttribute('data-mcp-reconnect')) {
      mcpState.busy = true;
      renderMcpSheet();
      showToast('正在重连电脑端 MCP 服务器…');
      await sendCommand({ type: 'reconnectMcp', tabId: selectedTabId });
      return;
    }
    if (btn.hasAttribute('data-snippet-copy')) {
      copyToClipboard(fileSnippetState.snippet?.content || '', '代码片段已复制');
      return;
    }
    if (btn.hasAttribute('data-snippet-download')) {
      const sn = fileSnippetState.snippet;
      if (sn?.fullPath) {
        downloadFileFromPc(sn.fullPath, sn.fileName || '');
      }
      return;
    }
    if (btn.hasAttribute('data-snippet-open-pc')) {
      const sn = fileSnippetState.snippet;
      if (sn?.fullPath) {
        await sendCommand({ type: 'openFileOnDesktop', tabId: selectedTabId, path: sn.fullPath, startLine: sn.startLine, endLine: sn.endLine });
      }
    }
  });

  // Sheet body click delegation
  sheetBody.addEventListener('click', async (ev) => {
    const target = ev.target.closest(
      '[data-seg],[data-pick-tab],[data-close-tab],[data-sheet-newtab],[data-reload-history],[data-load-sid],[data-load-newtab-sid],' +
      '[data-set-model],[data-set-effort],[data-switch-channel],[data-set-mode],[data-attach-room],[data-go-hub],[data-conn-refresh],[data-conn-server],[data-conn-logout],' +
      '[data-tool-open],[data-pref-thinking],[data-pref-steer],[data-usage-to-tp],[data-usage-compact],[data-storage-toggle],[data-storage-act],[data-storage-cancel-clean],' +
      '[data-tp-scope],[data-tp-view],[data-tp-range],[data-tp-merge],[data-tp-toggle-ses],[data-copy-ip],[data-mcp-toggle],' +
      '[data-web-sync],[data-web-refresh],[data-web-restart-bridge],[data-pull-url],' +
      '[data-ws-tab],[data-ws-select],[data-ws-newtab],[data-ws-pin],[data-dir-open],[data-dir-mkdir],' +
      '[data-files-open],[data-files-download],[data-files-attach],[data-files-upload],[data-files-copy-dl],' +
      '[data-open-transport],[data-switch-lan],[data-switch-server],[data-del-cached-server],[data-native-mode],[data-native-picker]'
    );
    if (!target) return;

    if (target.hasAttribute('data-seg')) {
      tabsSheetSegment = target.getAttribute('data-seg');
      if (tabsSheetSegment === 'history' && !pastSessions.length) {
        pastSessionsLoading = true;
        sendCommand({ type: 'listSessions', tabId: selectedTabId, allWorkspaces: historyAllWorkspaces });
      } else if (tabsSheetSegment === 'web') {
        openWebConversationsTab();
        return;
      }
      renderTabsSheet();
      return;
    }

    if (target.hasAttribute('data-close-tab')) {
      ev.stopPropagation();
      await sendCommand({ type: 'closeTab', tabId: target.getAttribute('data-close-tab') });
      return;
    }

    if (target.hasAttribute('data-pick-tab')) {
      const tid = target.getAttribute('data-pick-tab');
      selectedTabId = tid;
      closeSheet();
      renderCurrentTab();
      await sendCommand({ type: 'selectTab', tabId: tid });
      return;
    }

    if (target.hasAttribute('data-sheet-newtab')) {
      closeSheet();
      await sendCommand({ type: 'newTab' });
      return;
    }

    if (target.hasAttribute('data-reload-history')) {
      historyAllWorkspaces = target.getAttribute('data-reload-history') === 'true';
      if (historySearchQuery.trim()) {
        const reqId = ++historySearchSeq;
        sendCommand({ type: 'searchSessions', tabId: selectedTabId, query: historySearchQuery.trim(), allWorkspaces: historyAllWorkspaces, requestId: reqId });
      } else {
        pastSessionsLoading = true;
        sendCommand({ type: 'listSessions', tabId: selectedTabId, allWorkspaces: historyAllWorkspaces });
      }
      renderTabsSheet();
      return;
    }

    if (target.hasAttribute('data-load-newtab-sid')) {
      ev.stopPropagation();
      const sid = target.getAttribute('data-load-newtab-sid');
      const title = target.getAttribute('data-load-title') || '';
      closeSheet();
      await sendCommand({ type: 'loadSession', tabId: selectedTabId, sessionId: sid, title, openInNewTab: true });
      showToast('正在电脑端新标签页打开…');
      return;
    }

    if (target.hasAttribute('data-load-sid')) {
      const sid = target.getAttribute('data-load-sid');
      const title = target.getAttribute('data-load-title') || '';
      closeSheet();
      await sendCommand({ type: 'loadSession', tabId: selectedTabId, sessionId: sid, title, openInNewTab: false });
      showToast('正在电脑端加载历史会话…');
      return;
    }

    if (target.hasAttribute('data-switch-channel')) {
      const ch = target.getAttribute('data-switch-channel');
      closeSheet();
      await switchChannel(ch);
      return;
    }

    if (target.hasAttribute('data-set-model')) {
      const val = target.getAttribute('data-set-model');
      closeSheet();
      await sendCommand({ type: 'setConfig', tabId: selectedTabId, configId: 'model', value: val });
      showToast('正在切换模型…');
      return;
    }

    if (target.hasAttribute('data-set-effort')) {
      const val = target.getAttribute('data-set-effort');
      closeSheet();
      await sendCommand({ type: 'setConfig', tabId: selectedTabId, configId: 'thought_level', value: val });
      showToast('已切换思考深度');
      return;
    }

    if (target.hasAttribute('data-set-mode')) {
      const mode = target.getAttribute('data-set-mode');
      closeSheet();
      await sendCommand({ type: 'setMode', tabId: selectedTabId, mode });
      showToast('已切换模式');
      return;
    }

    if (target.hasAttribute('data-tool-open')) {
      const which = target.getAttribute('data-tool-open');
      if (which === 'transport') renderTransportSheet();
      else if (which === 'workspace') openWorkspaceSheet('list');
      else if (which === 'files') openFilesSheet('');
      else if (which === 'usage') openUsageSheet(false);
      else if (which === 'tokenpanel') openTokenPanelSheet(false);
      else if (which === 'net') openNetDiagSheet(true);
      else if (which === 'mcp') openMcpSheet();
      else if (which === 'web') { tabsSheetSegment = 'web'; openWebConversationsTab(); }
      else if (which === 'compact') { closeSheet(); await triggerCompactCommand(''); }
      else if (which === 'fork') { closeSheet(); await sendCommand({ type: 'forkSession', tabId: selectedTabId }); showToast('正在分支对话…'); }
      else if (which === 'newconv') { closeSheet(); await sendCommand({ type: 'newConversation', tabId: selectedTabId }); showToast('已开启新对话'); }
      return;
    }

    if (target.hasAttribute('data-pref-thinking')) {
      await sendCommand({ type: 'setShowThinking', enabled: !uiPrefs.defaultShowThinking });
      return;
    }

    if (target.hasAttribute('data-pref-steer')) {
      await sendCommand({ type: 'setBusySendMode', mode: uiPrefs.busySendMode === 'queue' ? 'steer' : 'queue' });
      return;
    }

    if (target.hasAttribute('data-usage-to-tp')) {
      openTokenPanelSheet(false);
      return;
    }

    if (target.hasAttribute('data-usage-compact')) {
      closeSheet();
      await triggerCompactCommand('');
      return;
    }

    if (target.hasAttribute('data-storage-toggle')) {
      storageState.expanded = !storageState.expanded;
      if (storageState.expanded && !storageState.data) {
        storageState.loading = true;
        sendCommand({ type: 'getStorageSummary', tabId: selectedTabId });
      }
      renderUsageSheet();
      return;
    }

    if (target.hasAttribute('data-storage-act')) {
      const act = target.getAttribute('data-storage-act');
      storageState.busyAction = act;
      renderUsageSheet();
      await sendCommand({ type: 'runStorageAction', tabId: selectedTabId, action: act });
      return;
    }

    if (target.hasAttribute('data-storage-cancel-clean')) {
      storageState.cleanPreview = null;
      renderUsageSheet();
      return;
    }

    if (target.hasAttribute('data-tp-scope')) {
      tokenPanelState.speedScope = target.getAttribute('data-tp-scope') === 'all' ? 'all' : 'tab';
      renderTokenPanelSheet(true);
      return;
    }
    if (target.hasAttribute('data-tp-view')) {
      tokenPanelState.speedView = target.getAttribute('data-tp-view') === '60s' ? '60s' : '1h';
      renderTokenPanelSheet(true);
      return;
    }
    if (target.hasAttribute('data-tp-range')) {
      tokenPanelState.range = target.getAttribute('data-tp-range') || '5h';
      renderTokenPanelSheet(true);
      return;
    }
    if (target.hasAttribute('data-tp-merge')) {
      tokenPanelState.mergeEfforts = !tokenPanelState.mergeEfforts;
      renderTokenPanelSheet(true);
      return;
    }
    if (target.hasAttribute('data-tp-toggle-ses')) {
      tokenPanelState.showSessions = !tokenPanelState.showSessions;
      renderTokenPanelSheet(true);
      return;
    }

    if (target.hasAttribute('data-copy-ip')) {
      copyToClipboard(target.getAttribute('data-copy-ip'), 'IP 已复制');
      return;
    }

    if (target.hasAttribute('data-mcp-toggle')) {
      const name = target.getAttribute('data-mcp-toggle');
      const disabled = target.getAttribute('data-mcp-next-disabled') === '1';
      mcpState.busy = true;
      renderMcpSheet();
      showToast(`正在${disabled ? '禁用' : '启用'} ${name}…`);
      await sendCommand({ type: 'toggleMcpServer', tabId: selectedTabId, name, disabled });
      return;
    }

    if (target.hasAttribute('data-web-sync')) {
      closeSheet();
      await sendCommand({ type: 'syncToWeb', tabId: selectedTabId });
      showToast('正在同步本地轮次到网页…');
      return;
    }
    if (target.hasAttribute('data-web-refresh')) {
      openWebConversationsTab();
      return;
    }
    if (target.hasAttribute('data-web-restart-bridge')) {
      await sendCommand({ type: 'restartWebBridge', tabId: selectedTabId });
      showToast('正在重启本地 Web Bridge…');
      return;
    }
    if (target.hasAttribute('data-pull-url')) {
      const url = target.getAttribute('data-pull-url');
      const openInNewTab = target.getAttribute('data-pull-new') === '1';
      closeSheet();
      await sendCommand({ type: 'pullFromWeb', tabId: selectedTabId, webChatUrl: url, openInNewTab });
      showToast('正在从网页拉取对话…');
      return;
    }

    if (target.hasAttribute('data-ws-tab')) {
      const m = target.getAttribute('data-ws-tab') === 'browse' ? 'browse' : 'list';
      workspaceState.mode = m;
      if (m === 'browse') {
        requestDirectoryListing(workspaceState.browseDir || workspaceState.currentCwd || '');
      } else {
        renderWorkspaceSheet();
        if (!workspaceState.workspaces.length) {
          workspaceState.loading = true;
          sendCommand({ type: 'listWorkspaces', tabId: selectedTabId });
        }
      }
      return;
    }

    if (target.hasAttribute('data-ws-select')) {
      const p = target.getAttribute('data-ws-select');
      if (!p) return;
      workspaceState.busy = true;
      renderWorkspaceSheet();
      await sendCommand({ type: 'setWorkspace', tabId: selectedTabId, path: p, openNewTab: false });
      return;
    }

    if (target.hasAttribute('data-ws-newtab')) {
      ev.stopPropagation();
      const p = target.getAttribute('data-ws-newtab');
      if (!p) return;
      workspaceState.busy = true;
      renderWorkspaceSheet();
      await sendCommand({ type: 'setWorkspace', tabId: selectedTabId, path: p, openNewTab: true });
      return;
    }

    if (target.hasAttribute('data-ws-pin')) {
      ev.stopPropagation();
      const p = target.getAttribute('data-ws-pin');
      const nextPinned = target.getAttribute('data-ws-pinned') !== '1';
      await sendCommand({ type: 'pinWorkspace', tabId: selectedTabId, path: p, pinned: nextPinned });
      return;
    }

    if (target.hasAttribute('data-dir-open')) {
      const dir = target.getAttribute('data-dir-open') || '';
      requestDirectoryListing(dir);
      return;
    }

    if (target.hasAttribute('data-dir-mkdir')) {
      const name = window.prompt('输入要新建的文件夹名称：', '');
      if (!name || !name.trim()) return;
      workspaceState.busy = true;
      renderWorkspaceSheet();
      await sendCommand({
        type: 'createDirectory',
        tabId: selectedTabId,
        parentDir: workspaceState.browseDir || workspaceState.currentCwd || '',
        name: name.trim(),
      });
      return;
    }

    if (target.hasAttribute('data-files-open')) {
      const dir = target.getAttribute('data-files-open') || '';
      openFilesSheet(dir);
      return;
    }

    if (target.hasAttribute('data-files-download')) {
      const p = target.getAttribute('data-files-download') || '';
      const name = target.getAttribute('data-files-name') || '';
      if (p) downloadFileFromPc(p, name);
      return;
    }

    if (target.hasAttribute('data-files-attach')) {
      const p = target.getAttribute('data-files-attach') || '';
      const name = target.getAttribute('data-files-name') || p.split(/[\\/]/).pop() || 'file';
      if (p && !pendingAttachments.some((a) => a.fsPath === p)) {
        pendingAttachments.push({ fsPath: p, relativePath: p, fileName: name });
        renderAttachmentPreviews();
        updateComposerControls();
      }
      closeSheet();
      showToast(`已附加 ${name} 到对话`, 2000);
      return;
    }

    if (target.hasAttribute('data-files-upload')) {
      if (dirUploadInput) {
        dirUploadInput.value = '';
        dirUploadInput.click();
      }
      return;
    }

    if (target.hasAttribute('data-files-copy-dl')) {
      const u = target.getAttribute('data-files-copy-dl') || '';
      if (u) copyToClipboard(u, '已复制下载直链（5 分钟内有效）');
      return;
    }

    if (target.hasAttribute('data-open-transport')) {
      renderTransportSheet();
      return;
    }

    if (target.hasAttribute('data-switch-lan')) {
      const url = target.getAttribute('data-switch-lan');
      const label = target.getAttribute('data-switch-label') || '';
      if (url) navigateToEndpoint(url, true, label);
      return;
    }

    if (target.hasAttribute('data-switch-server')) {
      const url = target.getAttribute('data-switch-server');
      const isItemLan = target.getAttribute('data-switch-transport') === 'lan';
      const label = target.getAttribute('data-switch-label') || '';
      if (url) navigateToEndpoint(url, isItemLan, label);
      return;
    }

    if (target.hasAttribute('data-del-cached-server')) {
      ev.stopPropagation();
      const url = target.getAttribute('data-del-cached-server');
      if (url) {
        removeServerHistory(url);
        renderTransportSheet();
        showToast('已从服务器缓存移除', 1800);
      }
      return;
    }

    if (target.hasAttribute('data-native-picker')) {
      closeSheet();
      try { nativeBridge?.openServerPicker?.(); } catch (_) {}
      return;
    }

    if (target.hasAttribute('data-native-mode')) {
      const mode = target.getAttribute('data-native-mode');
      closeSheet();
      try { nativeBridge?.switchMode?.(mode); } catch (_) {}
      return;
    }

    if (target.hasAttribute('data-go-hub')) {
      closeSheet();
      showDevicesHub();
      return;
    }

    if (target.hasAttribute('data-attach-room')) {
      const rid = target.getAttribute('data-attach-room');
      closeSheet();
      showToast('正在切换设备…');
      await attachAccountRoom(rid, true);
      return;
    }

    if (target.hasAttribute('data-conn-refresh')) {
      closeSheet();
      if (isAccountSession() && (!session || waitingForAccountHost)) {
        await attachAccountRoom(account.preferredRoomId || '', true);
      } else {
        await sendCommand({ type: 'requestSnapshot', tabId: selectedTabId });
      }
      showToast('已同步最新状态');
      return;
    }

    if (target.hasAttribute('data-conn-server')) {
      closeSheet();
      try { nativeBridge?.openServerSettings(); } catch (_) {}
      return;
    }

    if (target.hasAttribute('data-conn-logout')) {
      leaveApp('', true);
    }
  });

  // Permission Tray clicks
  permTray.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('[data-perm-act]');
    if (!btn) return;
    const card = btn.closest('[data-req-id]');
    const requestId = card?.getAttribute('data-req-id');
    const act = btn.getAttribute('data-perm-act');
    const optionId = btn.getAttribute('data-opt');
    if (!requestId) return;

    await sendCommand({
      type: 'permissionDecision',
      tabId: selectedTabId,
      requestId,
      optionId,
      enableAutoMode: act === 'auto',
      cancelled: false,
    });
    showToast(act === 'deny' ? '已拒绝权限请求' : act === 'auto' ? '⚡ 已批准并开启 Auto 模式' : '✓ 已批准执行');
  });

  // Track details toggle states so streaming updates never fight user open/close choices
  messagesList.addEventListener('toggle', (ev) => {
    const det = ev.target;
    if (det && det.tagName === 'DETAILS' && det.hasAttribute('data-item-id')) {
      userDetailsToggles.set(det.getAttribute('data-item-id'), det.open);
    }
  }, true);

  // Message Stream Clicks (Copy code, Copy full msg, Lightbox, Code Snippet, Rewind, Fork, Error actions)
  messagesList.addEventListener('click', async (ev) => {
    const lbImg = ev.target.closest('[data-lightbox-src]');
    if (lbImg) {
      openLightbox(lbImg.getAttribute('data-lightbox-src'), lbImg.getAttribute('data-lightbox-cap') || '');
      return;
    }

    const directDl = ev.target.closest('[data-direct-download]');
    if (directDl) {
      ev.stopPropagation();
      downloadFileFromPc(
        directDl.getAttribute('data-direct-download') || '',
        directDl.getAttribute('data-download-name') || ''
      );
      return;
    }

    const codeLink = ev.target.closest('[data-open-snippet]');
    if (codeLink) {
      ev.stopPropagation();
      openFileSnippetSheet(
        codeLink.getAttribute('data-open-snippet'),
        Number(codeLink.getAttribute('data-line-start') || 0),
        Number(codeLink.getAttribute('data-line-end') || 0)
      );
      return;
    }

    const copyCodeBtn = ev.target.closest('[data-copy-code]');
    if (copyCodeBtn) {
      const code = copyCodeBtn.closest('pre')?.querySelector('code')?.textContent || '';
      copyToClipboard(code, '代码已复制');
      return;
    }

    const copyItemBtn = ev.target.closest('[data-copy-item]');
    if (copyItemBtn) {
      const itemId = copyItemBtn.getAttribute('data-copy-item');
      const item = (getCurrentTab()?.items || []).find((x) => x.id === itemId);
      if (item?.text) copyToClipboard(item.text, '已复制内容');
      return;
    }

    const rewindBtn = ev.target.closest('[data-rewind-turn]');
    if (rewindBtn) {
      const turnIdx = Number(rewindBtn.getAttribute('data-rewind-turn'));
      const itemId = rewindBtn.getAttribute('data-item-id');
      const item = (getCurrentTab()?.items || []).find((x) => x.id === itemId);
      await sendCommand({ type: 'rewindSession', tabId: selectedTabId, beforeUserTurn: turnIdx, draft: item?.text || '' });
      showToast(`↩ 正在回滚到第 ${turnIdx + 1} 轮提问…`);
      return;
    }

    const forkBtn = ev.target.closest('[data-fork-turn]');
    if (forkBtn) {
      const turnIdx = Number(forkBtn.getAttribute('data-fork-turn'));
      const itemId = forkBtn.getAttribute('data-item-id');
      const item = (getCurrentTab()?.items || []).find((x) => x.id === itemId);
      await sendCommand({ type: 'forkSession', tabId: selectedTabId, beforeUserTurn: turnIdx, draft: item?.text || '' });
      showToast('⑂ 正在分支到新标签页…');
      return;
    }

    if (ev.target.closest('[data-err-ip]')) {
      openNetDiagSheet(true);
      return;
    }
    if (ev.target.closest('[data-err-reconnect]')) {
      netDiagState.reconnecting = true;
      openNetDiagSheet(false);
      await sendCommand({ type: 'reconnectAgyNetwork', tabId: selectedTabId });
    }
  });

  streamScroll.addEventListener('scroll', () => {
    const gap = streamScroll.scrollHeight - streamScroll.scrollTop - streamScroll.clientHeight;
    stickToBottom = gap < 60;
    scrollBottomBtn.classList.toggle('hidden', stickToBottom);
    updatePinnedPromptBar();
  });

  scrollBottomBtn.addEventListener('click', () => {
    stickToBottom = true;
    streamScroll.scrollTop = streamScroll.scrollHeight;
    scrollBottomBtn.classList.add('hidden');
  });

  promptInput.addEventListener('input', () => {
    autoResizeInput();
    updateComposerControls();
    updateAutocomplete();
  });

  promptInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      const isTouch = 'ontouchstart' in window && navigator.maxTouchPoints > 0;
      if (!isTouch || ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        if (ev.altKey && getCurrentTab()?.isStreaming) {
          submitPrompt(uiPrefs.busySendMode === 'queue' ? 'steer' : 'queue');
        } else {
          submitPrompt('');
        }
      }
    }
  });

  sendOrStopBtn.addEventListener('click', () => submitPrompt(''));
  altBusyBtn.addEventListener('click', () => {
    submitPrompt(uiPrefs.busySendMode === 'queue' ? 'steer' : 'queue');
  });

  acPopup.addEventListener('click', (ev) => {
    const row = ev.target.closest('[data-ac-idx]');
    if (!row || !acState) return;
    const item = acState.items[Number(row.getAttribute('data-ac-idx'))];
    if (!item) return;
    const val = promptInput.value;
    if (acState.kind === 'slash') {
      const immediateCmds = new Set(['/model', '/effort', '/web', '/cli', '/usage', '/tokenpanel', '/tps', '/ip', '/net', '/mcp', '/storage', '/sync', '/pull', '/restart-bridge', '/fork', '/rewind', '/find', '/resume', '/thinking', '/steer', '/new', '/newtab']);
      if (immediateCmds.has(item.name)) {
        promptInput.value = '';
        closeAutocomplete();
        autoResizeInput();
        updateComposerControls();
        handleSlashShortcut(item.name);
        return;
      }
      const insert = `${item.name} `;
      promptInput.value = val.slice(0, acState.start) + insert + val.slice(acState.end);
    } else {
      // Real workspace file attachment + @mention
      if (!pendingAttachments.some((a) => (a.fsPath && a.fsPath === item.fsPath) || a.relativePath === item.relativePath)) {
        pendingAttachments.push({
          fsPath: item.fsPath || '',
          relativePath: item.relativePath || item.fileName || '',
          fileName: item.fileName || item.relativePath || 'file',
        });
        renderAttachmentPreviews();
      }
      const insert = `@${item.relativePath} `;
      promptInput.value = val.slice(0, acState.start) + insert + val.slice(acState.end);
    }
    closeAutocomplete();
    autoResizeInput();
    updateComposerControls();
    promptInput.focus();
  });

  attachPreviewBar.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-rm-att]');
    if (!btn) return;
    pendingAttachments.splice(Number(btn.getAttribute('data-rm-att')), 1);
    renderAttachmentPreviews();
    updateComposerControls();
  });

  imageFileInput.addEventListener('change', async () => {
    const files = Array.from(imageFileInput.files || []).slice(0, 4);
    for (const f of files) {
      if (f.size > MAX_ORIGINAL_IMAGE_BYTES) {
        showToast(`图片 ${f.name} 超过 16MB 限制`);
        continue;
      }
      const dataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => resolve('');
        reader.readAsDataURL(f);
      });
      const entry = buildOriginalImageEntry(f, dataUrl);
      if (entry) pendingImages.push(entry);
    }
    imageFileInput.value = '';
    renderImagePreviews();
    updateComposerControls();
  });

  if (anyFileInput) {
    anyFileInput.addEventListener('change', async () => {
      const files = Array.from(anyFileInput.files || []).slice(0, 6);
      anyFileInput.value = '';
      if (!files.length) return;
      if (session?.readOnly) {
        showToast('当前电脑端为仅查看模式，不允许上传文件');
        return;
      }
      for (const f of files) {
        if (f.type && f.type.startsWith('image/') && f.size <= MAX_ORIGINAL_IMAGE_BYTES) {
          const dataUrl = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => resolve('');
            reader.readAsDataURL(f);
          });
          const entry = buildOriginalImageEntry(f, dataUrl);
          if (entry) {
            pendingImages.push(entry);
            renderImagePreviews();
            updateComposerControls();
            continue;
          }
        }
        if (f.size > 150 * 1024 * 1024) {
          showToast(`文件 ${f.name} 超过 150MB 限制`);
          continue;
        }
        try {
          showToast(`⬆ 正在上传 ${f.name}…`, 15000);
          const res = await uploadFileToPc(f, {
            mode: 'chat',
            onProgress: (loaded, total) => {
              const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
              showToast(`⬆ 上传 ${f.name} (${pct}%)…`, 15000);
            },
          });
          if (!pendingAttachments.some((a) => a.fsPath === res.savedPath)) {
            pendingAttachments.push({
              fsPath: res.savedPath,
              relativePath: res.relativePath || res.savedPath,
              fileName: res.fileName || f.name,
            });
          }
          renderAttachmentPreviews();
          updateComposerControls();
          showToast(`✓ 已上传并附加 ${res.fileName || f.name}`, 2400);
        } catch (err) {
          showToast(`上传 ${f.name} 失败：${err?.message || err}`, 3600);
        }
      }
    });
  }

  if (dirUploadInput) {
    dirUploadInput.addEventListener('change', async () => {
      const files = Array.from(dirUploadInput.files || []).slice(0, 8);
      dirUploadInput.value = '';
      if (!files.length) return;
      filesState.uploading = true;
      filesState.error = '';
      filesState.readyLinkUrl = '';
      let okCount = 0;
      for (const f of files) {
        if (f.size > 150 * 1024 * 1024) {
          filesState.error = `文件 ${f.name} 超过 150MB 限制`;
          continue;
        }
        filesState.progressText = `⬆ 正在上传 ${f.name} 到当前目录…`;
        filesState.progressPct = 5;
        if (activeSheet === 'files') renderFilesSheet();
        try {
          await uploadFileToPc(f, {
            targetDir: filesState.dir || '',
            mode: 'save',
            onProgress: (loaded, total) => {
              const pct = total > 0 ? Math.round((loaded / total) * 100) : 0;
              filesState.progressPct = pct;
              filesState.progressText = `⬆ 正在上传 ${f.name}… ${formatBytes(loaded)} / ${formatBytes(total)} (${pct}%)`;
              if (activeSheet === 'files') renderFilesSheet();
            },
          });
          okCount += 1;
        } catch (err) {
          filesState.error = `上传 ${f.name} 失败：${err?.message || err}`;
        }
      }
      filesState.uploading = false;
      filesState.progressText = okCount > 0 ? `✅ 成功上传 ${okCount} 个文件到当前目录` : '';
      filesState.progressPct = okCount > 0 ? 100 : 0;
      if (activeSheet === 'files') openFilesSheet(filesState.dir || '');
      if (okCount > 0) showToast(`✓ 已上传 ${okCount} 个文件到电脑`, 2600);
    });
  }

  imagePreviewBar.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-rm-img]');
    if (btn) {
      pendingImages.splice(Number(btn.getAttribute('data-rm-img')), 1);
      renderImagePreviews();
      updateComposerControls();
      return;
    }
    const img = ev.target.closest('[data-preview-img]');
    if (img) {
      const idx = Number(img.getAttribute('data-preview-img'));
      const it = pendingImages[idx];
      if (it) openLightbox(`data:${it.mimeType};base64,${it.data}`, it.name);
    }
  });

  // ─── Dual-Mode Voice Input (Audio Record Direct to AI + Speech-to-Text) ───
  const VOICE_MODE_KEY = 'zerog_voice_mode_v1';
  const WebSpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  let voiceState = {
    active: false,
    mode: '', // 'audio' | 'stt'
    backend: '', // 'native-audio' | 'web-audio' | 'native-stt' | 'web-stt'
    startedAt: 0,
    mediaRecorder: null,
    mediaStream: null,
    audioCtx: null,
    analyser: null,
    rafId: 0,
    chunks: [],
    pendingAutoSend: false,
    recognition: null,
    sttBaseText: '',
    sttFinalText: '',
    sttCancelled: false,
  };

  function getPreferredVoiceMode() {
    try {
      const saved = localStorage.getItem(VOICE_MODE_KEY);
      if (saved === 'audio' || saved === 'stt') return saved;
    } catch (_) {}
    // Default: 'audio' on Android APK (works 100% on Chinese ROMs without Google Speech); 'stt' on desktop/web with SpeechRecognition
    if (nativeBridge && typeof nativeBridge.startAudioRecord === 'function') return 'audio';
    return WebSpeechRec ? 'stt' : 'audio';
  }

  function setPreferredVoiceMode(mode) {
    const m = mode === 'stt' ? 'stt' : 'audio';
    try { localStorage.setItem(VOICE_MODE_KEY, m); } catch (_) {}
    updateVoiceBtnTitle();
  }

  function updateVoiceBtnTitle() {
    if (!voiceBtn) return;
    const pref = getPreferredVoiceMode();
    voiceBtn.title = pref === 'stt'
      ? '语音转文字（点按开始 · 长按切到录音直发 AI）'
      : '录音直发 AI（点按开始 · 长按切到语音转文字）';
  }
  updateVoiceBtnTitle();

  function formatVoiceClock(ms) {
    const sec = Math.max(0, Math.floor((ms || 0) / 1000));
    const m = Math.floor(sec / 60);
    const s = String(sec % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function setVoiceWaveLevel(level) {
    if (!voiceWave) return;
    const bars = voiceWave.querySelectorAll('span');
    const lv = Math.max(0.08, Math.min(1, Number(level) || 0.1));
    const weights = [0.55, 0.9, 1.0, 0.85, 0.5];
    bars.forEach((b, i) => {
      const jitter = 0.78 + Math.random() * 0.42;
      const h = Math.round(4 + Math.min(1, lv * weights[i] * jitter) * 12);
      b.style.height = `${h}px`;
    });
  }

  function showVoiceBar(mode) {
    if (!voiceRecordBar) return;
    voiceRecordBar.classList.remove('hidden');
    voiceRecordBar.classList.toggle('is-stt', mode === 'stt');
    if (voiceBtn) voiceBtn.classList.add('is-recording');
    if (voiceRecLabel) voiceRecLabel.textContent = mode === 'stt' ? '听写中 0:00' : '录音中 0:00';
    if (voiceModeSwitchBtn) voiceModeSwitchBtn.textContent = mode === 'stt' ? '🔊 改录语音' : '⌨ 改转文字';
  }

  function hideVoiceBar() {
    voiceState.active = false;
    voiceState.mode = '';
    voiceState.backend = '';
    if (voiceState.rafId) {
      cancelAnimationFrame(voiceState.rafId);
      voiceState.rafId = 0;
    }
    if (voiceRecordBar) voiceRecordBar.classList.add('hidden');
    if (voiceBtn) voiceBtn.classList.remove('is-recording');
  }

  function cleanupWebAudioCapture() {
    if (voiceState.rafId) {
      cancelAnimationFrame(voiceState.rafId);
      voiceState.rafId = 0;
    }
    if (voiceState.audioCtx) {
      try { voiceState.audioCtx.close(); } catch (_) {}
      voiceState.audioCtx = null;
      voiceState.analyser = null;
    }
    if (voiceState.mediaStream) {
      try { voiceState.mediaStream.getTracks().forEach((t) => t.stop()); } catch (_) {}
      voiceState.mediaStream = null;
    }
    voiceState.mediaRecorder = null;
  }

  function appendSttTextToPrompt(text) {
    const clean = String(text || '').trim();
    if (!clean) return;
    const cur = promptInput.value || '';
    const sep = cur && !/[\s\n]$/.test(cur) ? ' ' : '';
    promptInput.value = cur + sep + clean;
    autoResizeInput();
    updateComposerControls();
    promptInput.focus();
  }

  function pushRecordedAudioClip({ name, mimeType, data, durationMs, sizeBytes, autoSend }) {
    if (!data) return;
    pendingImages.push({
      name: name || 'voice.m4a',
      mimeType: mimeType || 'audio/mp4',
      data,
      mediaKind: 'audio',
      durationMs: Number(durationMs || 0),
      sizeBytes: Number(sizeBytes || 0),
      thumbData: '',
      thumbMimeType: '',
    });
    renderImagePreviews();
    updateComposerControls();
    if (autoSend) {
      submitPrompt('');
    } else {
      showToast(`✓ 已录制 ${name || '语音'}（可试听或补充文字后发送）`, 2400);
    }
  }

  // Android Native Callbacks
  window.__zerogNativeVoiceState = (st) => {
    if (!st) return;
    if (st.state === 'recording') {
      voiceState.active = true;
      voiceState.mode = 'audio';
      voiceState.backend = 'native-audio';
      voiceState.startedAt = st.startedAt || Date.now();
      showVoiceBar('audio');
    } else if (st.state === 'error') {
      hideVoiceBar();
      showToast(st.error || '录音失败', 3800);
    } else {
      hideVoiceBar();
    }
  };

  window.__zerogNativeVoiceLevel = (level, elapsedMs) => {
    if (!voiceState.active || voiceState.backend !== 'native-audio') return;
    if (voiceRecLabel) voiceRecLabel.textContent = `录音中 ${formatVoiceClock(elapsedMs)}`;
    setVoiceWaveLevel(level);
  };

  window.__zerogNativeAudioResult = (res) => {
    hideVoiceBar();
    if (!res || !res.ok || !res.data) {
      if (res?.error) showToast(res.error, 3200);
      return;
    }
    pushRecordedAudioClip(res);
  };

  window.__zerogNativeSttResult = (res) => {
    hideVoiceBar();
    if (!res) return;
    if (res.ok && res.text) {
      appendSttTextToPrompt(res.text);
      showToast('✓ 语音已转文字', 1800);
    } else if (res.fallbackToAudio) {
      setPreferredVoiceMode('audio');
      showToast(res.error || '未检测到系统语音服务，已自动切换为录音直发 AI', 3400);
      startVoiceInput('audio');
    } else if (!res.cancelled && res.error) {
      showToast(res.error, 3000);
    }
  };

  async function startWebAudioRecord() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function' || typeof window.MediaRecorder === 'undefined') {
      const hint = nativeBridge
        ? '请更新到最新版 ZeroG Remote APK (v1.1.4+) 以启用原生麦克风录音'
        : '当前 HTTP 页面被浏览器禁止访问麦克风，请使用 ZeroG Remote 客户端或 HTTPS 打开';
      showToast(hint, 4200);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeCands = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
      const chosenMime = mimeCands.find((m) => MediaRecorder.isTypeSupported(m)) || '';
      const mr = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime, audioBitsPerSecond: 32000 }) : new MediaRecorder(stream);

      voiceState.active = true;
      voiceState.mode = 'audio';
      voiceState.backend = 'web-audio';
      voiceState.startedAt = Date.now();
      voiceState.mediaStream = stream;
      voiceState.mediaRecorder = mr;
      voiceState.chunks = [];
      voiceState.pendingAutoSend = false;

      mr.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) voiceState.chunks.push(ev.data);
      };
      mr.onstop = async () => {
        const chunks = voiceState.chunks.slice();
        const autoSend = voiceState.pendingAutoSend;
        const durationMs = Math.max(200, Date.now() - voiceState.startedAt);
        const rawMime = (mr.mimeType || chosenMime || 'audio/webm').split(';')[0];
        cleanupWebAudioCapture();
        hideVoiceBar();
        if (!chunks.length) return;
        const blob = new Blob(chunks, { type: rawMime });
        if (blob.size < 100) {
          showToast('录音时间太短，请重试', 2200);
          return;
        }
        const dataUrl = await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => resolve('');
          reader.readAsDataURL(blob);
        });
        const b64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
        const ext = rawMime.includes('mp4') ? 'm4a' : rawMime.includes('ogg') ? 'ogg' : 'webm';
        const sec = Math.max(1, Math.round(durationMs / 1000));
        pushRecordedAudioClip({
          name: `voice-${sec}s.${ext}`,
          mimeType: rawMime,
          data: b64,
          durationMs,
          sizeBytes: blob.size,
          autoSend,
        });
      };

      // Live amplitude waveform
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          const actx = new AC();
          const src = actx.createMediaStreamSource(stream);
          const analyser = actx.createAnalyser();
          analyser.fftSize = 256;
          src.connect(analyser);
          voiceState.audioCtx = actx;
          voiceState.analyser = analyser;
        }
      } catch (_) {}

      mr.start(250);
      showVoiceBar('audio');

      const dataArr = voiceState.analyser ? new Uint8Array(voiceState.analyser.frequencyBinCount) : null;
      const tick = () => {
        if (!voiceState.active || voiceState.backend !== 'web-audio') return;
        const elapsed = Date.now() - voiceState.startedAt;
        if (voiceRecLabel) voiceRecLabel.textContent = `录音中 ${formatVoiceClock(elapsed)}`;
        let lv = 0.2;
        if (voiceState.analyser && dataArr) {
          voiceState.analyser.getByteTimeDomainData(dataArr);
          let sum = 0;
          for (let i = 0; i < dataArr.length; i++) {
            const v = (dataArr[i] - 128) / 128;
            sum += v * v;
          }
          lv = Math.min(1, Math.sqrt(sum / dataArr.length) * 3.8);
        }
        setVoiceWaveLevel(lv);
        if (elapsed >= 180000) {
          stopVoiceInput(false);
          return;
        }
        voiceState.rafId = requestAnimationFrame(tick);
      };
      voiceState.rafId = requestAnimationFrame(tick);
    } catch (err) {
      cleanupWebAudioCapture();
      hideVoiceBar();
      showToast(`无法开启麦克风：${err?.message || err}`, 3600);
    }
  }

  function startWebSpeechToText() {
    if (!WebSpeechRec) {
      setPreferredVoiceMode('audio');
      showToast('当前浏览器不支持语音转文字，已切换为录音直发 AI', 3000);
      startVoiceInput('audio');
      return;
    }
    try {
      const rec = new WebSpeechRec();
      rec.lang = 'zh-CN';
      rec.continuous = true;
      rec.interimResults = true;

      voiceState.active = true;
      voiceState.mode = 'stt';
      voiceState.backend = 'web-stt';
      voiceState.startedAt = Date.now();
      voiceState.recognition = rec;
      voiceState.sttBaseText = promptInput.value || '';
      voiceState.sttFinalText = '';
      voiceState.sttCancelled = false;
      voiceState.pendingAutoSend = false;

      rec.onresult = (ev) => {
        let finalPart = '';
        let interimPart = '';
        for (let i = 0; i < ev.results.length; i++) {
          const r = ev.results[i];
          if (r.isFinal) finalPart += r[0].transcript;
          else interimPart += r[0].transcript;
        }
        voiceState.sttFinalText = finalPart;
        const spoken = (finalPart + interimPart).trim();
        const base = voiceState.sttBaseText;
        const sep = base && spoken && !/[\s\n]$/.test(base) ? ' ' : '';
        promptInput.value = base + sep + spoken;
        autoResizeInput();
        updateComposerControls();
        setVoiceWaveLevel(interimPart ? 0.75 : 0.35);
      };
      rec.onerror = (ev) => {
        const errCode = ev?.error || '';
        if (errCode === 'no-speech' || errCode === 'aborted') return;
        const wantFallback = errCode === 'service-not-allowed' || errCode === 'network' || errCode === 'not-allowed';
        voiceState.recognition = null;
        hideVoiceBar();
        if (wantFallback && errCode !== 'not-allowed') {
          showToast('浏览器语音转文字服务不可用，已切换为录音直发 AI', 3200);
          startVoiceInput('audio');
        } else {
          showToast(`语音识别失败：${errCode || '请检查麦克风权限'}`, 3200);
        }
      };
      rec.onend = () => {
        const autoSend = voiceState.pendingAutoSend;
        const cancelled = voiceState.sttCancelled;
        voiceState.recognition = null;
        if (cancelled) {
          promptInput.value = voiceState.sttBaseText;
          autoResizeInput();
          updateComposerControls();
        }
        hideVoiceBar();
        if (autoSend && !cancelled && promptInput.value.trim()) {
          submitPrompt('');
        }
      };

      rec.start();
      showVoiceBar('stt');

      const tick = () => {
        if (!voiceState.active || voiceState.backend !== 'web-stt') return;
        const elapsed = Date.now() - voiceState.startedAt;
        if (voiceRecLabel) voiceRecLabel.textContent = `听写中 ${formatVoiceClock(elapsed)}`;
        voiceState.rafId = requestAnimationFrame(tick);
      };
      voiceState.rafId = requestAnimationFrame(tick);
    } catch (err) {
      hideVoiceBar();
      showToast(`启动听写失败：${err?.message || err}`, 3000);
    }
  }

  function startVoiceInput(overrideMode = '') {
    if (session?.readOnly) {
      showToast('当前电脑端为仅查看模式，不允许发送语音');
      return;
    }
    if (voiceState.active) {
      stopVoiceInput(false);
      return;
    }
    const mode = (overrideMode === 'audio' || overrideMode === 'stt') ? overrideMode : getPreferredVoiceMode();
    if (mode === 'stt') {
      if (nativeBridge && typeof nativeBridge.startSpeechToText === 'function') {
        nativeBridge.startSpeechToText('zh-CN');
      } else {
        startWebSpeechToText();
      }
      return;
    }
    // mode === 'audio'
    if (nativeBridge && typeof nativeBridge.startAudioRecord === 'function') {
      nativeBridge.startAudioRecord();
    } else {
      startWebAudioRecord();
    }
  }

  function stopVoiceInput(autoSend = false) {
    if (!voiceState.active) return;
    if (voiceState.backend === 'native-audio') {
      try { nativeBridge?.stopAudioRecord(Boolean(autoSend)); } catch (_) { hideVoiceBar(); }
      return;
    }
    if (voiceState.backend === 'web-audio') {
      voiceState.pendingAutoSend = Boolean(autoSend);
      try {
        if (voiceState.mediaRecorder && voiceState.mediaRecorder.state !== 'inactive') {
          voiceState.mediaRecorder.stop();
        } else {
          cleanupWebAudioCapture();
          hideVoiceBar();
        }
      } catch (_) {
        cleanupWebAudioCapture();
        hideVoiceBar();
      }
      return;
    }
    if (voiceState.backend === 'web-stt') {
      voiceState.pendingAutoSend = Boolean(autoSend);
      voiceState.sttCancelled = false;
      try { voiceState.recognition?.stop(); } catch (_) { hideVoiceBar(); }
    }
  }

  function cancelVoiceInput() {
    if (!voiceState.active) return;
    if (voiceState.backend === 'native-audio') {
      try { nativeBridge?.cancelAudioRecord(); } catch (_) {}
      hideVoiceBar();
      return;
    }
    if (voiceState.backend === 'web-audio') {
      voiceState.chunks = [];
      voiceState.pendingAutoSend = false;
      try { voiceState.mediaRecorder?.stop(); } catch (_) {}
      cleanupWebAudioCapture();
      hideVoiceBar();
      return;
    }
    if (voiceState.backend === 'web-stt') {
      voiceState.sttCancelled = true;
      voiceState.pendingAutoSend = false;
      try { voiceState.recognition?.abort(); } catch (_) {}
      promptInput.value = voiceState.sttBaseText;
      autoResizeInput();
      updateComposerControls();
      hideVoiceBar();
    }
  }

  if (voiceBtn) {
    let lpTimer = null;
    let lpFired = false;
    const clearLp = () => {
      if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
    };
    const togglePrefMode = () => {
      const next = getPreferredVoiceMode() === 'stt' ? 'audio' : 'stt';
      setPreferredVoiceMode(next);
      vibrateAlert();
      showToast(next === 'stt' ? '已切换语音模式：⌨ 语音转文字' : '已切换语音模式：🔊 录音直发 AI', 2400);
    };
    voiceBtn.addEventListener('touchstart', () => {
      lpFired = false;
      clearLp();
      lpTimer = setTimeout(() => {
        lpFired = true;
        togglePrefMode();
      }, 480);
    }, { passive: true });
    voiceBtn.addEventListener('touchend', clearLp, { passive: true });
    voiceBtn.addEventListener('touchmove', clearLp, { passive: true });
    voiceBtn.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      lpFired = true;
      togglePrefMode();
    });
    voiceBtn.addEventListener('click', () => {
      if (lpFired) { lpFired = false; return; }
      startVoiceInput();
    });
  }

  if (voiceCancelBtn) voiceCancelBtn.addEventListener('click', () => cancelVoiceInput());
  if (voiceKeepBtn) voiceKeepBtn.addEventListener('click', () => stopVoiceInput(false));
  if (voiceSendNowBtn) voiceSendNowBtn.addEventListener('click', () => stopVoiceInput(true));
  if (voiceModeSwitchBtn) {
    voiceModeSwitchBtn.addEventListener('click', () => {
      const nextMode = voiceState.mode === 'stt' ? 'audio' : 'stt';
      cancelVoiceInput();
      setPreferredVoiceMode(nextMode);
      setTimeout(() => startVoiceInput(nextMode), 80);
    });
  }

  // ─── Boot Sequence (Dual-Mode LAN Direct & VPS Relay + DSH Hub) ───
  async function boot() {
    consumeUrlHandoffParams();
    try {
      const h = await apiGet('/api/health');
      serverTransport = (h.transport === 'lan' || h.service === 'zerog-lan-direct') ? 'lan' : 'vps';
      serverLanAddresses = Array.isArray(h.lanAddresses) ? h.lanAddresses : [];
      serverAuthCaps = {
        authRequired: Boolean(h.authRequired),
        supportsUsers: Boolean(h.supportsUsers),
        supportsKey: Boolean(h.supportsKey),
      };
      const curOrigin = window.location.origin;
      recordServerHistory({
        url: curOrigin,
        transport: serverTransport,
        label: serverTransport === 'lan' ? (h.deviceName || window.location.host) : 'VPS 中继',
        touch: true,
      });
      updateTransportUI();

      if (!serverAuthCaps.authRequired) setLoginMode('open');
      else if (serverAuthCaps.supportsUsers) setLoginMode('user');
      else if (serverAuthCaps.supportsKey) setLoginMode('key');
      else setLoginMode('user');
    } catch (_) {
      updateTransportUI();
      setLoginMode('user');
    }

    const storedAcct = loadStoredAccount();
    if (storedAcct && storedAcct.accountToken) {
      saveAccount(storedAcct);
      pairAutoStatus.textContent = serverTransport === 'lan'
        ? '正在通过局域网直连加载设备…'
        : `正在以账号 ${storedAcct.username} 加载设备列表…`;
      pairAutoStatus.classList.remove('hidden');
      try {
        const res = await apiGet('/api/client/account-rooms', storedAcct.accountToken);
        if (res.configuredVpsUrl) noteConfiguredVpsUrl(res.configuredVpsUrl);
        accountRooms = Array.isArray(res.rooms) ? res.rooms : [];
        reportDiscoveredLanCandidates();
        connectRoomsHubSse();
        const prefOnline = storedAcct.preferredRoomId
          ? accountRooms.find((r) => r.roomId === storedAcct.preferredRoomId && r.hostOnline)
          : null;
        if (prefOnline) {
          await attachAccountRoom(prefOnline.roomId, true);
        } else if (accountRooms.length === 1 && accountRooms[0].hostOnline) {
          await attachAccountRoom(accountRooms[0].roomId, true);
        } else {
          showDevicesHub();
        }
        return;
      } catch (err) {
        if (err.status === 401) {
          saveAccount(null);
          saveSession(null);
          // In open LAN mode, CLI restart rotates ephemeral secret — silently re-enter!
          if (serverTransport === 'lan' && !serverAuthCaps.authRequired) {
            const ok = await performKeyOrOpenLogin('', 'LAN Mobile');
            if (ok && accountRooms.length === 1 && accountRooms[0].hostOnline) {
              await attachAccountRoom(accountRooms[0].roomId, true);
            }
            return;
          }
          pairAutoStatus.classList.add('hidden');
          showPairError(err.message || '登录已过期，请重新输入账号密码登录。');
          return;
        }
        connectRoomsHubSse();
        showDevicesHub();
        return;
      }
    }

    // Zero-click auto-enter for Open LAN Direct mode
    if (serverTransport === 'lan' && !serverAuthCaps.authRequired) {
      pairAutoStatus.textContent = '已发现局域网 ZeroG CLI，正在直连…';
      pairAutoStatus.classList.remove('hidden');
      const ok = await performKeyOrOpenLogin('', 'LAN Mobile');
      if (ok && accountRooms.length === 1 && accountRooms[0].hostOnline) {
        await attachAccountRoom(accountRooms[0].roomId, true);
      }
      return;
    }

    pairAutoStatus.classList.add('hidden');
  }

  boot();
})();
