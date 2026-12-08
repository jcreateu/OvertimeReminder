import { TimerStatus } from './overtimeEngine';

export const PC_WAKE_LOCK_STORAGE_KEY = 'overtime_pc_wake_lock_enabled_v1';

export type WakeLockLiveState =
  | 'off'
  | 'unsupported'
  | 'standby'
  | 'active-main'
  | 'active-pip'
  | 'active-both'
  | 'paused-hidden'
  | 'blocked-iframe'
  | 'blocked-error';

export interface WakeLockStatusSnapshot {
  enabled: boolean;
  supported: boolean;
  state: WakeLockLiveState;
  mainHeld: boolean;
  pipHeld: boolean;
  errorMessage: string | null;
}

export interface WakeLockSentinelLike {
  readonly released: boolean;
  release: () => Promise<void>;
  addEventListener: (type: 'release', listener: () => void) => void;
  removeEventListener?: (type: 'release', listener: () => void) => void;
}

export interface WakeLockNavigatorLike {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
}

/**
 * Pure predicate: PC sleep prevention holds an OS Wake Lock while
 * the user enabled the setting AND the timer is scheduled/waiting, running, or ringing.
 */
export function shouldHoldWakeLock(enabled: boolean, timerStatus: TimerStatus): boolean {
  if (!enabled) return false;
  return (
    timerStatus === 'SCHEDULED_WAITING' ||
    timerStatus === 'RUNNING' ||
    timerStatus === 'RINGING'
  );
}

/**
 * Pure error classifier for Screen Wake Lock API failures.
 */
export function classifyWakeLockError(
  err: unknown,
  isEmbeddedIframe = false
): { state: 'blocked-iframe' | 'blocked-error'; message: string } {
  const errName =
    err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
  const errMsg =
    err && typeof err === 'object' && 'message' in err
      ? String((err as { message: unknown }).message)
      : String(err ?? '');
  const lower = `${errName} ${errMsg}`.toLowerCase();

  if (
    lower.includes('permissions policy') ||
    lower.includes('feature policy') ||
    lower.includes('disallowed') ||
    (isEmbeddedIframe && lower.includes('notallowed'))
  ) {
    return {
      state: 'blocked-iframe',
      message: '내장 미리보기 창(iframe) 권한 정책으로 차단됨 — 우측 상단 [독립 탭 열기]에서 열어야 작동합니다.',
    };
  }

  return {
    state: 'blocked-error',
    message: errMsg ? `${errName || '오류'}: ${errMsg}` : '브라우저가 화면 절전 방지를 허용하지 않았습니다.',
  };
}

/**
 * Pure state resolver that derives the honest live UI status from actual sentinel handles.
 */
export function resolveWakeLockStatus(params: {
  enabled: boolean;
  supported: boolean;
  timerStatus: TimerStatus;
  mainHeld: boolean;
  pipHeld: boolean;
  isMainVisible: boolean;
  isPipOpen: boolean;
  lastErrorState: 'blocked-iframe' | 'blocked-error' | null;
  lastErrorMessage: string | null;
}): WakeLockStatusSnapshot {
  const {
    enabled,
    supported,
    timerStatus,
    mainHeld,
    pipHeld,
    isMainVisible,
    isPipOpen,
    lastErrorState,
    lastErrorMessage,
  } = params;

  if (!supported) {
    return {
      enabled,
      supported: false,
      state: 'unsupported',
      mainHeld: false,
      pipHeld: false,
      errorMessage: '현재 브라우저는 Screen Wake Lock API를 지원하지 않습니다 (Chrome/Edge 최신 버전 필요).',
    };
  }

  if (!enabled) {
    return {
      enabled: false,
      supported: true,
      state: 'off',
      mainHeld: false,
      pipHeld: false,
      errorMessage: null,
    };
  }

  if (!shouldHoldWakeLock(enabled, timerStatus)) {
    return {
      enabled: true,
      supported: true,
      state: 'standby',
      mainHeld: false,
      pipHeld: false,
      errorMessage: null,
    };
  }

  if (mainHeld && pipHeld) {
    return {
      enabled: true,
      supported: true,
      state: 'active-both',
      mainHeld: true,
      pipHeld: true,
      errorMessage: null,
    };
  }
  if (mainHeld) {
    return {
      enabled: true,
      supported: true,
      state: 'active-main',
      mainHeld: true,
      pipHeld: false,
      errorMessage: null,
    };
  }
  if (pipHeld) {
    return {
      enabled: true,
      supported: true,
      state: 'active-pip',
      mainHeld: false,
      pipHeld: true,
      errorMessage: null,
    };
  }

  if (!isMainVisible && !isPipOpen) {
    return {
      enabled: true,
      supported: true,
      state: 'paused-hidden',
      mainHeld: false,
      pipHeld: false,
      errorMessage: null,
    };
  }

  if (lastErrorState) {
    return {
      enabled: true,
      supported: true,
      state: lastErrorState,
      mainHeld: false,
      pipHeld: false,
      errorMessage: lastErrorMessage,
    };
  }

  return {
    enabled: true,
    supported: true,
    state: 'paused-hidden',
    mainHeld: false,
    pipHeld: false,
    errorMessage: null,
  };
}

export function loadStoredWakeLockEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(PC_WAKE_LOCK_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveStoredWakeLockEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PC_WAKE_LOCK_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors
  }
}

type StatusListener = (snapshot: WakeLockStatusSnapshot) => void;

/**
 * Manages real OS Screen Wake Locks across BOTH the main browser window
 * and the Always-on-Top Document PiP window so PC sleep/display-off is genuinely prevented
 * while the timer is active, and truthfully reports when released or blocked.
 */
class PcWakeLockManager {
  private enabled = false;
  private timerStatus: TimerStatus = 'IDLE';
  private mainSentinel: WakeLockSentinelLike | null = null;
  private pipSentinel: WakeLockSentinelLike | null = null;
  private pipWindow: Window | null = null;
  private pipVisibilityHandler: (() => void) | null = null;
  private lastErrorState: 'blocked-iframe' | 'blocked-error' | null = null;
  private lastErrorMessage: string | null = null;
  private isAcquiringMain = false;
  private isAcquiringPip = false;
  private listeners = new Set<StatusListener>();
  private initializedMainListener = false;

  constructor() {
    this.enabled = loadStoredWakeLockEnabled();
  }

  private ensureMainVisibilityListener() {
    if (this.initializedMainListener || typeof document === 'undefined') return;
    this.initializedMainListener = true;
    document.addEventListener('visibilitychange', () => {
      void this.reconcile();
    });
  }

  private isSupported(): boolean {
    if (typeof navigator === 'undefined') return false;
    const nav = navigator as unknown as WakeLockNavigatorLike;
    return Boolean(nav.wakeLock && typeof nav.wakeLock.request === 'function');
  }

  private isInIframe(): boolean {
    if (typeof window === 'undefined') return false;
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  }

  public subscribe(listener: StatusListener): () => void {
    this.ensureMainVisibilityListener();
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getSnapshot(): WakeLockStatusSnapshot {
    const mainHeld = Boolean(this.mainSentinel && !this.mainSentinel.released);
    const pipHeld = Boolean(this.pipSentinel && !this.pipSentinel.released);
    const isMainVisible =
      typeof document !== 'undefined' ? document.visibilityState === 'visible' : false;
    const isPipOpen = Boolean(this.pipWindow && !this.pipWindow.closed);

    return resolveWakeLockStatus({
      enabled: this.enabled,
      supported: this.isSupported(),
      timerStatus: this.timerStatus,
      mainHeld,
      pipHeld,
      isMainVisible,
      isPipOpen,
      lastErrorState: this.lastErrorState,
      lastErrorMessage: this.lastErrorMessage,
    });
  }

  private emit() {
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => fn(snap));
  }

  public async setEnabled(nextEnabled: boolean): Promise<WakeLockStatusSnapshot> {
    this.ensureMainVisibilityListener();
    this.enabled = nextEnabled;
    saveStoredWakeLockEnabled(nextEnabled);
    if (!nextEnabled) {
      this.lastErrorState = null;
      this.lastErrorMessage = null;
    }
    await this.reconcile();
    return this.getSnapshot();
  }

  public async setTimerStatus(status: TimerStatus): Promise<void> {
    this.ensureMainVisibilityListener();
    if (this.timerStatus === status) return;
    this.timerStatus = status;
    await this.reconcile();
  }

  public async setPipWindow(pipWin: Window | null): Promise<void> {
    this.ensureMainVisibilityListener();
    if (this.pipWindow && this.pipVisibilityHandler) {
      try {
        this.pipWindow.document.removeEventListener('visibilitychange', this.pipVisibilityHandler);
      } catch {
        // Ignore cross-lifecycle cleanup errors
      }
      this.pipVisibilityHandler = null;
    }

    if (this.pipSentinel) {
      const oldSentinel = this.pipSentinel;
      this.pipSentinel = null;
      try {
        await oldSentinel.release();
      } catch {
        // Ignore already released
      }
    }

    this.pipWindow = pipWin && !pipWin.closed ? pipWin : null;

    if (this.pipWindow) {
      this.pipVisibilityHandler = () => {
        void this.reconcile();
      };
      try {
        this.pipWindow.document.addEventListener('visibilitychange', this.pipVisibilityHandler);
      } catch {
        // Ignore
      }
    }

    await this.reconcile();
  }

  public async reconcile(): Promise<void> {
    if (!this.isSupported()) {
      this.emit();
      return;
    }

    const wantLock = shouldHoldWakeLock(this.enabled, this.timerStatus);

    if (!wantLock) {
      await this.releaseAll();
      this.lastErrorState = null;
      this.lastErrorMessage = null;
      this.emit();
      return;
    }

    // 1. Acquire on main window if visible
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible' &&
      (!this.mainSentinel || this.mainSentinel.released) &&
      !this.isAcquiringMain
    ) {
      this.isAcquiringMain = true;
      try {
        const nav = navigator as unknown as WakeLockNavigatorLike;
        const sentinel = await nav.wakeLock!.request('screen');
        // Re-check if disabled or stopped while awaiting
        if (!shouldHoldWakeLock(this.enabled, this.timerStatus)) {
          await sentinel.release().catch(() => {});
        } else {
          this.mainSentinel = sentinel;
          this.lastErrorState = null;
          this.lastErrorMessage = null;
          sentinel.addEventListener('release', () => {
            if (this.mainSentinel === sentinel) {
              this.mainSentinel = null;
            }
            this.emit();
          });
        }
      } catch (err) {
        const classified = classifyWakeLockError(err, this.isInIframe());
        this.lastErrorState = classified.state;
        this.lastErrorMessage = classified.message;
      } finally {
        this.isAcquiringMain = false;
      }
    }

    // 2. Also acquire inside Document PiP window if open & visible (stays active even when main tab is minimized!)
    if (
      this.pipWindow &&
      !this.pipWindow.closed &&
      this.pipWindow.document.visibilityState === 'visible' &&
      (!this.pipSentinel || this.pipSentinel.released) &&
      !this.isAcquiringPip
    ) {
      const pipNav = this.pipWindow.navigator as unknown as WakeLockNavigatorLike;
      if (pipNav?.wakeLock && typeof pipNav.wakeLock.request === 'function') {
        this.isAcquiringPip = true;
        try {
          const sentinel = await pipNav.wakeLock.request('screen');
          if (!shouldHoldWakeLock(this.enabled, this.timerStatus) || !this.pipWindow || this.pipWindow.closed) {
            await sentinel.release().catch(() => {});
          } else {
            this.pipSentinel = sentinel;
            this.lastErrorState = null;
            this.lastErrorMessage = null;
            sentinel.addEventListener('release', () => {
              if (this.pipSentinel === sentinel) {
                this.pipSentinel = null;
              }
              this.emit();
            });
          }
        } catch (err) {
          // Only record error if main lock isn't held either
          if (!this.mainSentinel || this.mainSentinel.released) {
            const classified = classifyWakeLockError(err, this.isInIframe());
            this.lastErrorState = classified.state;
            this.lastErrorMessage = classified.message;
          }
        } finally {
          this.isAcquiringPip = false;
        }
      }
    }

    this.emit();
  }

  public async releaseAll(): Promise<void> {
    const main = this.mainSentinel;
    const pip = this.pipSentinel;
    this.mainSentinel = null;
    this.pipSentinel = null;

    await Promise.all([
      main && !main.released ? main.release().catch(() => {}) : Promise.resolve(),
      pip && !pip.released ? pip.release().catch(() => {}) : Promise.resolve(),
    ]);
  }
}

export const wakeLockManager = new PcWakeLockManager();
