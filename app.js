/* 微聊 (WeiLiao Web PWA) — 作者: f */
(() => {
  'use strict';

  const DEFAULT_SUPABASE_URL = 'https://reahqvycdpskjneqksmb.supabase.co';
  const DEFAULT_SUPABASE_KEY = 'sb_publishable_iUxD0yDVp8fs7X6Z9knHkQ_P0eGLVfd';
  const MAX_VIDEO_BYTES = 45 * 1024 * 1024;
  const MAX_IMAGE_DIM = 1600;

  const KEYS = {
    url: 'wl_supabase_url',
    key: 'wl_supabase_key',
    session: 'wl_session',
    lastRead: 'wl_last_read_',
    iosTipDismissed: 'wl_ios_tip_dismissed'
  };

  const state = {
    isRegister: false,
    tab: 0,
    view: 'auth',
    session: loadSession(),
    currentUser: null,
    friends: [],
    pendingRequests: [],
    conversations: [],
    searchResults: [],
    activePeer: null,
    activeMessages: [],
    voiceMode: false,
    drawerOpen: false,
    playingMsgId: null,
    uploading: false,
    ws: null,
    hbTimer: null,
    pollTimer: null,
    reconnectTimer: null,
    reconnectAttempt: 0,
    mediaRecorder: null,
    recordStream: null,
    recordChunks: [],
    recordStartMs: 0,
    recordTimer: null,
    recordPointerId: null,
    recordStartY: 0,
    recordCancel: false,
    recordMime: 'audio/mp4'
  };

  const sharedAudio = new Audio();
  sharedAudio.playsInline = true;
  sharedAudio.addEventListener('ended', () => {
    state.playingMsgId = null;
    renderChatMessages();
  });
  sharedAudio.addEventListener('error', () => {
    state.playingMsgId = null;
    renderChatMessages();
  });

  // ---------- Helpers ----------
  const $ = (id) => document.getElementById(id);

  function getConfig() {
    const url = (localStorage.getItem(KEYS.url) || DEFAULT_SUPABASE_URL).trim().replace(/\/+$/, '');
    const key = (localStorage.getItem(KEYS.key) || DEFAULT_SUPABASE_KEY).trim();
    return { url, key };
  }

  function loadSession() {
    try {
      const raw = localStorage.getItem(KEYS.session);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      return obj && obj.access_token && obj.refresh_token && obj.user_id ? obj : null;
    } catch {
      return null;
    }
  }

  function saveSession(s) {
    state.session = s;
    localStorage.setItem(KEYS.session, JSON.stringify(s));
  }

  function clearSession() {
    state.session = null;
    localStorage.removeItem(KEYS.session);
  }

  function getLastRead(peerId) {
    return Number(localStorage.getItem(KEYS.lastRead + peerId) || 0);
  }

  function setLastRead(peerId, ms) {
    const cur = getLastRead(peerId);
    if (ms >= cur) localStorage.setItem(KEYS.lastRead + peerId, String(Math.floor(ms)));
  }

  let toastTimer = null;
  function showToast(msg, ms = 2400) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function makeUuid() {
    if (crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function displayName(profile) {
    if (!profile) return '微聊用户';
    return (profile.nickname || profile.wechat_id || (profile.email || '').split('@')[0] || '微聊用户').trim();
  }

  function avatarLetter(profile) {
    const name = displayName(profile);
    return name ? name[0].toUpperCase() : '微';
  }

  function parseIso(iso) {
    if (!iso) return 0;
    const t = Date.parse(iso);
    return Number.isNaN(t) ? 0 : t;
  }

  function isSameDay(a, b) {
    return a.getFullYear() === b.getFullYear() &&
      a.getMonth() === b.getMonth() &&
      a.getDate() === b.getDate();
  }

  function formatTimeShort(iso) {
    const ms = parseIso(iso);
    if (!ms) return '';
    const d = new Date(ms);
    const now = new Date();
    const y = new Date(now);
    y.setDate(now.getDate() - 1);
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (isSameDay(d, now)) return hm;
    if (isSameDay(d, y)) return '昨天';
    if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()}`;
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  }

  function formatDivider(iso) {
    const ms = parseIso(iso);
    if (!ms) return '';
    const d = new Date(ms);
    const now = new Date();
    const y = new Date(now);
    y.setDate(now.getDate() - 1);
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    if (isSameDay(d, now)) return hm;
    if (isSameDay(d, y)) return `昨天 ${hm}`;
    if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function previewText(msg) {
    if (!msg) return '已添加为好友，发条消息打个招呼吧';
    if (msg.msg_type === 'image') return '[图片]';
    if (msg.msg_type === 'video') return '[视频]';
    if (msg.msg_type === 'voice') return msg.duration_sec > 0 ? `[语音 ${msg.duration_sec}"]` : '[语音]';
    return msg.content || '';
  }

  function localizeAuthError(msg) {
    const lower = String(msg || '').toLowerCase();
    if (lower.includes('invalid login credentials')) return '邮箱或密码不正确';
    if (lower.includes('user already registered')) return '该邮箱已注册，请直接登录';
    if (lower.includes('email not confirmed')) return '邮箱尚未验证';
    if (lower.includes('password should be at least')) return '密码至少需要 6 位';
    if (lower.includes('rate limit')) return '请求太频繁，请稍后再试';
    return msg || '操作失败';
  }

  // ---------- Supabase API ----------
  async function extractError(resp, fallback) {
    try {
      const txt = await resp.text();
      if (!txt) return fallback;
      const obj = JSON.parse(txt);
      return obj.msg || obj.message || obj.error_description || obj.error || fallback;
    } catch {
      return fallback;
    }
  }

  async function refreshToken() {
    if (!state.session) throw new Error('尚未登录');
    const cfg = getConfig();
    const resp = await fetch(`${cfg.url}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: cfg.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: state.session.refresh_token })
    });
    if (!resp.ok) {
      logout();
      throw new Error('登录已过期，请重新登录');
    }
    const obj = await resp.json();
    const s = {
      access_token: obj.access_token,
      refresh_token: obj.refresh_token,
      user_id: obj.user.id,
      email: obj.user.email || state.session.email
    };
    saveSession(s);
    return s;
  }

  async function authedFetch(path, options = {}, retry = true) {
    const cfg = getConfig();
    if (!state.session) throw new Error('尚未登录');
    const headers = Object.assign(
      {
        apikey: cfg.key,
        Authorization: `Bearer ${state.session.access_token}`
      },
      options.headers || {}
    );
    const resp = await fetch(`${cfg.url}${path}`, Object.assign({}, options, { headers }));
    if (resp.status === 401 && retry) {
      await refreshToken();
      return authedFetch(path, options, false);
    }
    if (!resp.ok) {
      const errMsg = await extractError(resp, `请求失败 (${resp.status})`);
      throw new Error(errMsg);
    }
    return resp;
  }

  async function signIn(email, password) {
    const cfg = getConfig();
    const resp = await fetch(`${cfg.url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: cfg.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim(), password })
    });
    if (!resp.ok) {
      throw new Error(localizeAuthError(await extractError(resp, '登录失败')));
    }
    const obj = await resp.json();
    saveSession({
      access_token: obj.access_token,
      refresh_token: obj.refresh_token,
      user_id: obj.user.id,
      email: obj.user.email || email.trim()
    });
  }

  async function signUp(nickname, wechatId, email, password) {
    const cfg = getConfig();
    const data = { nickname: nickname.trim() };
    if (wechatId.trim()) data.wechat_id = wechatId.trim().toLowerCase();
    const resp = await fetch(`${cfg.url}/auth/v1/signup`, {
      method: 'POST',
      headers: { apikey: cfg.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim(), password, data })
    });
    if (!resp.ok) {
      throw new Error(localizeAuthError(await extractError(resp, '注册失败')));
    }
    const obj = await resp.json();
    if (!obj.access_token) {
      throw new Error('注册成功，请前往邮箱确认后再登录');
    }
    saveSession({
      access_token: obj.access_token,
      refresh_token: obj.refresh_token,
      user_id: obj.user.id,
      email: obj.user.email || email.trim()
    });
  }

  async function ensureProfile(fallbackNick = '', fallbackWechat = '') {
    const uid = state.session.user_id;
    const resp = await authedFetch(`/rest/v1/profiles?id=eq.${encodeURIComponent(uid)}&select=*`);
    const rows = await resp.json();
    if (rows.length > 0) return rows[0];
    const safeNick = (fallbackNick || state.session.email.split('@')[0] || '新用户').trim();
    const safeWx = (fallbackWechat || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '') || `wx_${uid.replace(/-/g, '').slice(0, 8)}`;
    const insertResp = await authedFetch('/rest/v1/profiles', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Prefer: 'return=representation,resolution=merge-duplicates'
      },
      body: JSON.stringify({
        id: uid,
        wechat_id: safeWx,
        nickname: safeNick,
        email: state.session.email,
        avatar_color: '#07C160'
      })
    });
    const created = await insertResp.json();
    return created[0] || { id: uid, wechat_id: safeWx, nickname: safeNick, email: state.session.email, avatar_color: '#07C160' };
  }

  async function getProfilesByIds(ids) {
    const uniq = Array.from(new Set(ids.filter(Boolean)));
    if (uniq.length === 0) return {};
    const resp = await authedFetch(`/rest/v1/profiles?id=in.(${uniq.join(',')})&select=*`);
    const arr = await resp.json();
    const map = {};
    arr.forEach((p) => { map[p.id] = p; });
    return map;
  }

  async function searchProfiles(query) {
    const q = query.trim().replace(/[,()]/g, '');
    if (!q) return [];
    const uid = state.session.user_id;
    const filter = encodeURIComponent(`(wechat_id.ilike.*${q}*,nickname.ilike.*${q}*)`);
    const resp = await authedFetch(`/rest/v1/profiles?or=${filter}&id=neq.${encodeURIComponent(uid)}&select=*&limit=20`);
    return resp.json();
  }

  async function getFriendships() {
    const uid = state.session.user_id;
    const filter = encodeURIComponent(`(requester_id.eq.${uid},addressee_id.eq.${uid})`);
    const resp = await authedFetch(`/rest/v1/friendships?or=${filter}&select=*&order=updated_at.desc`);
    return resp.json();
  }

  async function sendFriendRequest(targetId, greeting) {
    const myId = state.session.user_id;
    if (myId === targetId) throw new Error('不能添加自己为好友');
    const all = await getFriendships();
    const existing = all.find(
      (f) => (f.requester_id === myId && f.addressee_id === targetId) ||
             (f.requester_id === targetId && f.addressee_id === myId)
    );
    if (existing) {
      if (existing.status === 'accepted') return '你们已经是好友了';
      if (existing.status === 'pending' && existing.requester_id === myId) return '已发送过好友申请，等待对方确认';
      if (existing.status === 'pending' && existing.addressee_id === myId) {
        await respondFriendRequest(existing.id, true);
        return '对方已申请加你，已自动同意并成为好友';
      }
      if (existing.status === 'rejected') {
        await authedFetch(`/rest/v1/friendships?id=eq.${encodeURIComponent(existing.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: 'pending',
            greeting: greeting.trim(),
            requester_id: myId,
            addressee_id: targetId
          })
        });
        return '好友申请已重新发送';
      }
    }
    await authedFetch('/rest/v1/friendships', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requester_id: myId,
        addressee_id: targetId,
        status: 'pending',
        greeting: greeting.trim() || '你好，我想加你为好友'
      })
    });
    return '好友申请已发送';
  }

  async function respondFriendRequest(friendshipId, accept) {
    await authedFetch(`/rest/v1/friendships?id=eq.${encodeURIComponent(friendshipId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: accept ? 'accepted' : 'rejected' })
    });
  }

  async function getAllUserMessages() {
    const uid = state.session.user_id;
    const filter = encodeURIComponent(`(sender_id.eq.${uid},receiver_id.eq.${uid})`);
    const resp = await authedFetch(`/rest/v1/messages?or=${filter}&select=*&order=created_at.desc&limit=300`);
    return resp.json();
  }

  async function getConversationMessages(peerId) {
    const myId = state.session.user_id;
    const filter = encodeURIComponent(`(and(sender_id.eq.${myId},receiver_id.eq.${peerId}),and(sender_id.eq.${peerId},receiver_id.eq.${myId}))`);
    const resp = await authedFetch(`/rest/v1/messages?or=${filter}&select=*&order=created_at.asc&limit=200`);
    return resp.json();
  }

  async function sendMessage(payload) {
    const resp = await authedFetch('/rest/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Prefer: 'return=representation'
      },
      body: JSON.stringify(payload)
    });
    const arr = await resp.json();
    return arr[0];
  }

  async function uploadFile(fileName, blob, mimeType) {
    const cfg = getConfig();
    const uid = state.session.user_id;
    const path = `${uid}/${fileName}`;
    await authedFetch(`/storage/v1/object/chat-media/${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': mimeType || 'application/octet-stream',
        'x-upsert': 'true'
      },
      body: blob
    });
    return `${cfg.url}/storage/v1/object/public/chat-media/${path}`;
  }

  // ---------- Realtime WebSocket + Polling ----------
  function startSync() {
    stopSync();
    connectRealtime();
    schedulePoll();
  }

  function stopSync() {
    clearTimeout(state.pollTimer);
    clearTimeout(state.reconnectTimer);
    clearInterval(state.hbTimer);
    if (state.ws) {
      try { state.ws.close(); } catch {}
      state.ws = null;
    }
  }

  function schedulePoll() {
    clearTimeout(state.pollTimer);
    if (!state.session) return;
    const ms = state.activePeer ? 3000 : 6000;
    state.pollTimer = setTimeout(async () => {
      if (!state.session) return;
      await refreshAll(true);
      if (state.activePeer) await refreshActiveChat(true);
      schedulePoll();
    }, ms);
  }

  function connectRealtime() {
    if (!state.session) return;
    const cfg = getConfig();
    const wsBase = cfg.url.replace(/^https:\/\//, 'wss://').replace(/^http:\/\//, 'ws://');
    const url = `${wsBase}/realtime/v1/websocket?apikey=${encodeURIComponent(cfg.key)}&vsn=1.0.0`;
    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      return;
    }
    state.ws = ws;
    let ref = 1;

    ws.onopen = () => {
      state.reconnectAttempt = 0;
      const join = {
        topic: 'realtime:public:chat_sync',
        event: 'phx_join',
        payload: {
          config: {
            broadcast: { self: false },
            presence: { key: '' },
            postgres_changes: [
              { event: 'INSERT', schema: 'public', table: 'messages' },
              { event: '*', schema: 'public', table: 'friendships' }
            ]
          },
          access_token: state.session.access_token
        },
        ref: String(ref++)
      };
      ws.send(JSON.stringify(join));
      clearInterval(state.hbTimer);
      state.hbTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(ref++) }));
        }
      }, 25000);
    };

    ws.onmessage = (ev) => {
      try {
        const obj = JSON.parse(ev.data);
        if (obj.event === 'postgres_changes') {
          const table = obj.payload && obj.payload.data && obj.payload.data.table;
          if (table === 'messages') {
            refreshAll(true);
            if (state.activePeer) refreshActiveChat(true);
          } else if (table === 'friendships') {
            refreshAll(true);
          }
        }
      } catch {}
    };

    ws.onclose = () => {
      clearInterval(state.hbTimer);
      if (!state.session) return;
      const delay = Math.min(30000, 3000 * Math.pow(2, Math.min(4, state.reconnectAttempt++)));
      state.reconnectTimer = setTimeout(connectRealtime, delay);
    };
  }

  // ---------- Data Refresh ----------
  async function refreshAll(silent = false) {
    if (!state.session) return;
    try {
      const myId = state.session.user_id;
      const friendships = await getFriendships();
      const otherIds = friendships.map((f) => (f.requester_id === myId ? f.addressee_id : f.requester_id));
      const profilesMap = await getProfilesByIds(otherIds);

      state.friends = friendships
        .filter((f) => f.status === 'accepted')
        .map((f) => {
          const pid = f.requester_id === myId ? f.addressee_id : f.requester_id;
          return profilesMap[pid] ? { friendshipId: f.id, profile: profilesMap[pid] } : null;
        })
        .filter(Boolean)
        .sort((a, b) => displayName(a.profile).localeCompare(displayName(b.profile)));

      state.pendingRequests = friendships
        .filter((f) => f.status === 'pending' && f.addressee_id === myId)
        .map((f) => (profilesMap[f.requester_id] ? { friendship: f, fromProfile: profilesMap[f.requester_id] } : null))
        .filter(Boolean);

      const allMsgs = await getAllUserMessages();
      const byPeer = {};
      allMsgs.forEach((m) => {
        const pid = m.sender_id === myId ? m.receiver_id : m.sender_id;
        if (!byPeer[pid]) byPeer[pid] = [];
        byPeer[pid].push(m);
      });

      const activeId = state.activePeer ? state.activePeer.id : null;
      state.conversations = state.friends
        .map((item) => {
          const msgs = byPeer[item.profile.id] || [];
          const last = msgs[0] || null;
          let unread = 0;
          if (item.profile.id !== activeId) {
            const lr = getLastRead(item.profile.id);
            unread = msgs.filter((m) => m.sender_id === item.profile.id && parseIso(m.created_at) > lr).length;
          }
          return { peer: item.profile, lastMessage: last, unreadCount: unread };
        })
        .sort((a, b) => parseIso(b.lastMessage && b.lastMessage.created_at) - parseIso(a.lastMessage && a.lastMessage.created_at));

      renderMainTabs();
      if (state.view === 'add-friend') renderAddFriend();
    } catch (e) {
      if (!silent) showToast(e.message || '刷新失败');
    }
  }

  async function refreshActiveChat(silent = false) {
    if (!state.activePeer || !state.session) return;
    const peerId = state.activePeer.id;
    try {
      const msgs = await getConversationMessages(peerId);
      if (!state.activePeer || state.activePeer.id !== peerId) return;
      const changed = msgs.length !== state.activeMessages.length ||
        (msgs.length > 0 && state.activeMessages.length > 0 && msgs[msgs.length - 1].id !== state.activeMessages[state.activeMessages.length - 1].id);
      state.activeMessages = msgs;
      const latestMs = msgs.reduce((mx, m) => Math.max(mx, parseIso(m.created_at)), 0);
      setLastRead(peerId, Math.max(Date.now(), latestMs));
      if (changed || !silent) {
        renderChatMessages(true);
      }
    } catch (e) {
      if (!silent) showToast(e.message || '加载聊天记录失败');
    }
  }

  // ---------- Navigation & Rendering ----------
  function showView(name) {
    state.view = name;
    ['auth', 'main', 'add-friend', 'chat'].forEach((v) => {
      $(`view-${v}`).classList.toggle('hidden', v !== name);
    });
  }

  function makeAvatarEl(profile, cls = '') {
    const el = document.createElement('div');
    el.className = `avatar ${cls}`.trim();
    el.style.background = (profile && profile.avatar_color) || '#07C160';
    el.textContent = avatarLetter(profile);
    return el;
  }

  function renderMainTabs() {
    const titles = ['微聊', '通讯录', '我'];
    $('main-title').textContent = titles[state.tab];
    $('main-actions').classList.toggle('hidden', state.tab === 2);

    $('tab-chats').classList.toggle('hidden', state.tab !== 0);
    $('tab-contacts').classList.toggle('hidden', state.tab !== 1);
    $('tab-me').classList.toggle('hidden', state.tab !== 2);

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.tab) === state.tab);
    });

    const totalUnread = state.conversations.reduce((s, c) => s + c.unreadCount, 0);
    const navUnread = $('nav-unread-badge');
    navUnread.textContent = totalUnread > 99 ? '99+' : String(totalUnread);
    navUnread.classList.toggle('hidden', totalUnread <= 0);

    const pendingCount = state.pendingRequests.length;
    const navPending = $('nav-pending-badge');
    navPending.textContent = String(pendingCount);
    navPending.classList.toggle('hidden', pendingCount <= 0);
    const cBadge = $('contacts-pending-badge');
    cBadge.textContent = String(pendingCount);
    cBadge.classList.toggle('hidden', pendingCount <= 0);

    // Chats list
    const convList = $('conversation-list');
    convList.innerHTML = '';
    $('conversation-empty').classList.toggle('hidden', state.conversations.length > 0);
    state.conversations.forEach((c) => {
      const row = document.createElement('div');
      row.className = 'list-row';
      row.onclick = () => openChat(c.peer);

      const avWrap = document.createElement('div');
      avWrap.className = 'avatar-wrap';
      avWrap.appendChild(makeAvatarEl(c.peer));
      if (c.unreadCount > 0) {
        const b = document.createElement('span');
        b.className = 'badge avatar-badge';
        b.textContent = c.unreadCount > 99 ? '99+' : String(c.unreadCount);
        avWrap.appendChild(b);
      }

      const main = document.createElement('div');
      main.className = 'row-main';
      const top = document.createElement('div');
      top.className = 'row-top';
      const title = document.createElement('div');
      title.className = 'row-title';
      title.textContent = displayName(c.peer);
      const time = document.createElement('div');
      time.className = 'row-time';
      time.textContent = formatTimeShort(c.lastMessage && c.lastMessage.created_at);
      top.append(title, time);

      const sub = document.createElement('div');
      sub.className = 'row-sub';
      sub.textContent = previewText(c.lastMessage);
      main.append(top, sub);

      row.append(avWrap, main);
      convList.appendChild(row);
    });

    // Contacts list
    const friendList = $('friend-list');
    friendList.innerHTML = '';
    $('friend-empty').classList.toggle('hidden', state.friends.length > 0);
    state.friends.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'list-row';
      row.onclick = () => openChat(item.profile);
      row.appendChild(makeAvatarEl(item.profile, 'sm'));

      const main = document.createElement('div');
      main.className = 'row-main';
      const title = document.createElement('div');
      title.className = 'row-title';
      title.textContent = displayName(item.profile);
      const sub = document.createElement('div');
      sub.className = 'row-sub';
      sub.textContent = `微信号: ${item.profile.wechat_id || ''}`;
      main.append(title, sub);
      row.appendChild(main);
      friendList.appendChild(row);
    });

    // Me tab
    if (state.currentUser) {
      const meAv = $('me-avatar');
      meAv.style.background = state.currentUser.avatar_color || '#07C160';
      meAv.textContent = avatarLetter(state.currentUser);
      $('me-nickname').textContent = displayName(state.currentUser);
      $('me-wechat-id').textContent = `微信号: ${state.currentUser.wechat_id || ''}`;
      $('me-email').textContent = state.currentUser.email || '';
    }
    const cfg = getConfig();
    const ok = cfg.url.startsWith('http') && cfg.key.length >= 20;
    const st = $('me-server-status');
    st.textContent = ok ? '已连接 Supabase' : '未配置';
    st.className = `settings-sub ${ok ? 'ok' : 'err'}`;
  }

  function renderAddFriend() {
    const friendIds = new Set(state.friends.map((f) => f.profile.id));
    const srWrap = $('search-results-wrap');
    const srList = $('search-results-list');
    srList.innerHTML = '';
    srWrap.classList.toggle('hidden', state.searchResults.length === 0);

    state.searchResults.forEach((user) => {
      const row = document.createElement('div');
      row.className = 'list-row';
      row.style.cursor = 'default';
      row.appendChild(makeAvatarEl(user));

      const main = document.createElement('div');
      main.className = 'row-main';
      const title = document.createElement('div');
      title.className = 'row-title';
      title.textContent = displayName(user);
      const sub = document.createElement('div');
      sub.className = 'row-sub';
      sub.textContent = `微信号: ${user.wechat_id || ''}`;
      main.append(title, sub);
      row.appendChild(main);

      if (friendIds.has(user.id)) {
        const btn = document.createElement('button');
        btn.className = 'btn-outline green';
        btn.type = 'button';
        btn.textContent = '发消息';
        btn.onclick = () => openChat(user);
        row.appendChild(btn);
      } else {
        const btn = document.createElement('button');
        btn.className = 'btn-primary btn-sm';
        btn.type = 'button';
        btn.textContent = '添加';
        btn.onclick = async () => {
          const greeting = window.prompt(`添加 ${displayName(user)}，验证消息：`, '你好，我想加你为好友');
          if (greeting === null) return;
          try {
            const msg = await sendFriendRequest(user.id, greeting);
            showToast(msg);
            refreshAll(true);
          } catch (e) {
            showToast(e.message || '发送失败');
          }
        };
        row.appendChild(btn);
      }
      srList.appendChild(row);
    });

    $('pending-section-label').textContent = `新的朋友申请 (${state.pendingRequests.length})`;
    const pList = $('pending-list');
    pList.innerHTML = '';
    $('pending-empty').classList.toggle('hidden', state.pendingRequests.length > 0);
    state.pendingRequests.forEach((req) => {
      const row = document.createElement('div');
      row.className = 'list-row';
      row.style.cursor = 'default';
      row.appendChild(makeAvatarEl(req.fromProfile));

      const main = document.createElement('div');
      main.className = 'row-main';
      const title = document.createElement('div');
      title.className = 'row-title';
      title.textContent = displayName(req.fromProfile);
      const sub = document.createElement('div');
      sub.className = 'row-sub';
      sub.textContent = req.friendship.greeting || '请求添加你为好友';
      main.append(title, sub);

      const group = document.createElement('div');
      group.className = 'btn-group';
      const rejectBtn = document.createElement('button');
      rejectBtn.className = 'btn-outline';
      rejectBtn.type = 'button';
      rejectBtn.textContent = '拒绝';
      rejectBtn.onclick = async () => {
        try {
          await respondFriendRequest(req.friendship.id, false);
          showToast('已拒绝好友申请');
          await refreshAll(true);
        } catch (e) {
          showToast(e.message || '操作失败');
        }
      };

      const acceptBtn = document.createElement('button');
      acceptBtn.className = 'btn-primary btn-sm';
      acceptBtn.type = 'button';
      acceptBtn.textContent = '同意';
      acceptBtn.onclick = async () => {
        try {
          await respondFriendRequest(req.friendship.id, true);
          showToast(`已同意 ${displayName(req.fromProfile)} 的好友申请`);
          await refreshAll(true);
        } catch (e) {
          showToast(e.message || '操作失败');
        }
      };
      group.append(rejectBtn, acceptBtn);
      row.append(main, group);
      pList.appendChild(row);
    });
  }

  function openChat(peer) {
    stopAudio();
    state.activePeer = peer;
    state.activeMessages = [];
    state.drawerOpen = false;
    $('media-drawer').classList.add('hidden');
    $('chat-peer-name').textContent = displayName(peer);
    setLastRead(peer.id, Date.now());
    showView('chat');
    renderChatMessages(true);
    refreshActiveChat(false);
    schedulePoll();
  }

  function closeChat() {
    stopAudio();
    cancelRecordingIfActive();
    if (state.activePeer) setLastRead(state.activePeer.id, Date.now());
    state.activePeer = null;
    state.activeMessages = [];
    showView('main');
    renderMainTabs();
    refreshAll(true);
    schedulePoll();
  }

  function stopAudio() {
    try { sharedAudio.pause(); } catch {}
    state.playingMsgId = null;
  }

  function toggleVoicePlay(msg) {
    if (!msg.media_url) return;
    if (state.playingMsgId === msg.id) {
      stopAudio();
      renderChatMessages(false);
      return;
    }
    try { sharedAudio.pause(); } catch {}
    state.playingMsgId = msg.id;
    sharedAudio.src = msg.media_url;
    // Trigger synchronously inside user gesture for iOS Safari autoplay policy
    const p = sharedAudio.play();
    if (p && p.catch) {
      p.catch(() => {
        state.playingMsgId = null;
        showToast('语音播放失败，请重试');
        renderChatMessages(false);
      });
    }
    renderChatMessages(false);
  }

  function renderChatMessages(scrollToBottom = false) {
    const box = $('chat-messages');
    const prevTop = box.scrollTop;
    box.innerHTML = '';
    const myId = state.session ? state.session.user_id : '';
    const msgs = state.activeMessages;

    msgs.forEach((msg, idx) => {
      const showDiv = idx === 0 || (parseIso(msg.created_at) - parseIso(msgs[idx - 1].created_at)) > 5 * 60 * 1000;
      if (showDiv) {
        const label = formatDivider(msg.created_at);
        if (label) {
          const div = document.createElement('div');
          div.className = 'time-divider';
          div.textContent = label;
          box.appendChild(div);
        }
      }

      const isSelf = msg.sender_id === myId;
      const row = document.createElement('div');
      row.className = `msg-row ${isSelf ? 'self' : ''}`.trim();
      const profile = isSelf ? state.currentUser : state.activePeer;

      if (!isSelf) row.appendChild(makeAvatarEl(profile, 'sm'));

      if (msg.msg_type === 'image') {
        const img = document.createElement('img');
        img.className = 'msg-image';
        img.src = msg.media_url || '';
        img.alt = '图片';
        img.loading = 'lazy';
        img.onclick = () => openPreview('image', msg.media_url);
        row.appendChild(img);
      } else if (msg.msg_type === 'video') {
        const wrap = document.createElement('div');
        wrap.className = 'video-thumb-wrap';
        wrap.onclick = () => openPreview('video', msg.media_url);
        if (msg.thumb_url) {
          const th = document.createElement('img');
          th.src = msg.thumb_url;
          th.alt = '视频缩略图';
          wrap.appendChild(th);
        }
        const play = document.createElement('div');
        play.className = 'play-overlay';
        play.textContent = '▶';
        wrap.appendChild(play);
        if (msg.duration_sec > 0) {
          const dur = document.createElement('span');
          dur.className = 'video-dur';
          dur.textContent = formatDuration(msg.duration_sec);
          wrap.appendChild(dur);
        }
        row.appendChild(wrap);
      } else if (msg.msg_type === 'voice') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `voice-bubble ${state.playingMsgId === msg.id ? 'playing' : ''}`.trim();
        const widthPx = Math.min(210, 76 + Math.max(1, Math.min(60, msg.duration_sec || 1)) * 2.5);
        btn.style.width = `${widthPx}px`;
        const secLabel = `${Math.max(1, msg.duration_sec || 1)}"`;
        btn.textContent = isSelf ? `${secLabel} 🔊` : `🔊 ${secLabel}`;
        btn.onclick = () => toggleVoicePlay(msg);
        row.appendChild(btn);
      } else {
        const bubble = document.createElement('div');
        bubble.className = 'bubble';
        bubble.textContent = msg.content || '';
        row.appendChild(bubble);
      }

      if (isSelf) row.appendChild(makeAvatarEl(profile, 'sm'));
      box.appendChild(row);
    });

    if (scrollToBottom) {
      box.scrollTop = box.scrollHeight;
    } else {
      box.scrollTop = prevTop;
    }
  }

  function appendLocalMessage(msg) {
    if (!msg || state.activeMessages.some((m) => m.id === msg.id)) return;
    state.activeMessages.push(msg);
    renderChatMessages(true);
  }

  function setUploading(flag, label = '') {
    state.uploading = flag;
    $('upload-banner').classList.toggle('hidden', !flag);
    $('upload-label').textContent = label;
  }

  // ---------- Media Processing ----------
  function drawToJpegBlob(source, rawW, rawH) {
    return new Promise((resolve) => {
      try {
        let width = rawW || 1;
        let height = rawH || 1;
        const maxSide = Math.max(width, height);
        if (maxSide > MAX_IMAGE_DIM) {
          const ratio = MAX_IMAGE_DIM / maxSide;
          width = Math.max(1, Math.round(width * ratio));
          height = Math.max(1, Math.round(height * ratio));
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(source, 0, 0, width, height);
        canvas.toBlob(
          (blob) => resolve(blob || null),
          'image/jpeg',
          0.82
        );
      } catch {
        resolve(null);
      }
    });
  }

  function decodeViaDataUrl(sourceBlob) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = async () => {
          const blob = await drawToJpegBlob(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
          resolve(blob);
        };
        img.onerror = () => resolve(null);
        img.src = reader.result;
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(sourceBlob);
    });
  }

  async function compressImage(sourceBlob) {
    // 1. Try createImageBitmap first (handles orientation & avoids revoked object URLs)
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(sourceBlob);
        const blob = await drawToJpegBlob(bitmap, bitmap.width, bitmap.height);
        if (bitmap.close) bitmap.close();
        if (blob) return blob;
      } catch {
        // fallback below
      }
    }
    // 2. Fallback: FileReader data URL -> Image -> Canvas
    const viaDataUrl = await decodeViaDataUrl(sourceBlob);
    if (viaDataUrl) return viaDataUrl;
    // 3. Final fallback: return null so caller uploads raw blob directly
    return null;
  }

  function guessImageExt(mime) {
    const m = String(mime || '').toLowerCase();
    if (m.includes('png')) return 'png';
    if (m.includes('webp')) return 'webp';
    if (m.includes('gif')) return 'gif';
    if (m.includes('heic')) return 'heic';
    if (m.includes('heif')) return 'heif';
    return 'jpg';
  }

  function extractVideoMeta(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;
      let done = false;
      const finish = (meta) => {
        if (done) return;
        done = true;
        URL.revokeObjectURL(url);
        resolve(meta);
      };
      const timer = setTimeout(() => finish({ thumbBlob: null, durationSec: 0 }), 4000);
      video.onloadeddata = () => {
        const dur = Math.round(video.duration || 0);
        try {
          const ratio = Math.min(1, 640 / Math.max(video.videoWidth || 640, video.videoHeight || 640));
          const w = Math.max(1, Math.round((video.videoWidth || 320) * ratio));
          const h = Math.max(1, Math.round((video.videoHeight || 240) * ratio));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          canvas.getContext('2d').drawImage(video, 0, 0, w, h);
          canvas.toBlob(
            (blob) => {
              clearTimeout(timer);
              finish({ thumbBlob: blob || null, durationSec: dur });
            },
            'image/jpeg',
            0.75
          );
        } catch {
          clearTimeout(timer);
          finish({ thumbBlob: null, durationSec: dur });
        }
      };
      video.onerror = () => {
        clearTimeout(timer);
        finish({ thumbBlob: null, durationSec: 0 });
      };
      video.src = url;
    });
  }

  async function handleSendImage(file) {
    if (!file || !state.activePeer) return;
    $('media-drawer').classList.add('hidden');
    state.drawerOpen = false;
    setUploading(true, '正在发送图片...');
    try {
      const rawMime = file.type || 'image/jpeg';
      let stableBlob = file;
      try {
        const buf = await file.arrayBuffer();
        stableBlob = new Blob([buf], { type: rawMime });
      } catch {
        // keep original file reference if arrayBuffer fails
      }

      const compressed = await compressImage(stableBlob);
      let uploadBlob = compressed;
      let uploadMime = 'image/jpeg';
      let ext = 'jpg';
      if (!uploadBlob) {
        if (stableBlob.size > 20 * 1024 * 1024) {
          throw new Error('图片超过 20MB 限制，请压缩后再发');
        }
        uploadBlob = stableBlob;
        uploadMime = rawMime;
        ext = guessImageExt(rawMime);
      }

      const url = await uploadFile(`img_${makeUuid()}.${ext}`, uploadBlob, uploadMime);
      const created = await sendMessage({
        sender_id: state.session.user_id,
        receiver_id: state.activePeer.id,
        msg_type: 'image',
        content: '[图片]',
        media_url: url,
        duration_sec: 0
      });
      appendLocalMessage(created);
      refreshAll(true);
    } catch (e) {
      showToast(e.message || '图片发送失败');
    } finally {
      setUploading(false);
    }
  }

  async function handleSendVideo(file) {
    if (!file || !state.activePeer) return;
    if (file.size > MAX_VIDEO_BYTES) {
      showToast('视频超过 45MB 限制，请截取后再发');
      return;
    }
    $('media-drawer').classList.add('hidden');
    state.drawerOpen = false;
    setUploading(true, '正在发送视频...');
    try {
      const meta = await extractVideoMeta(file);
      const vidMime = file.type || 'video/mp4';
      const vidExt = vidMime.includes('quicktime') ? 'mov' : 'mp4';
      const videoUrl = await uploadFile(`vid_${makeUuid()}.${vidExt}`, file, vidMime);
      let thumbUrl = null;
      if (meta.thumbBlob) {
        try {
          thumbUrl = await uploadFile(`thumb_${makeUuid()}.jpg`, meta.thumbBlob, 'image/jpeg');
        } catch {}
      }
      const created = await sendMessage({
        sender_id: state.session.user_id,
        receiver_id: state.activePeer.id,
        msg_type: 'video',
        content: '[视频]',
        media_url: videoUrl,
        thumb_url: thumbUrl,
        duration_sec: meta.durationSec || 0
      });
      appendLocalMessage(created);
      refreshAll(true);
    } catch (e) {
      showToast(e.message || '视频发送失败');
    } finally {
      setUploading(false);
    }
  }

  // ---------- Voice Recording (iOS + Android compatible) ----------
  function pickVoiceMime() {
    if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
    const candidates = ['audio/mp4', 'audio/aac', 'audio/webm;codecs=opus', 'audio/webm'];
    return candidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
  }

  function updateRecordHud(sec) {
    const hud = $('record-hud');
    hud.classList.toggle('cancel', state.recordCancel);
    $('record-hud-icon').textContent = state.recordCancel ? '↩️' : '🎙️';
    $('record-hud-text').textContent = state.recordCancel ? '松开手指，取消发送' : `正在录音 ${sec}"`;
    $('btn-hold-talk').textContent = state.recordCancel ? '松开取消发送' : `松开发送 (${sec}")`;
  }

  function cancelRecordingIfActive() {
    clearInterval(state.recordTimer);
    state.recordPointerId = null;
    $('record-hud').classList.add('hidden');
    $('btn-hold-talk').classList.remove('recording');
    $('btn-hold-talk').textContent = '按住 说话';
    if (state.mediaRecorder && state.mediaRecorder.state !== 'inactive') {
      state.recordCancel = true;
      try { state.mediaRecorder.stop(); } catch {}
    }
    if (state.recordStream) {
      state.recordStream.getTracks().forEach((t) => t.stop());
      state.recordStream = null;
    }
  }

  async function onRecordPointerDown(e) {
    e.preventDefault();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      showToast('当前浏览器不支持录音，请用 Safari 或 Chrome 打开');
      return;
    }
    if (state.mediaRecorder && state.mediaRecorder.state === 'recording') return;
    stopAudio();

    const pointerId = e.pointerId;
    state.recordStartY = e.clientY;
    state.recordCancel = false;
    state.recordPointerId = pointerId;

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      state.recordPointerId = null;
      showToast('请允许麦克风权限后再按住说话');
      return;
    }

    // If user already released during permission dialog, stop gracefully
    if (state.recordPointerId !== pointerId) {
      stream.getTracks().forEach((t) => t.stop());
      showToast('已获得麦克风权限，请重新按住说话');
      return;
    }

    const mime = pickVoiceMime();
    state.recordMime = mime || 'audio/mp4';
    state.recordStream = stream;
    state.recordChunks = [];

    let recorder;
    try {
      recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch {
      recorder = new MediaRecorder(stream);
    }
    state.mediaRecorder = recorder;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) state.recordChunks.push(ev.data);
    };

    recorder.onstop = async () => {
      clearInterval(state.recordTimer);
      $('record-hud').classList.add('hidden');
      $('btn-hold-talk').classList.remove('recording');
      $('btn-hold-talk').textContent = '按住 说话';
      stream.getTracks().forEach((t) => t.stop());
      state.recordStream = null;
      const elapsedSec = Math.round((Date.now() - state.recordStartMs) / 1000);
      const shouldCancel = state.recordCancel;
      state.recordCancel = false;
      state.recordPointerId = null;

      if (shouldCancel) return;
      if (elapsedSec < 1 || state.recordChunks.length === 0) {
        showToast('说话时间太短');
        return;
      }

      const finalMime = (recorder.mimeType || state.recordMime || 'audio/mp4').split(';')[0];
      const ext = finalMime.includes('webm') ? 'webm' : 'm4a';
      const blob = new Blob(state.recordChunks, { type: finalMime });
      if (!state.activePeer) return;

      setUploading(true, '正在发送语音...');
      try {
        const url = await uploadFile(`voice_${makeUuid()}.${ext}`, blob, finalMime);
        const created = await sendMessage({
          sender_id: state.session.user_id,
          receiver_id: state.activePeer.id,
          msg_type: 'voice',
          content: `[语音 ${Math.min(60, elapsedSec)}"]`,
          media_url: url,
          duration_sec: Math.min(60, elapsedSec)
        });
        appendLocalMessage(created);
        refreshAll(true);
      } catch (err) {
        showToast(err.message || '语音发送失败');
      } finally {
        setUploading(false);
      }
    };

    state.recordStartMs = Date.now();
    recorder.start();
    $('btn-hold-talk').classList.add('recording');
    $('record-hud').classList.remove('hidden');
    updateRecordHud(0);
    state.recordTimer = setInterval(() => {
      const sec = Math.floor((Date.now() - state.recordStartMs) / 1000);
      updateRecordHud(sec);
      if (sec >= 60 && recorder.state === 'recording') {
        recorder.stop();
      }
    }, 500);
  }

  function onRecordPointerMove(e) {
    if (state.recordPointerId !== e.pointerId) return;
    if (!state.mediaRecorder || state.mediaRecorder.state !== 'recording') return;
    state.recordCancel = (state.recordStartY - e.clientY) > 70;
    const sec = Math.floor((Date.now() - state.recordStartMs) / 1000);
    updateRecordHud(sec);
  }

  function onRecordPointerUp(e) {
    if (state.recordPointerId !== e.pointerId) return;
    state.recordPointerId = null;
    if (state.mediaRecorder && state.mediaRecorder.state === 'recording') {
      state.mediaRecorder.stop();
    }
  }

  // ---------- Preview ----------
  function openPreview(type, url) {
    if (!url) return;
    const modal = $('modal-preview');
    const img = $('preview-image');
    const vid = $('preview-video');
    img.classList.toggle('hidden', type !== 'image');
    vid.classList.toggle('hidden', type !== 'video');
    if (type === 'image') {
      img.src = url;
    } else {
      vid.src = url;
      vid.play().catch(() => {});
    }
    modal.classList.remove('hidden');
  }

  function closePreview() {
    const vid = $('preview-video');
    vid.pause();
    vid.removeAttribute('src');
    vid.load();
    $('preview-image').removeAttribute('src');
    $('modal-preview').classList.add('hidden');
  }

  // ---------- Logout / Bootstrap ----------
  function logout() {
    stopAudio();
    cancelRecordingIfActive();
    stopSync();
    clearSession();
    state.currentUser = null;
    state.friends = [];
    state.pendingRequests = [];
    state.conversations = [];
    state.activePeer = null;
    state.activeMessages = [];
    showView('auth');
  }

  async function enterLoggedIn(fallbackNick = '', fallbackWechat = '') {
    state.currentUser = await ensureProfile(fallbackNick, fallbackWechat);
    showView('main');
    renderMainTabs();
    await refreshAll(true);
    startSync();
  }

  // ---------- Event Bindings ----------
  function bindEvents() {
    // iOS tip
    const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    const isStandalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
    if (isIos && !isStandalone && !localStorage.getItem(KEYS.iosTipDismissed)) {
      $('ios-tip').classList.remove('hidden');
    }
    $('ios-tip-close').onclick = () => {
      $('ios-tip').classList.add('hidden');
      localStorage.setItem(KEYS.iosTipDismissed, '1');
    };

    // Auth toggle
    $('btn-auth-toggle').onclick = () => {
      state.isRegister = !state.isRegister;
      $('register-fields').classList.toggle('hidden', !state.isRegister);
      $('auth-subtitle').textContent = state.isRegister ? '注册账号，与安卓版实时互通' : '登录你的微聊账号（与安卓版互通）';
      $('btn-auth-submit').textContent = state.isRegister ? '注册并登录' : '登录';
      $('btn-auth-toggle').textContent = state.isRegister ? '已有账号？去登录' : '没有账号？注册新账号';
    };

    $('btn-auth-submit').onclick = async () => {
      const email = $('input-email').value.trim();
      const password = $('input-password').value;
      const nickname = $('input-nickname').value.trim();
      const wechatId = $('input-wechat-id').value.trim();
      if (!email || !password) return showToast('请输入邮箱和密码');
      if (state.isRegister && !nickname) return showToast('请输入昵称');
      if (state.isRegister && password.length < 6) return showToast('密码至少 6 位');

      $('btn-auth-submit').disabled = true;
      try {
        if (state.isRegister) {
          await signUp(nickname, wechatId, email, password);
          await enterLoggedIn(nickname, wechatId);
          showToast('注册成功，已自动登录');
        } else {
          await signIn(email, password);
          await enterLoggedIn();
          showToast(`欢迎回来，${displayName(state.currentUser)}`);
        }
      } catch (e) {
        showToast(e.message || '操作失败');
      } finally {
        $('btn-auth-submit').disabled = false;
      }
    };

    // Config modal
    const openCfg = () => {
      const cfg = getConfig();
      $('cfg-url').value = cfg.url;
      $('cfg-key').value = cfg.key;
      $('modal-config').classList.remove('hidden');
    };
    $('btn-auth-config').onclick = openCfg;
    $('row-server-config').onclick = openCfg;
    $('btn-cfg-cancel').onclick = () => $('modal-config').classList.add('hidden');
    $('btn-cfg-save').onclick = () => {
      localStorage.setItem(KEYS.url, $('cfg-url').value.trim().replace(/\/+$/, ''));
      localStorage.setItem(KEYS.key, $('cfg-key').value.trim());
      $('modal-config').classList.add('hidden');
      showToast('服务器配置已保存');
      renderMainTabs();
    };

    // Bottom nav
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.onclick = () => {
        state.tab = Number(btn.dataset.tab);
        renderMainTabs();
      };
    });

    $('btn-refresh').onclick = () => refreshAll(false);
    $('btn-open-add-friend').onclick = () => {
      state.searchResults = [];
      $('input-search-user').value = '';
      renderAddFriend();
      showView('add-friend');
    };
    $('btn-empty-add').onclick = $('btn-open-add-friend').onclick;
    $('row-new-friends').onclick = $('btn-open-add-friend').onclick;

    $('btn-add-back').onclick = () => {
      showView('main');
      renderMainTabs();
    };

    $('btn-search-user').onclick = async () => {
      const q = $('input-search-user').value.trim();
      if (!q) return;
      $('btn-search-user').disabled = true;
      try {
        state.searchResults = await searchProfiles(q);
        if (state.searchResults.length === 0) showToast('没有找到匹配的用户');
        renderAddFriend();
      } catch (e) {
        showToast(e.message || '搜索失败');
      } finally {
        $('btn-search-user').disabled = false;
      }
    };

    // Copy wechat id
    $('btn-copy-wx').onclick = async () => {
      const text = (state.currentUser && state.currentUser.wechat_id) || '';
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        showToast('已复制微信号');
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        showToast('已复制微信号');
      }
    };

    $('btn-logout').onclick = logout;

    // Chat
    $('btn-chat-back').onclick = closeChat;

    const textInput = $('input-chat-text');
    const sendBtn = $('btn-send-text');
    const syncSendToggle = () => {
      const hasText = !state.voiceMode && textInput.value.trim().length > 0;
      sendBtn.classList.toggle('hidden', !hasText);
      $('btn-toggle-drawer').classList.toggle('hidden', hasText);
    };
    textInput.addEventListener('input', syncSendToggle);
    textInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && textInput.value.trim()) {
        e.preventDefault();
        sendBtn.click();
      }
    });

    sendBtn.onclick = async () => {
      const text = textInput.value.trim();
      if (!text || !state.activePeer) return;
      textInput.value = '';
      syncSendToggle();
      try {
        const created = await sendMessage({
          sender_id: state.session.user_id,
          receiver_id: state.activePeer.id,
          msg_type: 'text',
          content: text,
          duration_sec: 0
        });
        appendLocalMessage(created);
        refreshAll(true);
      } catch (e) {
        showToast(e.message || '发送失败');
      }
    };

    $('btn-toggle-voice').onclick = () => {
      state.voiceMode = !state.voiceMode;
      textInput.classList.toggle('hidden', state.voiceMode);
      $('btn-hold-talk').classList.toggle('hidden', !state.voiceMode);
      $('btn-toggle-voice').textContent = state.voiceMode ? '⌨️' : '🎤';
      state.drawerOpen = false;
      $('media-drawer').classList.add('hidden');
      syncSendToggle();
    };

    $('btn-toggle-drawer').onclick = () => {
      state.drawerOpen = !state.drawerOpen;
      $('media-drawer').classList.toggle('hidden', !state.drawerOpen);
    };

    const holdBtn = $('btn-hold-talk');
    holdBtn.addEventListener('pointerdown', onRecordPointerDown);
    holdBtn.addEventListener('pointermove', onRecordPointerMove);
    holdBtn.addEventListener('pointerup', onRecordPointerUp);
    holdBtn.addEventListener('pointercancel', () => cancelRecordingIfActive());

    // Media pickers
    $('btn-pick-image').onclick = () => $('file-image').click();
    $('btn-take-photo').onclick = () => $('file-photo').click();
    $('btn-pick-video').onclick = () => $('file-video').click();
    $('btn-take-video').onclick = () => $('file-record-video').click();

    $('file-image').onchange = async (e) => {
      const file = e.target.files && e.target.files[0];
      try { if (file) await handleSendImage(file); } finally { e.target.value = ''; }
    };
    $('file-photo').onchange = async (e) => {
      const file = e.target.files && e.target.files[0];
      try { if (file) await handleSendImage(file); } finally { e.target.value = ''; }
    };
    $('file-video').onchange = async (e) => {
      const file = e.target.files && e.target.files[0];
      try { if (file) await handleSendVideo(file); } finally { e.target.value = ''; }
    };
    $('file-record-video').onchange = async (e) => {
      const file = e.target.files && e.target.files[0];
      try { if (file) await handleSendVideo(file); } finally { e.target.value = ''; }
    };

    $('btn-preview-close').onclick = closePreview;
  }

  // ---------- Init ----------
  bindEvents();
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  if (state.session) {
    enterLoggedIn().catch(() => {
      logout();
    });
  } else {
    showView('auth');
  }
})();
