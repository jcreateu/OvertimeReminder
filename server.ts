import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import * as webpush from 'web-push';
import { createServer as createViteServer } from 'vite';
import {
  RoomTimerState,
  ConnectedDevice,
  DeviceType,
  createInitialRoomState,
  startImmediateCycle,
  startFromDesignatedTime,
  setOvertimeStartTimeOnly,
  evaluateTimerTick,
  dismissAlarmAndStartNext,
  triggerTestAlarmNow,
  pauseTimer,
  resumeTimer,
  resetTimer,
  updateTimerSettings,
  getLogicalDateString,
} from './src/utils/overtimeEngine';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const parsedPort = Number.parseInt(process.env.PORT || '', 10);
const PORT = Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3000;
const STATE_FILE = path.join(__dirname, '.overtime-rooms.json');
const VAPID_FILE = path.join(__dirname, '.vapid-keys.json');
const PUSH_SUBS_FILE = path.join(__dirname, '.push-subscriptions.json');

interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

function getOrCreateVapidKeys(): VapidKeys {
  const envPublic = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPrivate = process.env.VAPID_PRIVATE_KEY?.trim();
  if (envPublic && envPrivate) {
    return { publicKey: envPublic, privateKey: envPrivate };
  }
  try {
    if (fs.existsSync(VAPID_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(VAPID_FILE, 'utf-8'));
      if (parsed?.publicKey && parsed?.privateKey) {
        return parsed;
      }
    }
  } catch {
    // Regenerate below
  }
  const generated = webpush.generateVAPIDKeys();
  try {
    fs.writeFileSync(VAPID_FILE, JSON.stringify(generated, null, 2), 'utf-8');
  } catch {
    // Ignore write error on read-only or ephemeral filesystems
  }
  return generated;
}

const vapidKeys = getOrCreateVapidKeys();
const rawVapidSubject = process.env.VAPID_SUBJECT?.trim() || 'mailto:overtimesync@example.com';
const vapidSubject =
  rawVapidSubject.startsWith('mailto:') || rawVapidSubject.startsWith('https://')
    ? rawVapidSubject
    : 'mailto:overtimesync@example.com';
webpush.setVapidDetails(vapidSubject, vapidKeys.publicKey, vapidKeys.privateKey);

// Map of roomCode -> Map of endpoint -> PushSubscription
const roomPushSubscriptions = new Map<string, Map<string, webpush.PushSubscription>>();
const lastAlarmPushSentAt = new Map<string, number>();
const delayedTestAlarmTimers = new Map<string, ReturnType<typeof setTimeout>>();

function loadPushSubscriptionsFromDisk() {
  try {
    if (fs.existsSync(PUSH_SUBS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(PUSH_SUBS_FILE, 'utf-8')) as Record<
        string,
        Record<string, webpush.PushSubscription>
      >;
      for (const [code, entries] of Object.entries(raw)) {
        const subMap = new Map<string, webpush.PushSubscription>();
        for (const [endpoint, sub] of Object.entries(entries || {})) {
          if (sub && sub.endpoint) {
            subMap.set(endpoint, sub);
          }
        }
        if (subMap.size > 0) {
          roomPushSubscriptions.set(normalizeRoomCode(code), subMap);
        }
      }
    }
  } catch {
    // Ignore load errors
  }
}

function savePushSubscriptionsToDisk() {
  try {
    const obj: Record<string, Record<string, webpush.PushSubscription>> = {};
    for (const [code, subMap] of roomPushSubscriptions.entries()) {
      if (subMap.size > 0) {
        obj[code] = Object.fromEntries(subMap.entries());
      }
    }
    fs.writeFileSync(PUSH_SUBS_FILE, JSON.stringify(obj, null, 2), 'utf-8');
  } catch {
    // Ignore write errors
  }
}

function sendRoomWebPush(roomCode: string, payloadObj: Record<string, unknown>) {
  const code = normalizeRoomCode(roomCode);
  if (payloadObj.type === 'ALARM_RINGING') {
    const now = Date.now();
    const prev = lastAlarmPushSentAt.get(code) || 0;
    if (now - prev < 5000) {
      return;
    }
    lastAlarmPushSentAt.set(code, now);
  } else if (payloadObj.type === 'ALARM_DISMISSED') {
    lastAlarmPushSentAt.delete(code);
  }

  const subs = roomPushSubscriptions.get(code);
  if (!subs || subs.size === 0) return;

  const payload = JSON.stringify(payloadObj);
  for (const [endpoint, sub] of subs.entries()) {
    webpush
      .sendNotification(sub, payload, {
        TTL: 3600,
        urgency: 'high',
      })
      .catch((err: any) => {
        if (err?.statusCode === 404 || err?.statusCode === 410) {
          subs.delete(endpoint);
          savePushSubscriptionsToDisk();
        }
      });
  }
}

const rooms = new Map<string, RoomTimerState>();

function createSeededRoom(roomCode: string): RoomTimerState {
  const now = Date.now();
  const base = createInitialRoomState(roomCode, now);
  // Seed realistic prior check history for the default room so the log table is informative immediately
  const yesterday1850 = now - 86400 * 1000;
  base.logs = [
    {
      id: 'seed-log-2',
      cycleNumber: 2,
      scheduledMinutes: 50,
      cycleStartedAt: yesterday1850,
      alarmTriggeredAt: yesterday1850 + 50 * 60 * 1000,
      dismissedAt: yesterday1850 + 50 * 60 * 1000 + 14 * 1000,
      responseDelaySec: 14,
      dismissedByDeviceId: 'seed-mobile',
      dismissedByDeviceName: '내 스마트폰 (Mobile)',
      dismissedByDeviceType: 'mobile',
      memo: '2회차 초과근무 단말기 인증 완료',
    },
    {
      id: 'seed-log-1',
      cycleNumber: 1,
      scheduledMinutes: 50,
      cycleStartedAt: yesterday1850 - 50 * 60 * 1000,
      alarmTriggeredAt: yesterday1850,
      dismissedAt: yesterday1850 + 9 * 1000,
      responseDelaySec: 9,
      dismissedByDeviceId: 'seed-pc',
      dismissedByDeviceName: '사무실 데스크탑 (PC)',
      dismissedByDeviceType: 'desktop',
      memo: '1회차 18:50 초과근무 체크 완료',
    },
  ];
  return base;
}

function loadRoomsFromDisk() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, RoomTimerState>;
      for (const [code, state] of Object.entries(parsed)) {
        const resetTime = state.dailyResetTime || '03:00';
        rooms.set(code, {
          ...state,
          overtimeStartTime: state.overtimeStartTime || state.designatedStartTime || '18:00',
          overtimeStartEpochMs: state.overtimeStartEpochMs ?? null,
          initialTimeConfiguredDate: state.initialTimeConfiguredDate ?? null,
          dailyResetTime: resetTime,
          cycleDateKey: state.cycleDateKey || getLogicalDateString(Date.now(), resetTime),
          devices: [], // Reset ephemeral socket connections on restart
          serverNow: Date.now(),
        });
      }
    }
  } catch (err) {
    console.error('Failed to load room state:', err);
  }
  if (!rooms.has('SYNC-50')) {
    rooms.set('SYNC-50', createSeededRoom('SYNC-50'));
  }
}

function saveRoomsToDisk() {
  try {
    const obj: Record<string, RoomTimerState> = {};
    for (const [code, state] of rooms.entries()) {
      obj[code] = state;
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify(obj, null, 2), 'utf-8');
  } catch (err) {
    console.error('Failed to save room state:', err);
  }
}

function normalizeRoomCode(raw?: string): string {
  const cleaned = (raw || 'SYNC-50')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-_]/g, '')
    .slice(0, 20);
  return cleaned || 'SYNC-50';
}

function getOrCreateRoom(roomCode: string): RoomTimerState {
  const code = normalizeRoomCode(roomCode);
  let room = rooms.get(code);
  if (!room) {
    room = createSeededRoom(code);
    rooms.set(code, room);
    saveRoomsToDisk();
  }
  return room;
}

interface ClientSocketMeta {
  ws: WebSocket;
  roomCode: string;
  deviceId: string;
  deviceName: string;
  deviceType: DeviceType;
}

const clients = new Set<ClientSocketMeta>();

function syncRoomDevices(roomCode: string) {
  const room = getOrCreateRoom(roomCode);
  const now = Date.now();
  const deviceMap = new Map<string, ConnectedDevice>();

  // Keep recently active HTTP/WS devices (seen within last 25 seconds)
  for (const existing of room.devices) {
    if (now - existing.lastSeenAt < 25000) {
      deviceMap.set(existing.deviceId, existing);
    }
  }

  for (const client of clients) {
    if (client.roomCode === roomCode && client.ws.readyState === WebSocket.OPEN) {
      deviceMap.set(client.deviceId, {
        deviceId: client.deviceId,
        deviceName: client.deviceName,
        deviceType: client.deviceType,
        connectedAt: deviceMap.get(client.deviceId)?.connectedAt ?? now,
        lastSeenAt: now,
      });
    }
  }

  room.devices = Array.from(deviceMap.values());
  room.serverNow = now;
}

function broadcastRoomState(roomCode: string) {
  const code = normalizeRoomCode(roomCode);
  syncRoomDevices(code);
  const room = getOrCreateRoom(code);
  const payload = JSON.stringify({
    type: 'ROOM_STATE',
    state: {
      ...room,
      serverNow: Date.now(),
    },
  });

  for (const client of clients) {
    if (client.roomCode === code && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(payload);
    }
  }
}

function applyRoomAction(
  roomCode: string,
  action: string,
  payload: Record<string, any>,
  device: { deviceId: string; deviceName: string; deviceType: DeviceType }
): RoomTimerState {
  const code = normalizeRoomCode(roomCode);
  let room = getOrCreateRoom(code);
  const now = Date.now();

  // Touch device presence
  const existingIdx = room.devices.findIndex((d) => d.deviceId === device.deviceId);
  if (existingIdx >= 0) {
    room.devices[existingIdx] = {
      ...room.devices[existingIdx],
      deviceName: device.deviceName,
      deviceType: device.deviceType,
      lastSeenAt: now,
    };
  } else {
    room.devices.push({
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      deviceType: device.deviceType,
      connectedAt: now,
      lastSeenAt: now,
    });
  }

  const tzOffsetMinutes =
    typeof payload.tzOffsetMinutes === 'number' ? payload.tzOffsetMinutes : undefined;

  switch (action) {
    case 'START_IMMEDIATE': {
      if (typeof payload.intervalSeconds === 'number') {
        room = updateTimerSettings(
          room,
          { intervalSeconds: payload.intervalSeconds },
          device.deviceName,
          now,
          tzOffsetMinutes
        );
      }
      room = startImmediateCycle(room, device.deviceName, now, tzOffsetMinutes);
      break;
    }
    case 'START_DESIGNATED': {
      if (typeof payload.intervalSeconds === 'number') {
        room = updateTimerSettings(
          room,
          { intervalSeconds: payload.intervalSeconds },
          device.deviceName,
          now,
          tzOffsetMinutes
        );
      }
      room = startFromDesignatedTime(
        room,
        payload.designatedStartTime || room.designatedStartTime,
        device.deviceName,
        now,
        tzOffsetMinutes,
        typeof payload.overtimeStartTime === 'string' ? payload.overtimeStartTime : undefined
      );
      break;
    }
    case 'SET_OVERTIME_START': {
      room = setOvertimeStartTimeOnly(
        room,
        payload.overtimeStartTime || room.overtimeStartTime || room.designatedStartTime,
        device.deviceName,
        now,
        tzOffsetMinutes
      );
      break;
    }
    case 'DISMISS_ALARM': {
      room = dismissAlarmAndStartNext(room, device, payload.memo || '', now, tzOffsetMinutes);
      sendRoomWebPush(code, {
        type: 'ALARM_DISMISSED',
        roomCode: code,
      });
      break;
    }
    case 'TRIGGER_TEST_ALARM': {
      const prevTimer = delayedTestAlarmTimers.get(code);
      if (prevTimer) {
        clearTimeout(prevTimer);
        delayedTestAlarmTimers.delete(code);
      }
      room = triggerTestAlarmNow(room, device.deviceName, now, tzOffsetMinutes);
      sendRoomWebPush(code, {
        type: 'ALARM_RINGING',
        roomCode: code,
        title: `00:00 남음 🔔 ${room.cycleNumber}회차 알림!`,
        body: '터치하여 알림 끄기 (다음 50분 자동 시작)',
        tag: 'overtime-sync-alarm',
      });
      break;
    }
    case 'TRIGGER_TEST_ALARM_DELAYED': {
      const delayMs = Math.min(15000, Math.max(1000, Number(payload.delayMs) || 5000));
      const delaySec = Math.round(delayMs / 1000);
      const prevTimer = delayedTestAlarmTimers.get(code);
      if (prevTimer) {
        clearTimeout(prevTimer);
      }
      room = {
        ...room,
        lastActionSummary: `${device.deviceName}에서 ${delaySec}초 뒤 화면꺼짐/백그라운드 진동 테스트를 예약했습니다 (지금 폰 화면을 끄세요!)`,
        lastActionAt: now,
        lastActionDeviceName: device.deviceName,
        serverNow: now,
      };
      const timer = setTimeout(() => {
        delayedTestAlarmTimers.delete(code);
        const fireNow = Date.now();
        let currentRoom = getOrCreateRoom(code);
        currentRoom = triggerTestAlarmNow(currentRoom, device.deviceName, fireNow, tzOffsetMinutes);
        rooms.set(code, currentRoom);
        saveRoomsToDisk();
        broadcastRoomState(code);
        sendRoomWebPush(code, {
          type: 'ALARM_RINGING',
          roomCode: code,
          title: `00:00 남음 🔔 ${currentRoom.cycleNumber}회차 알림!`,
          body: '터치하여 알림 끄기 (다음 50분 자동 시작)',
          tag: 'overtime-sync-alarm',
        });
      }, delayMs);
      delayedTestAlarmTimers.set(code, timer);
      break;
    }
    case 'PAUSE': {
      room = pauseTimer(room, device.deviceName, now);
      break;
    }
    case 'RESUME': {
      room = resumeTimer(room, device.deviceName, now);
      break;
    }
    case 'RESET': {
      room = resetTimer(room, device.deviceName, now, tzOffsetMinutes);
      sendRoomWebPush(code, {
        type: 'ALARM_DISMISSED',
        roomCode: code,
      });
      break;
    }
    case 'UPDATE_SETTINGS': {
      room = updateTimerSettings(
        room,
        {
          designatedStartTime: payload.designatedStartTime,
          intervalSeconds: payload.intervalSeconds,
          soundEnabled: payload.soundEnabled,
          vibrationEnabled: payload.vibrationEnabled,
          dailyResetTime: payload.dailyResetTime,
        },
        device.deviceName,
        now,
        tzOffsetMinutes
      );
      break;
    }
    case 'DELETE_LOG': {
      const logId = payload.logId;
      room = {
        ...room,
        logs: room.logs.filter((l) => l.id !== logId),
        lastActionSummary: `${device.deviceName}에서 체크 기록 항목을 삭제했습니다`,
        lastActionAt: now,
        lastActionDeviceName: device.deviceName,
        serverNow: now,
      };
      break;
    }
    case 'CLEAR_LOGS': {
      room = {
        ...room,
        logs: [],
        lastActionSummary: `${device.deviceName}에서 전체 체크 기록을 초기화했습니다`,
        lastActionAt: now,
        lastActionDeviceName: device.deviceName,
        serverNow: now,
      };
      break;
    }
    case 'HEARTBEAT':
    default: {
      room.serverNow = now;
      break;
    }
  }

  rooms.set(code, room);
  saveRoomsToDisk();
  broadcastRoomState(code);
  return room;
}

async function startServer() {
  loadRoomsFromDisk();
  loadPushSubscriptionsFromDisk();

  const app = express();
  app.use(express.json());

  // Lightweight health check endpoint for Render & UptimeRobot keep-alive pings
  app.get('/api/health', (_req, res) => {
    res.status(200).json({
      ok: true,
      status: 'alive',
      serverNow: Date.now(),
    });
  });

  // App metadata endpoint (returns public APP_URL or RENDER_EXTERNAL_URL for mobile QR code pairing)
  app.get('/api/app-info', (_req, res) => {
    res.json({
      appUrl: process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || '',
      serverNow: Date.now(),
    });
  });

  // Web Push VAPID public key endpoint
  app.get('/api/push/vapid-public-key', (_req, res) => {
    res.json({ publicKey: vapidKeys.publicKey });
  });

  // Register Web Push subscription for a room so alarms wake up the phone when screen is OFF
  app.post('/api/room/:roomCode/push-subscribe', (req, res) => {
    const code = normalizeRoomCode(req.params.roomCode);
    const subscription = req.body?.subscription as webpush.PushSubscription | undefined;
    if (!subscription || !subscription.endpoint) {
      res.status(400).json({ ok: false });
      return;
    }
    let map = roomPushSubscriptions.get(code);
    if (!map) {
      map = new Map();
      roomPushSubscriptions.set(code, map);
    }
    map.set(subscription.endpoint, subscription);
    savePushSubscriptionsToDisk();
    res.json({ ok: true, count: map.size });
  });

  // Get room state + register heartbeat for device presence
  app.get('/api/room/:roomCode', (req, res) => {
    const code = normalizeRoomCode(req.params.roomCode);
    const deviceId = (req.query.deviceId as string) || '';
    const deviceName = (req.query.deviceName as string) || '웹 기기';
    const deviceType = ((req.query.deviceType as string) === 'mobile' ? 'mobile' : 'desktop') as DeviceType;

    const room = getOrCreateRoom(code);
    const now = Date.now();
    if (deviceId) {
      const idx = room.devices.findIndex((d) => d.deviceId === deviceId);
      if (idx >= 0) {
        room.devices[idx] = {
          ...room.devices[idx],
          deviceName,
          deviceType,
          lastSeenAt: now,
        };
      } else {
        room.devices.push({
          deviceId,
          deviceName,
          deviceType,
          connectedAt: now,
          lastSeenAt: now,
        });
      }
    }
    const evaluated = evaluateTimerTick(room, now);
    if (evaluated.transitioned) {
      rooms.set(code, evaluated.state);
      saveRoomsToDisk();
      broadcastRoomState(code);
      if (evaluated.transitionType === 'ALARM_TRIGGERED') {
        sendRoomWebPush(code, {
          type: 'ALARM_RINGING',
          roomCode: code,
          title: `00:00 남음 🔔 ${evaluated.state.cycleNumber}회차 알림!`,
          body: '터치하여 알림 끄기 (다음 50분 자동 시작)',
          tag: 'overtime-sync-alarm',
        });
      }
    } else {
      syncRoomDevices(code);
    }

    res.json({
      state: {
        ...getOrCreateRoom(code),
        serverNow: Date.now(),
      },
    });
  });

  // Perform room action via HTTP POST (works alongside WebSocket for 100% reliability)
  app.post('/api/room/:roomCode/action', (req, res) => {
    const code = normalizeRoomCode(req.params.roomCode);
    const { action, payload = {}, device } = req.body || {};
    const safeDevice = {
      deviceId: device?.deviceId || `dev-${Date.now()}`,
      deviceName: device?.deviceName || '사용자 기기',
      deviceType: (device?.deviceType === 'mobile' ? 'mobile' : 'desktop') as DeviceType,
    };

    const updated = applyRoomAction(code, action, payload, safeDevice);
    res.json({
      state: {
        ...updated,
        serverNow: Date.now(),
      },
    });
  });

  const server = http.createServer(app);

  // WebSocket Server on /ws for instant low-latency cross-device sync
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    let meta: ClientSocketMeta | null = null;

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'JOIN_ROOM') {
          const roomCode = normalizeRoomCode(msg.roomCode);
          const deviceId = msg.device?.deviceId || `ws-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const deviceName = msg.device?.deviceName || '연결된 기기';
          const deviceType: DeviceType = msg.device?.deviceType === 'mobile' ? 'mobile' : 'desktop';

          if (meta) {
            clients.delete(meta);
          }
          meta = { ws, roomCode, deviceId, deviceName, deviceType };
          clients.add(meta);

          broadcastRoomState(roomCode);
          return;
        }

        if (msg.type === 'ROOM_ACTION') {
          const roomCode = normalizeRoomCode(msg.roomCode || meta?.roomCode || 'SYNC-50');
          const safeDevice = {
            deviceId: msg.device?.deviceId || meta?.deviceId || `ws-${Date.now()}`,
            deviceName: msg.device?.deviceName || meta?.deviceName || '연결된 기기',
            deviceType: ((msg.device?.deviceType || meta?.deviceType) === 'mobile'
              ? 'mobile'
              : 'desktop') as DeviceType,
          };
          applyRoomAction(roomCode, msg.action, msg.payload || {}, safeDevice);
        }
      } catch (err) {
        console.error('WS message error:', err);
      }
    });

    ws.on('close', () => {
      if (meta) {
        const oldRoom = meta.roomCode;
        clients.delete(meta);
        const room = rooms.get(oldRoom);
        if (room) {
          room.devices = room.devices.filter((d) => d.deviceId !== meta!.deviceId);
        }
        broadcastRoomState(oldRoom);
      }
    });
  });

  // Authoritative 500ms server tick loop to trigger scheduled starts and alarms simultaneously on all devices
  // Also re-sends Web Push every 6 seconds while RINGING (up to 90s) so a locked phone with screen OFF
  // continues vibrating even when mobile OS freezes background tab timers!
  setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms.entries()) {
      const result = evaluateTimerTick(room, now);
      if (result.transitioned) {
        rooms.set(code, result.state);
        saveRoomsToDisk();
        broadcastRoomState(code);
        if (result.transitionType === 'ALARM_TRIGGERED') {
          sendRoomWebPush(code, {
            type: 'ALARM_RINGING',
            roomCode: code,
            title: `00:00 남음 🔔 ${result.state.cycleNumber}회차 알림!`,
            body: '터치하여 알림 끄기 (다음 50분 자동 시작)',
            tag: 'overtime-sync-alarm',
          });
        }
      } else if (
        room.status === 'RINGING' &&
        room.ringingStartedAtEpochMs !== null &&
        now - room.ringingStartedAtEpochMs < 90000
      ) {
        const lastSent = lastAlarmPushSentAt.get(code) || 0;
        if (now - lastSent >= 5400) {
          sendRoomWebPush(code, {
            type: 'ALARM_RINGING',
            roomCode: code,
            title: `00:00 남음 🔔 ${room.cycleNumber}회차 알림!`,
            body: '터치하여 알림 끄기 (다음 50분 자동 시작)',
            tag: 'overtime-sync-alarm',
          });
        }
      }
    }
  }, 500);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`OvertimeSync Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
