// Web Audio API Synthesizer + Independent Mobile Vibration + System Notification Manager
// Note: Intentionally uses Web Audio API (`AudioContext`) without any HTML5 `<audio>` element
// so it NEVER registers or hijacks Android Chrome's `MediaSession` (which is reserved strictly
// for `nowBarManager` when the user turns ① 미디어 나우바 ON).

class OvertimeSoundEngine {
  private ctx: AudioContext | null = null;
  private isContextUnlocked = false;
  private loopTimer: number | null = null;
  private alarmWorker: Worker | null = null;
  private alarmWorkerBlobUrl: string | null = null;
  private workerTickCount = 0;
  private activeNotification: Notification | null = null;
  private isMuted = false;
  private isVibrationEnabled = true;

  constructor() {
    if (typeof window !== 'undefined') {
      this.bindWindowUnlock(window);
    }
  }

  public bindWindowUnlock(targetWindow: Window) {
    if (!targetWindow || typeof targetWindow.addEventListener !== 'function') return;
    const handleGesture = () => {
      this.unlockAudio();
      if (this.isContextUnlocked) {
        targetWindow.removeEventListener('pointerdown', handleGesture);
        targetWindow.removeEventListener('keydown', handleGesture);
        targetWindow.removeEventListener('touchstart', handleGesture);
        targetWindow.removeEventListener('click', handleGesture);
      }
    };
    targetWindow.addEventListener('pointerdown', handleGesture, { passive: true });
    targetWindow.addEventListener('keydown', handleGesture, { passive: true });
    targetWindow.addEventListener('touchstart', handleGesture, { passive: true });
    targetWindow.addEventListener('click', handleGesture, { passive: true });
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (this.ctx.state === 'running') {
      this.isContextUnlocked = true;
    }
    return this.ctx;
  }

  public setMuted(muted: boolean) {
    this.isMuted = muted;
  }

  public getMuted(): boolean {
    return this.isMuted;
  }

  public setVibrationEnabled(enabled: boolean) {
    this.isVibrationEnabled = enabled;
    if (!enabled && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(0);
      } catch {
        // Ignore
      }
    }
  }

  public getVibrationEnabled(): boolean {
    return this.isVibrationEnabled;
  }

  /**
   * Unlocks Web Audio API (`AudioContext`) during user gesture and keeps it in `'running'` state
   * (NEVER suspending it!) so chimes can play immediately when unfocused or in the background.
   */
  public unlockAudio() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx
        .resume()
        .then(() => {
          if (ctx.state === 'running') {
            this.isContextUnlocked = true;
          }
        })
        .catch(() => {});
    } else if (ctx.state === 'running') {
      this.isContextUnlocked = true;
    }
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.value = 0.0001;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.02);
    } catch {
      // Ignore
    }
  }

  public playChimeOnce() {
    if (this.isMuted) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;
      const notes = [587.33, 880.0, 1174.66]; // D5, A5, D6 crisp bell triad
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);

        gain.gain.setValueAtTime(0.001, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.32, now + idx * 0.14 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.44);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.46);
      });
    } catch {
      // Ignore if audio context not unlocked yet
    }
  }

  /**
   * Triggers a strong smartphone vibration pattern (`[800, 180, 800, 180, 800]` = 2760ms).
   */
  public triggerVibrationOnce(forceTest = false): boolean {
    if (!forceTest && !this.isVibrationEnabled) return false;
    let vibrated = false;

    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        vibrated = navigator.vibrate([800, 180, 800, 180, 800]);
      } catch {
        // Ignore
      }
    }

    return vibrated;
  }

  public startAlarmLoop(cycleNumber: number, intervalMinutes: number) {
    this.stopAlarmLoop();

    const isMobileUA =
      typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    const isPageVisible = typeof document === 'undefined' || !document.hidden;

    if (!this.isMuted) {
      this.playChimeOnce();
    }

    this.triggerVibrationOnce(false);

    // Immediately show OS system notification when on desktop or when the mobile page is visible.
    // (When mobile screen is OFF / hidden, the 1s worker step below checks after Web Push arrives so they never collide.)
    if (!isMobileUA || isPageVisible) {
      this.showSystemNotification(cycleNumber, intervalMinutes);
    }

    if (typeof window !== 'undefined') {
      this.workerTickCount = 0;
      const runAlarmStep = () => {
        this.workerTickCount += 1;

        // At 1s (and every 5s thereafter), ensure system notification is posted (unthrottled by background tab!)
        if (this.workerTickCount === 1 || this.workerTickCount % 5 === 0) {
          this.showSystemNotification(cycleNumber, intervalMinutes);
        }

        // Every 3 seconds, fire Web Audio chime & trigger vibration
        if (this.workerTickCount % 3 === 0) {
          if (!this.isMuted) {
            this.playChimeOnce();
          }
          this.triggerVibrationOnce(false);
        }
      };

      // Use an inline Web Worker so the alarm loop is NEVER throttled when the main window loses focus!
      let workerStarted = false;
      if ('Worker' in window) {
        try {
          const workerCode = 'setInterval(function(){ postMessage("alarm-tick"); }, 1000);';
          const blob = new Blob([workerCode], { type: 'application/javascript' });
          this.alarmWorkerBlobUrl = URL.createObjectURL(blob);
          this.alarmWorker = new Worker(this.alarmWorkerBlobUrl);
          this.alarmWorker.onmessage = () => {
            runAlarmStep();
          };
          workerStarted = true;
        } catch {
          workerStarted = false;
        }
      }

      if (!workerStarted) {
        this.loopTimer = window.setInterval(() => {
          runAlarmStep();
        }, 1000);
      }
    }
  }

  public stopAlarmLoop() {
    if (this.loopTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
    if (this.alarmWorker) {
      this.alarmWorker.terminate();
      this.alarmWorker = null;
    }
    if (this.alarmWorkerBlobUrl) {
      URL.revokeObjectURL(this.alarmWorkerBlobUrl);
      this.alarmWorkerBlobUrl = null;
    }
    this.workerTickCount = 0;
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(0);
      } catch {
        // Ignore
      }
    }
    if (this.activeNotification) {
      try {
        this.activeNotification.close();
      } catch {
        // Ignore
      }
      this.activeNotification = null;
    }
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then((reg) =>
          Promise.all([
            reg.getNotifications({ tag: 'overtime-sync-alarm' }),
            reg.getNotifications({ tag: 'overtime-webpush-alarm' }),
          ])
        )
        .then(([listA, listB]) => [...listA, ...listB].forEach((n) => n.close()))
        .catch(() => {});
    }
  }

  private showSystemNotification(cycleNumber: number, _intervalMinutes: number) {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;

    const title = `00:00 남음 🔔 ${cycleNumber}회차 알림!`;
    const options: NotificationOptions & {
      vibrate?: number[];
      renotify?: boolean;
      timestamp?: number;
      actions?: Array<{ action: string; title: string }>;
    } = {
      body: '터치하여 알림 끄기 (다음 50분 시작)',
      tag: 'overtime-sync-alarm',
      requireInteraction: true,
      renotify: true,
      timestamp: Date.now(),
      silent: this.isMuted && !this.isVibrationEnabled,
      vibrate: this.isVibrationEnabled ? [800, 150, 800, 150, 800, 150, 800, 150, 600] : undefined,
      actions: [
        {
          action: 'dismiss',
          title: '알림 끄기 · 다음 50분 시작',
        },
      ],
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then(async (reg) => {
          // 1) If Web Push (`sw.js`) already posted or refreshed `overtime-sync-alarm` within the last 4.8s,
          // do NOT touch it! Overwriting an active notification mid-pattern cuts off Android's vibration motor.
          const existing = await reg.getNotifications({ tag: 'overtime-sync-alarm' });
          const now = Date.now();
          const prevTs = (existing[0] as (Notification & { timestamp?: number }) | undefined)
            ?.timestamp;
          if (existing.length > 0 && typeof prevTs === 'number' && now - prevTs < 4800) {
            return;
          }

          // 2) Close ongoing status-bar notification ('overtime-top-bar') so Android does not bundle
          // the alarm into a quiet Notification Group.
          const topBarList = await reg.getNotifications({ tag: 'overtime-top-bar' });
          topBarList.forEach((n) => n.close());

          // 3) Atomically show/replace the alarm notification
          await reg.showNotification(title, options);
        })
        .catch(() => {
          try {
            const { actions: _actions, ...basicOptions } = options;
            this.activeNotification = new Notification(title, basicOptions);
          } catch {
            // Ignore
          }
        });
      return;
    }

    try {
      const { actions: _actions, ...basicOptions } = options;
      this.activeNotification = new Notification(title, basicOptions);
    } catch {
      // Ignore
    }
  }
}

export const soundEngine = new OvertimeSoundEngine();

