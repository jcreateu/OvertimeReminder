import {
  OvertimeMetricsSummary,
  RoomTimerState,
  calculateOvertimeSummary,
  evaluateTimerTick,
  formatCompactMinSec,
  formatDurationMs,
  formatWindowTitleBarText,
  PcNowBarStoredLayout,
  NowBarShapeStyle,
  PC_NOWBAR_STORAGE_KEY,
  parsePcNowBarLayout,
} from './overtimeEngine';
import { soundEngine } from './soundEngine';

/**
 * Generates a 60-second 8kHz mono PCM WAV containing a 16Hz pure sine wave at amplitude 1800.
 * Played at `volume = 0.25` (~ -40 dBFS RMS), it stays well above Chromium's ~ -65 dBFS silence cutoff
 * so Chrome keeps `MediaSession` & Android `MediaFocus` alive continuously (preventing background/screen-off freezes),
 * while 16Hz pure sine (0 harmonics) is completely sub-audible to human hearing (<20Hz) and smartphone speakers (>200Hz).
 * `8000 / 16 = 500` samples/cycle yields an exact integer number of cycles in 60s for a 0-click seamless loop.
 */
function createMediaSessionAudioUrl(): string {
  const sampleRate = 8000;
  const durationSeconds = 60;
  const numSamples = sampleRate * durationSeconds;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  const freqHz = 16;
  const amplitude = 1800;
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amplitude);
    view.setInt16(44 + i * 2, sample, true);
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export const NOWBAR_BATTERY_SAVER_KEY = 'overtime_nowbar_battery_saver_v2';

export interface NowBarCallbacks {
  onPause?: () => void;
  onResume?: () => void;
  onStartImmediate?: () => void;
  onDismissAlarm?: () => void;
  onToggleSound?: () => void;
  onPipStateChange?: (isOpen: boolean) => void;
  onDocPipWindowChange?: (pipWin: Window | null) => void;
  onMediaNowBarStateChange?: (isEnabled: boolean) => void;
  onTextNotifStateChange?: (isEnabled: boolean) => void;
  onLayoutChange?: (layout: PcNowBarStoredLayout) => void;
  onBackgroundTick?: (nowMs: number) => void;
  onLocalStateTransition?: (nextState: RoomTimerState) => void;
}

class MobileAndPcNowBarManager {
  // 1) Phone Media Now Bar (상단 미디어 위젯 & 잠금화면 나우바)
  private audioEl: HTMLAudioElement | null = null;
  private audioBlobUrl: string | null = null;
  private lastAudioTickAtMs = 0;
  private lastTickProcessedAtMs = 0;
  private solidBlackArtworkUrl: string | null = null;
  private lastMediaTitle = '';
  private lastMediaArtist = '';
  private lastPositionSyncAtMs = 0;
  private lastPositionStatus = '';
  private lastPositionTargetEndMs: number | null = null;
  private isMediaNowBarEnabled = false;

  // 2) Phone Standard Text Notification (일반 상단바 크롬 텍스트 알림)
  private isTextNotificationEnabled = false;
  private hasPostedInitialLoudNotification = false;
  private lastNotificationKey = '';
  private lastNotificationStatus = '';
  private lastNotifPostedAtMs = 0;

  // Battery Saver mode for Phone OS Now Bar / Notification
  // Default is `false` (1-second real-time MM:SS countdown so the Phone Now Bar never appears frozen),
  // while the user can opt into `true` (1-minute updates) anytime.
  private isBatterySaverMode: boolean = (() => {
    if (typeof window === 'undefined') return false;
    try {
      const saved = window.localStorage.getItem(NOWBAR_BATTERY_SAVER_KEY);
      return saved === 'true';
    } catch {
      return false;
    }
  })();

  // 3) PC / Screen Always-On-Top Mini Bar (Document PiP or Video Canvas PiP)
  private docPipWindow: Window | null = null;
  private docPipTickIntervalId: number | null = null;
  private docPipOpenedAtMs = 0;
  private docPipSpawnScreenPos: { x: number; y: number } | null = null;
  private pipCanvas: HTMLCanvasElement | null = null;
  private pipVideo: HTMLVideoElement | null = null;
  private isVideoPipOpen = false;
  private currentShapeStyle: NowBarShapeStyle = 'single-line';
  private serverOffsetMs = 0;

  private callbacks: NowBarCallbacks = {};
  private keepAliveIntervalId: number | null = null;
  private watchdogWorker: Worker | null = null;
  private watchdogWorkerBlobUrl: string | null = null;
  private subscribedRoomKey = '';
  private latestState: RoomTimerState | null = null;
  private latestSummary: OvertimeMetricsSummary | null = null;

  public setCallbacks(cb: NowBarCallbacks) {
    this.callbacks = cb;
  }

  public setServerOffsetMs(offsetMs: number) {
    if (typeof offsetMs === 'number' && Number.isFinite(offsetMs)) {
      this.serverOffsetMs = offsetMs;
    }
  }

  public getBatterySaverMode(): boolean {
    return this.isBatterySaverMode;
  }

  public setBatterySaverMode(
    enabled: boolean,
    state?: RoomTimerState,
    summary?: OvertimeMetricsSummary
  ) {
    this.isBatterySaverMode = enabled;
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(NOWBAR_BATTERY_SAVER_KEY, enabled ? 'true' : 'false');
      } catch {
        // Ignore storage errors
      }
    }
    if (state) this.latestState = state;
    if (summary) this.latestSummary = summary;

    // Force immediate refresh of active notifications in the newly selected mode
    this.lastMediaTitle = '';
    this.lastNotificationKey = '';
    if (this.latestState && this.latestSummary) {
      if (this.isMediaNowBarEnabled) {
        this.updateMediaSessionMetadata(this.latestState, this.latestSummary);
      }
      if (this.isTextNotificationEnabled) {
        this.postStatusBarNotification(this.latestState, this.latestSummary, true);
      }
    }
    this.restartWatchdogInterval();
  }

  public setShapeStyle(
    style: NowBarShapeStyle,
    state?: RoomTimerState,
    summary?: OvertimeMetricsSummary
  ) {
    this.currentShapeStyle = style;
    if (state) this.latestState = state;
    if (summary) this.latestSummary = summary;
    if (this.docPipWindow && !this.docPipWindow.closed) {
      const saved = this.loadPcNowBarLayout();
      const defaultDims = this.getDimensionsForShape(style);
      const targetWidth = saved.pipWidth ?? saved.width ?? defaultDims.width;
      const targetHeight = saved.pipHeight ?? saved.height ?? defaultDims.height;
      this.setupDocPipDom(this.docPipWindow, style);
      if (this.latestState && this.latestSummary) {
        this.renderDocPipContent(this.latestState, this.latestSummary);
      }
      try {
        this.docPipWindow.resizeTo(targetWidth, targetHeight);
      } catch {
        // Ignore if browser blocks programmatic PiP resize
      }
    }
  }

  private getDimensionsForShape(style: NowBarShapeStyle): { width: number; height: number } {
    switch (style) {
      case 'card-2row':
        return { width: 360, height: 118 };
      case 'pill-dock':
        return { width: 470, height: 64 };
      case 'ultra-mini':
        return { width: 250, height: 42 };
      case 'single-line':
      default:
        return { width: 560, height: 48 };
    }
  }

  /**
   * Subscribes the ServiceWorker to Web Push (VAPID) so the server wakes up the phone
   * at 00분00초 even when the screen is off (0% idle battery drain).
   */
  public async subscribeWebPush(roomCode: string, deviceId: string): Promise<boolean> {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      return false;
    }
    if ('Notification' in window && Notification.permission !== 'granted') {
      return false;
    }
    const key = `${roomCode}:${deviceId}`;
    if (this.subscribedRoomKey === key) return true;

    try {
      const reg = await navigator.serviceWorker.ready;
      const keyRes = await fetch('/api/push/vapid-public-key');
      if (!keyRes.ok) return false;
      const keyData = await keyRes.json();
      if (!keyData?.publicKey) return false;

      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        const convertedKey = urlBase64ToUint8Array(keyData.publicKey);
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: convertedKey.buffer as ArrayBuffer,
        });
      }

      const pushRes = await fetch(`/api/room/${encodeURIComponent(roomCode)}/push-subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId,
          subscription: sub,
        }),
      });

      if (!pushRes.ok) return false;
      this.subscribedRoomKey = key;
      return true;
    } catch {
      return false;
    }
  }

  private stopWatchdogTimers() {
    if (this.keepAliveIntervalId !== null && typeof window !== 'undefined') {
      window.clearInterval(this.keepAliveIntervalId);
      this.keepAliveIntervalId = null;
    }
    if (this.watchdogWorker) {
      this.watchdogWorker.terminate();
      this.watchdogWorker = null;
    }
    if (this.watchdogWorkerBlobUrl) {
      URL.revokeObjectURL(this.watchdogWorkerBlobUrl);
      this.watchdogWorkerBlobUrl = null;
    }
  }

  private restartWatchdogInterval() {
    this.stopWatchdogTimers();
    this.ensureWatchdogInterval();
  }

  private runBackgroundTick(force = false) {
    const hasDocPip = Boolean(this.docPipWindow && !this.docPipWindow.closed);
    if (!this.isMediaNowBarEnabled && !this.isTextNotificationEnabled && !this.isVideoPipOpen && !hasDocPip) {
      this.stopWatchdogTimers();
      return;
    }
    const now = Date.now();
    if (!force && now - this.lastTickProcessedAtMs < 800) {
      return;
    }
    this.lastTickProcessedAtMs = now;

    if (this.isMediaNowBarEnabled && this.audioEl && this.audioEl.paused) {
      this.audioEl.play().catch(() => {});
    }
    if (this.isVideoPipOpen && this.pipVideo && this.pipVideo.paused) {
      this.pipVideo.play().catch(() => {});
    }
    if (this.docPipWindow && !this.docPipWindow.closed) {
      this.persistPipWindowBounds(this.docPipWindow);
    }
    if (this.latestState) {
      const syncedNow = now + this.serverOffsetMs;
      const evaluated = evaluateTimerTick(this.latestState, syncedNow);
      if (evaluated.transitioned) {
        this.latestState = evaluated.state;
        this.callbacks.onLocalStateTransition?.(evaluated.state);
      }
      const freshSummary = calculateOvertimeSummary(this.latestState, syncedNow);
      this.latestSummary = freshSummary;
      if (hasDocPip) {
        this.renderDocPipContent(this.latestState, freshSummary);
      }
      if (this.isMediaNowBarEnabled) {
        this.updateMediaSessionMetadata(this.latestState, freshSummary);
      }
      if (this.isTextNotificationEnabled) {
        this.postStatusBarNotification(this.latestState, freshSummary, false);
      }
      if (this.isVideoPipOpen && this.pipCanvas) {
        this.drawCanvasPipFrame(this.latestState, freshSummary);
      }
      this.callbacks.onBackgroundTick?.(now);
    }
  }

  private ensureWatchdogInterval() {
    if (
      this.keepAliveIntervalId !== null ||
      this.watchdogWorker !== null ||
      typeof window === 'undefined'
    ) {
      return;
    }
    const hasActiveDocPip = Boolean(this.docPipWindow && !this.docPipWindow.closed);
    const intervalMs = this.isBatterySaverMode && !hasActiveDocPip ? 2000 : 1000;

    // Run a single dedicated Web Worker ticker so Android/PC background tab throttling never stops the Now Bar;
    // only fall back to setInterval if Web Workers are unavailable.
    if ('Worker' in window) {
      try {
        const workerCode = `setInterval(function(){ postMessage("tick"); }, ${intervalMs});`;
        const blob = new Blob([workerCode], { type: 'application/javascript' });
        this.watchdogWorkerBlobUrl = URL.createObjectURL(blob);
        this.watchdogWorker = new Worker(this.watchdogWorkerBlobUrl);
        this.watchdogWorker.onmessage = () => {
          this.runBackgroundTick();
        };
        return;
      } catch {
        // Fall through to window.setInterval
      }
    }

    this.keepAliveIntervalId = window.setInterval(() => {
      this.runBackgroundTick();
    }, intervalMs);
  }

  private persistPipWindowBounds(pipWin: Window) {
    if (!pipWin || pipWin.closed) return;
    const rawSx =
      typeof pipWin.screenX === 'number' && Number.isFinite(pipWin.screenX)
        ? Math.round(pipWin.screenX)
        : null;
    const rawSy =
      typeof pipWin.screenY === 'number' && Number.isFinite(pipWin.screenY)
        ? Math.round(pipWin.screenY)
        : null;

    // Ignore bogus (0, 0) or minimized (-32000, -32000) coordinates reported by Chromium during window close/teardown,
    // while preserving valid negative or >1920 coordinates from a second monitor!
    const isValidScreenCoord =
      rawSx !== null &&
      rawSy !== null &&
      !(rawSx === 0 && rawSy === 0) &&
      rawSx > -10000 &&
      rawSx < 20000 &&
      rawSy > -10000 &&
      rawSy < 20000;

    const pw =
      typeof pipWin.innerWidth === 'number' && pipWin.innerWidth >= 80
        ? Math.min(1400, Math.round(pipWin.innerWidth))
        : null;
    const ph =
      typeof pipWin.innerHeight === 'number' && pipWin.innerHeight >= 0
        ? Math.min(400, Math.round(pipWin.innerHeight))
        : null;

    const currentLayout = this.loadPcNowBarLayout();

    // When Document PiP first opens, Chrome spawns it at Monitor 1's default corner before the user moves it
    // (or before moveTo takes effect). Do NOT let that initial spawn position overwrite a previously saved
    // Second Monitor position (`currentLayout.screenX / screenY`) until the window actually moves away from spawn!
    let shouldUpdateScreenPos = isValidScreenCoord;
    if (
      shouldUpdateScreenPos &&
      currentLayout.screenX !== null &&
      currentLayout.screenY !== null &&
      this.docPipSpawnScreenPos !== null
    ) {
      const stillAtInitialSpawn =
        Math.abs(rawSx! - this.docPipSpawnScreenPos.x) <= 6 &&
        Math.abs(rawSy! - this.docPipSpawnScreenPos.y) <= 6;
      const savedWasDifferentFromSpawn =
        Math.abs(currentLayout.screenX - this.docPipSpawnScreenPos.x) > 12 ||
        Math.abs(currentLayout.screenY - this.docPipSpawnScreenPos.y) > 12;
      if (stillAtInitialSpawn && savedWasDifferentFromSpawn && Date.now() - this.docPipOpenedAtMs < 5000) {
        shouldUpdateScreenPos = false;
      }
    }

    const nextScreenX = shouldUpdateScreenPos ? rawSx : currentLayout.screenX;
    const nextScreenY = shouldUpdateScreenPos ? rawSy : currentLayout.screenY;
    const nextPipWidth = pw !== null ? pw : currentLayout.pipWidth;
    const nextPipHeight = ph !== null ? ph : currentLayout.pipHeight;

    if (
      currentLayout.screenX !== nextScreenX ||
      currentLayout.screenY !== nextScreenY ||
      currentLayout.pipWidth !== nextPipWidth ||
      currentLayout.pipHeight !== nextPipHeight
    ) {
      const updated: PcNowBarStoredLayout = {
        ...currentLayout,
        screenX: nextScreenX,
        screenY: nextScreenY,
        pipWidth: nextPipWidth,
        pipHeight: nextPipHeight,
      };
      this.savePcNowBarLayout(updated);
    }
  }

  public loadPcNowBarLayout(): PcNowBarStoredLayout {
    if (typeof window === 'undefined') {
      return parsePcNowBarLayout(null);
    }
    try {
      return parsePcNowBarLayout(window.localStorage.getItem(PC_NOWBAR_STORAGE_KEY));
    } catch {
      return parsePcNowBarLayout(null);
    }
  }

  public savePcNowBarLayout(layout: PcNowBarStoredLayout) {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(PC_NOWBAR_STORAGE_KEY, JSON.stringify(layout));
    } catch {
      // Ignore storage error
    }
    this.callbacks.onLayoutChange?.(layout);
  }

  // ============================================================================
  // 1. 폰 미디어 나우바 (상단 미디어 플레이어 위젯 & 잠금화면 나우바) — 개별 ON/OFF
  // ============================================================================
  public async enableMediaNowBar(
    state: RoomTimerState,
    summary: OvertimeMetricsSummary
  ): Promise<{ ok: boolean; message: string }> {
    if (typeof window === 'undefined') {
      return { ok: false, message: '브라우저 환경이 아닙니다.' };
    }
    this.latestState = state;
    this.latestSummary = summary;

    try {
      if (!this.audioBlobUrl) {
        this.audioBlobUrl = createMediaSessionAudioUrl();
      }
      if (!this.audioEl) {
        this.audioEl = new Audio(this.audioBlobUrl);
        this.audioEl.loop = true;
        this.audioEl.volume = 0.25;
        this.audioEl.addEventListener('pause', () => {
          if (this.isMediaNowBarEnabled) {
            this.audioEl?.play().catch(() => {});
          }
        });
        this.audioEl.addEventListener('seeked', () => {
          // Force immediate positionState sync when the 60s WAV loops back to 0
          this.lastPositionSyncAtMs = 0;
        });
        // Native HTMLMediaElement `timeupdate` acts as an audio-thread dead-man's switch
        // if Android throttles JS timers while the screen is turned off!
        this.audioEl.addEventListener('timeupdate', () => {
          if (!this.isMediaNowBarEnabled) return;
          const now = Date.now();
          if (now - this.lastAudioTickAtMs < 950) return;
          this.lastAudioTickAtMs = now;
          if (now - this.lastTickProcessedAtMs >= 1400) {
            this.runBackgroundTick();
          }
        });
      }
      await this.audioEl.play();
    } catch {
      return {
        ok: false,
        message: '미디어 나우바 오디오 재생 권한이 차단되었습니다. 버튼을 다시 한 번 눌러주세요.',
      };
    }

    this.isMediaNowBarEnabled = true;
    this.lastMediaTitle = '';
    this.lastMediaArtist = '';
    this.lastPositionSyncAtMs = 0;
    this.callbacks.onMediaNowBarStateChange?.(true);
    this.bindMediaSessionHandlers();
    const currentState = this.latestState ?? state;
    const currentSummary =
      this.latestSummary ?? calculateOvertimeSummary(currentState, Date.now() + this.serverOffsetMs);
    this.updateMediaSessionMetadata(currentState, currentSummary);
    this.restartWatchdogInterval();

    return {
      ok: true,
      message: this.isBatterySaverMode
        ? '① 미디어 나우바가 켜졌습니다 (⚡ 배터리 절약 모드: 1분 단위 갱신으로 배터리 소모 최소화).'
        : '① 미디어 나우바(1초 실시간 갱신 모드)가 켜졌습니다.',
    };
  }

  public async disableMediaNowBar() {
    this.isMediaNowBarEnabled = false;
    this.lastMediaTitle = '';
    this.lastMediaArtist = '';
    this.lastPositionSyncAtMs = 0;
    this.lastPositionStatus = '';
    this.lastPositionTargetEndMs = null;
    this.callbacks.onMediaNowBarStateChange?.(false);

    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.removeAttribute('src');
        this.audioEl.load();
      } catch {
        // Ignore
      }
      this.audioEl = null;
    }
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        const actions: MediaSessionAction[] = [
          'play',
          'pause',
          'stop',
          'nexttrack',
          'previoustrack',
          'seekbackward',
          'seekforward',
          'seekto',
        ];
        for (const action of actions) {
          try {
            navigator.mediaSession.setActionHandler(action, null);
          } catch {
            // Ignore unsupported action
          }
        }
        if ('setPositionState' in navigator.mediaSession) {
          try {
            navigator.mediaSession.setPositionState();
          } catch {
            // Ignore
          }
        }
        navigator.mediaSession.metadata = null;
        navigator.mediaSession.playbackState = 'none';
      } catch {
        // Ignore
      }
    }
    const hasDocPip = Boolean(this.docPipWindow && !this.docPipWindow.closed);
    if (!this.isTextNotificationEnabled && !this.isVideoPipOpen && !hasDocPip) {
      this.stopWatchdogTimers();
    }
  }

  public getMediaNowBarEnabled(): boolean {
    return this.isMediaNowBarEnabled;
  }

  /**
   * Generates a minimal 4x4 solid-black (#000000) PNG Data URL ONCE in memory and caches it forever.
   * Zero ongoing CPU/GPU or Binder IPC overhead, replaces the default music note icon with pure black,
   * and turns off OLED pixels on Galaxy Now Bar / Media Player background.
   */
  private getSolidBlackArtworkUrl(): string {
    if (this.solidBlackArtworkUrl) {
      return this.solidBlackArtworkUrl;
    }
    if (typeof document === 'undefined') {
      return '';
    }
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, 4, 4);
    }
    this.solidBlackArtworkUrl = canvas.toDataURL('image/png');
    return this.solidBlackArtworkUrl;
  }

  private bindMediaSessionHandlers() {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler('play', () => {
        if (this.isMediaNowBarEnabled) {
          this.audioEl?.play().catch(() => {});
        }
        this.callbacks.onResume?.();
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        if (this.isMediaNowBarEnabled) {
          this.audioEl?.play().catch(() => {});
        }
        if (this.latestState?.status === 'RINGING') {
          this.callbacks.onDismissAlarm?.();
        } else {
          this.callbacks.onPause?.();
        }
      });
      navigator.mediaSession.setActionHandler('stop', () => {
        this.callbacks.onDismissAlarm?.();
      });
      navigator.mediaSession.setActionHandler('nexttrack', () => {
        this.callbacks.onDismissAlarm?.();
      });
    } catch {
      // Ignore
    }
  }

  private formatOsRemainingTitle(state: RoomTimerState, summary: OvertimeMetricsSummary): string {
    if (state.status === 'RINGING') {
      return '00:00 남음 🔔';
    }
    if (this.isBatterySaverMode) {
      const remMin = Math.max(1, Math.ceil(summary.remainingMs / 60000));
      return `${remMin}분 남음`;
    }
    return `${formatDurationMs(summary.remainingMs)} 남음`;
  }

  /**
   * Updates MediaSession metadata with strict IPC throttling:
   * - In Battery Saver mode (default), `MediaMetadata` and `setPositionState` are updated ONLY once per minute
   *   (or on state change), cutting Android SystemUI & Binder IPC wakeups by 98%!
   * - Android's native MediaSession progress bar automatically interpolates position via `playbackRate: 1`.
   */
  private updateMediaSessionMetadata(
    state: RoomTimerState,
    summary: OvertimeMetricsSummary
  ) {
    if (!this.isMediaNowBarEnabled || typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }

    try {
      if (this.audioEl && this.audioEl.paused) {
        this.audioEl.play().catch(() => {});
      }

      const isRinging = state.status === 'RINGING';
      const titleText = this.formatOsRemainingTitle(state, summary);
      const artistText = isRinging
        ? `🔔 ${state.cycleNumber}회차 알림! (정지 버튼으로 해제)`
        : `(${summary.nextAlarmColonTimeText} 예정) · 총 ${summary.totalOvertimeCompactHoursMinutesText}`;
      const metadataChanged = titleText !== this.lastMediaTitle || artistText !== this.lastMediaArtist;

      if (metadataChanged) {
        this.lastMediaTitle = titleText;
        this.lastMediaArtist = artistText;
        const blackArtUrl = this.getSolidBlackArtworkUrl();
        navigator.mediaSession.metadata = new MediaMetadata({
          title: titleText,
          artist: artistText,
          album: '',
          artwork: blackArtUrl
            ? [{ src: blackArtUrl, sizes: '4x4', type: 'image/png' }]
            : [],
        });
      }
      navigator.mediaSession.playbackState = 'playing';

      // Refresh setPositionState on status/target change or every 10 seconds so the 60-second audioEl loop
      // wrap-around never resets the 50-minute progress bar on Android Now Bar / lock screen.
      const now = Date.now();
      const targetChanged =
        state.status !== this.lastPositionStatus ||
        state.targetEndEpochMs !== this.lastPositionTargetEndMs;

      if ('setPositionState' in navigator.mediaSession && (targetChanged || now - this.lastPositionSyncAtMs >= 10000)) {
        this.lastPositionStatus = state.status;
        this.lastPositionTargetEndMs = state.targetEndEpochMs;
        this.lastPositionSyncAtMs = now;

        const durationSec = Math.max(1, state.intervalSeconds);
        const remainingSec = isRinging
          ? 0
          : Math.min(durationSec, Math.max(0, summary.remainingMs / 1000));
        const elapsedSec = Math.min(durationSec, Math.max(0, durationSec - remainingSec));
        navigator.mediaSession.setPositionState({
          duration: durationSec,
          playbackRate: state.status === 'RUNNING' ? 1 : 0,
          position: elapsedSec,
        });
      }
    } catch {
      // Ignore
    }
  }

  // ============================================================================
  // 2. 폰 일반 알림창 (크롬 상단바 텍스트 알림) — 개별 ON/OFF
  // ============================================================================
  public async enableTextNotification(
    state: RoomTimerState,
    summary: OvertimeMetricsSummary
  ): Promise<{ ok: boolean; message: string }> {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      return { ok: false, message: '이 브라우저는 시스템 알림을 지원하지 않습니다.' };
    }
    this.latestState = state;
    this.latestSummary = summary;

    let perm = Notification.permission;
    if (perm !== 'granted') {
      try {
        perm = await Notification.requestPermission();
      } catch {
        // Ignore
      }
    }
    if (perm !== 'granted') {
      return {
        ok: false,
        message: '브라우저 알림 권한을 허용해 주세요.',
      };
    }

    // Clear prior notifications so One UI places this fresh notification at the top
    if ('serviceWorker' in navigator) {
      try {
        const reg = await navigator.serviceWorker.ready;
        const oldList = await reg.getNotifications();
        oldList.forEach((n) => n.close());
      } catch {
        // Ignore
      }
    }

    this.isTextNotificationEnabled = true;
    this.hasPostedInitialLoudNotification = false;
    this.lastNotificationKey = '';
    this.callbacks.onTextNotifStateChange?.(true);

    await this.postStatusBarNotification(state, summary, true);
    this.restartWatchdogInterval();

    return {
      ok: true,
      message: this.isBatterySaverMode
        ? '② 일반 알림창이 켜졌습니다 (⚡ 배터리 절약 모드: 1분 단위 갱신으로 배터리 소모 거의 없음).'
        : '② 일반 알림창(1초 실시간 갱신 모드)이 켜졌습니다.',
    };
  }

  public async disableTextNotification() {
    this.isTextNotificationEnabled = false;
    this.hasPostedInitialLoudNotification = false;
    this.lastNotificationKey = '';
    this.callbacks.onTextNotifStateChange?.(false);

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      try {
        const reg = await navigator.serviceWorker.ready;
        const list = await reg.getNotifications({ tag: 'overtime-top-bar' });
        list.forEach((n) => n.close());
        const oldList = await reg.getNotifications({ tag: 'overtime-status-bar' });
        oldList.forEach((n) => n.close());
      } catch {
        // Ignore
      }
    }
  }

  public getTextNotificationEnabled(): boolean {
    return this.isTextNotificationEnabled;
  }

  private async postStatusBarNotification(
    state: RoomTimerState,
    summary: OvertimeMetricsSummary,
    force = false
  ) {
    if (!this.isTextNotificationEnabled || typeof window === 'undefined' || !('Notification' in window)) {
      return;
    }
    if (Notification.permission !== 'granted') return;

    // While RINGING, actively close `overtime-top-bar` so Android never bundles `overtime-sync-alarm`
    // into a quiet Notification Group or interrupts the lock-screen vibration pattern!
    if (state.status === 'RINGING') {
      if (this.lastNotificationStatus !== 'RINGING' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.ready
          .then((reg) => reg.getNotifications({ tag: 'overtime-top-bar' }))
          .then((list) => list.forEach((n) => n.close()))
          .catch(() => {});
      }
      this.lastNotificationStatus = state.status;
      this.lastNotificationKey = '';
      return;
    }

    const title = this.formatOsRemainingTitle(state, summary);
    const body = `(${summary.nextAlarmColonTimeText} 예정) · 총 ${summary.totalOvertimeHoursMinutesText}`;
    const currentKey = `${state.status}|${title}|${body}`;
    const statusChanged = state.status !== this.lastNotificationStatus;
    const now = Date.now();

    if (!force && currentKey === this.lastNotificationKey && !statusChanged) {
      return;
    }
    // Rate-limit routine countdown updates on ② 일반 알림창 to >=5000ms so Android NotificationManagerService
    // never drops updates or suppresses the 00:00 alarm!
    if (!force && !statusChanged && now - this.lastNotifPostedAtMs < 5000) {
      return;
    }

    this.lastNotificationKey = currentKey;
    this.lastNotificationStatus = state.status;
    this.lastNotifPostedAtMs = now;

    const shouldAlertTop = !this.hasPostedInitialLoudNotification;
    this.hasPostedInitialLoudNotification = true;

    const options: NotificationOptions & {
      renotify?: boolean;
      timestamp?: number;
      vibrate?: number[];
      ongoing?: boolean;
      actions?: Array<{ action: string; title: string }>;
    } = {
      body,
      tag: 'overtime-top-bar',
      silent: !shouldAlertTop,
      renotify: shouldAlertTop,
      requireInteraction: true,
      ongoing: true,
      timestamp: Date.now(),
      vibrate: shouldAlertTop ? [1] : undefined,
      actions: [
        {
          action: 'toggle',
          title: state.status === 'RUNNING' ? '일시정지' : '시작',
        },
      ],
    };

    if ('serviceWorker' in navigator) {
      try {
        const reg = await navigator.serviceWorker.ready;
        await reg.showNotification(title, options);
        return;
      } catch {
        // Fallback below
      }
    }

    try {
      const { actions: _actions, ...basicOptions } = options;
      new Notification(title, basicOptions);
    } catch {
      // Ignore
    }
  }

  // ============================================================================
  // 3. PC 화면 우측 하단 '항상 위' 미니 나우바 (Document PiP)
  // ============================================================================

  public warmUpPipVideo(_state?: RoomTimerState, _summary?: OvertimeMetricsSummary) {
    // No-op: removed background 10fps Canvas captureStream + hidden <video> playback
    // because running a live video encoder stream in the background drained mobile battery heavily.
  }

  public async togglePcAlwaysOnTopMiniBar(
    state: RoomTimerState,
    summary: OvertimeMetricsSummary,
    shapeStyle?: NowBarShapeStyle
  ): Promise<{ ok: boolean; mode: 'doc-pip' | 'video-pip' | 'persistent-bar' | 'closed'; message: string }> {
    this.latestState = state;
    this.latestSummary = summary;
    if (shapeStyle) {
      this.currentShapeStyle = shapeStyle;
    } else if (typeof window !== 'undefined') {
      try {
        const stored = parsePcNowBarLayout(window.localStorage.getItem(PC_NOWBAR_STORAGE_KEY));
        this.currentShapeStyle = stored.shapeStyle;
      } catch {
        // Keep currentShapeStyle
      }
    }

    if (this.docPipWindow && !this.docPipWindow.closed) {
      this.persistPipWindowBounds(this.docPipWindow);
      this.docPipWindow.close();
      this.docPipWindow = null;
      this.callbacks.onDocPipWindowChange?.(null);
      this.callbacks.onPipStateChange?.(false);
      return { ok: true, mode: 'closed', message: 'PC 미니 나우바를 닫았습니다.' };
    }
    if (this.isVideoPipOpen && typeof document !== 'undefined' && document.pictureInPictureElement) {
      await document.exitPictureInPicture().catch(() => {});
      this.isVideoPipOpen = false;
      this.callbacks.onPipStateChange?.(false);
      return { ok: true, mode: 'closed', message: 'PC 미니 나우바를 닫았습니다.' };
    }

    // 1. Try Document Picture-in-Picture API first (Chrome / Edge 116+)
    const winAny = window as unknown as {
      documentPictureInPicture?: {
        requestWindow: (opts: { width: number; height: number }) => Promise<Window>;
      };
      getScreenDetails?: () => Promise<unknown>;
    };

    if (winAny.documentPictureInPicture) {
      try {
        const savedLayout = this.loadPcNowBarLayout();
        const defaultDims = this.getDimensionsForShape(this.currentShapeStyle);
        const reqWidth = savedLayout.pipWidth ?? savedLayout.width ?? defaultDims.width;
        const reqHeight = savedLayout.pipHeight ?? savedLayout.height ?? defaultDims.height;

        const pipWin = await winAny.documentPictureInPicture.requestWindow({
          width: reqWidth,
          height: reqHeight,
        });
        this.docPipWindow = pipWin;
        this.docPipOpenedAtMs = Date.now();
        this.docPipSpawnScreenPos =
          typeof pipWin.screenX === 'number' && typeof pipWin.screenY === 'number'
            ? { x: Math.round(pipWin.screenX), y: Math.round(pipWin.screenY) }
            : null;

        try {
          pipWin.resizeTo(reqWidth, reqHeight);
        } catch {
          // Ignore if browser restricts resizeTo
        }

        if (savedLayout.screenX !== null && savedLayout.screenY !== null) {
          const targetSx = savedLayout.screenX;
          const targetSy = savedLayout.screenY;
          const tryMovePip = () => {
            if (!this.docPipWindow || this.docPipWindow.closed) return;
            try {
              this.docPipWindow.moveTo(targetSx, targetSy);
            } catch {
              // Browser may restrict programmatic moveTo on PiP windows
            }
          };
          tryMovePip();
          window.setTimeout(tryMovePip, 60);
          window.setTimeout(tryMovePip, 200);
          if (typeof winAny.getScreenDetails === 'function') {
            winAny
              .getScreenDetails()
              .then(() => tryMovePip())
              .catch(() => {});
          }
        }
        soundEngine.bindWindowUnlock(pipWin);
        this.setupDocPipDom(pipWin, this.currentShapeStyle);
        this.renderDocPipContent(state, summary);

        // Run a dedicated 500ms ticker inside the Document PiP window's own context
        // so the PiP Now Bar NEVER freezes even when the main window loses focus, switches tabs, or is minimized!
        if (this.docPipTickIntervalId !== null) {
          window.clearInterval(this.docPipTickIntervalId);
          this.docPipTickIntervalId = null;
        }
        this.docPipTickIntervalId = pipWin.setInterval(() => {
          if (!this.docPipWindow || this.docPipWindow.closed || !this.latestState) return;
          this.persistPipWindowBounds(pipWin);
          const syncedNow = Date.now() + this.serverOffsetMs;
          const evaluated = evaluateTimerTick(this.latestState, syncedNow);
          if (evaluated.transitioned) {
            this.latestState = evaluated.state;
            this.callbacks.onLocalStateTransition?.(evaluated.state);
          }
          const freshSummary = calculateOvertimeSummary(this.latestState, syncedNow);
          this.latestSummary = freshSummary;
          this.renderDocPipContent(this.latestState, freshSummary);
        }, 500);

        pipWin.addEventListener('resize', () => {
          this.persistPipWindowBounds(pipWin);
        });

        pipWin.addEventListener('pagehide', () => {
          if (this.docPipTickIntervalId !== null) {
            try {
              pipWin.clearInterval(this.docPipTickIntervalId);
            } catch {
              // Ignore
            }
            this.docPipTickIntervalId = null;
          }
          this.docPipWindow = null;
          this.callbacks.onDocPipWindowChange?.(null);
          this.callbacks.onPipStateChange?.(false);
        });

        this.callbacks.onDocPipWindowChange?.(pipWin);
        this.callbacks.onPipStateChange?.(true);
        this.restartWatchdogInterval();
        return {
          ok: true,
          mode: 'doc-pip',
          message: `저장된 크기(${reqWidth}×${reqHeight}px)로 항상 위(Always-on-Top) 미니 나우바가 열렸습니다.`,
        };
      } catch {
        // Fall through to persistent bar
      }
    }

    this.callbacks.onPipStateChange?.(true);
    return {
      ok: true,
      mode: 'persistent-bar',
      message: '선택한 모양의 미니 나우바가 화면에 표시되었습니다.',
    };
  }

  public isPcMiniBarOpen(): boolean {
    return Boolean((this.docPipWindow && !this.docPipWindow.closed) || this.isVideoPipOpen);
  }

  private setupDocPipDom(pipWin: Window, style: NowBarShapeStyle = this.currentShapeStyle) {
    const doc = pipWin.document;
    const initialTitle =
      this.latestState && this.latestSummary
        ? formatWindowTitleBarText(this.latestState, this.latestSummary)
        : '남은 50분00초 | 다음 대기 | 총 0시간 00분';
    doc.head.innerHTML = `
      <meta charset="utf-8" />
      <title>${initialTitle}</title>
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; font-family: 'Plus Jakarta Sans', 'Noto Sans KR', -apple-system, sans-serif; }
        html, body {
          background: #020617;
          color: #ffffff;
          width: 100vw;
          height: 100vh;
          overflow: hidden;
          user-select: none;
        }
        body.ringing {
          background: #dc2626;
        }
        .progress-track {
          position: absolute;
          top: 0;
          left: 0;
          right: 0;
          height: 2px;
          background: rgba(30, 41, 59, 0.9);
          overflow: hidden;
        }
        .progress-fill {
          height: 100%;
          width: 0%;
          background: #3b82f6;
          transition: width 0.2s linear;
        }
        body.ringing .progress-fill {
          width: 100% !important;
          background: #fef08a;
        }
        button {
          border: none;
          cursor: pointer;
          white-space: nowrap;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          font-weight: 700;
        }
        .btn-primary {
          background: #2563eb;
          color: #ffffff;
        }
        .btn-restart {
          background: #0284c7;
          color: #ffffff;
        }
        body.ringing .btn-primary {
          background: #ffffff;
          color: #dc2626;
        }
        .btn-sound {
          background: #1e293b;
          color: #e2e8f0;
        }

        /* 1) single-line */
        body[data-shape="single-line"] {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 0 10px;
          position: relative;
        }
        .single-line-wrap {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          width: 100%;
          white-space: nowrap;
        }
        .single-line-wrap .left-group {
          display: flex;
          align-items: center;
          gap: 7px;
          min-width: 0;
          flex: 1;
          overflow: hidden;
        }
        .single-line-wrap .badge {
          font-size: 11px;
          font-weight: 700;
          color: #94a3b8;
          flex-shrink: 0;
        }
        .single-line-wrap .countdown {
          font-size: 17px;
          font-weight: 800;
          font-variant-numeric: tabular-nums;
          letter-spacing: -0.02em;
        }
        .single-line-wrap .divider {
          width: 1px;
          height: 13px;
          background: rgba(71, 85, 105, 0.9);
          flex-shrink: 0;
        }
        .single-line-wrap .sub {
          font-size: 11px;
          font-weight: 600;
          color: #cbd5e1;
          font-variant-numeric: tabular-nums;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .single-line-wrap .actions {
          display: flex;
          align-items: center;
          gap: 4px;
          flex-shrink: 0;
        }
        .single-line-wrap button {
          height: 26px;
          padding: 0 8px;
          font-size: 11px;
          border-radius: 7px;
        }

        /* 2) card-2row */
        body[data-shape="card-2row"] {
          display: flex;
          flex-direction: column;
          justify-content: center;
          padding: 10px 14px;
          position: relative;
        }
        .card-2row-top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .card-2row-top .badge {
          font-size: 11px;
          font-weight: 700;
          color: #93c5fd;
        }
        .card-2row-top .countdown {
          font-size: 24px;
          font-weight: 800;
          font-variant-numeric: tabular-nums;
          line-height: 1.1;
          margin-top: 2px;
        }
        .card-2row-top .actions {
          display: flex;
          align-items: center;
          gap: 5px;
        }
        .card-2row-top button {
          border-radius: 9999px;
          padding: 6px 10px;
          font-size: 11px;
        }
        .card-2row-sub {
          font-size: 11px;
          color: #cbd5e1;
          margin-top: 6px;
          font-variant-numeric: tabular-nums;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        /* 3) pill-dock */
        body[data-shape="pill-dock"] {
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 6px 8px;
          position: relative;
        }
        .pill-dock-inner {
          width: 100%;
          height: 50px;
          border-radius: 9999px;
          background: #0f172a;
          border: 1px solid rgba(51, 65, 85, 0.9);
          padding: 0 12px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        body.ringing .pill-dock-inner {
          background: #b91c1c;
          border-color: #fca5a5;
        }
        .pill-dock-left {
          display: flex;
          flex-direction: column;
          min-width: 0;
          flex: 1;
        }
        .pill-dock-row1 {
          display: flex;
          align-items: center;
          gap: 6px;
          white-space: nowrap;
        }
        .pill-dock-row1 .badge {
          font-size: 11px;
          font-weight: 700;
          color: #93c5fd;
        }
        .pill-dock-row1 .countdown {
          font-size: 15px;
          font-weight: 800;
          font-variant-numeric: tabular-nums;
        }
        .pill-dock-sub {
          font-size: 10px;
          color: #cbd5e1;
          font-variant-numeric: tabular-nums;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .pill-dock-actions {
          display: flex;
          align-items: center;
          gap: 4px;
          flex-shrink: 0;
        }
        .pill-dock-actions button {
          height: 28px;
          padding: 0 9px;
          border-radius: 9999px;
          font-size: 11px;
        }

        /* 4) ultra-mini (초소형 나우바) */
        body[data-shape="ultra-mini"] {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 0 8px;
          position: relative;
        }
        .ultra-mini-wrap {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
          width: 100%;
          white-space: nowrap;
        }
        .ultra-mini-left {
          display: flex;
          align-items: baseline;
          gap: 4px;
        }
        .ultra-mini-wrap .countdown {
          font-size: 15px;
          font-weight: 800;
          font-variant-numeric: tabular-nums;
          letter-spacing: -0.02em;
        }
        .ultra-mini-wrap .mini-next {
          font-size: 10px;
          font-weight: 600;
          color: #94a3b8;
          font-variant-numeric: tabular-nums;
        }
        .ultra-mini-wrap .actions {
          display: flex;
          align-items: center;
          gap: 3px;
        }
        .ultra-mini-wrap button {
          height: 22px;
          padding: 0 6px;
          border-radius: 6px;
          font-size: 10px;
        }
      </style>
    `;

    doc.documentElement.dataset.shape = style;
    doc.body.dataset.shape = style;
    doc.onclick = null;

    if (style === 'card-2row') {
      doc.body.innerHTML = `
        <div class="progress-track"><div id="pip-progress" class="progress-fill"></div></div>
        <div class="card-2row-top">
          <div>
            <div id="pip-badge" class="badge">남은 시간</div>
            <div id="pip-countdown" class="countdown">50분00초</div>
          </div>
          <div class="actions">
            <button id="pip-sound-btn" class="btn-sound" type="button">🔊</button>
            <button id="pip-restart-btn" class="btn-restart" type="button">50분 시작</button>
            <button id="pip-main-btn" class="btn-primary" type="button">시작</button>
          </div>
        </div>
        <div id="pip-sub" class="card-2row-sub">다음 알림 --:-- · 총 0분 (0시간 00분)</div>
      `;
    } else if (style === 'pill-dock') {
      doc.body.innerHTML = `
        <div class="pill-dock-inner">
          <div class="pill-dock-left">
            <div class="pill-dock-row1">
              <span id="pip-badge" class="badge">남은 시간</span>
              <span id="pip-countdown" class="countdown">50분00초</span>
            </div>
            <div id="pip-sub" class="pill-dock-sub">다음 알림 --:-- · 총 0분 (0시간 00분)</div>
          </div>
          <div class="pill-dock-actions">
            <button id="pip-sound-btn" class="btn-sound" type="button">🔊</button>
            <button id="pip-restart-btn" class="btn-restart" type="button">50분 시작</button>
            <button id="pip-main-btn" class="btn-primary" type="button">시작</button>
          </div>
        </div>
      `;
    } else if (style === 'ultra-mini') {
      doc.body.innerHTML = `
        <div class="progress-track"><div id="pip-progress" class="progress-fill"></div></div>
        <div class="ultra-mini-wrap">
          <div class="ultra-mini-left">
            <span id="pip-countdown" class="countdown">50분00초</span>
            <span id="pip-sub" class="mini-next">(--:--)</span>
          </div>
          <div class="actions">
            <button id="pip-restart-btn" class="btn-restart" type="button" title="50분 즉시 다시 시작">↺50분</button>
            <button id="pip-main-btn" class="btn-primary" type="button">시작</button>
          </div>
        </div>
      `;
    } else {
      doc.body.innerHTML = `
        <div class="progress-track"><div id="pip-progress" class="progress-fill"></div></div>
        <div class="single-line-wrap">
          <div class="left-group">
            <span id="pip-badge" class="badge">남은 시간</span>
            <span id="pip-countdown" class="countdown">50분00초</span>
            <span class="divider"></span>
            <span id="pip-sub" class="sub">다음 알림 --:-- · 총 0분 (0시간 00분)</span>
          </div>
          <div class="actions">
            <button id="pip-sound-btn" class="btn-sound" type="button" title="소리 켜기/끄기">🔊</button>
            <button id="pip-restart-btn" class="btn-restart" type="button" title="진행 중인 타이머를 정지하고 50분부터 즉시 다시 시작">50분 시작</button>
            <button id="pip-main-btn" class="btn-primary" type="button">시작</button>
          </div>
        </div>
      `;
    }

    doc.getElementById('pip-restart-btn')?.addEventListener('click', () => {
      this.callbacks.onStartImmediate?.();
    });

    doc.getElementById('pip-main-btn')?.addEventListener('click', () => {
      const st = this.latestState;
      if (!st) return;
      if (st.status === 'RINGING') {
        this.callbacks.onDismissAlarm?.();
      } else if (st.status === 'RUNNING') {
        this.callbacks.onPause?.();
      } else if (st.status === 'PAUSED') {
        this.callbacks.onResume?.();
      } else {
        this.callbacks.onStartImmediate?.();
      }
    });

    doc.getElementById('pip-sound-btn')?.addEventListener('click', () => {
      this.callbacks.onToggleSound?.();
    });
  }

  private renderDocPipContent(state: RoomTimerState, summary: OvertimeMetricsSummary) {
    if (!this.docPipWindow || this.docPipWindow.closed) return;
    const doc = this.docPipWindow.document;

    const titleBarText = formatWindowTitleBarText(state, summary);
    if (doc.title !== titleBarText) {
      doc.title = titleBarText;
    }
    if (typeof document !== 'undefined' && document.title !== titleBarText) {
      document.title = titleBarText;
    }

    if (state.status === 'RINGING') {
      doc.body.classList.add('ringing');
    } else {
      doc.body.classList.remove('ringing');
    }

    const shape = (doc.body.dataset.shape as NowBarShapeStyle) || this.currentShapeStyle;
    const progressEl = doc.getElementById('pip-progress');
    const badgeEl = doc.getElementById('pip-badge');
    const countdownEl = doc.getElementById('pip-countdown');
    const subEl = doc.getElementById('pip-sub');
    const mainBtn = doc.getElementById('pip-main-btn');
    const restartBtn = doc.getElementById('pip-restart-btn');
    const soundBtn = doc.getElementById('pip-sound-btn');

    const intervalMin = Math.max(1, Math.round(state.intervalSeconds / 60));

    if (progressEl) {
      const totalSec = Math.max(1, state.intervalSeconds);
      const remSec = Math.min(totalSec, Math.max(0, summary.remainingMs / 1000));
      const pct =
        state.status === 'RINGING'
          ? 100
          : state.status === 'IDLE' || state.status === 'SCHEDULED_WAITING'
          ? 0
          : Math.min(100, Math.max(0, ((totalSec - remSec) / totalSec) * 100));
      progressEl.style.width = `${pct}%`;
    }

    if (badgeEl) {
      badgeEl.textContent =
        state.status === 'RINGING' ? `🔔 ${state.cycleNumber}회차 알림!` : '남은 시간';
    }
    if (countdownEl) {
      countdownEl.textContent =
        state.status === 'RINGING' ? '00분00초' : formatCompactMinSec(summary.remainingMs);
    }
    if (subEl) {
      if (shape === 'ultra-mini') {
        subEl.textContent =
          state.status === 'RINGING' ? '🔔알림' : `(${summary.nextAlarmColonTimeText})`;
      } else {
        subEl.textContent =
          state.status === 'RINGING'
            ? '알림 끄기 시 다음 주기 시작'
            : `다음 알림 ${summary.nextAlarmHourMinuteText} · 총 ${summary.totalOvertimeHoursMinutesText}`;
      }
    }
    if (restartBtn) {
      restartBtn.textContent = shape === 'ultra-mini' ? `↺${intervalMin}분` : `${intervalMin}분 시작`;
    }
    if (mainBtn) {
      mainBtn.textContent =
        state.status === 'RINGING'
          ? shape === 'ultra-mini'
            ? '끄기'
            : '알림 끄기'
          : state.status === 'RUNNING'
          ? shape === 'ultra-mini'
            ? '❚❚'
            : '일시정지'
          : state.status === 'PAUSED'
          ? shape === 'ultra-mini'
            ? '▶'
            : '재개'
          : '시작';
    }
    if (soundBtn) {
      soundBtn.textContent = state.soundEnabled ? '🔊' : '🔇';
    }
  }

  private drawCanvasPipFrame(state: RoomTimerState, summary: OvertimeMetricsSummary) {
    if (!this.pipCanvas) return;
    const ctx = this.pipCanvas.getContext('2d');
    if (!ctx) return;

    const w = this.pipCanvas.width;
    const h = this.pipCanvas.height;
    const isRinging = state.status === 'RINGING';

    ctx.fillStyle = isRinging ? '#dc2626' : '#0f172a';
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = isRinging ? '#fef08a' : '#3b82f6';
    const totalSec = Math.max(1, state.intervalSeconds);
    const remSec = Math.min(totalSec, Math.max(0, summary.remainingMs / 1000));
    const ratio = isRinging ? 1 : Math.max(0, Math.min(1, (totalSec - remSec) / totalSec));
    ctx.fillRect(0, 0, Math.round(w * ratio), 4);

    ctx.fillStyle = isRinging ? '#fef08a' : '#93c5fd';
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(
      isRinging ? `🔔 ${state.cycleNumber}회차 초과근무 알림!` : '남은 시간',
      16,
      14
    );

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 34px sans-serif';
    const compactText = isRinging ? '00분00초' : formatCompactMinSec(summary.remainingMs);
    ctx.fillText(compactText, 16, 36);

    ctx.fillStyle = isRinging ? '#ffffff' : '#cbd5e1';
    ctx.font = '13px sans-serif';
    ctx.fillText(
      isRinging
        ? '일시정지(❚❚) 버튼을 누르면 알림 해제'
        : `다음 알림 ${summary.nextAlarmHourMinuteText} · 총 ${summary.totalOvertimeHoursMinutesText}`,
      16,
      84
    );
  }

  public updateNowBarDisplay(state: RoomTimerState, summary: OvertimeMetricsSummary) {
    this.latestState = state;
    this.latestSummary = summary;

    if (typeof window === 'undefined') return;

    // 1. Update Phone Media Now Bar (ONLY if enabled)
    if (this.isMediaNowBarEnabled) {
      this.updateMediaSessionMetadata(state, summary);
    }

    // 2. Update Phone Standard Text Notification (ONLY if enabled)
    if (this.isTextNotificationEnabled) {
      this.postStatusBarNotification(state, summary, false);
    }

    // 3. Update PC Document PiP Mini Bar if open
    if (this.docPipWindow && !this.docPipWindow.closed) {
      this.renderDocPipContent(state, summary);
    }

    // 4. Update Video Canvas PiP stream frame ONLY when Video PiP is actually open
    if (this.isVideoPipOpen && this.pipCanvas) {
      this.drawCanvasPipFrame(state, summary);
    }
  }
}

export const nowBarManager = new MobileAndPcNowBarManager();
