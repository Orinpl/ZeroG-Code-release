(function () {
  const STORAGE_KEY = 'zerog_remote_session_v1';
  const ACCOUNT_STORAGE_KEY = 'zerog_remote_account_v1';

  // ─── DOM Elements ───
  const pairView = document.getElementById('pairView');
  const pairAutoStatus = document.getElementById('pairAutoStatus');
  const tabAccountBtn = document.getElementById('tabAccountBtn');
  const tabPairBtn = document.getElementById('tabPairBtn');
  const accountLoginPane = document.getElementById('accountLoginPane');
  const pairCodePane = document.getElementById('pairCodePane');
  const accountLoginForm = document.getElementById('accountLoginForm');
  const accountUserInput = document.getElementById('accountUserInput');
  const accountPassInput = document.getElementById('accountPassInput');
  const accountDeviceLabelInput = document.getElementById('accountDeviceLabelInput');
  const accountSubmitBtn = document.getElementById('accountSubmitBtn');
  const pairCodeForm = document.getElementById('pairCodeForm');
  const pairCodeInput = document.getElementById('pairCodeInput');
  const deviceLabelInput = document.getElementById('deviceLabelInput');
  const pairSubmitBtn = document.getElementById('pairSubmitBtn');
  const pairLinkForm = document.getElementById('pairLinkForm');
  const pairLinkInput = document.getElementById('pairLinkInput');
  const pairError = document.getElementById('pairError');
  const nativeServerBar = document.getElementById('nativeServerBar');
  const nativeServerBtn = document.getElementById('nativeServerBtn');
  const nativeBridge = window.ZeroGNative || null;

  const appView = document.getElementById('appView');
  const tabSwitcherBtn = document.getElementById('tabSwitcherBtn');
  const connDot = document.getElementById('connDot');
  const headerTitle = document.getElementById('headerTitle');
  const headerSub = document.getElementById('headerSub');
  const globalPermBadge = document.getElementById('globalPermBadge');
  const newTabBtn = document.getElementById('newTabBtn');
  const connBtn = document.getElementById('connBtn');
  const offlineBanner = document.getElementById('offlineBanner');
  const readOnlyBanner = document.getElementById('readOnlyBanner');

  const streamScroll = document.getElementById('streamScroll');
  const emptyState = document.getElementById('emptyState');
  const emptySub = document.getElementById('emptySub');
  const messagesList = document.getElementById('messagesList');
  const planBanner = document.getElementById('planBanner');
  const workingRow = document.getElementById('workingRow');
  const workingText = document.getElementById('workingText');
  const workingTimer = document.getElementById('workingTimer');
  const scrollBottomBtn = document.getElementById('scrollBottomBtn');
  const permTray = document.getElementById('permTray');

  const acPopup = document.getElementById('acPopup');
  const imagePreviewBar = document.getElementById('imagePreviewBar');
  const modelChipBtn = document.getElementById('modelChipBtn');
  const modelChipLabel = document.getElementById('modelChipLabel');
  const modeChipBtn = document.getElementById('modeChipBtn');
  const modeDot = document.getElementById('modeDot');
  const modeChipLabel = document.getElementById('modeChipLabel');
  const usageChip = document.getElementById('usageChip');
  const imageFileInput = document.getElementById('imageFileInput');
  const promptInput = document.getElementById('promptInput');
  const steerBtn = document.getElementById('steerBtn');
  const sendOrStopBtn = document.getElementById('sendOrStopBtn');
  const sendIcon = document.getElementById('sendIcon');
  const stopIcon = document.getElementById('stopIcon');

  const toastEl = document.getElementById('toast');
  const sheetBackdrop = document.getElementById('sheetBackdrop');
  const sheetModal = document.getElementById('sheetModal');
  const sheetTitle = document.getElementById('sheetTitle');
  const sheetCloseBtn = document.getElementById('sheetCloseBtn');
  const sheetBody = document.getElementById('sheetBody');

  // ─── State ───
  let session = null; // { roomId, clientId, clientToken, deviceName, workspaceName, readOnly }
  let account = null; // { username, accountToken, label, preferredRoomId }
  let accountRooms = [];
  let waitingForAccountHost = false;
  let accountPollTimer = null;
  let eventSource = null;
  let lastSeq = 0;
  let hostOnline = false;
  let sseConnected = false;
  let reconnectTimer = null;
  let timerHandle = null;
  let toastTimer = null;
  let stickToBottom = true;

  let tabs = []; // summary list of desktop tabs
  let selectedTabId = '';
  let tabDataMap = new Map(); // tabId -> full tab state
  let pastSessions = [];
  let pastSessionsLoading = false;
  let pendingImages = []; // { name, mimeType, data }
  let acState = null; // { kind: 'file'|'slash', start, reqId, items }
  let acReqSeq = 0;
  let activeSheet = ''; // '' | 'tabs' | 'model' | 'mode' | 'conn'
  let tabsSheetSegment = 'open'; // 'open' | 'history'

  const MODE_DEFS = [
    { id: 'default', label: 'Ask', desc: '修改文件或执行命令前先弹窗确认' },
    { id: 'accept-edits', label: 'Accept edits', desc: '自动允许编辑工作区文件，命令仍需确认' },
    { id: 'plan', label: 'Plan', desc: '先规划对齐方案再动手执行' },
    { id: 'auto', label: '⚡ Auto', desc: '自动批准该标签页内所有工具调用' },
  ];

  const SLASH_COMMANDS = [
    { name: '/compact', desc: '压缩上下文并切入全新网页窗口' },
    { name: '/sync', desc: '把本地 CLI 轮次同步到网页会话' },
    { name: '/plan', desc: '先规划再执行任务' },
    { name: '/new', desc: '在当前标签页开启新对话' },
    { name: '/newtab', desc: '在电脑新建一个对话标签页' },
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

  function formatDuration(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
  }

  // ─── Lightweight Markdown Renderer (Safe, No innerHTML Injection) ───
  function renderInlineMd(raw) {
    let s = escHtml(raw);
    const codeSlots = [];
    s = s.replace(/`([^`\n]+)`/g, (_, code) => {
      const idx = codeSlots.length;
      codeSlots.push(`<code>${code}</code>`);
      return `\x00IC${idx}\x00`;
    });
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/\x00IC(\d+)\x00/g, (_, idx) => codeSlots[Number(idx)] || '');
    return s;
  }

  function renderMarkdown(text) {
    const src = String(text || '').replace(/\r\n/g, '\n');
    const fences = [];
    const replaced = src.replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
      const idx = fences.length;
      const safeLang = escHtml(lang || 'code');
      const safeCode = escHtml(code.replace(/\n$/, ''));
      fences.push(
        `<pre><div class="code-head"><span>${safeLang}</span><button type="button" class="code-copy-btn" data-copy-code="${idx}">Copy</button></div><code>${safeCode}</code></pre>`
      );
      return `\n\x00FENCE${idx}\x00\n`;
    });

    const lines = replaced.split('\n');
    const out = [];
    let para = [];
    const hrRe = /^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/;
    const parseListLine = (ln) => {
      if (!ln || hrRe.test(ln)) return null;
      const ul = ln.match(/^(\s*)[-*+]\s+(.*)$/);
      if (ul) {
        return { type: 'ul', indent: ul[1].replace(/\t/g, '    ').length, num: null, text: ul[2] };
      }
      const ol = ln.match(/^(\s*)(\d+)\.\s+(.*)$/);
      if (ol) {
        return { type: 'ol', indent: ol[1].replace(/\t/g, '    ').length, num: Number(ol[2]), text: ol[3] };
      }
      return null;
    };

    const flushPara = () => {
      if (!para.length) return;
      out.push(`<p>${para.map(renderInlineMd).join('<br/>')}</p>`);
      para = [];
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const fenceMatch = line.match(/^\x00FENCE(\d+)\x00$/);
      if (fenceMatch) {
        flushPara();
        out.push(fences[Number(fenceMatch[1])] || '');
        continue;
      }
      if (!line.trim()) {
        flushPara();
        continue;
      }
      if (hrRe.test(line)) {
        flushPara();
        out.push('<hr/>');
        continue;
      }
      const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
      if (hMatch) {
        flushPara();
        const lvl = hMatch[1].length;
        out.push(`<h${lvl}>${renderInlineMd(hMatch[2])}</h${lvl}>`);
        continue;
      }
      const bqMatch = line.match(/^>\s?(.*)$/);
      if (bqMatch) {
        flushPara();
        out.push(`<blockquote>${renderInlineMd(bqMatch[1])}</blockquote>`);
        continue;
      }
      const firstListItem = parseListLine(line);
      if (firstListItem) {
        flushPara();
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

        while (i + 1 < lines.length) {
          let nextIdx = i + 1;
          let ln = lines[nextIdx];
          let sawBlank = false;
          if (!ln.trim()) {
            let peek = nextIdx;
            while (peek < lines.length && !lines[peek].trim()) peek++;
            if (peek >= lines.length) break;
            const peekItem = parseListLine(lines[peek]);
            if (!peekItem) break;
            if (
              peekItem.type === 'ol' &&
              peekItem.num === 1 &&
              stack.length >= 1 &&
              peekItem.indent <= stack[0].indent &&
              stack[0].type === 'ol'
            ) {
              break;
            }
            nextIdx = peek;
            ln = lines[nextIdx];
            sawBlank = true;
          }

          const item = parseListLine(ln);
          if (item) {
            let top = stack[stack.length - 1];
            if (item.indent > top.indent) {
              openList(item);
              appendItem(item);
            } else {
              while (stack.length > 1 && item.indent <= stack[stack.length - 2].indent) {
                closeTopList();
              }
              top = stack[stack.length - 1];
              if (item.type !== top.type) {
                if (item.indent <= top.indent) closeTopList();
                openList(item);
                appendItem(item);
              } else {
                if (item.indent < top.indent && stack.length === 1) {
                  top.indent = item.indent;
                }
                appendItem(item);
              }
            }
            i = nextIdx;
            continue;
          }

          const leadIndent = (ln.match(/^(\s*)/)[1] || '').replace(/\t/g, '    ').length;
          const top = stack[stack.length - 1];
          if (
            !sawBlank &&
            leadIndent > top.indent &&
            !/^\x00FENCE\d+\x00$/.test(ln) &&
            !hrRe.test(ln) &&
            !/^\s*(#{1,4})\s+/.test(ln) &&
            !/^\s*>\s?/.test(ln)
          ) {
            listHtml += `<br/>${renderInlineMd(ln.trim())}`;
            i = nextIdx;
            continue;
          }
          break;
        }

        while (stack.length > 0) closeTopList();
        out.push(listHtml);
        continue;
      }
      para.push(line);
    }
    flushPara();
    return out.join('');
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

  function setLoginTab(mode) {
    const isAcct = mode === 'account';
    tabAccountBtn?.classList.toggle('active', isAcct);
    tabPairBtn?.classList.toggle('active', !isAcct);
    accountLoginPane?.classList.toggle('hidden', !isAcct);
    pairCodePane?.classList.toggle('hidden', isAcct);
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

  async function sendCommand(command) {
    if (!session) return;
    try {
      await apiPost(
        '/api/client/command',
        { roomId: session.roomId, command },
        session.clientToken
      );
    } catch (err) {
      if (err.status === 401 && account) {
        triggerAccountReattach();
        return;
      }
      showToast(`操作失败: ${err.message}`, 3400);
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
      if (account && (!session || waitingForAccountHost || !sseConnected)) {
        attachAccountRoom(account.preferredRoomId || '', true);
      }
    }, delayMs);
  }

  async function performAccountLogin(username, password, label) {
    showPairError('');
    if (accountSubmitBtn) accountSubmitBtn.disabled = true;
    try {
      const res = await apiPost('/api/client/account-login', { username, password, label: label || undefined });
      saveAccount({
        username: res.username,
        accountToken: res.accountToken,
        label: label || '',
        preferredRoomId: '',
      });
      accountRooms = Array.isArray(res.rooms) ? res.rooms : [];
      const ok = await attachAccountRoom('', false);
      return ok;
    } catch (err) {
      showPairError(err.message || '账号登录失败');
      return false;
    } finally {
      if (accountSubmitBtn) accountSubmitBtn.disabled = false;
    }
  }

  async function attachAccountRoom(targetRoomId = '', silent = false) {
    if (!account) return false;
    try {
      const res = await apiPost(
        '/api/client/attach-room',
        {
          roomId: targetRoomId || undefined,
          label: account.label || undefined,
          prevClientId: session?.clientId || undefined,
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
        tabs = [];
        selectedTabId = '';
        tabDataMap.clear();
        pairView.classList.add('hidden');
        appView.classList.remove('hidden');
        updateConnectionUI();
        renderCurrentTab();
        scheduleAccountPoll(3000);
        return true;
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
        readOnly: Boolean(res.readOnly),
      });
      hostOnline = Boolean(res.hostOnline);
      enterApp();
      return true;
    } catch (err) {
      if (err.status === 401) {
        saveAccount(null);
        leaveApp(err.message || '账号登录已失效，请重新输入账号密码登录。', true);
        return false;
      }
      if (!silent) {
        showPairError(err.message || '连接服务器失败');
      } else if (account) {
        waitingForAccountHost = true;
        sseConnected = false;
        hostOnline = false;
        pairView.classList.add('hidden');
        appView.classList.remove('hidden');
        updateConnectionUI();
        scheduleAccountPoll(3500);
      }
      return false;
    }
  }

  function triggerAccountReattach() {
    if (!account) return;
    disconnectSse();
    waitingForAccountHost = true;
    hostOnline = false;
    sseConnected = false;
    updateConnectionUI();
    attachAccountRoom(account.preferredRoomId || '', true);
  }

  async function performAuth(payload, silent = false) {
    showPairError('');
    if (!silent) pairSubmitBtn.disabled = true;
    try {
      const label = (deviceLabelInput.value || '').trim();
      const res = await apiPost('/api/client/auth', { ...payload, label: label || undefined });
      waitingForAccountHost = false;
      stopAccountPoll();
      saveSession({
        roomId: res.roomId,
        clientId: res.clientId,
        clientToken: res.clientToken,
        deviceName: res.deviceName || 'ZeroG Desktop',
        workspaceName: res.workspaceName || '',
        readOnly: Boolean(res.readOnly),
      });
      hostOnline = Boolean(res.hostOnline);
      enterApp();
      return true;
    } catch (err) {
      if (!silent) showPairError(err.message || '连接失败');
      return false;
    } finally {
      pairSubmitBtn.disabled = false;
    }
  }

  function enterApp() {
    pairView.classList.add('hidden');
    appView.classList.remove('hidden');
    updateConnectionUI();
    connectSse();
  }

  function leaveApp(reasonText = '', clearAccountToo = true) {
    disconnectSse();
    stopAccountPoll();
    waitingForAccountHost = false;
    saveSession(null);
    if (clearAccountToo) {
      saveAccount(null);
      accountRooms = [];
    }
    tabs = [];
    selectedTabId = '';
    tabDataMap.clear();
    closeSheet();
    appView.classList.add('hidden');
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
      // If signed in with a persistent account, survive Relay restarts & PC restarts automatically!
      if (account && (d.reason === 'relay_shutdown' || d.reason === 'host_timeout' || d.reason === 'host_stopped')) {
        showToast(d.reason === 'relay_shutdown' ? '中继服务器重启中，正在自动重连…' : '电脑端已断开，正在等待重新上线…', 3500);
        triggerAccountReattach();
        return;
      }
      const reasonMap = {
        host_stopped: '电脑端已关闭 Remote 远程控制。',
        token_rotated: '电脑端已重置配对密钥，请重新扫码或输入配对码。',
        kicked_by_host: '电脑端已断开此手机连接。',
        host_timeout: '电脑端离线超时，房间已关闭。',
        relay_shutdown: '中继服务器已重启，请重新连接。',
      };
      leaveApp(reasonMap[d.reason] || '连接已断开，请重新配对。', !account);
    });

    es.onerror = () => {
      sseConnected = false;
      updateConnectionUI();
      try { es.close(); } catch (_) {}
      eventSource = null;
      if (account) {
        // After a Relay restart the old clientToken is gone; re-attach seamlessly using accountToken!
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          if (account) attachAccountRoom(account.preferredRoomId || '', true);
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
      if (account && (!session || waitingForAccountHost)) {
        attachAccountRoom(account.preferredRoomId || '', true);
      } else if (session) {
        if (!eventSource || eventSource.readyState === EventSource.CLOSED) {
          if (account) attachAccountRoom(account.preferredRoomId || '', true);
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

  function applySnapshot(snap) {
    if (!snap || typeof snap !== 'object') return;
    if (typeof snap.readOnly === 'boolean' && session) {
      session.readOnly = snap.readOnly;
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
    if (!selectedTabId || !tabDataMap.has(selectedTabId)) {
      selectedTabId = snap.activeTabId || (tabs[0] && tabs[0].tabId) || '';
    }
    updateConnectionUI();
    renderCurrentTab();
    if (activeSheet === 'tabs') renderTabsSheet();
    if (activeSheet === 'model') renderModelSheet();
  }

  function applyLiveEvent(ev) {
    if (!ev || !ev.type) return;
    switch (ev.type) {
      case 'tabsSummary': {
        if (Array.isArray(ev.tabs)) tabs = ev.tabs;
        if (ev.activeTabId && (!selectedTabId || !tabs.some((t) => t.tabId === selectedTabId))) {
          selectedTabId = ev.activeTabId;
        }
        updateHeader();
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
          Object.assign(t, ev.patch);
          if (ev.tabId === selectedTabId) {
            updateHeader();
            updateComposerControls();
            updateWorkingRow();
          }
        }
        break;
      }

      case 'tabItemAppend': {
        const t = tabDataMap.get(ev.tabId);
        if (t && ev.item) {
          if (!Array.isArray(t.items)) t.items = [];
          t.items.push(ev.item);
          if (ev.tabId === selectedTabId) renderMessages(true);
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
          if (nativeBridge && typeof nativeBridge.vibrate === 'function') {
            try { nativeBridge.vibrate(); } catch (_) {}
          } else if (navigator.vibrate) {
            try { navigator.vibrate([120, 60, 120]); } catch (_) {}
          }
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

      case 'sessionsList': {
        pastSessions = Array.isArray(ev.sessions) ? ev.sessions : [];
        pastSessionsLoading = false;
        if (activeSheet === 'tabs' && tabsSheetSegment === 'history') renderTabsSheet();
        break;
      }

      case 'fileSearchResults': {
        if (acState && acState.kind === 'file' && acState.reqId === ev.requestId) {
          acState.items = (ev.items || []).slice(0, 12);
          renderAutocomplete();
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

  // ─── Rendering ───
  function updateConnectionUI() {
    if (!session && !account) return;
    const isOnline = sseConnected && hostOnline && !waitingForAccountHost;
    connDot.className = 'conn-dot ' + (isOnline ? 'online' : (sseConnected || waitingForAccountHost) ? 'reconnecting' : 'offline');
    offlineBanner.classList.toggle('hidden', isOnline);
    if (waitingForAccountHost && account) {
      offlineBanner.textContent = `已登录账号 ${account.username} · 等待电脑端 VS Code 上线（自动重连中…）`;
    } else if (!sseConnected) {
      offlineBanner.textContent = account
        ? '中继连接中断，正在通过固定账号自动重连…'
        : '与中继服务器连接中断，正在自动重连…';
    } else {
      offlineBanner.textContent = '电脑端 VS Code 暂时离线，等待恢复…';
    }
    readOnlyBanner.classList.toggle('hidden', !session?.readOnly);
    updateHeader();
    updateComposerControls();
  }

  function updateHeader() {
    const cur = getCurrentTab();
    const totalPerms = tabs.reduce((acc, t) => acc + (t.pendingPermCount || 0), 0);
    if (totalPerms > 0) {
      globalPermBadge.textContent = String(totalPerms);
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
    const dev = session?.deviceName || 'Desktop';
    const tabCountStr = tabs.length ? `${tabs.length} 个标签` : '点击 + 新建';
    headerSub.textContent = (account ? `[${account.username}] ` : '') + `${dev} · ${tabCountStr}`;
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

  function updateComposerControls() {
    const t = getCurrentTab();
    const readOnly = Boolean(session?.readOnly);
    modelChipLabel.textContent = getModelDisplay(t);
    const mode = t?.uiMode || 'accept-edits';
    const modeDef = MODE_DEFS.find((m) => m.id === mode) || MODE_DEFS[1];
    modeChipLabel.textContent = modeDef.label;
    modeDot.className = `mode-dot m-${modeDef.id}`;

    if (t?.webContextBudget?.percent >= 0) {
      usageChip.textContent = `Ctx ${Math.round(t.webContextBudget.percent)}%`;
      usageChip.classList.remove('hidden');
    } else if (t?.contextUsage?.size > 0) {
      const pct = Math.min(100, Math.round((t.contextUsage.used / t.contextUsage.size) * 100));
      usageChip.textContent = `Ctx ${pct}%`;
      usageChip.classList.remove('hidden');
    } else {
      usageChip.classList.add('hidden');
    }

    const streaming = Boolean(t?.isStreaming);
    const hasText = Boolean(promptInput.value.trim() || pendingImages.length);
    const showStop = streaming && !hasText;
    sendIcon.classList.toggle('hidden', showStop);
    stopIcon.classList.toggle('hidden', !showStop);
    sendOrStopBtn.classList.toggle('stop-mode', showStop);

    const canSteer = streaming && hasText && Boolean(t?.useWebBrain) && !readOnly;
    steerBtn.classList.toggle('hidden', !canSteer);

    promptInput.disabled = readOnly;
    sendOrStopBtn.disabled = readOnly;
    modelChipBtn.disabled = readOnly;
    modeChipBtn.disabled = readOnly;
    newTabBtn.disabled = readOnly;
  }

  function updateWorkingRow() {
    const t = getCurrentTab();
    if (timerHandle) {
      clearInterval(timerHandle);
      timerHandle = null;
    }
    if (!t || !t.isStreaming) {
      workingRow.classList.add('hidden');
      return;
    }
    workingRow.classList.remove('hidden');
    workingText.textContent = t.workingLabel || 'Working…';
    const tick = () => {
      if (!t.turnStartTime) {
        workingTimer.textContent = '';
        return;
      }
      workingTimer.textContent = formatDuration(Date.now() - t.turnStartTime);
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
    planBanner.classList.remove('hidden');
    planBanner.innerHTML =
      `<div style="font-weight:700;margin-bottom:5px;color:#bae6fd">📋 Plan</div>` +
      entries
        .map((e) => {
          const icon = e.status === 'completed' ? '✅' : e.status === 'in_progress' ? '⏳' : '○';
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
        const allowOpt = options.find((o) => o.kind?.startsWith('allow')) || options[0] || { optionId: 'allow', name: '允许' };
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

    // Track currently open details elements so streaming updates don't collapse user-expanded cards
    const openDetailsIds = new Set();
    messagesList.querySelectorAll('details[open][data-item-id]').forEach((el) => {
      openDetailsIds.add(el.getAttribute('data-item-id'));
    });

    const htmlParts = [];
    for (const item of items) {
      if (item.kind === 'user') {
        const chips = Array.isArray(item.attachments)
          ? item.attachments.map((a) => `<span class="file-chip">${escHtml(a.fileName || a.name || a.relativePath || 'file')}</span>`).join('')
          : '';
        const imgTag = item.imageCount > 0 ? `<span class="file-chip">🖼 ${item.imageCount} 张图片</span>` : '';
        const srcTag = item.source === 'remote' ? '📱 手机' : '💻 电脑';
        htmlParts.push(
          `<div class="msg-user">` +
            `<div class="msg-user-meta"><span>${srcTag}</span></div>` +
            (chips || imgTag ? `<div class="msg-user-chips">${chips}${imgTag}</div>` : '') +
            `<div class="msg-user-text">${escHtml(item.text || '')}</div>` +
          `</div>`
        );
      } else if (item.kind === 'thought') {
        const isOpen = openDetailsIds.has(item.id) ? ' open' : '';
        const len = (item.text || '').length;
        htmlParts.push(
          `<details class="thought-card" data-item-id="${escHtml(item.id)}"${isOpen}>` +
            `<summary><span>💭 思考过程</span><span style="margin-left:auto;font-size:11px">${len} 字</span></summary>` +
            `<div class="thought-body">${escHtml(item.text || '')}</div>` +
          `</details>`
        );
      } else if (item.kind === 'assistant') {
        htmlParts.push(`<div class="msg-assistant md">${renderMarkdown(item.text || '')}</div>`);
      } else if (item.kind === 'tool') {
        const isOpen = openDetailsIds.has(item.toolCallId) ? ' open' : '';
        const st = item.status || 'in_progress';
        const title = item.title || item.name || 'Tool';
        const detail = item.summary || '';
        htmlParts.push(
          `<details class="tool-card" data-item-id="${escHtml(item.toolCallId)}"${isOpen}>` +
            `<summary>` +
              `<span class="tool-status ${escHtml(st)}"></span>` +
              `<span class="tool-title">${escHtml(title)}</span>` +
              `<span style="font-size:11px">${escHtml(st)}</span>` +
            `</summary>` +
            (detail ? `<div class="tool-body">${escHtml(detail)}</div>` : '') +
          `</details>`
        );
      } else if (item.kind === 'compact') {
        htmlParts.push(`<div class="compact-card">🗜️ ${escHtml(item.text || '上下文已压缩并切入新窗口')}</div>`);
      } else if (item.kind === 'error') {
        htmlParts.push(`<div class="error-card">❌ ${escHtml(item.text || '')}</div>`);
      }
    }

    messagesList.innerHTML = htmlParts.join('');
    if (stickToBottom) {
      streamScroll.scrollTop = streamScroll.scrollHeight;
    }
  }

  function renderCurrentTab() {
    updateHeader();
    updateComposerControls();
    renderMessages(false);
    renderPlan();
    renderPermTray();
    updateWorkingRow();
  }

  // ─── Composer & Attachments ───
  function autoResizeInput() {
    promptInput.style.height = 'auto';
    promptInput.style.height = Math.min(120, Math.max(38, promptInput.scrollHeight)) + 'px';
  }

  function renderImagePreviews() {
    if (!pendingImages.length) {
      imagePreviewBar.classList.add('hidden');
      imagePreviewBar.innerHTML = '';
      return;
    }
    imagePreviewBar.classList.remove('hidden');
    imagePreviewBar.innerHTML = pendingImages
      .map(
        (img, i) =>
          `<div class="img-thumb">` +
            `<img src="data:${escHtml(img.mimeType)};base64,${img.data}" alt="${escHtml(img.name)}" />` +
            `<button type="button" data-rm-img="${i}">×</button>` +
          `</div>`
      )
      .join('');
  }

  async function submitPrompt(asSteer = false) {
    if (session?.readOnly) return;
    const raw = promptInput.value;
    const trimmed = raw.trim();
    const t = getCurrentTab();

    if (!trimmed && !pendingImages.length) {
      if (t?.isStreaming) {
        await sendCommand({ type: 'cancelPrompt', tabId: selectedTabId });
        showToast('已发送停止指令');
      }
      return;
    }

    // Handle quick local slash shortcuts
    if (!asSteer && trimmed === '/new') {
      promptInput.value = '';
      autoResizeInput();
      await sendCommand({ type: 'newConversation', tabId: selectedTabId });
      return;
    }
    if (!asSteer && trimmed === '/newtab') {
      promptInput.value = '';
      autoResizeInput();
      await sendCommand({ type: 'newTab' });
      return;
    }
    if (!asSteer && trimmed === '/sync') {
      promptInput.value = '';
      autoResizeInput();
      await sendCommand({ type: 'syncToWeb', tabId: selectedTabId });
      return;
    }
    if (!asSteer && trimmed.startsWith('/compact')) {
      const focus = trimmed.slice('/compact'.length).trim();
      promptInput.value = '';
      autoResizeInput();
      await sendCommand({ type: 'compactToNewWeb', tabId: selectedTabId, focus });
      return;
    }

    const imagesToSend = pendingImages.map((x) => ({ name: x.name, mimeType: x.mimeType, data: x.data }));
    promptInput.value = '';
    pendingImages = [];
    autoResizeInput();
    renderImagePreviews();
    closeAutocomplete();
    updateComposerControls();
    stickToBottom = true;

    if (asSteer) {
      await sendCommand({ type: 'steerPrompt', tabId: selectedTabId, text: trimmed });
      showToast('⚡ 已注入中途纠偏指令');
      return;
    }

    await sendCommand({
      type: 'sendPrompt',
      tabId: selectedTabId,
      text: trimmed,
      images: imagesToSend,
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

    // Slash command at beginning
    if (/^\/[a-zA-Z0-9_-]*$/.test(before)) {
      const q = before.toLowerCase();
      const matched = SLASH_COMMANDS.filter((c) => c.name.startsWith(q));
      acState = { kind: 'slash', start: 0, end: caret, items: matched };
      renderAutocomplete();
      return;
    }

    // @ file mention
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

  // ─── Bottom Sheets ───
  function openSheet(name, title) {
    activeSheet = name;
    sheetTitle.textContent = title;
    sheetBackdrop.classList.remove('hidden');
    sheetModal.classList.remove('hidden');
  }

  function closeSheet() {
    activeSheet = '';
    sheetBackdrop.classList.add('hidden');
    sheetModal.classList.add('hidden');
    sheetBody.innerHTML = '';
  }

  function renderTabsSheet() {
    openSheet('tabs', '桌面标签页与历史');
    const segHtml =
      `<div class="sheet-tabs">` +
        `<button type="button" class="sheet-tab-btn ${tabsSheetSegment === 'open' ? 'active' : ''}" data-seg="open">已打开 (${tabs.length})</button>` +
        `<button type="button" class="sheet-tab-btn ${tabsSheetSegment === 'history' ? 'active' : ''}" data-seg="history">历史对话</button>` +
      `</div>`;

    if (tabsSheetSegment === 'open') {
      const itemsHtml = tabs.length
        ? tabs
            .map((t) => {
              const isSel = t.tabId === selectedTabId;
              const statusBits = [];
              if (t.isStreaming) statusBits.push('🟢 运行中');
              if (t.pendingPermCount > 0) statusBits.push(`⚠ ${t.pendingPermCount} 待审批`);
              if (t.modelLabel) statusBits.push(t.modelLabel);
              if (t.uiMode) statusBits.push(t.uiMode);
              return `
                <div class="list-item ${isSel ? 'active' : ''}" data-pick-tab="${escHtml(t.tabId)}">
                  <div class="list-main">
                    <div class="list-title">${escHtml(t.title || 'New Conversation')}</div>
                    <div class="list-sub">${escHtml(statusBits.join(' · ') || t.cwd || '')}</div>
                  </div>
                  ${
                    !session?.readOnly
                      ? `<button type="button" class="secondary-btn" style="padding:5px 9px;font-size:12px" data-close-tab="${escHtml(t.tabId)}">关闭</button>`
                      : ''
                  }
                </div>`;
            })
            .join('')
        : `<div style="text-align:center;color:var(--muted);padding:18px 0">电脑端暂无打开的对话标签页</div>`;

      sheetBody.innerHTML =
        segHtml +
        itemsHtml +
        (!session?.readOnly
          ? `<button type="button" class="primary-btn" data-sheet-newtab>+ 在电脑新建标签页</button>`
          : '');
    } else {
      const listHtml = pastSessionsLoading
        ? `<div style="text-align:center;color:var(--muted);padding:20px 0">正在加载电脑历史记录…</div>`
        : pastSessions.length
        ? pastSessions
            .slice(0, 40)
            .map((s) => {
              const when = s.updatedAt ? new Date(s.updatedAt).toLocaleString() : '';
              return `
                <button type="button" class="list-item" data-load-sid="${escHtml(s.sessionId)}" data-load-title="${escHtml(s.title || '')}">
                  <div class="list-main">
                    <div class="list-title">${escHtml(s.title || 'Untitled Conversation')}</div>
                    <div class="list-sub">${escHtml(when)}${s.cwd ? ' · ' + escHtml(s.cwd) : ''}</div>
                  </div>
                </button>`;
            })
            .join('')
        : `<div style="text-align:center;color:var(--muted);padding:20px 0">暂无历史对话</div>`;

      sheetBody.innerHTML =
        segHtml +
        `<div style="display:flex;gap:8px;margin-bottom:4px">` +
          `<button type="button" class="secondary-btn" style="flex:1" data-reload-history="false">当前工作区</button>` +
          `<button type="button" class="secondary-btn" style="flex:1" data-reload-history="true">全部工作区</button>` +
        `</div>` +
        listHtml;
    }
  }

  function renderModelSheet() {
    const t = getCurrentTab();
    if (!t) return;
    openSheet('model', '切换模型与思考深度');
    const mOpt = (t.configOptions || []).find((c) => c.id === 'model');
    const eOpt = (t.configOptions || []).find((c) => c.id === 'thought_level');

    let html = '';
    if (eOpt && Array.isArray(eOpt.options) && eOpt.options.length) {
      html += `<div class="field-label">思考深度 (Effort)</div><div class="pill-row">`;
      for (const o of eOpt.options) {
        const active = o.value === eOpt.currentValue ? 'active' : '';
        html += `<button type="button" class="effort-pill ${active}" data-set-effort="${escHtml(o.value)}">${escHtml(o.name || o.value)}</button>`;
      }
      html += `</div>`;
    }

    if (mOpt && Array.isArray(mOpt.options) && mOpt.options.length) {
      html += `<div class="field-label" style="margin-top:8px">模型 (Model)</div>`;
      for (const o of mOpt.options) {
        const active = o.value === mOpt.currentValue ? 'active' : '';
        html += `
          <button type="button" class="list-item ${active}" data-set-model="${escHtml(o.value)}">
            <div class="list-main">
              <div class="list-title">${escHtml(o.name || o.value)}</div>
              ${o.description ? `<div class="list-sub">${escHtml(o.description)}</div>` : ''}
            </div>
            ${active ? '<span style="color:var(--accent)">✓</span>' : ''}
          </button>`;
      }
    } else {
      html += `<div style="color:var(--muted);padding:12px 0">当前会话暂无可切换模型列表</div>`;
    }
    sheetBody.innerHTML = html;
  }

  function renderModeSheet() {
    const t = getCurrentTab();
    const curMode = t?.uiMode || 'accept-edits';
    openSheet('mode', '权限与执行模式');
    sheetBody.innerHTML = MODE_DEFS.map((m) => {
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

  function renderConnSheet() {
    openSheet('conn', 'Remote 连接状态');
    const loginModeStr = account ? `固定账号 (${account.username})` : '扫码 / 配对码';
    let roomsHtml = '';
    if (account) {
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
      <button type="button" class="secondary-btn" style="margin-top:8px" data-conn-refresh>${account ? '刷新电脑列表与快照' : '刷新桌面状态快照'}</button>
      ${nativeBridge ? `<button type="button" class="secondary-btn" data-conn-server>⚙ 切换 VPS 中继服务器</button>` : ''}
      <button type="button" class="danger-btn" data-conn-logout>${account ? '退出账号登录' : '断开并退出配对'}</button>
    `;

    if (account) {
      apiGet('/api/client/account-rooms', account.accountToken)
        .then((res) => {
          if (Array.isArray(res.rooms)) {
            accountRooms = res.rooms;
            if (activeSheet === 'conn') {
              // Avoid infinite fetch loop: update rooms list only if count/online changed
              const curText = JSON.stringify(res.rooms.map((r) => [r.roomId, r.hostOnline]));
              if (sheetBody.dataset.roomsSig !== curText) {
                sheetBody.dataset.roomsSig = curText;
                renderConnSheet();
              }
            }
          }
        })
        .catch(() => {});
    }
  }

  // ─── Event Listeners ───
  if (tabAccountBtn) tabAccountBtn.addEventListener('click', () => setLoginTab('account'));
  if (tabPairBtn) tabPairBtn.addEventListener('click', () => setLoginTab('pair'));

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
  pairCodeInput.addEventListener('input', () => {
    const digits = pairCodeInput.value.replace(/[^0-9]/g, '').slice(0, 6);
    pairCodeInput.value = digits.length > 3 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : digits;
  });

  pairCodeForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const digits = pairCodeInput.value.replace(/[^0-9]/g, '');
    if (digits.length !== 6) {
      showPairError('请输入 6 位数字配对码');
      return;
    }
    performAuth({ pairCode: digits });
  });

  pairLinkForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const raw = pairLinkInput.value.trim();
    try {
      const u = new URL(raw);
      const r = u.searchParams.get('r') || u.searchParams.get('room');
      const t = u.searchParams.get('t') || u.searchParams.get('token');
      if (!r || !t) throw new Error('链接缺少房间或令牌参数');
      if (nativeBridge && u.origin !== window.location.origin && typeof nativeBridge.openPairingUrl === 'function') {
        nativeBridge.openPairingUrl(raw);
        return;
      }
      performAuth({ roomId: r, pairToken: t });
    } catch (err) {
      showPairError('配对链接格式无效：' + err.message);
    }
  });

  if (nativeBridge && nativeServerBar && nativeServerBtn) {
    nativeServerBar.classList.remove('hidden');
    try {
      const curUrl = nativeBridge.getServerUrl();
      if (curUrl) nativeServerBtn.textContent = `⚙ 切换服务器（${curUrl.replace(/^https?:\/\//, '')}）`;
    } catch (_) {}
    nativeServerBtn.addEventListener('click', () => {
      try { nativeBridge.openServerSettings(); } catch (_) {}
    });
  }

  window.__zerogHandleBack = () => {
    if (activeSheet) {
      closeSheet();
      return true;
    }
    if (acState) {
      closeAutocomplete();
      return true;
    }
    return false;
  };

  tabSwitcherBtn.addEventListener('click', () => {
    tabsSheetSegment = 'open';
    renderTabsSheet();
  });

  newTabBtn.addEventListener('click', async () => {
    if (session?.readOnly) return;
    await sendCommand({ type: 'newTab' });
    showToast('已在电脑端新建标签页');
  });

  connBtn.addEventListener('click', () => renderConnSheet());
  modelChipBtn.addEventListener('click', () => renderModelSheet());
  modeChipBtn.addEventListener('click', () => renderModeSheet());
  sheetCloseBtn.addEventListener('click', closeSheet);
  sheetBackdrop.addEventListener('click', closeSheet);

  sheetBody.addEventListener('click', async (ev) => {
    const target = ev.target.closest('[data-seg],[data-pick-tab],[data-close-tab],[data-sheet-newtab],[data-reload-history],[data-load-sid],[data-set-model],[data-set-effort],[data-set-mode],[data-attach-room],[data-conn-refresh],[data-conn-server],[data-conn-logout]');
    if (!target) return;

    if (target.hasAttribute('data-seg')) {
      tabsSheetSegment = target.getAttribute('data-seg');
      if (tabsSheetSegment === 'history' && !pastSessions.length) {
        pastSessionsLoading = true;
        sendCommand({ type: 'listSessions', tabId: selectedTabId, allWorkspaces: false });
      }
      renderTabsSheet();
      return;
    }

    if (target.hasAttribute('data-close-tab')) {
      ev.stopPropagation();
      const tid = target.getAttribute('data-close-tab');
      await sendCommand({ type: 'closeTab', tabId: tid });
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
      pastSessionsLoading = true;
      renderTabsSheet();
      await sendCommand({
        type: 'listSessions',
        tabId: selectedTabId,
        allWorkspaces: target.getAttribute('data-reload-history') === 'true',
      });
      return;
    }

    if (target.hasAttribute('data-load-sid')) {
      const sid = target.getAttribute('data-load-sid');
      const title = target.getAttribute('data-load-title') || '';
      closeSheet();
      await sendCommand({ type: 'loadSession', tabId: selectedTabId, sessionId: sid, title });
      showToast('正在电脑端加载历史会话…');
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

    if (target.hasAttribute('data-attach-room')) {
      const rid = target.getAttribute('data-attach-room');
      closeSheet();
      showToast('正在切换电脑…');
      await attachAccountRoom(rid, true);
      return;
    }

    if (target.hasAttribute('data-conn-refresh')) {
      closeSheet();
      if (account && (!session || waitingForAccountHost)) {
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

  messagesList.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-copy-code]');
    if (!btn) return;
    const pre = btn.closest('pre');
    const code = pre?.querySelector('code')?.textContent || '';
    if (!code) return;
    if (nativeBridge && typeof nativeBridge.copyText === 'function') {
      try { nativeBridge.copyText(code); return; } catch (_) {}
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(code).then(() => showToast('代码已复制')).catch(() => {});
      return;
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = code;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('代码已复制');
    } catch (_) {}
  });

  streamScroll.addEventListener('scroll', () => {
    const gap = streamScroll.scrollHeight - streamScroll.scrollTop - streamScroll.clientHeight;
    stickToBottom = gap < 60;
    scrollBottomBtn.classList.toggle('hidden', stickToBottom);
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
      // On desktop browsers allow Enter to send; on touch devices keep newline unless ctrl/meta+Enter?
      // Users expect Enter to send when using mobile keyboard's Send/Go, or button click.
      const isTouch = 'ontouchstart' in window && navigator.maxTouchPoints > 0;
      if (!isTouch || ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        submitPrompt(false);
      }
    }
  });

  sendOrStopBtn.addEventListener('click', () => submitPrompt(false));
  steerBtn.addEventListener('click', () => submitPrompt(true));

  acPopup.addEventListener('click', (ev) => {
    const row = ev.target.closest('[data-ac-idx]');
    if (!row || !acState) return;
    const item = acState.items[Number(row.getAttribute('data-ac-idx'))];
    if (!item) return;
    const val = promptInput.value;
    const insert = acState.kind === 'slash' ? `${item.name} ` : `@${item.relativePath} `;
    promptInput.value = val.slice(0, acState.start) + insert + val.slice(acState.end);
    closeAutocomplete();
    autoResizeInput();
    updateComposerControls();
    promptInput.focus();
  });

  imageFileInput.addEventListener('change', async () => {
    const files = Array.from(imageFileInput.files || []).slice(0, 4);
    for (const f of files) {
      if (f.size > 4 * 1024 * 1024) {
        showToast(`图片 ${f.name} 超过 4MB 限制`);
        continue;
      }
      const dataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => resolve('');
        reader.readAsDataURL(f);
      });
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
      if (base64) {
        pendingImages.push({ name: f.name, mimeType: f.type || 'image/png', data: base64 });
      }
    }
    imageFileInput.value = '';
    renderImagePreviews();
    updateComposerControls();
  });

  imagePreviewBar.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-rm-img]');
    if (!btn) return;
    pendingImages.splice(Number(btn.getAttribute('data-rm-img')), 1);
    renderImagePreviews();
    updateComposerControls();
  });

  // ─── Boot Sequence ───
  async function boot() {
    // Detect whether server has multi-user accounts enabled to pick best default tab
    try {
      const h = await apiGet('/api/health');
      setLoginTab(h.supportsUsers ? 'account' : 'pair');
    } catch (_) {
      setLoginTab('account');
    }

    const params = new URLSearchParams(window.location.search);
    const qrRoom = params.get('r') || params.get('room');
    const qrToken = params.get('t') || params.get('token');

    if (qrRoom && qrToken) {
      // Immediately scrub sensitive pair token from address bar & history
      try { window.history.replaceState({}, '', '/'); } catch (_) {}
      pairAutoStatus.textContent = '正在通过二维码安全配对到电脑…';
      pairAutoStatus.classList.remove('hidden');
      const ok = await performAuth({ roomId: qrRoom, pairToken: qrToken }, false);
      if (!ok) pairAutoStatus.classList.add('hidden');
      return;
    }

    // 1. Prefer persistent Account Login (survives VPS Relay & PC restarts automatically!)
    const storedAcct = loadStoredAccount();
    if (storedAcct) {
      saveAccount(storedAcct);
      pairAutoStatus.textContent = `正在以账号 ${storedAcct.username} 自动连接电脑…`;
      pairAutoStatus.classList.remove('hidden');
      const ok = await attachAccountRoom(storedAcct.preferredRoomId || '', true);
      if (ok) return;
      pairAutoStatus.classList.add('hidden');
    }

    // 2. Fallback to previous QR/pairCode session
    const stored = loadStoredSession();
    if (stored) {
      pairAutoStatus.textContent = `正在恢复连接到 ${stored.deviceName || '电脑'}…`;
      pairAutoStatus.classList.remove('hidden');
      const ok = await performAuth(
        { roomId: stored.roomId, clientToken: stored.clientToken },
        true
      );
      if (!ok) {
        saveSession(null);
        pairAutoStatus.classList.add('hidden');
      }
    }
  }

  boot();
})();
