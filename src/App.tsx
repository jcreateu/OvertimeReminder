import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  BellRing,
  Volume2,
  VolumeX,
  QrCode,
  Smartphone,
  Monitor,
  CheckCircle2,
  CalendarClock,
  Bell,
  Radio,
  PictureInPicture2,
  Minimize2,
  Maximize2,
  ExternalLink,
  GripVertical,
} from 'lucide-react';
import {
  RoomTimerState,
  DeviceType,
  createInitialRoomState,
  evaluateTimerTick,
  formatDurationMs,
  calculateOvertimeSummary,
  getLogicalDateString,
  PC_NOWBAR_STORAGE_KEY,
  PcNowBarDockPreset,
  NowBarShapeStyle,
  PcNowBarStoredLayout,
  createDefaultPcNowBarLayout,
  parsePcNowBarLayout,
  clampPcNowBarCoordinates,
  clampPcNowBarDimensions,
  formatWindowTitleBarText,
} from './utils/overtimeEngine';
import { soundEngine } from './utils/soundEngine';
import { nowBarManager } from './utils/nowBarManager';
import { wakeLockManager, WakeLockStatusSnapshot } from './utils/wakeLockManager';
import { AlarmOverlayModal } from './components/AlarmOverlayModal';
import { DevicePairModal } from './components/DevicePairModal';
import { OvertimeLogSection } from './components/OvertimeLogSection';
import { MobileNowBar } from './components/MobileNowBar';

function detectDefaultDevice(): { deviceId: string; deviceName: string; deviceType: DeviceType } {
  if (typeof window === 'undefined') {
    return { deviceId: 'srv-default', deviceName: '사무실 PC', deviceType: 'desktop' };
  }
  const savedId = window.localStorage.getItem('overtime_device_id');
  const savedName = window.localStorage.getItem('overtime_device_name');
  const savedType = window.localStorage.getItem('overtime_device_type') as DeviceType | null;

  const isMobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
  const isNarrowScreen = window.innerWidth <= 640;
  const inferredType: DeviceType =
    savedType === 'mobile' || savedType === 'desktop'
      ? savedType
      : isMobileUA || isNarrowScreen
      ? 'mobile'
      : 'desktop';

  const deviceId =
    savedId || `dev-${Math.random().toString(36).slice(2, 8)}-${Date.now().toString(36).slice(-4)}`;
  const deviceName =
    savedName || (inferredType === 'mobile' ? '내 스마트폰 (Mobile)' : '사무실 데스크탑 (PC)');

  window.localStorage.setItem('overtime_device_id', deviceId);
  return { deviceId, deviceName, deviceType: inferredType };
}

function getInitialRoomCode(): string {
  if (typeof window === 'undefined') return 'SYNC-50';
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get('room');
  if (fromQuery && fromQuery.trim()) {
    const clean = fromQuery.trim().toUpperCase();
    window.localStorage.setItem('overtime_room_code', clean);
    return clean;
  }
  return window.localStorage.getItem('overtime_room_code') || 'SYNC-50';
}

export default function App() {
  const [roomCode, setRoomCode] = useState<string>(getInitialRoomCode);
  const [deviceInfo, setDeviceInfo] = useState(detectDefaultDevice);
  const [roomState, setRoomState] = useState<RoomTimerState>(() =>
    createInitialRoomState(getInitialRoomCode())
  );
  const [serverOffsetMs, setServerOffsetMs] = useState<number>(0);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [designatedInput, setDesignatedInput] = useState<string>('18:00');
  const [overtimeStartInput, setOvertimeStartInput] = useState<string>('18:00');
  const [dailyResetInput, setDailyResetInput] = useState<string>('03:00');
  const [customMinutesInput, setCustomMinutesInput] = useState<string>('50');
  const [isPairModalOpen, setIsPairModalOpen] = useState<boolean>(false);
  const [publicAppUrl, setPublicAppUrl] = useState<string>('');
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [isMediaNowBarEnabled, setIsMediaNowBarEnabled] = useState<boolean>(false);
  const [isTextNotifEnabled, setIsTextNotifEnabled] = useState<boolean>(false);
  const [isNowBarBatterySaver, setIsNowBarBatterySaver] = useState<boolean>(() =>
    nowBarManager.getBatterySaverMode()
  );
  const [isPcMiniBarOpen, setIsPcMiniBarOpen] = useState<boolean>(false);
  const [pcNowBarLayout, setPcNowBarLayout] = useState<PcNowBarStoredLayout>(() => {
    if (typeof window === 'undefined') return createDefaultPcNowBarLayout();
    const raw = window.localStorage.getItem(PC_NOWBAR_STORAGE_KEY);
    if (raw) {
      return parsePcNowBarLayout(raw);
    }
    const isDesktopViewport = window.innerWidth >= 768;
    return {
      ...createDefaultPcNowBarLayout(),
      isOpen: isDesktopViewport,
      dockPreset: 'taskbar-right',
    };
  });
  const isCompactTaskbarMode = pcNowBarLayout.isOpen;
  const [vibTestFeedback, setVibTestFeedback] = useState<string>('');
  const [statusBarFeedback, setStatusBarFeedback] = useState<string>('');
  const [notifPermission, setNotifPermission] = useState<string>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'default'
  );
  const [wakeLockStatus, setWakeLockStatus] = useState<WakeLockStatusSnapshot>(() =>
    wakeLockManager.getSnapshot()
  );

  const wsRef = useRef<WebSocket | null>(null);
  const wsConnectedRef = useRef<boolean>(false);
  const prevStatusRef = useRef<string>('IDLE');
  const roomStateRef = useRef<RoomTimerState>(roomState);
  const serverOffsetRef = useRef<number>(0);
  const lastWorkerPollAtRef = useRef<number>(0);
  const hasEditedDesignatedRef = useRef<boolean>(false);
  const hasEditedOvertimeStartRef = useRef<boolean>(false);
  const hasEditedDailyResetRef = useRef<boolean>(false);
  const dragBarOffsetRef = useRef<{ startMouseX: number; startMouseY: number; origX: number; origY: number } | null>(
    null
  );
  const resizeBarStartRef = useRef<{
    startMouseX: number;
    startMouseY: number;
    origWidth: number;
    origHeight: number;
  } | null>(null);
  const compactBarRef = useRef<HTMLDivElement | null>(null);

  // Synchronously starts or stops the alarm sound/vibration/notification without waiting for React useEffect
  // so alarms fire immediately at 00:00 even when the main window is unfocused, occluded, or minimized!
  const syncAlarmEngineWithState = useCallback((nextState: RoomTimerState) => {
    const prev = prevStatusRef.current;
    const curr = nextState.status;
    if (curr === prev) return;
    prevStatusRef.current = curr;

    if (curr === 'RINGING') {
      const intervalMin = Math.max(1, Math.round(nextState.intervalSeconds / 60));
      soundEngine.startAlarmLoop(nextState.cycleNumber, intervalMin);
    } else if (prev === 'RINGING') {
      soundEngine.stopAlarmLoop();
    }
  }, []);

  // Synchronously pushes fresh countdown & status to Phone Media Now Bar, Phone Text Notification,
  // PC Document PiP Bar, and document.title without waiting for React's useEffect (which browsers defer when hidden)!
  const syncExternalNowBars = useCallback((state: RoomTimerState, syncedNowMs: number) => {
    const freshSummary = calculateOvertimeSummary(state, syncedNowMs);
    nowBarManager.updateNowBarDisplay(state, freshSummary);
    if (typeof document !== 'undefined') {
      document.title = formatWindowTitleBarText(state, freshSummary);
    }
  }, []);

  const updatePcNowBarLayout = useCallback(
    (updater: (prev: PcNowBarStoredLayout) => PcNowBarStoredLayout) => {
      setPcNowBarLayout((prev) => {
        const next = updater(prev);
        if (typeof window !== 'undefined') {
          try {
            window.localStorage.setItem(PC_NOWBAR_STORAGE_KEY, JSON.stringify(next));
          } catch {
            // Ignore storage errors
          }
        }
        return next;
      });
    },
    []
  );

  // Fetch public APP_URL for mobile QR code pairing
  useEffect(() => {
    fetch('/api/app-info')
      .then((r) => r.json())
      .then((data) => {
        if (data?.appUrl) setPublicAppUrl(data.appUrl);
      })
      .catch(() => {});
  }, []);

  // Automatically register Web Push subscription on load & first touch when Notification permission is granted
  // so a phone paired via QR code wakes up at 00:00 even if the timer was started from the PC!
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const trySubscribe = () => {
      if ('Notification' in window && Notification.permission === 'granted') {
        nowBarManager.subscribeWebPush(roomCode, deviceInfo.deviceId).catch(() => {});
      }
    };
    trySubscribe();
    window.addEventListener('pointerdown', trySubscribe, { passive: true });
    window.addEventListener('touchstart', trySubscribe, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', trySubscribe);
      window.removeEventListener('touchstart', trySubscribe);
    };
  }, [roomCode, deviceInfo.deviceId, notifPermission]);

  const applyIncomingState = useCallback(
    (incoming: RoomTimerState) => {
      if (!incoming) return;
      let offset = serverOffsetRef.current;
      if (typeof incoming.serverNow === 'number') {
        offset = incoming.serverNow - Date.now();
        serverOffsetRef.current = offset;
        setServerOffsetMs(offset);
        nowBarManager.setServerOffsetMs(offset);
      }
      const soundOn = incoming.soundEnabled !== false;
      const vibOn = incoming.vibrationEnabled !== false;
      soundEngine.setMuted(!soundOn);
      soundEngine.setVibrationEnabled(vibOn);

      const syncedNow = Date.now() + offset;
      // Evaluate against current synchronized clock in case targetEndEpochMs already passed
      const evaluated = evaluateTimerTick(
        {
          ...incoming,
          soundEnabled: soundOn,
          vibrationEnabled: vibOn,
        },
        syncedNow
      );
      const nextState = evaluated.state;

      roomStateRef.current = nextState;
      syncAlarmEngineWithState(nextState);
      syncExternalNowBars(nextState, syncedNow);
      setRoomState(nextState);

      if (!hasEditedDesignatedRef.current && nextState.designatedStartTime) {
        setDesignatedInput(nextState.designatedStartTime);
      }
      if (!hasEditedOvertimeStartRef.current && (nextState.overtimeStartTime || nextState.designatedStartTime)) {
        setOvertimeStartInput(nextState.overtimeStartTime || nextState.designatedStartTime);
      }
      if (!hasEditedDailyResetRef.current && nextState.dailyResetTime) {
        setDailyResetInput(nextState.dailyResetTime);
      }
      if (nextState.intervalSeconds >= 60 && nextState.intervalSeconds % 60 === 0) {
        setCustomMinutesInput(String(nextState.intervalSeconds / 60));
      }
    },
    [syncAlarmEngineWithState, syncExternalNowBars]
  );

  // WebSocket connection + auto-reconnect
  useEffect(() => {
    let reconnectTimer: number | null = null;
    let isUnmounted = false;

    const connectWs = () => {
      if (isUnmounted || typeof window === 'undefined') return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws`;

      try {
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          if (isUnmounted) return;
          wsConnectedRef.current = true;
          setWsConnected(true);
          ws.send(
            JSON.stringify({
              type: 'JOIN_ROOM',
              roomCode,
              device: deviceInfo,
            })
          );
        };

        ws.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data);
            if (data.type === 'ROOM_STATE' && data.state) {
              applyIncomingState(data.state);
            }
          } catch {
            // Ignore malformed message
          }
        };

        ws.onclose = () => {
          if (isUnmounted) return;
          wsConnectedRef.current = false;
          setWsConnected(false);
          reconnectTimer = window.setTimeout(connectWs, 1500);
        };

        ws.onerror = () => {
          ws.close();
        };
      } catch {
        reconnectTimer = window.setTimeout(connectWs, 2000);
      }
    };

    connectWs();

    return () => {
      isUnmounted = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [roomCode, deviceInfo, applyIncomingState]);

  const fetchRoomState = useCallback(() => {
    const q = new URLSearchParams({
      deviceId: deviceInfo.deviceId,
      deviceName: deviceInfo.deviceName,
      deviceType: deviceInfo.deviceType,
    });
    fetch(`/api/room/${encodeURIComponent(roomCode)}?${q.toString()}`)
      .then((r) => r.json())
      .then((data) => {
        if (data?.state) applyIncomingState(data.state);
      })
      .catch(() => {});
  }, [roomCode, deviceInfo, applyIncomingState]);

  // HTTP sync + visibility/focus handlers
  useEffect(() => {
    const handleVisibilityOrFocus = () => {
      setNowTick(Date.now());
      fetchRoomState();
    };

    fetchRoomState();
    const pollIntervalMs = wsConnected ? 10000 : 3000;
    const pollId = window.setInterval(fetchRoomState, pollIntervalMs);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    window.addEventListener('focus', handleVisibilityOrFocus);
    window.addEventListener('blur', handleVisibilityOrFocus);
    return () => {
      window.clearInterval(pollId);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      window.removeEventListener('blur', handleVisibilityOrFocus);
    };
  }, [fetchRoomState, wsConnected]);

  // 1000ms (1Hz) local clock ticker for countdown, Now Bar display, AND instant unfocused alarm trigger:
  // Uses a single inline Web Worker ticker (exempt from background-tab throttling) and falls back
  // to setInterval ONLY if Workers are unavailable so `tick()` never runs twice per second.
  useEffect(() => {
    const tick = () => {
      const now = Date.now();
      const syncedNow = now + serverOffsetRef.current;
      const current = roomStateRef.current;

      const evaluated = evaluateTimerTick(current, syncedNow);
      const activeState = evaluated.transitioned ? evaluated.state : current;

      const pollIntervalMs = wsConnectedRef.current ? 20000 : 4000;
      if (evaluated.transitioned) {
        roomStateRef.current = activeState;
        syncAlarmEngineWithState(activeState);
        setRoomState(activeState);
        fetchRoomState();
      } else if (now - lastWorkerPollAtRef.current >= pollIntervalMs) {
        lastWorkerPollAtRef.current = now;
        fetchRoomState();
      }

      syncExternalNowBars(activeState, syncedNow);
      setNowTick(now);
    };

    let worker: Worker | null = null;
    let workerBlobUrl: string | null = null;
    let fallbackIntervalId: number | null = null;

    if (typeof window !== 'undefined' && 'Worker' in window) {
      try {
        const workerCode = 'setInterval(function(){ postMessage("tick"); }, 1000);';
        const blob = new Blob([workerCode], { type: 'application/javascript' });
        workerBlobUrl = URL.createObjectURL(blob);
        worker = new Worker(workerBlobUrl);
        worker.onmessage = () => {
          tick();
        };
      } catch {
        worker = null;
      }
    }

    if (!worker && typeof window !== 'undefined') {
      fallbackIntervalId = window.setInterval(tick, 1000);
    }

    return () => {
      if (fallbackIntervalId !== null) {
        window.clearInterval(fallbackIntervalId);
      }
      if (worker) {
        worker.terminate();
      }
      if (workerBlobUrl) {
        URL.revokeObjectURL(workerBlobUrl);
      }
    };
  }, [fetchRoomState, syncAlarmEngineWithState, syncExternalNowBars]);

  // Backup effect in case roomState.status is updated from any other source
  useEffect(() => {
    syncAlarmEngineWithState(roomState);
  }, [roomState, syncAlarmEngineWithState]);

  const synchronizedNowMs = nowTick + serverOffsetMs;
  const summary = calculateOvertimeSummary(roomState, synchronizedNowMs);
  const remainingMs = summary.remainingMs;
  const todayDateStr = getLogicalDateString(synchronizedNowMs, roomState.dailyResetTime || '03:00');
  const isFirstTimeEntryToday = roomState.initialTimeConfiguredDate !== todayDateStr;

  // Dispatch room action via HTTP POST (which broadcasts over WebSocket to all clients),
  // falling back to WS send only if HTTP fetch fails so actions are never executed twice!
  const dispatchAction = useCallback(
    async (action: string, payload: Record<string, unknown> = {}) => {
      soundEngine.unlockAudio();
      nowBarManager.subscribeWebPush(roomCode, deviceInfo.deviceId).catch(() => {});

      try {
        const res = await fetch(`/api/room/${encodeURIComponent(roomCode)}/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action,
            payload,
            device: deviceInfo,
          }),
        });
        const data = await res.json();
        if (data?.state) {
          applyIncomingState(data.state);
          return;
        }
      } catch {
        // Fallback to WebSocket below if HTTP fails
      }

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'ROOM_ACTION',
            roomCode,
            action,
            payload,
            device: deviceInfo,
          })
        );
      }
    },
    [roomCode, deviceInfo, applyIncomingState]
  );

  // Bind callbacks for Phone Notification Shade actions & PC Always-On-Top Mini Bar buttons
  useEffect(() => {
    nowBarManager.setCallbacks({
      onPause: () => dispatchAction('PAUSE'),
      onResume: () => dispatchAction('RESUME'),
      onStartImmediate: () => dispatchAction('START_IMMEDIATE'),
      onDismissAlarm: () => dispatchAction('DISMISS_ALARM', { memo: '미니 나우바/알림표시줄에서 해제' }),
      onToggleSound: () => {
        const nextSound = !roomState.soundEnabled;
        soundEngine.setMuted(!nextSound);
        dispatchAction('UPDATE_SETTINGS', { soundEnabled: nextSound });
      },
      onPipStateChange: (open) => setIsPcMiniBarOpen(open),
      onDocPipWindowChange: (pipWin) => {
        void wakeLockManager.setPipWindow(pipWin);
      },
      onMediaNowBarStateChange: (enabled) => setIsMediaNowBarEnabled(enabled),
      onTextNotifStateChange: (enabled) => setIsTextNotifEnabled(enabled),
      onLayoutChange: (nextLayout) => setPcNowBarLayout(nextLayout),
      onBackgroundTick: (nowMs) => setNowTick(nowMs),
      onLocalStateTransition: (nextState) => {
        roomStateRef.current = nextState;
        syncAlarmEngineWithState(nextState);
        syncExternalNowBars(nextState, Date.now() + serverOffsetRef.current);
        setRoomState(nextState);
        fetchRoomState();
      },
    });
  }, [dispatchAction, roomState.soundEnabled, syncAlarmEngineWithState, syncExternalNowBars, fetchRoomState]);

  // Subscribe to real OS Screen Wake Lock sentinel status & synchronize with timer status
  useEffect(() => {
    const unsubscribe = wakeLockManager.subscribe((snap) => {
      setWakeLockStatus(snap);
    });
    return () => {
      unsubscribe();
      void wakeLockManager.releaseAll();
    };
  }, []);

  useEffect(() => {
    void wakeLockManager.setTimerStatus(roomState.status);
  }, [roomState.status]);

  // Listen for ServiceWorker notification shade button clicks (from public/sw.js)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const handleSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'NOTIFICATION_ACTION') {
        if (roomState.status === 'RINGING' || event.data.action === 'dismiss') {
          dispatchAction('DISMISS_ALARM', { memo: '스마트폰 알림표시줄에서 해제' });
        } else if (roomState.status === 'RUNNING' && event.data.action === 'toggle') {
          dispatchAction('PAUSE');
        } else if (roomState.status === 'PAUSED' && event.data.action === 'toggle') {
          dispatchAction('RESUME');
        } else if (roomState.status === 'IDLE' && event.data.action === 'toggle') {
          dispatchAction('START_IMMEDIATE');
        }
      }
    };
    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => navigator.serviceWorker.removeEventListener('message', handleSwMessage);
  }, [dispatchAction, roomState.status]);

  // Update browser tab / PiP title dynamically with Remaining Time, Next Alarm, and Total Overtime
  useEffect(() => {
    document.title = formatWindowTitleBarText(roomState, summary);
  }, [roomState, summary]);

  const handleChangeRoomCode = (newCode: string) => {
    const clean = newCode.trim().toUpperCase() || 'SYNC-50';
    setRoomCode(clean);
    window.localStorage.setItem('overtime_room_code', clean);
    const url = new URL(window.location.href);
    url.searchParams.set('room', clean);
    window.history.replaceState({}, '', url.toString());
  };

  const handleChangeDeviceInfo = (name: string, type: DeviceType) => {
    const updated = { ...deviceInfo, deviceName: name, deviceType: type };
    setDeviceInfo(updated);
    window.localStorage.setItem('overtime_device_name', name);
    window.localStorage.setItem('overtime_device_type', type);
  };

  const handleToggleSound = () => {
    const nextSoundEnabled = !roomState.soundEnabled;
    soundEngine.setMuted(!nextSoundEnabled);
    if (nextSoundEnabled) {
      soundEngine.unlockAudio();
      soundEngine.playChimeOnce();
    }
    dispatchAction('UPDATE_SETTINGS', { soundEnabled: nextSoundEnabled });
  };

  const handleToggleVibration = () => {
    const nextVibrationEnabled = roomState.vibrationEnabled === false;
    soundEngine.setVibrationEnabled(nextVibrationEnabled);
    if (nextVibrationEnabled) {
      soundEngine.triggerVibrationOnce(true);
    }
    dispatchAction('UPDATE_SETTINGS', { vibrationEnabled: nextVibrationEnabled });
  };

  const handleTestVibrationAndSound = () => {
    soundEngine.unlockAudio();
    if (roomState.soundEnabled) {
      soundEngine.playChimeOnce();
    }
    const vibrated = soundEngine.triggerVibrationOnce(true);
    setVibTestFeedback(
      vibrated
        ? '진동 및 알림음 신호를 전송했습니다 (스마트폰 진동 작동)'
        : '알림 신호 전송됨 (진동 모터가 있는 스마트폰에서 진동이 울립니다)'
    );
    window.setTimeout(() => setVibTestFeedback(''), 3500);
  };

  const handleToggleMediaNowBar = async () => {
    soundEngine.unlockAudio();
    nowBarManager.subscribeWebPush(roomCode, deviceInfo.deviceId).catch(() => {});
    if (isMediaNowBarEnabled) {
      await nowBarManager.disableMediaNowBar();
      setIsMediaNowBarEnabled(false);
      setStatusBarFeedback('① 미디어 나우바를 껐습니다.');
    } else {
      const res = await nowBarManager.enableMediaNowBar(roomState, summary);
      setIsMediaNowBarEnabled(res.ok);
      setStatusBarFeedback(res.message);
    }
  };

  const handleToggleTextNotif = async () => {
    soundEngine.unlockAudio();
    nowBarManager.subscribeWebPush(roomCode, deviceInfo.deviceId).catch(() => {});
    if (isTextNotifEnabled) {
      await nowBarManager.disableTextNotification();
      setIsTextNotifEnabled(false);
      setStatusBarFeedback('② 일반 알림창 표출을 껐습니다.');
    } else {
      const res = await nowBarManager.enableTextNotification(roomState, summary);
      setIsTextNotifEnabled(res.ok);
      if (typeof window !== 'undefined' && 'Notification' in window) {
        setNotifPermission(Notification.permission);
      }
      setStatusBarFeedback(res.message);
    }
  };

  const handleSetNowBarBatterySaver = (enabled: boolean) => {
    setIsNowBarBatterySaver(enabled);
    nowBarManager.setBatterySaverMode(enabled, roomState, summary);
    setStatusBarFeedback(
      enabled
        ? '⚡ 초절전 모드(1분 단위 OS 상단바 갱신)가 적용되었습니다. 스마트폰 백그라운드 배터리 소모가 대폭 줄어듭니다.'
        : '⏱️ 1초 단위 실시간 갱신 모드가 적용되었습니다. (매초 OS 알림을 갱신하므로 배터리 소모가 증가할 수 있습니다)'
    );
  };

  const handleTogglePcMiniBar = async () => {
    soundEngine.unlockAudio();
    nowBarManager.subscribeWebPush(roomCode, deviceInfo.deviceId).catch(() => {});
    const res = await nowBarManager.togglePcAlwaysOnTopMiniBar(
      roomState,
      summary,
      pcNowBarLayout.shapeStyle
    );
    if (res.mode === 'persistent-bar') {
      updatePcNowBarLayout((prev) => ({ ...prev, isOpen: true }));
      setStatusBarFeedback(res.message);
    } else if (res.mode === 'closed') {
      setStatusBarFeedback('');
    } else {
      setStatusBarFeedback(res.message);
    }
  };

  const handleSetNowBarShape = (shapeStyle: NowBarShapeStyle) => {
    updatePcNowBarLayout((prev) => ({
      ...prev,
      isOpen: true,
      shapeStyle,
      width: null,
      height: null,
      pipWidth: null,
      pipHeight: null,
    }));
    nowBarManager.setShapeStyle(shapeStyle, roomState, summary);
  };

  const handleSetPcNowBarPreset = (preset: PcNowBarDockPreset) => {
    updatePcNowBarLayout((prev) => ({
      ...prev,
      isOpen: true,
      dockPreset: preset,
      x: preset === 'custom' ? prev.x : null,
      y: preset === 'custom' ? prev.y : null,
    }));
  };

  const handleAdjustPcNowBarSize = (deltaWidth: number, deltaHeight: number) => {
    if (typeof window === 'undefined') return;
    const barEl = compactBarRef.current;
    const rect = barEl?.getBoundingClientRect();
    updatePcNowBarLayout((prev) => {
      const defaultWidth =
        prev.shapeStyle === 'ultra-mini'
          ? 250
          : prev.shapeStyle === 'card-2row'
          ? 370
          : prev.shapeStyle === 'pill-dock'
          ? 470
          : 540;
      const defaultHeight =
        prev.shapeStyle === 'ultra-mini'
          ? 36
          : prev.shapeStyle === 'card-2row'
          ? 112
          : prev.shapeStyle === 'pill-dock'
          ? 54
          : 46;
      const baseW = prev.width ?? (rect && rect.width > 0 ? Math.round(rect.width) : defaultWidth);
      const baseH = prev.height ?? (rect && rect.height > 0 ? Math.round(rect.height) : defaultHeight);
      const clampedDims = clampPcNowBarDimensions(
        baseW + deltaWidth,
        baseH + deltaHeight,
        window.innerWidth,
        window.innerHeight,
        prev.shapeStyle
      );
      return {
        ...prev,
        isOpen: true,
        width: clampedDims.width,
        height: clampedDims.height,
        pipWidth: clampedDims.width,
        pipHeight: clampedDims.height,
      };
    });
    window.setTimeout(() => {
      nowBarManager.setShapeStyle(pcNowBarLayout.shapeStyle, roomState, summary);
    }, 0);
  };

  const handleChangePcNowBarOpacity = (nextOpacity: number) => {
    const clampedOpacity = Math.max(0.15, Math.min(1, Math.round(nextOpacity * 100) / 100));
    updatePcNowBarLayout((prev) => ({
      ...prev,
      isOpen: true,
      opacity: clampedOpacity,
    }));
  };

  const handleResetPcNowBarLayout = () => {
    updatePcNowBarLayout((prev) => ({
      ...prev,
      isOpen: true,
      dockPreset: 'taskbar-right',
      x: null,
      y: null,
      width: null,
      height: null,
      opacity: 0.95,
      screenX: null,
      screenY: null,
      pipWidth: null,
      pipHeight: null,
    }));
    nowBarManager.setShapeStyle(pcNowBarLayout.shapeStyle, roomState, summary);
  };

  const handleBarPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (
      (e.target as HTMLElement).closest('button') ||
      (e.target as HTMLElement).closest('[data-resize-handle="true"]')
    ) {
      return;
    }
    const barEl = compactBarRef.current;
    if (!barEl || typeof window === 'undefined') return;
    const rect = barEl.getBoundingClientRect();
    dragBarOffsetRef.current = {
      startMouseX: e.clientX,
      startMouseY: e.clientY,
      origX: rect.left,
      origY: rect.top,
    };

    const handlePointerMove = (moveEvt: PointerEvent) => {
      if (!dragBarOffsetRef.current) return;
      const dx = moveEvt.clientX - dragBarOffsetRef.current.startMouseX;
      const dy = moveEvt.clientY - dragBarOffsetRef.current.startMouseY;
      const clamped = clampPcNowBarCoordinates(
        dragBarOffsetRef.current.origX + dx,
        dragBarOffsetRef.current.origY + dy,
        window.innerWidth,
        window.innerHeight,
        rect.width,
        rect.height
      );
      updatePcNowBarLayout((prev) => ({
        ...prev,
        isOpen: true,
        dockPreset: 'custom',
        x: clamped.x,
        y: clamped.y,
      }));
    };

    const handlePointerUp = () => {
      dragBarOffsetRef.current = null;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  const handleBarResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    const barEl = compactBarRef.current;
    if (!barEl || typeof window === 'undefined') return;
    const rect = barEl.getBoundingClientRect();
    resizeBarStartRef.current = {
      startMouseX: e.clientX,
      startMouseY: e.clientY,
      origWidth: rect.width,
      origHeight: rect.height,
    };

    const handlePointerMove = (moveEvt: PointerEvent) => {
      const startSnap = resizeBarStartRef.current;
      if (!startSnap) return;
      const dx = moveEvt.clientX - startSnap.startMouseX;
      const dy = moveEvt.clientY - startSnap.startMouseY;
      const targetRawW = startSnap.origWidth + dx;
      const targetRawH = startSnap.origHeight + dy;
      updatePcNowBarLayout((prev) => {
        const clampedDims = clampPcNowBarDimensions(
          targetRawW,
          targetRawH,
          window.innerWidth,
          window.innerHeight,
          prev.shapeStyle
        );
        return {
          ...prev,
          isOpen: true,
          width: clampedDims.width,
          height: clampedDims.height,
          pipWidth: clampedDims.width,
          pipHeight: clampedDims.height,
        };
      });
    };

    const handlePointerUp = () => {
      resizeBarStartRef.current = null;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  const handleRequestNotificationPermission = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    try {
      const perm = await Notification.requestPermission();
      setNotifPermission(perm);
    } catch {
      // Ignore
    }
  };

  const intervalLabel =
    roomState.intervalSeconds >= 60 && roomState.intervalSeconds % 60 === 0
      ? `${roomState.intervalSeconds / 60}분`
      : `${roomState.intervalSeconds}초`;

  const progressPercentage = (() => {
    if (roomState.status === 'RINGING') return 100;
    if (roomState.status === 'IDLE' || roomState.status === 'SCHEDULED_WAITING') return 0;
    const totalMs = roomState.intervalSeconds * 1000;
    if (totalMs <= 0) return 0;
    return Math.min(100, Math.max(0, ((totalMs - remainingMs) / totalMs) * 100));
  })();

  const currentClockString = new Date(synchronizedNowMs).toLocaleTimeString('ko-KR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 pb-24">
      {/* Top Navigation Bar — Compact 3-Zone Contract */}
      <header className="flex items-center justify-between gap-4 px-4 sm:px-6 py-2.5 bg-white border-b border-slate-200">
        {/* Zone 1: Single text element wordmark */}
        <a
          href="#top"
          className="text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          OvertimeSync
        </a>

        {/* Zone 2: 4 concise single-line text navigation links */}
        <nav aria-label="주요 메뉴" className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
          <a
            href="#timer-workspace"
            className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
          >
            타이머 제어
          </a>
          <a
            href="#device-sync-panel"
            className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
          >
            기기 연동 현황
          </a>
          <a
            href="#overtime-log-section"
            className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
          >
            초과근무 기록
          </a>
          <a
            href="#how-it-works"
            className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
          >
            나우바 · 작동 원리
          </a>
        </nav>

        {/* Zone 3: 1 primary action */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setIsPairModalOpen(true)}
            className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            모바일 QR 연동
          </button>
        </div>
      </header>

      {/* Main Content Container — Pulled up directly to the top on both Phone and PC */}
      <main id="top" className="flex-1 w-full max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 pt-3 pb-6 sm:pt-5 sm:pb-8 space-y-5">
        {/* Primary 2-Column Workspace Grid (items-start so Left Box never stretches or sags down) */}
        <div
          id="timer-workspace"
          className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start"
        >
          {/* Left Column (7 cols): Synchronized 50-Minute Timer Instrument & Start Controls */}
          <div className="lg:col-span-7 flex flex-col justify-start rounded-2xl bg-white border border-slate-200 p-4 sm:p-6 space-y-4">
            {/* Instrument Header Metadata + Sound ON/OFF Control */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                <span className="font-semibold text-slate-900">
                  현재 상태:{' '}
                  {roomState.status === 'IDLE' && `대기 중 (금일 ${roomState.cycleNumber}회차 대기)`}
                  {roomState.status === 'SCHEDULED_WAITING' &&
                    `지정 시각(${roomState.designatedStartTime}) 대기 중 (${roomState.cycleNumber}회차)`}
                  {roomState.status === 'RUNNING' && `${roomState.cycleNumber}회차 카운트다운 작동 중`}
                  {roomState.status === 'PAUSED' && `${roomState.cycleNumber}회차 일시정지됨`}
                  {roomState.status === 'RINGING' &&
                    `🔔 ${roomState.cycleNumber}회차 알림 울림 중 (해제 대기)`}
                </span>
                <span aria-hidden="true">·</span>
                <span>알림 주기 {intervalLabel}</span>
                <span aria-hidden="true">·</span>
                <span
                  data-testid="daily-cumulative-cycle-badge"
                  className="font-semibold text-blue-700"
                >
                  금일 누적 {roomState.cycleNumber}회차 (매일 {roomState.dailyResetTime || '03:00'} 초기화)
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleTestVibrationAndSound}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  소리·진동 테스트
                </button>
                <button
                  type="button"
                  onClick={handleToggleSound}
                  data-testid="sound-toggle-button"
                  className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    roomState.soundEnabled
                      ? 'border-blue-600 bg-blue-50 text-blue-700 hover:bg-blue-100'
                      : 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
                  }`}
                >
                  {roomState.soundEnabled ? (
                    <Volume2 className="h-4 w-4" />
                  ) : (
                    <VolumeX className="h-4 w-4" />
                  )}
                  <span>{roomState.soundEnabled ? '알림 소리 ON' : '알림 소리 OFF'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleToggleVibration}
                  data-testid="vibration-toggle-button"
                  className={`min-h-[36px] px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    roomState.vibrationEnabled !== false
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                      : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
                  }`}
                >
                  <Smartphone className="h-4 w-4" />
                  <span>
                    {roomState.vibrationEnabled !== false ? '폰 진동 ON' : '폰 진동 OFF'}
                  </span>
                </button>
              </div>
            </div>

            {vibTestFeedback && (
              <div className="rounded-xl bg-slate-900 text-white px-4 py-2.5 text-xs font-medium">
                {vibTestFeedback}
              </div>
            )}

            {/* Central Digital Readout Display */}
            <div
              data-testid="timer-display-surface"
              className={`rounded-2xl border p-5 sm:p-6 text-center transition-colors ${
                roomState.status === 'RINGING'
                  ? 'bg-red-50/70 border-red-300'
                  : roomState.status === 'RUNNING'
                  ? 'bg-slate-900 border-slate-900 text-white'
                  : 'bg-slate-50 border-slate-200 text-slate-900'
              }`}
            >
              <div className="text-xs font-medium opacity-80">
                {roomState.status === 'SCHEDULED_WAITING'
                  ? `지정 시작 시각(${roomState.designatedStartTime})까지 남은 시간`
                  : roomState.status === 'RINGING'
                  ? `${roomState.cycleNumber}회차 초과근무 체크 알림이 울리고 있습니다! 알림창을 끄면 다음 주기가 시작됩니다`
                  : '다음 초과근무 알림까지 남은 시간'}
              </div>

              <div
                data-testid="countdown-readout"
                className={`mt-2 text-5xl sm:text-6xl font-bold font-digital tracking-tight ${
                  roomState.status === 'RINGING' ? 'text-red-600' : ''
                }`}
              >
                {formatDurationMs(remainingMs)}
              </div>

              <div className="mt-2.5 space-y-1 text-xs sm:text-sm font-medium opacity-95">
                <div>
                  다음 알림{' '}
                  <strong data-testid="metric-next-alarm-time" className="font-mono-tabular">
                    {summary.nextAlarmHourMinuteText}
                  </strong>
                </div>
                <div>
                  총 초과근무{' '}
                  <strong data-testid="metric-total-overtime" className="font-mono-tabular">
                    {summary.totalOvertimeHoursMinutesText}
                  </strong>
                </div>
              </div>

              {/* Progress Bar */}
              <div className="mt-4 w-full h-2 rounded-full bg-slate-200/30 overflow-hidden">
                <div
                  className={`h-full transition-transform duration-200 origin-left ${
                    roomState.status === 'RINGING'
                      ? 'bg-red-600'
                      : roomState.status === 'RUNNING'
                      ? 'bg-blue-500'
                      : 'bg-slate-400'
                  }`}
                  style={{ transform: `scaleX(${progressPercentage / 100})` }}
                />
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs opacity-80">
                <span>최근 동기화: {roomState.lastActionSummary}</span>
              </div>
            </div>

            {/* Primary Action Controls (Start 50m Immediately, Pause/Resume, Reset) */}
            <div className="space-y-4">
              {roomState.status === 'RINGING' ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <button
                    type="button"
                    onClick={() => dispatchAction('DISMISS_ALARM', { memo: '' })}
                    className="sm:col-span-2 min-h-[52px] flex items-center justify-center gap-2 rounded-xl bg-red-600 px-6 py-3.5 text-base font-bold text-white hover:bg-red-700 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <CheckCircle2 className="h-5 w-5 shrink-0" />
                    <span>
                      알림 끄기 · 다음 {intervalLabel} 시작 ({roomState.cycleNumber + 1}회차)
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="start-immediate-50m-button"
                    onClick={() => dispatchAction('START_IMMEDIATE')}
                    className="min-h-[52px] flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-4 py-3 text-xs font-bold text-white hover:bg-blue-700 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Play className="h-4 w-4 fill-current shrink-0" />
                    <span>{intervalLabel} 즉시 새로 시작</span>
                  </button>
                </div>
              ) : roomState.status === 'IDLE' || roomState.status === 'SCHEDULED_WAITING' ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <button
                    type="button"
                    data-testid="start-immediate-50m-button"
                    onClick={() => dispatchAction('START_IMMEDIATE')}
                    className="sm:col-span-2 min-h-[48px] flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 py-3 text-sm font-bold text-white hover:bg-blue-700 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Play className="h-4 w-4 fill-current shrink-0" />
                    <span>지금 바로 {intervalLabel} 타이머 즉시 시작</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => dispatchAction('RESET')}
                    className="min-h-[48px] flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <RotateCcw className="h-4 w-4 shrink-0" />
                    <span>초기화</span>
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {/* Immediate 50m Restart Button: Stops current timer and restarts from 50:00 immediately */}
                  <button
                    type="button"
                    data-testid="start-immediate-50m-button"
                    onClick={() => dispatchAction('START_IMMEDIATE')}
                    className="min-h-[48px] flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-4 py-3 text-xs sm:text-sm font-bold text-white hover:bg-blue-700 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Play className="h-4 w-4 fill-current shrink-0" />
                    <span>{intervalLabel} 타이머 즉시 시작</span>
                  </button>

                  {roomState.status === 'RUNNING' ? (
                    <button
                      type="button"
                      onClick={() => dispatchAction('PAUSE')}
                      className="min-h-[48px] flex items-center justify-center gap-1.5 rounded-xl bg-amber-600 px-4 py-3 text-xs sm:text-sm font-bold text-white hover:bg-amber-700 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Pause className="h-4 w-4 fill-current shrink-0" />
                      <span>일시정지</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => dispatchAction('RESUME')}
                      className="min-h-[48px] flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-3 text-xs sm:text-sm font-bold text-white hover:bg-emerald-700 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <Play className="h-4 w-4 fill-current shrink-0" />
                      <span>재개 ({formatDurationMs(remainingMs)})</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => dispatchAction('RESET')}
                    className="min-h-[48px] flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <RotateCcw className="h-4 w-4 shrink-0" />
                    <span>초기화</span>
                  </button>
                </div>
              )}

              {/* Start Time Configuration: 1 Input on First Entry Today, 2 Separate Inputs Afterwards */}
              <div className="pt-4 border-t border-slate-200 space-y-4">
                {isFirstTimeEntryToday ? (
                  <div
                    data-testid="initial-daily-time-box"
                    className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="designated-time-input"
                        className="block text-xs font-bold text-slate-900"
                      >
                        초과근무 및 알림 시작 시간 (오늘 최초 입력)
                      </label>
                      <span className="text-[11px] font-medium text-blue-600">
                        최초 1회 통합 입력
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-relaxed">
                      일자별 최초 입력 시 입력한 시각이 <strong>초과근무 시작 시간</strong>이자{' '}
                      <strong>알림 시작 시간</strong>으로 동시에 설정됩니다. 이후에는 두 시간을 각각 따로 수정할 수 있습니다.
                    </p>
                    <div className="flex items-center gap-2 pt-0.5">
                      <input
                        id="designated-time-input"
                        type="time"
                        value={designatedInput}
                        onChange={(e) => {
                          hasEditedDesignatedRef.current = true;
                          hasEditedOvertimeStartRef.current = true;
                          setDesignatedInput(e.target.value);
                          setOvertimeStartInput(e.target.value);
                        }}
                        className="w-40 min-h-[42px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono-tabular text-slate-900 focus:border-blue-600 focus:outline-none"
                      />
                      <button
                        type="button"
                        data-testid="initial-time-submit-button"
                        onClick={() => {
                          hasEditedDesignatedRef.current = false;
                          hasEditedOvertimeStartRef.current = false;
                          dispatchAction('START_DESIGNATED', {
                            designatedStartTime: designatedInput,
                            overtimeStartTime: designatedInput,
                            tzOffsetMinutes: new Date().getTimezoneOffset(),
                          });
                        }}
                        className="min-h-[42px] px-4 py-2 rounded-lg bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <CalendarClock className="h-3.5 w-3.5 shrink-0" />
                        <span>시작 시간 적용</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    data-testid="separate-daily-time-boxes"
                    className="grid grid-cols-1 sm:grid-cols-2 gap-3"
                  >
                    {/* Box 1: 초과근무 시작 시간 (총 초과근무 시간 산정 기준) */}
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2">
                      <label
                        htmlFor="overtime-start-time-input"
                        className="block text-xs font-bold text-slate-900"
                      >
                        초과근무 시작 시간 (총 시간 산정 기준)
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          id="overtime-start-time-input"
                          type="time"
                          value={overtimeStartInput}
                          onChange={(e) => {
                            hasEditedOvertimeStartRef.current = true;
                            setOvertimeStartInput(e.target.value);
                          }}
                          className="w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono-tabular text-slate-900 focus:border-blue-600 focus:outline-none"
                        />
                        <button
                          type="button"
                          data-testid="overtime-start-submit-button"
                          onClick={() => {
                            hasEditedOvertimeStartRef.current = false;
                            dispatchAction('SET_OVERTIME_START', {
                              overtimeStartTime: overtimeStartInput,
                              tzOffsetMinutes: new Date().getTimezoneOffset(),
                            });
                          }}
                          className="min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-800 text-xs font-semibold text-white hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          적용
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        현재 기준: <strong className="font-mono-tabular text-slate-700">{roomState.overtimeStartTime || roomState.designatedStartTime}</strong>부터 총 초과근무 시간 산정
                      </p>
                    </div>

                    {/* Box 2: 알림 시작 시간 (50분 주기 알림 기준) */}
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2">
                      <label
                        htmlFor="designated-time-input"
                        className="block text-xs font-bold text-slate-900"
                      >
                        알림 시작 시간 ({intervalLabel} 주기 기준)
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          id="designated-time-input"
                          type="time"
                          value={designatedInput}
                          onChange={(e) => {
                            hasEditedDesignatedRef.current = true;
                            setDesignatedInput(e.target.value);
                          }}
                          className="w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono-tabular text-slate-900 focus:border-blue-600 focus:outline-none"
                        />
                        <button
                          type="button"
                          data-testid="designated-start-submit-button"
                          onClick={() => {
                            hasEditedDesignatedRef.current = false;
                            dispatchAction('START_DESIGNATED', {
                              designatedStartTime: designatedInput,
                              tzOffsetMinutes: new Date().getTimezoneOffset(),
                            });
                          }}
                          className="min-h-[40px] px-3 py-1.5 rounded-lg bg-blue-600 text-xs font-semibold text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          적용
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        현재 기준: <strong className="font-mono-tabular text-slate-700">{roomState.designatedStartTime}</strong>부터 {intervalLabel} 간격 알림
                      </p>
                    </div>
                  </div>
                )}

                {/* Interval Duration Selector (50분 기본 + 테스트 프리셋) */}
                <div className="space-y-1.5">
                  <label
                    htmlFor="custom-minutes-input"
                    className="block text-xs font-semibold text-slate-800"
                  >
                    반복 알림 단위 설정 (기본 50분 단위 · 알림창 끈 시점부터 다음 주기 시작)
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        dispatchAction('UPDATE_SETTINGS', { intervalSeconds: 50 * 60 })
                      }
                      className={`min-h-[40px] px-3.5 py-2 rounded-lg border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        roomState.intervalSeconds === 50 * 60
                          ? 'border-blue-600 bg-blue-50 text-blue-700'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      50분 (표준)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        dispatchAction('UPDATE_SETTINGS', { intervalSeconds: 30 * 60 })
                      }
                      className={`min-h-[40px] px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        roomState.intervalSeconds === 30 * 60
                          ? 'border-blue-600 bg-blue-50 text-blue-700'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      30분
                    </button>
                    <button
                      type="button"
                      onClick={() => dispatchAction('UPDATE_SETTINGS', { intervalSeconds: 10 })}
                      className={`min-h-[40px] px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        roomState.intervalSeconds === 10
                          ? 'border-blue-600 bg-blue-50 text-blue-700'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      10초(검증용)
                    </button>
                    <div className="flex items-center gap-1.5 w-28">
                      <input
                        id="custom-minutes-input"
                        type="number"
                        min={1}
                        max={240}
                        aria-label="직접 분 단위 입력"
                        value={customMinutesInput}
                        onChange={(e) => setCustomMinutesInput(e.target.value)}
                        onBlur={() => {
                          const mins = parseInt(customMinutesInput, 10);
                          if (mins >= 1 && mins <= 240) {
                            dispatchAction('UPDATE_SETTINGS', { intervalSeconds: mins * 60 });
                          }
                        }}
                        className="w-full min-h-[40px] rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono-tabular text-slate-900 focus:border-blue-600 focus:outline-none"
                      />
                      <span className="text-xs text-slate-500 shrink-0">분</span>
                    </div>
                  </div>
                </div>

                {/* Daily Cycle Accumulation & Reset Time Configuration (Default 03:00 AM) */}
                <div
                  data-testid="daily-reset-time-config-box"
                  className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="daily-reset-time-input"
                      className="block text-xs font-bold text-slate-900"
                    >
                      초과근무 회차 누적 · 일일 초기화 시간 설정 (기본 새벽 03:00)
                    </label>
                    <span className="text-[11px] font-semibold text-blue-700 font-mono-tabular">
                      현재 {roomState.cycleNumber}회차 누적 중 · 매일 {roomState.dailyResetTime || '03:00'} 초기화
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    같은 날 내에서는 타이머를 초기화하거나 50분 즉시 시작을 눌러도 회차가 <strong>1회차로 리셋되지 않고 계속 누적</strong>됩니다. 설정한 초기화 시각(기본 <strong>새벽 03:00</strong>)이 지나면 새 근무일로 전환되어 1회차부터 다시 시작됩니다.
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <input
                      id="daily-reset-time-input"
                      data-testid="daily-reset-time-input"
                      type="time"
                      value={dailyResetInput}
                      onChange={(e) => {
                        hasEditedDailyResetRef.current = true;
                        setDailyResetInput(e.target.value);
                      }}
                      className="w-36 min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono-tabular text-slate-900 focus:border-blue-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      data-testid="daily-reset-time-submit-button"
                      onClick={() => {
                        hasEditedDailyResetRef.current = false;
                        dispatchAction('UPDATE_SETTINGS', {
                          dailyResetTime: dailyResetInput,
                          tzOffsetMinutes: new Date().getTimezoneOffset(),
                        });
                      }}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      초기화 시각 적용
                    </button>

                    {/* Quick Presets */}
                    <div className="flex items-center gap-1.5">
                      {[
                        { time: '03:00', label: '새벽 03:00 (기본)' },
                        { time: '04:00', label: '새벽 04:00' },
                        { time: '00:00', label: '자정 00:00' },
                      ].map((preset) => {
                        const isSelected = (roomState.dailyResetTime || '03:00') === preset.time;
                        return (
                          <button
                            key={preset.time}
                            type="button"
                            onClick={() => {
                              hasEditedDailyResetRef.current = false;
                              setDailyResetInput(preset.time);
                              dispatchAction('UPDATE_SETTINGS', {
                                dailyResetTime: preset.time,
                                tzOffsetMinutes: new Date().getTimezoneOffset(),
                              });
                            }}
                            className={`min-h-[34px] px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                              isSelected
                                ? 'border-blue-600 bg-blue-50 text-blue-700'
                                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column (5 cols): Real-Time PC & Phone Sync Panel + Mobile Now Bar Config */}
          <div
            id="device-sync-panel"
            className="lg:col-span-5 flex flex-col justify-between rounded-2xl bg-white border border-slate-200 p-6 sm:p-8 space-y-6"
          >
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-200">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    폰 알림표시줄 &amp; PC 작업표시줄 미니 나우바
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    현재 채널 <strong className="font-mono-tabular text-slate-800">{roomCode}</strong>에{' '}
                    <strong className="font-mono-tabular text-slate-900">
                      {roomState.devices.length}대
                    </strong>{' '}
                    접속 중
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setIsPairModalOpen(true)}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-800 hover:bg-slate-100 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <QrCode className="h-3.5 w-3.5 text-blue-600" />
                  <span>기기 추가 / QR</span>
                </button>
              </div>

              {statusBarFeedback && (
                <div className="rounded-xl bg-blue-50 border border-blue-200 px-3.5 py-2.5 text-xs font-medium text-blue-900">
                  {statusBarFeedback}
                </div>
              )}

              {/* 1. Smartphone Two Independent Notifications (미디어 나우바 & 일반 알림창 개별 ON/OFF) */}
              <div className="rounded-xl bg-slate-900 text-white p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-slate-200">
                    1. 스마트폰 상단 알림 2종 개별 설정 (원하는 알림만 선택 가능)
                  </div>
                  <span className="text-[11px] font-semibold text-emerald-400">
                    {isNowBarBatterySaver ? '⚡ 초절전 모드 작동 중' : '⏱️ 1초 실시간 모드'}
                  </span>
                </div>

                {/* Battery Saver Mode Selector for Phone OS Now Bar / Notification */}
                <div className="rounded-lg bg-slate-800/90 border border-slate-700 p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-slate-200">
                      스마트폰 상단바 갱신 주기 (배터리 소모 제어)
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      data-testid="battery-saver-on-button"
                      onClick={() => handleSetNowBarBatterySaver(true)}
                      className={`min-h-[34px] px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer ${
                        isNowBarBatterySaver
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-700/80 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      ⚡ 초절전 1분 단위
                    </button>
                    <button
                      type="button"
                      data-testid="battery-saver-off-button"
                      onClick={() => handleSetNowBarBatterySaver(false)}
                      className={`min-h-[34px] px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                        !isNowBarBatterySaver
                          ? 'bg-amber-600 text-white'
                          : 'bg-slate-700/80 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      ⏱️ 1초 단위 실시간 표시 (기본)
                    </button>
                  </div>
                  <p className="text-[10px] text-slate-300 leading-relaxed">
                    {isNowBarBatterySaver
                      ? '⚡ 초절전 모드: 앱 화면 내에서는 1초 단위로 표시되고, 폰 상단바/잠금화면 나우바만 1분 단위로 갱신하여 안드로이드 시스템 깨움(IPC)과 배터리 소모를 98% 줄입니다.'
                      : '⏱️ 1초 실시간 모드: 폰 상단바/잠금화면 나우바도 매초(MM:SS) 갱신합니다. 안드로이드 시스템 UI가 매초 깨어나므로 배터리가 빠르게 소모될 수 있습니다.'}
                  </p>
                </div>

                {/* Toggle ①: Media Now Bar */}
                <div className="rounded-lg bg-slate-800/90 border border-slate-700 p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Radio className="h-4 w-4 text-blue-400 shrink-0" />
                      <span className="text-xs font-bold">
                        ① 미디어 나우바 (상단 플레이어 · 잠금화면 나우바)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handleToggleMediaNowBar}
                      data-testid="phone-media-nowbar-button"
                      className={`min-h-[32px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                        isMediaNowBarEnabled
                          ? 'bg-blue-600 text-white'
                          : 'bg-slate-700 text-slate-200 hover:bg-slate-600'
                      }`}
                    >
                      {isMediaNowBarEnabled ? '켜짐 (ON)' : '켜기 (OFF)'}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    까만 단색 배경에{' '}
                    <strong className="text-white">
                      {isNowBarBatterySaver
                        ? `${Math.max(1, Math.ceil(remainingMs / 60000))}분 남음`
                        : `${formatDurationMs(remainingMs)} 남음`}{' '}
                      • ({summary.nextAlarmColonTimeText} 예정)
                    </strong>
                    과 진행바를 고정합니다. (무음 오디오 루프를 유지하므로 장시간 미사용 시에는② 일반 알림창만 켜두시면 배터리가 훨씬 절약됩니다)
                  </p>
                </div>

                {/* Toggle ②: Standard Chrome Text Notification */}
                <div className="rounded-lg bg-slate-800/90 border border-slate-700 p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Bell className="h-4 w-4 text-emerald-400 shrink-0" />
                      <span className="text-xs font-bold">
                        ② 일반 알림창 (크롬 텍스트 알림 · 저전력 추천)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handleToggleTextNotif}
                      data-testid="phone-text-notif-button"
                      className={`min-h-[32px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                        isTextNotifEnabled
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-700 text-slate-200 hover:bg-slate-600'
                      }`}
                    >
                      {isTextNotifEnabled ? '켜짐 (ON)' : '켜기 (OFF)'}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    알림창에{' '}
                    <strong className="text-white">
                      {isNowBarBatterySaver
                        ? `${Math.max(1, Math.ceil(remainingMs / 60000))}분 남음`
                        : `${formatDurationMs(remainingMs)} 남음`}
                    </strong>{' '}
                    제목과{' '}
                    <strong className="text-white">
                      ({summary.nextAlarmColonTimeText} 예정) · 총 {summary.totalOvertimeHoursMinutesText}
                    </strong>
                    을 표시합니다. (무음 오디오 없이 동작하여 배터리 소모가 가장 적습니다)
                  </p>
                </div>
              </div>

              {/* 2. PC & Mobile Now Bar Shape Selector (4 Styles) + Taskbar / PiP Controls */}
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <PictureInPicture2 className="h-4 w-4 text-blue-600 shrink-0" />
                    <span className="text-xs font-bold text-slate-900">
                      2. 나우바 모양 선택 (4종) &amp; PC 작업표시줄/항상 위 창
                    </span>
                  </div>
                  <a
                    href={`${
                      publicAppUrl && publicAppUrl.startsWith('http')
                        ? publicAppUrl.replace(/\/$/, '')
                        : typeof window !== 'undefined'
                        ? window.location.origin
                        : ''
                    }/?room=${encodeURIComponent(roomCode)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] font-semibold text-blue-600 hover:underline flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <span>독립 탭 열기</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>

                {/* 4 Selectable Now Bar Shape Options */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-slate-700">
                      나우바 모양 옵션 (클릭 시 즉시 변경 · 자동 저장)
                    </span>
                    <span data-testid="selected-shape-label" className="text-blue-600 font-bold">
                      {pcNowBarLayout.shapeStyle === 'card-2row'
                        ? '2줄 기본 카드형'
                        : pcNowBarLayout.shapeStyle === 'pill-dock'
                        ? '캡슐 알약형'
                        : pcNowBarLayout.shapeStyle === 'ultra-mini'
                        ? '초소형 미니형'
                        : '1줄 가로바형'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      data-testid="shape-single-line"
                      onClick={() => handleSetNowBarShape('single-line')}
                      className={`px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                        pcNowBarLayout.shapeStyle === 'single-line'
                          ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                          : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      <div className="text-xs font-bold">① 1줄 가로바형</div>
                      <div
                        className={`text-[10px] mt-0.5 ${
                          pcNowBarLayout.shapeStyle === 'single-line' ? 'text-blue-100' : 'text-slate-500'
                        }`}
                      >
                        작업표시줄 위 한 줄 통합
                      </div>
                    </button>

                    <button
                      type="button"
                      data-testid="shape-ultra-mini"
                      onClick={() => handleSetNowBarShape('ultra-mini')}
                      className={`px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                        pcNowBarLayout.shapeStyle === 'ultra-mini'
                          ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                          : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      <div className="text-xs font-bold">② 초소형 미니형</div>
                      <div
                        className={`text-[10px] mt-0.5 ${
                          pcNowBarLayout.shapeStyle === 'ultra-mini' ? 'text-blue-100' : 'text-slate-500'
                        }`}
                      >
                        시간·버튼만 남긴 최소 크기
                      </div>
                    </button>

                    <button
                      type="button"
                      data-testid="shape-card-2row"
                      onClick={() => handleSetNowBarShape('card-2row')}
                      className={`px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                        pcNowBarLayout.shapeStyle === 'card-2row'
                          ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                          : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      <div className="text-xs font-bold">③ 2줄 기본 카드형</div>
                      <div
                        className={`text-[10px] mt-0.5 ${
                          pcNowBarLayout.shapeStyle === 'card-2row' ? 'text-blue-100' : 'text-slate-500'
                        }`}
                      >
                        큰 숫자와 하단 요약 2줄 박스
                      </div>
                    </button>

                    <button
                      type="button"
                      data-testid="shape-pill-dock"
                      onClick={() => handleSetNowBarShape('pill-dock')}
                      className={`px-2.5 py-2 rounded-lg border text-left transition-colors cursor-pointer ${
                        pcNowBarLayout.shapeStyle === 'pill-dock'
                          ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                          : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      <div className="text-xs font-bold">④ 캡슐 알약형</div>
                      <div
                        className={`text-[10px] mt-0.5 ${
                          pcNowBarLayout.shapeStyle === 'pill-dock' ? 'text-blue-100' : 'text-slate-500'
                        }`}
                      >
                        원형 재생 버튼과 둥근 캡슐 독
                      </div>
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={handleTogglePcMiniBar}
                    data-testid="pc-always-on-top-button"
                    className={`min-h-[40px] px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                      isPcMiniBarOpen
                        ? 'bg-blue-700 text-white'
                        : 'bg-slate-900 text-white hover:bg-slate-800'
                    }`}
                  >
                    <PictureInPicture2 className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {isPcMiniBarOpen ? '항상 위 미니 나우바 닫기' : '항상 위 미니 나우바 띄우기'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      updatePcNowBarLayout((prev) => ({
                        ...prev,
                        isOpen: !prev.isOpen,
                      }))
                    }
                    data-testid="compact-taskbar-mode-button"
                    className="min-h-[40px] px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {isCompactTaskbarMode ? (
                      <>
                        <Maximize2 className="h-3.5 w-3.5 shrink-0" />
                        <span>미니 나우바 숨기기</span>
                      </>
                    ) : (
                      <>
                        <Minimize2 className="h-3.5 w-3.5 shrink-0" />
                        <span>미니 나우바 띄우기</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Saved Position & Size Presets (localStorage persisted) */}
                <div className="pt-1 border-t border-slate-200/80 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500">
                    <span className="font-semibold text-slate-700">
                      나우바 위치 · 창 크기 저장 (새로고침 시에도 자동 복원)
                    </span>
                    <span data-testid="pc-nowbar-saved-badge" className="text-blue-600 font-medium">
                      {(() => {
                        const posLabel =
                          pcNowBarLayout.dockPreset === 'custom' &&
                          pcNowBarLayout.x !== null &&
                          pcNowBarLayout.y !== null
                            ? `위치 (${pcNowBarLayout.x}, ${pcNowBarLayout.y})`
                            : pcNowBarLayout.dockPreset === 'taskbar-left'
                            ? '작업표시줄 좌측 위'
                            : pcNowBarLayout.dockPreset === 'top-right'
                            ? '우측 상단'
                            : '작업표시줄 우측 위';
                        const pipPosLabel =
                          pcNowBarLayout.screenX !== null && pcNowBarLayout.screenY !== null
                            ? ` · 창 좌표 (${pcNowBarLayout.screenX}, ${pcNowBarLayout.screenY})`
                            : '';
                        const sizeW = pcNowBarLayout.width ?? pcNowBarLayout.pipWidth;
                        const sizeH = pcNowBarLayout.height ?? pcNowBarLayout.pipHeight;
                        const sizeLabel =
                          sizeW !== null && sizeH !== null
                            ? ` · 크기 ${sizeW}×${sizeH}px 저장됨`
                            : ' · 저장됨';
                        return `${posLabel}${pipPosLabel}${sizeLabel}`;
                      })()}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="preset-taskbar-right"
                      onClick={() => handleSetPcNowBarPreset('taskbar-right')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer ${
                        pcNowBarLayout.dockPreset === 'taskbar-right'
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      작업표시줄 우측 위 (기본)
                    </button>
                    <button
                      type="button"
                      data-testid="preset-taskbar-left"
                      onClick={() => handleSetPcNowBarPreset('taskbar-left')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer ${
                        pcNowBarLayout.dockPreset === 'taskbar-left'
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      작업표시줄 좌측 위
                    </button>
                    <button
                      type="button"
                      data-testid="preset-top-right"
                      onClick={() => handleSetPcNowBarPreset('top-right')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer ${
                        pcNowBarLayout.dockPreset === 'top-right'
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                      }`}
                    >
                      화면 우측 상단
                    </button>
                  </div>

                  {/* Size adjustment & Reset controls */}
                  <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-[11px] font-semibold text-slate-600 mr-1">
                        창 크기 조절:
                      </span>
                      <button
                        type="button"
                        data-testid="pc-nowbar-width-minus"
                        onClick={() => handleAdjustPcNowBarSize(-28, 0)}
                        className="px-2 py-0.5 rounded bg-white border border-slate-300 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                      >
                        너비 -
                      </button>
                      <button
                        type="button"
                        data-testid="pc-nowbar-width-plus"
                        onClick={() => handleAdjustPcNowBarSize(28, 0)}
                        className="px-2 py-0.5 rounded bg-white border border-slate-300 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                      >
                        너비 +
                      </button>
                      <button
                        type="button"
                        data-testid="pc-nowbar-height-minus"
                        onClick={() => handleAdjustPcNowBarSize(0, -6)}
                        className="px-2 py-0.5 rounded bg-white border border-slate-300 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                      >
                        높이 -
                      </button>
                      <button
                        type="button"
                        data-testid="pc-nowbar-height-plus"
                        onClick={() => handleAdjustPcNowBarSize(0, 6)}
                        className="px-2 py-0.5 rounded bg-white border border-slate-300 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                      >
                        높이 +
                      </button>
                    </div>
                    <button
                      type="button"
                      data-testid="pc-nowbar-reset-layout-button"
                      onClick={handleResetPcNowBarLayout}
                      className="px-2 py-0.5 rounded bg-slate-200/80 hover:bg-slate-300/80 text-[11px] font-semibold text-slate-700 cursor-pointer"
                    >
                      위치·크기 기본값 복원
                    </button>
                  </div>

                  {/* Opacity Slider for #compact-taskbar-overlay */}
                  <div className="pt-1.5 border-t border-slate-200/70 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <label
                        htmlFor="pc-nowbar-opacity-slider"
                        className="font-semibold text-slate-700"
                      >
                        화면 내 PC 나우바 투명도 조절 (뒤쪽 화면 가림 방지)
                      </label>
                      <span
                        data-testid="pc-nowbar-opacity-value"
                        className="font-mono-tabular font-bold text-blue-600"
                      >
                        {Math.round((pcNowBarLayout.opacity ?? 0.95) * 100)}%
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        id="pc-nowbar-opacity-slider"
                        data-testid="pc-nowbar-opacity-slider"
                        type="range"
                        min={15}
                        max={100}
                        step={5}
                        value={Math.round((pcNowBarLayout.opacity ?? 0.95) * 100)}
                        onChange={(e) =>
                          handleChangePcNowBarOpacity(Number(e.target.value) / 100)
                        }
                        className="w-full h-1.5 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-blue-600"
                      />
                      <div className="flex items-center gap-1 shrink-0">
                        {[0.35, 0.65, 0.95].map((presetOpacity) => (
                          <button
                            key={presetOpacity}
                            type="button"
                            onClick={() => handleChangePcNowBarOpacity(presetOpacity)}
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border cursor-pointer ${
                              Math.abs((pcNowBarLayout.opacity ?? 0.95) - presetOpacity) < 0.03
                                ? 'bg-blue-600 text-white border-blue-600'
                                : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-100'
                            }`}
                          >
                            {Math.round(presetOpacity * 100)}%
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <p className="text-[10px] text-slate-500 leading-relaxed">
                    💡 <strong>듀얼 모니터 위치 저장 안내:</strong> 2번째 모니터로 옮긴 창 좌표(음수 좌표 포함)도 자동 저장됩니다. 만약 크롬 보안 정책으로 인해 ‘항상 위 미니 나우바’가 1번 모니터에서 먼저 열릴 경우, 상단의 <strong>[독립 탭 열기]</strong>를 눌러 2번 모니터에 둔 상태에서 나우바를 띄우면 항상 2번 모니터 위치에 고정됩니다.
                  </p>

                  {/* PC Sleep Prevention (Screen Wake Lock API) */}
                  <div
                    data-testid="pc-wakelock-section"
                    data-wakelock-state={wakeLockStatus.state}
                    className="pt-2 border-t border-slate-200/80 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Monitor className="h-3.5 w-3.5 text-slate-700 shrink-0" />
                          <span className="text-xs font-bold text-slate-900">
                            타이머 예약 대기 · 실행 중 PC 잠자기(절전) 방지
                          </span>
                        </div>
                        <div
                          data-testid="pc-wakelock-live-status"
                          className={`text-[11px] font-semibold mt-0.5 ${
                            wakeLockStatus.state === 'active-main' ||
                            wakeLockStatus.state === 'active-pip' ||
                            wakeLockStatus.state === 'active-both'
                              ? 'text-emerald-700'
                              : wakeLockStatus.state === 'blocked-iframe' ||
                                wakeLockStatus.state === 'blocked-error' ||
                                wakeLockStatus.state === 'unsupported'
                              ? 'text-red-600'
                              : wakeLockStatus.state === 'paused-hidden'
                              ? 'text-amber-700'
                              : 'text-slate-500'
                          }`}
                        >
                          {wakeLockStatus.state === 'active-both'
                            ? '● 실제 작동 중 (메인 창 + 항상 위 창 모두 OS 절전 차단 유지)'
                            : wakeLockStatus.state === 'active-pip'
                            ? '● 실제 작동 중 (항상 위 미니 나우바 창으로 OS 절전 차단 유지)'
                            : wakeLockStatus.state === 'active-main'
                            ? '● 실제 작동 중 (OS 화면 꺼짐·잠자기 차단됨 — powercfg로 확인 가능)'
                            : wakeLockStatus.state === 'standby'
                            ? '○ 대기 중 (타이머 시작 예약 대기·실행 시 OS 절전 방지 자동 활성화)'
                            : wakeLockStatus.state === 'paused-hidden'
                            ? '▲ 일시 해제됨 (창 최소화/다른 탭 전환 — 창을 다시 보거나 항상 위 창을 열면 재작동)'
                            : wakeLockStatus.state === 'blocked-iframe'
                            ? '✕ 미리보기 창(iframe) 권한 차단됨 — 상단 [독립 탭 열기]에서 열어야 실제 작동'
                            : wakeLockStatus.state === 'blocked-error'
                            ? `✕ 브라우저 차단: ${wakeLockStatus.errorMessage ?? '권한 거부됨'}`
                            : wakeLockStatus.state === 'unsupported'
                            ? '✕ 미지원 브라우저 (최신 Chrome / Edge 필요)'
                            : '꺼짐 (PC 기본 절전 설정 따름)'}
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid="pc-wakelock-toggle-button"
                        disabled={!wakeLockStatus.supported}
                        onClick={() => {
                          void wakeLockManager.setEnabled(!wakeLockStatus.enabled);
                        }}
                        className={`min-h-[34px] px-3 py-1.5 rounded-lg text-xs font-bold transition-colors shrink-0 whitespace-nowrap cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                          wakeLockStatus.enabled
                            ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                            : 'bg-white text-slate-800 border border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        {wakeLockStatus.enabled ? '켜짐 (ON)' : '꺼짐 (OFF)'}
                      </button>
                    </div>
                    <p className="text-[10px] text-slate-500 leading-relaxed">
                      크롬/엣지 표준 <strong>Screen Wake Lock API</strong>를 호출해 타이머 시작 예약 대기 중(예: 18:00 시작 대기) 및 실행 중인 동안 Windows/Mac 화면 꺼짐과 자동 잠자기 전환을 막습니다. (브라우저 보안 규칙상 메인 창을 완전히 최소화하면 일시 해제되지만, <strong>[항상 위 미니 나우바]</strong>를 화면에 띄워두면 메인 창을 최소화해도 절전 방지가 계속 유지됩니다.)
                    </p>
                  </div>
                </div>
              </div>

              {/* Current Device Identity Card */}
              <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-4 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-500">내 현재 접속 기기</span>
                  <button
                    type="button"
                    onClick={() => setIsPairModalOpen(true)}
                    className="text-blue-600 font-medium hover:underline cursor-pointer"
                  >
                    기기 이름/채널 변경
                  </button>
                </div>
                <div className="flex items-center gap-2.5">
                  {deviceInfo.deviceType === 'mobile' ? (
                    <Smartphone className="h-5 w-5 text-blue-600 shrink-0" />
                  ) : (
                    <Monitor className="h-5 w-5 text-slate-800 shrink-0" />
                  )}
                  <span className="text-sm font-bold text-slate-900">{deviceInfo.deviceName}</span>
                  <span className="text-slate-300">·</span>
                  <span className="text-xs text-slate-600">
                    {deviceInfo.deviceType === 'mobile' ? '스마트폰 모드' : 'PC 데스크탑 모드'}
                  </span>
                </div>
              </div>

              {/* Connected Devices List in Room */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-700">
                  동시 작동 중인 기기 목록 ({roomState.devices.length}대)
                </div>
                <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                  {roomState.devices.length === 0 ? (
                    <div className="px-4 py-4 text-xs text-slate-500">
                      연결된 기기 상태를 동기화하고 있습니다...
                    </div>
                  ) : (
                    roomState.devices.map((dev) => {
                      const isMe = dev.deviceId === deviceInfo.deviceId;
                      return (
                        <div
                          key={dev.deviceId}
                          className="flex items-center justify-between px-4 py-3 text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            {dev.deviceType === 'mobile' ? (
                              <Smartphone className="h-4 w-4 text-blue-600 shrink-0" />
                            ) : (
                              <Monitor className="h-4 w-4 text-slate-700 shrink-0" />
                            )}
                            <span className="font-semibold text-slate-900 truncate">
                              {dev.deviceName}
                            </span>
                            {isMe && (
                              <span className="text-blue-600 font-medium shrink-0">(현재 기기)</span>
                            )}
                          </div>
                          <span className="text-slate-500 whitespace-nowrap shrink-0">
                            {dev.deviceType === 'mobile' ? '모바일' : 'PC'} · 연동됨
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            {/* Instant Alarm Sync Test & Browser Notification Box */}
            <div className="pt-4 border-t border-slate-200 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-800">
                  PC · 폰 동시 알림 및 해제 즉시 테스트
                </span>
                {notifPermission !== 'granted' && (
                  <button
                    type="button"
                    onClick={handleRequestNotificationPermission}
                    className="text-xs font-medium text-blue-600 hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <Bell className="h-3 w-3" />
                    <span>시스템 알림 권한 허용</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="instant-test-alarm-button"
                  onClick={() => dispatchAction('TRIGGER_TEST_ALARM')}
                  className="min-h-[46px] flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-slate-900 px-3 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <BellRing className="h-4 w-4 shrink-0" />
                  <span>즉시 울림 테스트</span>
                </button>
                <button
                  type="button"
                  data-testid="delayed-screen-off-test-button"
                  onClick={async () => {
                    soundEngine.unlockAudio();
                    if (
                      typeof window !== 'undefined' &&
                      'Notification' in window &&
                      Notification.permission !== 'granted'
                    ) {
                      try {
                        const perm = await Notification.requestPermission();
                        setNotifPermission(perm);
                      } catch {
                        // Ignore
                      }
                    }
                    await nowBarManager
                      .subscribeWebPush(roomCode, deviceInfo.deviceId)
                      .catch(() => {});
                    setStatusBarFeedback(
                      '⏳ 5초 뒤 알림이 울립니다! 지금 바로 폰 화면을 끄거나(잠금) 다른 앱 화면으로 전환해 보세요.'
                    );
                    dispatchAction('TRIGGER_TEST_ALARM_DELAYED', {
                      delayMs: 5000,
                      tzOffsetMinutes: new Date().getTimezoneOffset(),
                    });
                  }}
                  className="min-h-[46px] flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2.5 text-xs font-bold text-white hover:bg-blue-700 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Smartphone className="h-4 w-4 shrink-0" />
                  <span>5초 뒤 울림 (누르고 화면 끄기)</span>
                </button>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                화면이 꺼진 상태나 다른 앱을 보는 상태에서 진동이 잘 울리는지 확인하려면{' '}
                <strong className="text-blue-700">[5초 뒤 울림 (누르고 화면 끄기)]</strong>를 누른 직후 폰 전원 버튼을 눌러 화면을 끄거나 홈 화면으로 나가보세요. 5초 뒤 서버에서 푸시 알림을 보내 연속 진동이 울립니다.
              </p>
            </div>
          </div>
        </div>

        {/* Overtime Check History Table Section */}
        <div id="overtime-log-section">
          <OvertimeLogSection
            logs={roomState.logs}
            dailyResetTime={roomState.dailyResetTime}
            todayDateKey={todayDateStr}
            onDeleteLog={(logId) => dispatchAction('DELETE_LOG', { logId })}
            onClearLogs={() => dispatchAction('CLEAR_LOGS')}
            onTriggerTestAlarm={() => dispatchAction('TRIGGER_TEST_ALARM')}
          />
        </div>

        {/* How to Run on PC & Phone + Vibration & Now Bar Guide Section */}
        <section
          id="how-it-works"
          aria-labelledby="guide-heading"
          className="rounded-2xl bg-white border border-slate-200 p-6 sm:p-8 space-y-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
            <div>
              <h2 id="guide-heading" className="text-base font-bold text-slate-900">
                PC와 스마트폰(폰)에서 각각 실행 및 동시 연동하는 방법
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                별도의 복잡한 프로그램 설치나 회원가입 없이 웹 브라우저와 QR코드로 PC와 폰을 5초 만에 하나로 연결합니다.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIsPairModalOpen(true)}
              className="min-h-[40px] px-4 py-2 rounded-lg bg-blue-600 text-xs font-semibold text-white hover:bg-blue-700 flex items-center gap-1.5 self-start sm:self-center shrink-0 cursor-pointer whitespace-nowrap"
            >
              <QrCode className="h-4 w-4" />
              <span>스마트폰 연결 QR코드 띄우기</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 text-xs text-slate-600 leading-relaxed">
            <div className="space-y-2 rounded-xl bg-slate-50 p-4 border border-slate-200/80">
              <h3 className="text-sm font-bold text-slate-900">
                01. PC에서 실행하는 방법
              </h3>
              <p>
                업무용 PC의 <strong>크롬(Chrome), 엣지(Edge), 웨일 브라우저</strong>에서 지금 보고 계신 웹페이지를 열어두세요.
              </p>
              <p className="text-slate-500">
                팁: 브라우저 주소창 오른쪽 끝의 <strong>[앱 설치(모니터 아이콘)]</strong>를 누르면 일반 PC 프로그램처럼 독립 창으로 바탕화면에서 바로 실행할 수 있습니다.
              </p>
            </div>

            <div className="space-y-2 rounded-xl bg-slate-50 p-4 border border-slate-200/80">
              <h3 className="text-sm font-bold text-slate-900">
                02. 스마트폰(폰)에서 실행하는 방법
              </h3>
              <p>
                PC 화면 우측 상단의 <strong>[모바일 QR 연동]</strong> 버튼을 누른 뒤, <strong>스마트폰 카메라로 QR코드를 스캔</strong>하거나 복사한 링크를 카카오톡 &lsquo;나와의 채팅&rsquo;으로 보내 폰에서 여세요.
              </p>
              <p className="text-slate-500">
                팁: 폰 브라우저 메뉴에서 <strong>[홈 화면에 추가]</strong>를 누르면 스마트폰 바탕화면에 전용 앱 아이콘이 생성되어 전체 화면으로 작동합니다.
              </p>
            </div>

            <div className="space-y-2 rounded-xl bg-slate-50 p-4 border border-slate-200/80">
              <h3 className="text-sm font-bold text-slate-900">
                03. 폰 진동 · 나우바 · 동시 해제 작동
              </h3>
              <p>
                PC와 폰이 같은 채널 코드(기본값 <strong>{roomCode}</strong>)로 열려 있으면 타이머 시작·일시정지·알림이 실시간으로 하나로 작동합니다.
              </p>
              <p className="text-slate-500">
                사무실에서 조용히 알림을 받으려면 <strong>[알림 소리 OFF] + [폰 진동 ON]</strong>으로 두세요. 소리는 울리지 않고 50분마다 스마트폰 진동과 나우바 알림만 작동하며, 폰이나 PC 중 한 곳에서만 꺼도 즉시 다음 50분 주기가 시작됩니다.
              </p>
            </div>
          </div>
        </section>

        {/* Bottom Info Footer (Moved down from top so Timer UI sits immediately at the top of the screen) */}
        <footer className="rounded-2xl bg-white border border-slate-200/80 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600">
          <div>
            <h1 className="text-sm sm:text-base font-bold tracking-tight text-slate-800 break-keep">
              PC · 스마트폰 동시 연동 초과근무 50분 체크 타이머
            </h1>
            <p className="mt-0.5 text-xs text-slate-500 break-keep">
              지정한 시각부터 50분 단위로 PC와 폰에서 동시에 알림이 울리며, 한 기기에서만 알림창을 꺼도 즉시 연동되어 다음 50분 주기가 시작됩니다.
            </p>
          </div>

          <div className="flex items-center gap-2.5 text-xs text-slate-600 self-start sm:self-center shrink-0">
            <span>
              채널 코드 <strong className="font-mono-tabular text-slate-900">{roomCode}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              현재 시각 <strong className="font-mono-tabular text-slate-900">{currentClockString}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-blue-700">
              {wsConnected ? '실시간 연동됨' : '동기화 연결 중'}
            </span>
          </div>
        </footer>
      </main>

      {/* PC Multi-Shape Mini Now Bar (4 selectable shapes: single-line, ultra-mini, card-2row, pill-dock) */}
      {isCompactTaskbarMode && (
        <div
          id="compact-taskbar-overlay"
          ref={compactBarRef}
          data-testid="compact-taskbar-overlay"
          data-shape={pcNowBarLayout.shapeStyle}
          onPointerDown={handleBarPointerDown}
          style={{
            ...(pcNowBarLayout.dockPreset === 'custom' &&
            pcNowBarLayout.x !== null &&
            pcNowBarLayout.y !== null
              ? {
                  left: `${pcNowBarLayout.x}px`,
                  top: `${pcNowBarLayout.y}px`,
                }
              : {}),
            ...(pcNowBarLayout.width !== null ? { width: `${pcNowBarLayout.width}px` } : {}),
            ...(pcNowBarLayout.height !== null ? { height: `${pcNowBarLayout.height}px` } : {}),
            opacity: roomState.status === 'RINGING' ? 1 : (pcNowBarLayout.opacity ?? 0.95),
          }}
          className={`fixed z-50 max-w-[calc(100vw-1rem)] text-white border shadow-2xl select-none overflow-hidden cursor-grab active:cursor-grabbing ${
            roomState.status === 'RINGING'
              ? 'bg-red-600 border-red-400'
              : 'bg-slate-950/98 border-slate-700/90 backdrop-blur-md'
          } ${
            pcNowBarLayout.shapeStyle === 'card-2row'
              ? 'hidden md:flex md:flex-col md:justify-center w-[370px] rounded-2xl p-3.5 space-y-2'
              : pcNowBarLayout.shapeStyle === 'pill-dock'
              ? 'hidden md:flex h-[54px] rounded-full px-3.5 items-center justify-between gap-3'
              : pcNowBarLayout.shapeStyle === 'ultra-mini'
              ? 'hidden md:flex h-[36px] rounded-full px-2.5 items-center justify-between gap-2'
              : 'hidden md:flex h-[46px] rounded-xl px-3 items-center justify-between gap-2.5'
          } ${
            pcNowBarLayout.dockPreset === 'custom' &&
            pcNowBarLayout.x !== null &&
            pcNowBarLayout.y !== null
              ? ''
              : pcNowBarLayout.dockPreset === 'taskbar-left'
              ? 'bottom-1.5 left-2'
              : pcNowBarLayout.dockPreset === 'top-right'
              ? 'top-2 right-2'
              : 'bottom-1.5 right-2'
          }`}
        >
          {/* Top thin progress indicator */}
          <div className="absolute top-0 left-0 right-0 h-[2px] bg-slate-800/80 overflow-hidden pointer-events-none">
            <div
              className={`h-full transition-all duration-200 ${
                roomState.status === 'RINGING' ? 'bg-yellow-300' : 'bg-blue-500'
              }`}
              style={{ width: `${progressPercentage}%` }}
            />
          </div>

          {pcNowBarLayout.shapeStyle === 'ultra-mini' ? (
            /* Shape ②: 초소형 미니형 (Ultra-Mini) */
            <>
              <div className="flex items-center gap-1.5 whitespace-nowrap">
                <GripVertical className="h-3 w-3 text-slate-500 shrink-0" aria-hidden="true" />
                <span
                  data-testid="compact-bar-remaining-time"
                  className="text-sm font-extrabold font-mono-tabular tracking-tight text-white"
                >
                  {roomState.status === 'RINGING' ? '00분00초 🔔' : summary.remainingCompactText}
                </span>
                <span className="text-[10px] font-mono-tabular text-slate-400">
                  ({summary.nextAlarmColonTimeText})
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  data-testid="compact-bar-restart-50m-button"
                  onClick={() => dispatchAction('START_IMMEDIATE')}
                  title={`진행 중인 타이머를 정지하고 ${intervalLabel}부터 즉시 새로 시작`}
                  className="h-6 px-1.5 rounded-full bg-sky-600 hover:bg-sky-500 text-[10px] font-bold text-white cursor-pointer whitespace-nowrap flex items-center justify-center"
                >
                  ↺{intervalLabel}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (roomState.status === 'RINGING') {
                      dispatchAction('DISMISS_ALARM', { memo: '미니 나우바에서 해제' });
                    } else if (roomState.status === 'RUNNING') {
                      dispatchAction('PAUSE');
                    } else if (roomState.status === 'PAUSED') {
                      dispatchAction('RESUME');
                    } else {
                      dispatchAction('START_IMMEDIATE');
                    }
                  }}
                  className={`h-6 px-2 rounded-full text-[10px] font-bold text-white cursor-pointer whitespace-nowrap flex items-center justify-center ${
                    roomState.status === 'RINGING'
                      ? 'bg-white text-red-600'
                      : 'bg-blue-600 hover:bg-blue-500'
                  }`}
                >
                  {roomState.status === 'RINGING'
                    ? '끄기'
                    : roomState.status === 'RUNNING'
                    ? '❚❚'
                    : roomState.status === 'PAUSED'
                    ? '▶'
                    : '시작'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    updatePcNowBarLayout((prev) => ({
                      ...prev,
                      isOpen: false,
                    }))
                  }
                  aria-label="미니 나우바 닫기"
                  className="h-6 w-6 rounded-full bg-slate-800 text-[10px] font-bold text-slate-300 hover:bg-slate-700 cursor-pointer flex items-center justify-center"
                >
                  닫기
                </button>
              </div>
            </>
          ) : pcNowBarLayout.shapeStyle === 'card-2row' ? (
            /* Shape ③: 2줄 기본 카드형 (2-Row Card) */
            <>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <GripVertical className="h-3.5 w-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                  <div>
                    <div className="text-[11px] font-bold text-blue-300">
                      {roomState.status === 'RINGING' ? `🔔 ${roomState.cycleNumber}회차 알림` : '남은 시간'}
                    </div>
                    <div
                      data-testid="compact-bar-remaining-time"
                      className="text-2xl font-extrabold font-mono-tabular tracking-tight leading-tight"
                    >
                      {roomState.status === 'RINGING' ? '00분00초' : summary.remainingCompactText}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleToggleSound}
                    aria-label={roomState.soundEnabled ? '나우바 소리 끄기' : '나우바 소리 켜기'}
                    className="px-2 py-1 rounded-lg bg-slate-800 text-xs font-medium text-slate-200 hover:bg-slate-700 cursor-pointer"
                  >
                    {roomState.soundEnabled ? '🔊' : '🔇'}
                  </button>
                  <button
                    type="button"
                    data-testid="compact-bar-restart-50m-button"
                    onClick={() => dispatchAction('START_IMMEDIATE')}
                    className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-bold text-white cursor-pointer whitespace-nowrap"
                  >
                    {intervalLabel} 시작
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (roomState.status === 'RINGING') {
                        dispatchAction('DISMISS_ALARM', { memo: '미니 나우바에서 해제' });
                      } else if (roomState.status === 'RUNNING') {
                        dispatchAction('PAUSE');
                      } else if (roomState.status === 'PAUSED') {
                        dispatchAction('RESUME');
                      } else {
                        dispatchAction('START_IMMEDIATE');
                      }
                    }}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold text-white cursor-pointer whitespace-nowrap ${
                      roomState.status === 'RINGING'
                        ? 'bg-white text-red-600'
                        : 'bg-blue-600 hover:bg-blue-500'
                    }`}
                  >
                    {roomState.status === 'RINGING'
                      ? '알림 끄기'
                      : roomState.status === 'RUNNING'
                      ? '일시정지'
                      : roomState.status === 'PAUSED'
                      ? '재개'
                      : '시작'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      updatePcNowBarLayout((prev) => ({
                        ...prev,
                        isOpen: false,
                      }))
                    }
                    aria-label="미니 나우바 닫기"
                    className="px-2 py-1 rounded-lg bg-slate-800 text-xs font-medium text-slate-300 hover:bg-slate-700 cursor-pointer"
                  >
                    닫기
                  </button>
                </div>
              </div>
              <div className="text-xs text-slate-300 font-mono-tabular pl-5">
                다음 알림 {summary.nextAlarmHourMinuteText} · 총 {summary.totalOvertimeHoursMinutesText}
              </div>
            </>
          ) : pcNowBarLayout.shapeStyle === 'pill-dock' ? (
            /* Shape ④: 캡슐 알약형 (Pill Dock) */
            <>
              <div className="flex items-center gap-2.5 min-w-0">
                <GripVertical className="h-3.5 w-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => {
                    if (roomState.status === 'RINGING') {
                      dispatchAction('DISMISS_ALARM', { memo: '미니 나우바에서 해제' });
                    } else if (roomState.status === 'RUNNING') {
                      dispatchAction('PAUSE');
                    } else if (roomState.status === 'PAUSED') {
                      dispatchAction('RESUME');
                    } else {
                      dispatchAction('START_IMMEDIATE');
                    }
                  }}
                  className="h-9 w-9 rounded-full bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center shrink-0 cursor-pointer"
                >
                  {roomState.status === 'RINGING' ? (
                    <CheckCircle2 className="h-4 w-4" />
                  ) : roomState.status === 'RUNNING' ? (
                    <Pause className="h-4 w-4 fill-current" />
                  ) : (
                    <Play className="h-4 w-4 fill-current" />
                  )}
                </button>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-bold whitespace-nowrap">
                    <span className="text-blue-300">남은 시간</span>
                    <span
                      data-testid="compact-bar-remaining-time"
                      className="text-base font-extrabold font-mono-tabular text-white"
                    >
                      {roomState.status === 'RINGING' ? '00분00초 🔔' : summary.remainingCompactText}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-300 font-mono-tabular whitespace-nowrap">
                    다음 알림 {summary.nextAlarmHourMinuteText} · 총 {summary.totalOvertimeHoursMinutesText}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleToggleSound}
                  aria-label={roomState.soundEnabled ? '나우바 소리 끄기' : '나우바 소리 켜기'}
                  className="h-8 px-2.5 rounded-full bg-slate-800 text-xs font-medium text-slate-200 hover:bg-slate-700 cursor-pointer"
                >
                  {roomState.soundEnabled ? '🔊' : '🔇'}
                </button>
                <button
                  type="button"
                  data-testid="compact-bar-restart-50m-button"
                  onClick={() => dispatchAction('START_IMMEDIATE')}
                  className="h-8 px-3 rounded-full bg-sky-600 hover:bg-sky-500 text-xs font-bold text-white cursor-pointer whitespace-nowrap"
                >
                  {intervalLabel} 시작
                </button>
                <button
                  type="button"
                  onClick={() =>
                    updatePcNowBarLayout((prev) => ({
                      ...prev,
                      isOpen: false,
                    }))
                  }
                  aria-label="미니 나우바 닫기"
                  className="h-8 px-2.5 rounded-full bg-slate-800 text-xs font-medium text-slate-300 hover:bg-slate-700 cursor-pointer"
                >
                  닫기
                </button>
              </div>
            </>
          ) : (
            /* Shape ①: 1줄 가로바형 (Single-Line Taskbar Strip — Default) */
            <>
              <div className="flex items-center gap-2 min-w-0 whitespace-nowrap overflow-hidden">
                <GripVertical
                  className="h-3.5 w-3.5 text-slate-500 shrink-0"
                  aria-hidden="true"
                />
                <span className="text-[11px] font-bold text-slate-300 shrink-0">
                  {roomState.status === 'RINGING' ? `🔔 ${roomState.cycleNumber}회차` : '남은 시간'}
                </span>
                <span
                  data-testid="compact-bar-remaining-time"
                  className="text-lg font-extrabold font-mono-tabular tracking-tight text-white shrink-0"
                >
                  {roomState.status === 'RINGING' ? '00분00초' : summary.remainingCompactText}
                </span>
                <span className="h-3.5 w-px bg-slate-700/90 shrink-0" aria-hidden="true" />
                <span className="text-[11px] font-medium text-slate-300 font-mono-tabular truncate">
                  다음 알림 {summary.nextAlarmHourMinuteText} · 총 {summary.totalOvertimeHoursMinutesText}
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={handleToggleSound}
                  aria-label={roomState.soundEnabled ? '나우바 소리 끄기' : '나우바 소리 켜기'}
                  className="h-7 px-2 rounded-lg bg-slate-800 text-xs font-medium text-slate-200 hover:bg-slate-700 cursor-pointer flex items-center justify-center"
                >
                  {roomState.soundEnabled ? '🔊' : '🔇'}
                </button>
                <button
                  type="button"
                  data-testid="compact-bar-restart-50m-button"
                  onClick={() => dispatchAction('START_IMMEDIATE')}
                  title={`진행 중인 타이머를 정지하고 ${intervalLabel}부터 즉시 새로 시작`}
                  className="h-7 px-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-[11px] font-bold text-white cursor-pointer whitespace-nowrap flex items-center justify-center"
                >
                  {intervalLabel} 시작
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (roomState.status === 'RINGING') {
                      dispatchAction('DISMISS_ALARM', { memo: '미니 나우바에서 해제' });
                    } else if (roomState.status === 'RUNNING') {
                      dispatchAction('PAUSE');
                    } else if (roomState.status === 'PAUSED') {
                      dispatchAction('RESUME');
                    } else {
                      dispatchAction('START_IMMEDIATE');
                    }
                  }}
                  className={`h-7 px-2.5 rounded-lg text-[11px] font-bold text-white cursor-pointer whitespace-nowrap flex items-center justify-center ${
                    roomState.status === 'RINGING'
                      ? 'bg-white text-red-600 hover:bg-red-50'
                      : 'bg-blue-600 hover:bg-blue-500'
                  }`}
                >
                  {roomState.status === 'RINGING'
                    ? '알림 끄기'
                    : roomState.status === 'RUNNING'
                    ? '일시정지'
                    : roomState.status === 'PAUSED'
                    ? '재개'
                    : '시작'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    updatePcNowBarLayout((prev) => ({
                      ...prev,
                      isOpen: false,
                    }))
                  }
                  aria-label="1줄 미니 나우바 닫기"
                  className="h-7 px-2 rounded-lg bg-slate-800 text-[11px] font-medium text-slate-300 hover:bg-slate-700 cursor-pointer flex items-center justify-center whitespace-nowrap"
                >
                  닫기
                </button>
              </div>
            </>
          )}

          {/* Bottom-Right Corner Drag-Resize Handle (saves custom width & height to localStorage) */}
          <div
            data-testid="compact-bar-resize-handle"
            data-resize-handle="true"
            onPointerDown={handleBarResizePointerDown}
            title="드래그하여 PC 나우바 창 크기 조절 (자동 저장)"
            className="absolute bottom-0 right-0 w-4 h-4 cursor-nwse-resize flex items-end justify-end p-0.5 text-slate-400/80 hover:text-white z-20"
          >
            <svg width="8" height="8" viewBox="0 0 8 8" fill="none" aria-hidden="true">
              <path d="M7 1L1 7M7 4.5L4.5 7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
          </div>
        </div>
      )}

      {/* Bottom Floating Mobile Now Bar (폰 나우바 — 50분 즉시시작 버튼 제외로 텍스트 짤림 방지) */}
      <MobileNowBar
        roomState={roomState}
        summary={summary}
        progressPercentage={progressPercentage}
        isMediaNowBarEnabled={isMediaNowBarEnabled}
        isTextNotifEnabled={isTextNotifEnabled}
        isPcMiniBarOpen={isPcMiniBarOpen}
        isCompactTaskbarOpen={isCompactTaskbarMode}
        shapeStyle={pcNowBarLayout.shapeStyle}
        onToggleMediaNowBar={handleToggleMediaNowBar}
        onToggleTextNotif={handleToggleTextNotif}
        onTogglePcMiniBar={handleTogglePcMiniBar}
        onToggleSound={handleToggleSound}
        onToggleVibration={handleToggleVibration}
        onRestartImmediate={() => dispatchAction('START_IMMEDIATE')}
        onPrimaryAction={() => {
          if (roomState.status === 'RINGING') {
            dispatchAction('DISMISS_ALARM', { memo: '' });
          } else if (roomState.status === 'RUNNING') {
            dispatchAction('PAUSE');
          } else if (roomState.status === 'PAUSED') {
            dispatchAction('RESUME');
          } else {
            dispatchAction('START_IMMEDIATE');
          }
        }}
      />

      {/* Synchronized Full-Screen / Modal Alarm Overlay (Closes on ALL devices when dismissed on ANY device) */}
      <AlarmOverlayModal
        roomState={roomState}
        summary={summary}
        currentNowMs={synchronizedNowMs}
        deviceName={deviceInfo.deviceName}
        onToggleSound={handleToggleSound}
        onToggleVibration={handleToggleVibration}
        onDismissAndStartNext={(memo) => dispatchAction('DISMISS_ALARM', { memo })}
        onStopCompletely={() => dispatchAction('RESET')}
      />

      {/* QR Code & Device Pairing Modal */}
      <DevicePairModal
        isOpen={isPairModalOpen}
        onClose={() => setIsPairModalOpen(false)}
        roomCode={roomCode}
        onChangeRoomCode={handleChangeRoomCode}
        deviceName={deviceInfo.deviceName}
        deviceType={deviceInfo.deviceType}
        onChangeDeviceInfo={handleChangeDeviceInfo}
        connectedDevices={roomState.devices}
        publicAppUrl={publicAppUrl}
      />
    </div>
  );
}
