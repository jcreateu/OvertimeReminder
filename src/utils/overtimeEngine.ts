export type TimerStatus = 'IDLE' | 'SCHEDULED_WAITING' | 'RUNNING' | 'PAUSED' | 'RINGING';

export type DeviceType = 'desktop' | 'mobile';

export interface ConnectedDevice {
  deviceId: string;
  deviceName: string;
  deviceType: DeviceType;
  connectedAt: number;
  lastSeenAt: number;
}

export interface CheckLogEntry {
  id: string;
  cycleNumber: number;
  scheduledMinutes: number;
  cycleStartedAt: number;
  alarmTriggeredAt: number;
  dismissedAt: number;
  responseDelaySec: number;
  dismissedByDeviceId: string;
  dismissedByDeviceName: string;
  dismissedByDeviceType: DeviceType;
  memo: string;
}

export interface RoomTimerState {
  roomCode: string;
  status: TimerStatus;
  /** Interval duration in seconds (default: 50 * 60 = 3000s) */
  intervalSeconds: number;
  /** Overtime start time in HH:MM (24h), e.g., "18:00" (초과근무 시작 시간) */
  overtimeStartTime: string;
  /** Epoch ms for today's overtime start time (총 초과근무 시간 산정 기준 시각) */
  overtimeStartEpochMs: number | null;
  /** Designated alarm start time in HH:MM (24h), e.g., "18:00" (알림 시작 시간) */
  designatedStartTime: string;
  /** Daily reset time in HH:MM (24h), default "03:00" (새벽 3시 회차·일자 자동 초기화 시각) */
  dailyResetTime: string;
  /** Logical work-day date string YYYY-MM-DD (anchored at dailyResetTime) for cumulative cycleNumber */
  cycleDateKey: string | null;
  /** Local date string YYYY-MM-DD when the initial time input was configured for that day */
  initialTimeConfiguredDate: string | null;
  /** Current 1-indexed cumulative cycle number within the same logical day */
  cycleNumber: number;
  /** Epoch ms when the overall overtime session started today */
  sessionStartedAtEpochMs: number | null;
  /** Epoch ms when the scheduled start will trigger (when status === 'SCHEDULED_WAITING') */
  scheduledStartEpochMs: number | null;
  /** Epoch ms when the current cycle started running */
  cycleStartedAtEpochMs: number | null;
  /** Epoch ms when the current cycle will trigger the alarm (when status === 'RUNNING') */
  targetEndEpochMs: number | null;
  /** Remaining ms stored when status === 'PAUSED' */
  remainingMsWhenPaused: number | null;
  /** Epoch ms when the current alarm began ringing (when status === 'RINGING') */
  ringingStartedAtEpochMs: number | null;
  /** Shared alarm sound enabled state (can also be toggled on any device) */
  soundEnabled: boolean;
  /** Smartphone vibration enabled state (vibrates on alarm even if sound is muted) */
  vibrationEnabled: boolean;
  /** Last action summary for instant cross-device feedback */
  lastActionSummary: string;
  lastActionAt: number;
  lastActionDeviceName: string;
  /** History of completed & dismissed 50-min overtime checks */
  logs: CheckLogEntry[];
  /** Currently connected devices in this room */
  devices: ConnectedDevice[];
  /** Server timestamp for clock offset calculation */
  serverNow: number;
}

export interface OvertimeMetricsSummary {
  /** e.g. "18시 50분" or "시작 전 대기" */
  nextAlarmHourMinuteText: string;
  /** e.g. "18:50" or "대기 중" */
  nextAlarmColonTimeText: string;
  /** e.g. "18:50:00" or "--:--:--" */
  nextAlarmFullTimeText: string;
  /** Remaining ms in current cycle or until scheduled start */
  remainingMs: number;
  /** Exact compact format requested by user: "00분00초" (e.g. "49분58초") */
  remainingCompactText: string;
  /** e.g. "49분 12초" */
  remainingMinutesSecondsText: string;
  /** e.g. "50분" (rounded up minutes for quick glance / Now Bar) */
  remainingMinutesOnlyText: string;
  /** Total overtime ms accumulated (based on overtimeStartEpochMs when configured, or completed logs + active cycle) */
  totalOvertimeMs: number;
  /** e.g. "1시간 40분" or "0분 (0시간 00분)" */
  totalOvertimeHoursMinutesText: string;
  /** Concise "0시간 00분" format for compact Now Bar display */
  totalOvertimeCompactHoursMinutesText: string;
  /** Completed cycles count */
  completedCyclesCount: number;
}

/**
 * Returns local calendar date string in `YYYY-MM-DD` format.
 */
export function getLocalDateString(nowMs = Date.now(), tzOffsetMinutes?: number): string {
  if (typeof tzOffsetMinutes === 'number') {
    const clientLocalMs = nowMs - tzOffsetMinutes * 60 * 1000;
    const d = new Date(clientLocalMs);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }
  const d = new Date(nowMs);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Returns logical work-day date string in `YYYY-MM-DD` format anchored at `dailyResetTime` (default "03:00").
 * Any timestamp before `dailyResetTime` (e.g., 01:30 AM before 03:00 AM reset) belongs to the previous calendar date's work day.
 */
export function getLogicalDateString(
  nowMs = Date.now(),
  dailyResetTime = '03:00',
  tzOffsetMinutes?: number
): string {
  const cleanReset = /^([01]\d|2[0-3]):([0-5]\d)$/.test(dailyResetTime) ? dailyResetTime : '03:00';
  const [hhStr, mmStr] = cleanReset.split(':');
  const resetHours = Math.max(0, Math.min(23, parseInt(hhStr || '3', 10) || 0));
  const resetMinutes = Math.max(0, Math.min(59, parseInt(mmStr || '0', 10) || 0));
  const resetOffsetMs = (resetHours * 60 + resetMinutes) * 60 * 1000;
  return getLocalDateString(nowMs - resetOffsetMs, tzOffsetMinutes);
}

export function createInitialRoomState(roomCode = 'SYNC-50', now = Date.now()): RoomTimerState {
  const resetTime = '03:00';
  return {
    roomCode,
    status: 'IDLE',
    intervalSeconds: 50 * 60, // 50 minutes default
    overtimeStartTime: '18:00',
    overtimeStartEpochMs: null,
    designatedStartTime: '18:00',
    dailyResetTime: resetTime,
    cycleDateKey: getLogicalDateString(now, resetTime),
    initialTimeConfiguredDate: null,
    cycleNumber: 1,
    sessionStartedAtEpochMs: null,
    scheduledStartEpochMs: null,
    cycleStartedAtEpochMs: null,
    targetEndEpochMs: null,
    remainingMsWhenPaused: null,
    ringingStartedAtEpochMs: null,
    soundEnabled: true,
    vibrationEnabled: true,
    lastActionSummary: '초과근무 50분 알림 대기 중',
    lastActionAt: now,
    lastActionDeviceName: '시스템',
    logs: [],
    devices: [],
    serverNow: now,
  };
}

/**
 * Resolves the cumulative `cycleNumber` for the current logical day (resetting to 1 only when crossing `dailyResetTime`).
 */
export function resolveSameDayCycleNumber(
  state: RoomTimerState,
  nowMs = Date.now(),
  tzOffsetMinutes?: number
): { cycleNumber: number; cycleDateKey: string; didDailyReset: boolean } {
  const resetTime = state.dailyResetTime || '03:00';
  const currentDayKey = getLogicalDateString(nowMs, resetTime, tzOffsetMinutes);
  if (state.cycleDateKey && state.cycleDateKey !== currentDayKey) {
    return {
      cycleNumber: 1,
      cycleDateKey: currentDayKey,
      didDailyReset: true,
    };
  }
  return {
    cycleNumber: Math.max(1, state.cycleNumber || 1),
    cycleDateKey: currentDayKey,
    didDailyReset: false,
  };
}

/**
 * Computes the epoch timestamp for a designated "HH:MM" time relative to `now`.
 */
export function computeDesignatedStartEpoch(
  designatedStartTime: string,
  nowMs: number,
  tzOffsetMinutes?: number,
  dailyResetTime = '03:00'
): { todayTargetMs: number; nextOccurrenceMs: number } {
  const parts = designatedStartTime.split(':');
  const hours = Math.max(0, Math.min(23, parseInt(parts[0] || '18', 10) || 0));
  const minutes = Math.max(0, Math.min(59, parseInt(parts[1] || '0', 10) || 0));

  let todayTargetMs: number;
  if (typeof tzOffsetMinutes === 'number') {
    const clientLocalMs = nowMs - tzOffsetMinutes * 60 * 1000;
    const clientDate = new Date(clientLocalMs);
    clientDate.setUTCHours(hours, minutes, 0, 0);
    todayTargetMs = clientDate.getTime() + tzOffsetMinutes * 60 * 1000;
  } else {
    const d = new Date(nowMs);
    d.setHours(hours, minutes, 0, 0);
    todayTargetMs = d.getTime();
  }

  // If working past midnight before dailyResetTime (e.g. 01:00 AM before 03:00 AM reset)
  // and designatedStartTime is an evening hour (e.g. 18:00), anchor to the current logical work day's 18:00 (yesterday calendar date)
  if (todayTargetMs > nowMs) {
    const yesterdayTargetMs = todayTargetMs - 24 * 60 * 60 * 1000;
    const nowLogicalDay = getLogicalDateString(nowMs, dailyResetTime, tzOffsetMinutes);
    const yesterdayTargetLogicalDay = getLogicalDateString(
      yesterdayTargetMs,
      dailyResetTime,
      tzOffsetMinutes
    );
    if (nowLogicalDay === yesterdayTargetLogicalDay && nowMs - yesterdayTargetMs <= 12 * 3600 * 1000) {
      todayTargetMs = yesterdayTargetMs;
    }
  }

  const nextOccurrenceMs =
    todayTargetMs > nowMs ? todayTargetMs : todayTargetMs + 24 * 60 * 60 * 1000;
  return { todayTargetMs, nextOccurrenceMs };
}

/**
 * Updates the overtime start time (`overtimeStartTime` & `overtimeStartEpochMs`) independently
 * so total overtime duration is calculated from `overtimeStartTime`.
 */
export function setOvertimeStartTimeOnly(
  state: RoomTimerState,
  overtimeStartTime: string,
  deviceName: string,
  nowMs = Date.now(),
  tzOffsetMinutes?: number
): RoomTimerState {
  const cleanOvertime = /^([01]\d|2[0-3]):([0-5]\d)$/.test(overtimeStartTime)
    ? overtimeStartTime
    : state.overtimeStartTime || state.designatedStartTime || '18:00';

  const resetTime = state.dailyResetTime || '03:00';
  const { todayTargetMs } = computeDesignatedStartEpoch(
    cleanOvertime,
    nowMs,
    tzOffsetMinutes,
    resetTime
  );
  const todayDateStr = getLogicalDateString(nowMs, resetTime, tzOffsetMinutes);
  const { cycleNumber, cycleDateKey } = resolveSameDayCycleNumber(state, nowMs, tzOffsetMinutes);

  return {
    ...state,
    overtimeStartTime: cleanOvertime,
    overtimeStartEpochMs: todayTargetMs,
    initialTimeConfiguredDate: todayDateStr,
    cycleNumber,
    cycleDateKey,
    lastActionSummary: `${deviceName}에서 초과근무 시작 시각을 ${cleanOvertime}으로 설정했습니다`,
    lastActionAt: nowMs,
    lastActionDeviceName: deviceName,
    serverNow: nowMs,
  };
}

/**
 * Starts the timer immediately for a full interval (e.g., 50 minutes from `now`).
 * Preserves the cumulative cycleNumber within the same logical day (resetting to 1 only after dailyResetTime).
 */
export function startImmediateCycle(
  state: RoomTimerState,
  deviceName: string,
  nowMs = Date.now(),
  tzOffsetMinutes?: number
): RoomTimerState {
  const intervalMs = state.intervalSeconds * 1000;
  const { cycleNumber, cycleDateKey } = resolveSameDayCycleNumber(state, nowMs, tzOffsetMinutes);
  return {
    ...state,
    status: 'RUNNING',
    cycleNumber,
    cycleDateKey,
    sessionStartedAtEpochMs: state.sessionStartedAtEpochMs ?? nowMs,
    scheduledStartEpochMs: null,
    cycleStartedAtEpochMs: nowMs,
    targetEndEpochMs: nowMs + intervalMs,
    remainingMsWhenPaused: null,
    ringingStartedAtEpochMs: null,
    lastActionSummary: `${deviceName}에서 지금부터 ${cycleNumber}회차 ${Math.round(state.intervalSeconds / 60)}분 타이머를 시작했습니다`,
    lastActionAt: nowMs,
    lastActionDeviceName: deviceName,
    serverNow: nowMs,
  };
}

/**
 * Starts the timer anchored to the designated alarm start time (`designatedStartTime`, e.g., "18:00").
 * On the first time entry of the logical day (`state.initialTimeConfiguredDate !== todayDateStr` and no explicit
 * separate overtimeStartTime passed), sets BOTH `overtimeStartTime` and `designatedStartTime` to `cleanTime`.
 * On subsequent entries of the same logical day, updates `designatedStartTime` (and `overtimeStartTime` if provided)
 * while accumulating `cycleNumber` within the same logical day.
 */
export function startFromDesignatedTime(
  state: RoomTimerState,
  designatedStartTime: string,
  deviceName: string,
  nowMs = Date.now(),
  tzOffsetMinutes?: number,
  explicitOvertimeStartTime?: string
): RoomTimerState {
  const cleanTime = /^([01]\d|2[0-3]):([0-5]\d)$/.test(designatedStartTime)
    ? designatedStartTime
    : state.designatedStartTime || '18:00';

  const resetTime = state.dailyResetTime || '03:00';
  const todayDateStr = getLogicalDateString(nowMs, resetTime, tzOffsetMinutes);
  const isFirstEntryToday = state.initialTimeConfiguredDate !== todayDateStr;
  const { cycleNumber: sameDayCycle, cycleDateKey } = resolveSameDayCycleNumber(
    state,
    nowMs,
    tzOffsetMinutes
  );

  const resolvedOvertimeStartTime =
    explicitOvertimeStartTime && /^([01]\d|2[0-3]):([0-5]\d)$/.test(explicitOvertimeStartTime)
      ? explicitOvertimeStartTime
      : isFirstEntryToday
      ? cleanTime
      : state.overtimeStartTime || cleanTime;

  const { todayTargetMs: overtimeTodayTargetMs } = computeDesignatedStartEpoch(
    resolvedOvertimeStartTime,
    nowMs,
    tzOffsetMinutes,
    resetTime
  );

  const { todayTargetMs, nextOccurrenceMs } = computeDesignatedStartEpoch(
    cleanTime,
    nowMs,
    tzOffsetMinutes,
    resetTime
  );
  const intervalMs = state.intervalSeconds * 1000;
  const elapsedSinceTodayTarget = nowMs - todayTargetMs;

  // Case 1: Today's designated time is still in the future -> Wait until designated time (preserving same-day cumulative cycleNumber)
  if (todayTargetMs > nowMs) {
    return {
      ...state,
      overtimeStartTime: resolvedOvertimeStartTime,
      overtimeStartEpochMs: overtimeTodayTargetMs,
      designatedStartTime: cleanTime,
      initialTimeConfiguredDate: todayDateStr,
      cycleDateKey,
      status: 'SCHEDULED_WAITING',
      cycleNumber: sameDayCycle,
      sessionStartedAtEpochMs: todayTargetMs,
      scheduledStartEpochMs: todayTargetMs,
      cycleStartedAtEpochMs: null,
      targetEndEpochMs: todayTargetMs + intervalMs,
      remainingMsWhenPaused: null,
      ringingStartedAtEpochMs: null,
      lastActionSummary: isFirstEntryToday
        ? `${deviceName}에서 금일 초과근무·알림 시작 시각(${cleanTime}) 설정`
        : `${deviceName}에서 알림 시작(${cleanTime}) · 초과근무 시작(${resolvedOvertimeStartTime}) 설정 (${sameDayCycle}회차)`,
      lastActionAt: nowMs,
      lastActionDeviceName: deviceName,
      serverNow: nowMs,
    };
  }

  // Case 2: Today's designated time passed within the last 8 hours -> Align current 50-min cycle to that anchor & keep cumulative cycleNumber
  if (elapsedSinceTodayTarget >= 0 && elapsedSinceTodayTarget <= 8 * 3600 * 1000) {
    const completedCycles = Math.floor(elapsedSinceTodayTarget / intervalMs);
    const currentCycleStart = todayTargetMs + completedCycles * intervalMs;
    const currentCycleTargetEnd = currentCycleStart + intervalMs;
    const cycleNum = Math.max(sameDayCycle, completedCycles + 1);

    return {
      ...state,
      overtimeStartTime: resolvedOvertimeStartTime,
      overtimeStartEpochMs: overtimeTodayTargetMs,
      designatedStartTime: cleanTime,
      initialTimeConfiguredDate: todayDateStr,
      cycleDateKey,
      status: 'RUNNING',
      cycleNumber: cycleNum,
      sessionStartedAtEpochMs: todayTargetMs,
      scheduledStartEpochMs: null,
      cycleStartedAtEpochMs: currentCycleStart,
      targetEndEpochMs: currentCycleTargetEnd,
      remainingMsWhenPaused: null,
      ringingStartedAtEpochMs: null,
      lastActionSummary: isFirstEntryToday
        ? `${deviceName}에서 금일 초과근무·알림 시작 시각(${cleanTime}) 기준으로 ${cycleNum}회차 타이머 시작`
        : `${deviceName}에서 알림 시작(${cleanTime}) 기준으로 ${cycleNum}회차 타이머 연동 (초과근무 시작 ${resolvedOvertimeStartTime})`,
      lastActionAt: nowMs,
      lastActionDeviceName: deviceName,
      serverNow: nowMs,
    };
  }

  // Case 3: More than 8 hours passed -> schedule for next occurrence
  return {
    ...state,
    overtimeStartTime: resolvedOvertimeStartTime,
    overtimeStartEpochMs: overtimeTodayTargetMs,
    designatedStartTime: cleanTime,
    initialTimeConfiguredDate: todayDateStr,
    cycleDateKey,
    status: 'SCHEDULED_WAITING',
    cycleNumber: sameDayCycle,
    sessionStartedAtEpochMs: nextOccurrenceMs,
    scheduledStartEpochMs: nextOccurrenceMs,
    cycleStartedAtEpochMs: null,
    targetEndEpochMs: nextOccurrenceMs + intervalMs,
    remainingMsWhenPaused: null,
    ringingStartedAtEpochMs: null,
    lastActionSummary: `${deviceName}에서 다음 ${cleanTime} 시각으로 알림 예약`,
    lastActionAt: nowMs,
    lastActionDeviceName: deviceName,
    serverNow: nowMs,
  };
}

/**
 * Advances the state machine based on `nowMs`, including automatic daily cycle reset at `dailyResetTime` (default 03:00).
 */
export function evaluateTimerTick(
  state: RoomTimerState,
  nowMs = Date.now(),
  tzOffsetMinutes?: number
): {
  state: RoomTimerState;
  transitioned: boolean;
  transitionType?: 'STARTED_FROM_SCHEDULE' | 'ALARM_TRIGGERED' | 'DAILY_RESET';
} {
  const intervalMs = state.intervalSeconds * 1000;
  const resetTime = state.dailyResetTime || '03:00';
  const currentDayKey = getLogicalDateString(nowMs, resetTime, tzOffsetMinutes);

  // Automatic daily cycle reset when crossing dailyResetTime (e.g. 03:00 AM) into a new logical day
  let workingState = state;
  let didDailyReset = false;
  if (state.cycleDateKey && state.cycleDateKey !== currentDayKey) {
    didDailyReset = true;
    workingState = {
      ...state,
      cycleDateKey: currentDayKey,
      cycleNumber: 1,
      initialTimeConfiguredDate: null,
      overtimeStartEpochMs: state.status === 'IDLE' ? null : state.overtimeStartEpochMs,
      lastActionSummary: `초기화 시각(${resetTime}) 도달 — 금일 초과근무 회차가 1회차로 자동 초기화되었습니다`,
      lastActionAt: nowMs,
      serverNow: nowMs,
    };
  }

  if (
    workingState.status === 'SCHEDULED_WAITING' &&
    workingState.scheduledStartEpochMs !== null &&
    nowMs >= workingState.scheduledStartEpochMs
  ) {
    const startMs = workingState.scheduledStartEpochMs;
    const endMs = startMs + intervalMs;
    if (nowMs >= endMs) {
      return {
        state: {
          ...workingState,
          status: 'RINGING',
          sessionStartedAtEpochMs: workingState.sessionStartedAtEpochMs ?? startMs,
          scheduledStartEpochMs: null,
          cycleStartedAtEpochMs: startMs,
          targetEndEpochMs: endMs,
          ringingStartedAtEpochMs: endMs,
          lastActionSummary: `${workingState.cycleNumber}회차 ${Math.round(workingState.intervalSeconds / 60)}분 도달 — 초과근무 체크 알림 울림 중!`,
          lastActionAt: nowMs,
          serverNow: nowMs,
        },
        transitioned: true,
        transitionType: 'ALARM_TRIGGERED',
      };
    }

    return {
      state: {
        ...workingState,
        status: 'RUNNING',
        sessionStartedAtEpochMs: workingState.sessionStartedAtEpochMs ?? startMs,
        scheduledStartEpochMs: null,
        cycleStartedAtEpochMs: startMs,
        targetEndEpochMs: endMs,
        lastActionSummary: `지정 시각(${workingState.designatedStartTime}) 도달 — ${workingState.cycleNumber}회차 ${Math.round(workingState.intervalSeconds / 60)}분 카운트다운 시작`,
        lastActionAt: nowMs,
        serverNow: nowMs,
      },
      transitioned: true,
      transitionType: 'STARTED_FROM_SCHEDULE',
    };
  }

  if (
    workingState.status === 'RUNNING' &&
    workingState.targetEndEpochMs !== null &&
    nowMs >= workingState.targetEndEpochMs
  ) {
    return {
      state: {
        ...workingState,
        status: 'RINGING',
        ringingStartedAtEpochMs: workingState.targetEndEpochMs,
        lastActionSummary: `${workingState.cycleNumber}회차 초과근무 체크 알림 울림 중 (알림창을 끄면 다음 ${Math.round(workingState.intervalSeconds / 60)}분 시작)`,
        lastActionAt: nowMs,
        serverNow: nowMs,
      },
      transitioned: true,
      transitionType: 'ALARM_TRIGGERED',
    };
  }

  if (didDailyReset) {
    return {
      state: workingState,
      transitioned: true,
      transitionType: 'DAILY_RESET',
    };
  }

  return {
    state: { ...workingState, serverNow: nowMs },
    transitioned: false,
  };
}

/**
 * Dismisses the active alarm from ANY device (Phone or PC) and immediately starts the next 50-minute cycle!
 */
export function dismissAlarmAndStartNext(
  state: RoomTimerState,
  device: { deviceId: string; deviceName: string; deviceType: DeviceType },
  memo = '',
  nowMs = Date.now(),
  tzOffsetMinutes?: number
): RoomTimerState {
  if (state.status !== 'RINGING') {
    return { ...state, serverNow: nowMs };
  }

  const intervalMs = state.intervalSeconds * 1000;
  const triggeredAt = state.ringingStartedAtEpochMs ?? nowMs;
  const startedAt = state.cycleStartedAtEpochMs ?? triggeredAt - intervalMs;
  const responseDelaySec = Math.max(0, Math.round((nowMs - triggeredAt) / 1000));
  const { cycleNumber: currentCycle, cycleDateKey, didDailyReset } = resolveSameDayCycleNumber(
    state,
    nowMs,
    tzOffsetMinutes
  );

  const newEntry: CheckLogEntry = {
    id: `chk-${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
    cycleNumber: state.cycleNumber,
    scheduledMinutes: Math.max(1, Math.round(state.intervalSeconds / 60)),
    cycleStartedAt: startedAt,
    alarmTriggeredAt: triggeredAt,
    dismissedAt: nowMs,
    responseDelaySec,
    dismissedByDeviceId: device.deviceId,
    dismissedByDeviceName: device.deviceName,
    dismissedByDeviceType: device.deviceType,
    memo: memo.trim() || `${state.cycleNumber}회차 초과근무 체크 완료`,
  };

  const nextCycleNumber = didDailyReset ? 1 : currentCycle + 1;

  return {
    ...state,
    status: 'RUNNING',
    cycleNumber: nextCycleNumber,
    cycleDateKey,
    sessionStartedAtEpochMs: state.sessionStartedAtEpochMs ?? startedAt,
    scheduledStartEpochMs: null,
    cycleStartedAtEpochMs: nowMs,
    targetEndEpochMs: nowMs + intervalMs,
    remainingMsWhenPaused: null,
    ringingStartedAtEpochMs: null,
    lastActionSummary: `${device.deviceName}에서 ${state.cycleNumber}회차 알림 해제 → ${nextCycleNumber}회차 ${Math.round(state.intervalSeconds / 60)}분 타이머 자동 시작`,
    lastActionAt: nowMs,
    lastActionDeviceName: device.deviceName,
    logs: [newEntry, ...state.logs].slice(0, 100),
    serverNow: nowMs,
  };
}

/**
 * Triggers the alarm immediately (for testing Phone + PC simultaneous ringing & dismissal).
 */
export function triggerTestAlarmNow(
  state: RoomTimerState,
  deviceName: string,
  nowMs = Date.now(),
  tzOffsetMinutes?: number
): RoomTimerState {
  const intervalMs = state.intervalSeconds * 1000;
  const { cycleNumber, cycleDateKey } = resolveSameDayCycleNumber(state, nowMs, tzOffsetMinutes);
  return {
    ...state,
    status: 'RINGING',
    cycleNumber,
    cycleDateKey,
    sessionStartedAtEpochMs: state.sessionStartedAtEpochMs ?? nowMs - intervalMs,
    cycleStartedAtEpochMs: state.cycleStartedAtEpochMs ?? nowMs - intervalMs,
    targetEndEpochMs: nowMs,
    ringingStartedAtEpochMs: nowMs,
    remainingMsWhenPaused: null,
    scheduledStartEpochMs: null,
    lastActionSummary: `${deviceName}에서 초과근무 알림을 호출했습니다 (PC·폰 동시 알림 작동 중)`,
    lastActionAt: nowMs,
    lastActionDeviceName: deviceName,
    serverNow: nowMs,
  };
}

/**
 * Pauses a running timer across all connected devices.
 */
export function pauseTimer(
  state: RoomTimerState,
  deviceName: string,
  nowMs = Date.now()
): RoomTimerState {
  if (state.status !== 'RUNNING' || state.targetEndEpochMs === null) {
    return { ...state, serverNow: nowMs };
  }
  const remainingMs = Math.max(1000, state.targetEndEpochMs - nowMs);
  return {
    ...state,
    status: 'PAUSED',
    remainingMsWhenPaused: remainingMs,
    targetEndEpochMs: null,
    lastActionSummary: `${deviceName}에서 타이머를 일시정지했습니다`,
    lastActionAt: nowMs,
    lastActionDeviceName: deviceName,
    serverNow: nowMs,
  };
}

/**
 * Resumes a paused timer across all connected devices.
 */
export function resumeTimer(
  state: RoomTimerState,
  deviceName: string,
  nowMs = Date.now()
): RoomTimerState {
  if (state.status !== 'PAUSED' || state.remainingMsWhenPaused === null) {
    return { ...state, serverNow: nowMs };
  }
  return {
    ...state,
    status: 'RUNNING',
    targetEndEpochMs: nowMs + state.remainingMsWhenPaused,
    remainingMsWhenPaused: null,
    lastActionSummary: `${deviceName}에서 타이머를 재개했습니다`,
    lastActionAt: nowMs,
    lastActionDeviceName: deviceName,
    serverNow: nowMs,
  };
}

/**
 * Stops the timer back to IDLE state while preserving same-day cumulative `cycleNumber` and check logs.
 * `cycleNumber` only resets to 1 when the clock passes `dailyResetTime` (default 03:00 AM).
 */
export function resetTimer(
  state: RoomTimerState,
  deviceName: string,
  nowMs = Date.now(),
  tzOffsetMinutes?: number
): RoomTimerState {
  const { cycleNumber, cycleDateKey } = resolveSameDayCycleNumber(state, nowMs, tzOffsetMinutes);
  return {
    ...state,
    status: 'IDLE',
    cycleNumber,
    cycleDateKey,
    sessionStartedAtEpochMs: null,
    scheduledStartEpochMs: null,
    cycleStartedAtEpochMs: null,
    targetEndEpochMs: null,
    remainingMsWhenPaused: null,
    ringingStartedAtEpochMs: null,
    lastActionSummary: `${deviceName}에서 타이머를 정지했습니다 (금일 누적 ${cycleNumber}회차 유지 · 매일 ${state.dailyResetTime || '03:00'} 초기화)`,
    lastActionAt: nowMs,
    lastActionDeviceName: deviceName,
    serverNow: nowMs,
  };
}

/**
 * Updates configuration (designatedStartTime, dailyResetTime, intervalSeconds, soundEnabled, vibrationEnabled).
 */
export function updateTimerSettings(
  state: RoomTimerState,
  settings: {
    designatedStartTime?: string;
    dailyResetTime?: string;
    intervalSeconds?: number;
    soundEnabled?: boolean;
    vibrationEnabled?: boolean;
  },
  deviceName: string,
  nowMs = Date.now(),
  tzOffsetMinutes?: number
): RoomTimerState {
  const nextDesignated =
    settings.designatedStartTime && /^([01]\d|2[0-3]):([0-5]\d)$/.test(settings.designatedStartTime)
      ? settings.designatedStartTime
      : state.designatedStartTime;

  const nextDailyResetTime =
    settings.dailyResetTime && /^([01]\d|2[0-3]):([0-5]\d)$/.test(settings.dailyResetTime)
      ? settings.dailyResetTime
      : state.dailyResetTime || '03:00';

  const nextIntervalSec =
    typeof settings.intervalSeconds === 'number' && settings.intervalSeconds >= 5 && settings.intervalSeconds <= 14400
      ? Math.round(settings.intervalSeconds)
      : state.intervalSeconds;

  const nextSoundEnabled =
    typeof settings.soundEnabled === 'boolean' ? settings.soundEnabled : state.soundEnabled ?? true;

  const nextVibrationEnabled =
    typeof settings.vibrationEnabled === 'boolean'
      ? settings.vibrationEnabled
      : state.vibrationEnabled ?? true;

  let nextTargetEnd = state.targetEndEpochMs;
  if (state.status === 'RUNNING' && state.cycleStartedAtEpochMs !== null && nextIntervalSec !== state.intervalSeconds) {
    const candidateEnd = state.cycleStartedAtEpochMs + nextIntervalSec * 1000;
    nextTargetEnd = candidateEnd > nowMs ? candidateEnd : nowMs + nextIntervalSec * 1000;
  }

  const nextCycleDateKey = getLogicalDateString(nowMs, nextDailyResetTime, tzOffsetMinutes);

  const label =
    nextIntervalSec >= 60 && nextIntervalSec % 60 === 0
      ? `${nextIntervalSec / 60}분`
      : `${nextIntervalSec}초`;

  let actionMsg = `${deviceName}에서 설정 변경 (시작 ${nextDesignated} · 주기 ${label})`;
  if (
    settings.dailyResetTime !== undefined &&
    settings.designatedStartTime === undefined &&
    settings.intervalSeconds === undefined
  ) {
    actionMsg = `${deviceName}에서 일일 회차 초기화 시각을 매일 ${nextDailyResetTime}으로 설정했습니다`;
  } else if (
    typeof settings.soundEnabled === 'boolean' &&
    settings.designatedStartTime === undefined &&
    settings.intervalSeconds === undefined
  ) {
    actionMsg = `${deviceName}에서 알림 소리를 ${nextSoundEnabled ? '켰습니다 (ON)' : '껐습니다 (무음)'}`;
  } else if (
    typeof settings.vibrationEnabled === 'boolean' &&
    settings.designatedStartTime === undefined &&
    settings.intervalSeconds === undefined
  ) {
    actionMsg = `${deviceName}에서 스마트폰 진동을 ${nextVibrationEnabled ? '켰습니다 (ON)' : '껐습니다 (OFF)'}`;
  }

  return {
    ...state,
    designatedStartTime: nextDesignated,
    dailyResetTime: nextDailyResetTime,
    cycleDateKey: nextCycleDateKey,
    intervalSeconds: nextIntervalSec,
    soundEnabled: nextSoundEnabled,
    vibrationEnabled: nextVibrationEnabled,
    targetEndEpochMs: nextTargetEnd,
    lastActionSummary: actionMsg,
    lastActionAt: nowMs,
    lastActionDeviceName: deviceName,
    serverNow: nowMs,
  };
}

/**
 * Formats milliseconds into `MM:SS` or `HH:MM:SS` with zero-padded tabular numerals.
 */
export function formatDurationMs(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Formats milliseconds into exact compact `00분00초` format (e.g. `49분58초`, `05분03초`, `00분00초`).
 */
export function formatCompactMinSec(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(totalMinutes).padStart(2, '0')}분${String(seconds).padStart(2, '0')}초`;
}

/**
 * Computes comprehensive human-readable Korean metrics for:
 * 1) Next Alarm Time ("몇시 몇분", e.g., "18시 50분" & "18:50:00")
 * 2) Remaining Time ("00분00초", e.g., "49분58초" & "49분 58초")
 * 3) Total Overtime Duration ("총 몇시간 몇분", e.g., "1시간 40분")
 */
export function calculateOvertimeSummary(
  state: RoomTimerState,
  nowMs = Date.now()
): OvertimeMetricsSummary {
  const intervalMs = state.intervalSeconds * 1000;

  // 1. Remaining time
  let remainingMs = intervalMs;
  if (state.status === 'RUNNING' && state.targetEndEpochMs !== null) {
    remainingMs = Math.min(intervalMs, Math.max(0, state.targetEndEpochMs - nowMs));
  } else if (state.status === 'PAUSED' && state.remainingMsWhenPaused !== null) {
    remainingMs = Math.min(intervalMs, Math.max(0, state.remainingMsWhenPaused));
  } else if (state.status === 'SCHEDULED_WAITING' && state.scheduledStartEpochMs !== null) {
    remainingMs = Math.max(0, state.scheduledStartEpochMs - nowMs);
  } else if (state.status === 'RINGING') {
    remainingMs = 0;
  }

  const remTotalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const remMin = Math.floor(remTotalSec / 60);
  const remSec = remTotalSec % 60;
  const remainingCompactText = formatCompactMinSec(remainingMs);
  const remainingMinutesSecondsText =
    state.status === 'RINGING'
      ? '00분00초 (알림 중)'
      : `${String(remMin).padStart(2, '0')}분 ${String(remSec).padStart(2, '0')}초`;

  const remainingMinutesOnlyText =
    state.status === 'RINGING'
      ? '00분00초'
      : remainingCompactText;

  // 2. Next alarm time ("몇시 몇분")
  let nextAlarmEpoch: number | null = null;
  if (state.status === 'RUNNING' && state.targetEndEpochMs !== null) {
    nextAlarmEpoch = state.targetEndEpochMs;
  } else if (state.status === 'SCHEDULED_WAITING' && state.targetEndEpochMs !== null) {
    nextAlarmEpoch = state.targetEndEpochMs;
  } else if (state.status === 'PAUSED' && state.remainingMsWhenPaused !== null) {
    nextAlarmEpoch = nowMs + state.remainingMsWhenPaused;
  } else if (state.status === 'RINGING' && state.ringingStartedAtEpochMs !== null) {
    nextAlarmEpoch = state.ringingStartedAtEpochMs;
  }

  let nextAlarmHourMinuteText = '시작 전 대기';
  let nextAlarmColonTimeText = '--:--';
  let nextAlarmFullTimeText = '--:--:--';
  if (nextAlarmEpoch !== null) {
    const d = new Date(nextAlarmEpoch);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    nextAlarmHourMinuteText = `${hh}시 ${mm}분`;
    nextAlarmColonTimeText = `${hh}:${mm}`;
    nextAlarmFullTimeText = `${hh}:${mm}:${ss}`;
  }

  // 3. Total overtime duration ("총 초과근무시간 몇시간 몇분")
  // When overtimeStartEpochMs is configured, calculate directly from overtimeStartEpochMs -> nowMs.
  // Otherwise fall back to completed logs + current active cycle elapsed time.
  const completedLogsMs = state.logs.reduce(
    (acc, entry) => acc + (entry.scheduledMinutes || 50) * 60 * 1000,
    0
  );

  let currentCycleElapsedMs = 0;
  if (state.status === 'RUNNING' && state.targetEndEpochMs !== null) {
    currentCycleElapsedMs = Math.max(0, intervalMs - (state.targetEndEpochMs - nowMs));
  } else if (state.status === 'PAUSED' && state.remainingMsWhenPaused !== null) {
    currentCycleElapsedMs = Math.max(0, intervalMs - state.remainingMsWhenPaused);
  } else if (state.status === 'RINGING') {
    const extraRinging =
      state.ringingStartedAtEpochMs !== null ? Math.max(0, nowMs - state.ringingStartedAtEpochMs) : 0;
    currentCycleElapsedMs = intervalMs + extraRinging;
  }

  const totalOvertimeMs =
    typeof state.overtimeStartEpochMs === 'number'
      ? Math.max(0, nowMs - state.overtimeStartEpochMs)
      : completedLogsMs + currentCycleElapsedMs;
  const totalOvertimeMinutes = Math.floor(totalOvertimeMs / 60000);
  const otHours = Math.floor(totalOvertimeMinutes / 60);
  const otMinutes = totalOvertimeMinutes % 60;

  const totalOvertimeCompactHoursMinutesText = `${otHours}시간 ${String(otMinutes).padStart(2, '0')}분`;
  let totalOvertimeHoursMinutesText = totalOvertimeCompactHoursMinutesText;
  if (otHours === 0) {
    totalOvertimeHoursMinutesText = `${otMinutes}분 (0시간 ${String(otMinutes).padStart(2, '0')}분)`;
  }

  return {
    nextAlarmHourMinuteText,
    nextAlarmColonTimeText,
    nextAlarmFullTimeText,
    remainingMs,
    remainingCompactText,
    remainingMinutesSecondsText,
    remainingMinutesOnlyText,
    totalOvertimeMs,
    totalOvertimeHoursMinutesText,
    totalOvertimeCompactHoursMinutesText,
    completedCyclesCount: state.logs.length,
  };
}

export type PcNowBarDockPreset = 'taskbar-right' | 'taskbar-left' | 'top-right' | 'custom';

export type NowBarShapeStyle = 'single-line' | 'card-2row' | 'pill-dock' | 'ultra-mini';

/**
 * Formats the single-line title bar text containing Remaining Time, Next Alarm, and Total Overtime
 * so the PC Now Bar window title bar displays all 3 metrics even when collapsed to title-bar only.
 */
export function formatWindowTitleBarText(
  state: RoomTimerState,
  summary: OvertimeMetricsSummary
): string {
  const nextText =
    summary.nextAlarmColonTimeText && summary.nextAlarmColonTimeText !== '--:--'
      ? summary.nextAlarmColonTimeText
      : '대기';
  if (state.status === 'RINGING') {
    return `🔔 00분00초 (${state.cycleNumber}회차 알림!) | 다음 ${nextText} | 총 ${summary.totalOvertimeCompactHoursMinutesText}`;
  }
  return `남은 ${summary.remainingCompactText} | 다음 ${nextText} | 총 ${summary.totalOvertimeCompactHoursMinutesText}`;
}

export interface PcNowBarStoredLayout {
  isOpen: boolean;
  isPipPreferred: boolean;
  dockPreset: PcNowBarDockPreset;
  shapeStyle: NowBarShapeStyle;
  /** Offset from left edge in px (when dockPreset === 'custom') */
  x: number | null;
  /** Offset from top edge in px (when dockPreset === 'custom') */
  y: number | null;
  /** Custom width in px for the in-page PC Now Bar */
  width: number | null;
  /** Custom height in px for the in-page PC Now Bar */
  height: number | null;
  /** Opacity (0.15 to 1.0) for #compact-taskbar-overlay */
  opacity: number;
  /** Screen X coordinate for popup/PiP window restoration (supports negative/multi-monitor coordinates) */
  screenX: number | null;
  /** Screen Y coordinate for popup/PiP window restoration (supports negative/multi-monitor coordinates) */
  screenY: number | null;
  /** Custom width in px for Always-On-Top PiP window restoration */
  pipWidth: number | null;
  /** Custom height in px for Always-On-Top PiP window restoration */
  pipHeight: number | null;
}

export const PC_NOWBAR_STORAGE_KEY = 'overtime_pc_nowbar_layout_v1';

export function createDefaultPcNowBarLayout(): PcNowBarStoredLayout {
  return {
    isOpen: false,
    isPipPreferred: false,
    dockPreset: 'taskbar-right',
    shapeStyle: 'single-line',
    x: null,
    y: null,
    width: null,
    height: null,
    opacity: 0.95,
    screenX: null,
    screenY: null,
    pipWidth: null,
    pipHeight: null,
  };
}

export function parsePcNowBarLayout(rawJson: string | null | undefined): PcNowBarStoredLayout {
  const fallback = createDefaultPcNowBarLayout();
  if (!rawJson) return fallback;
  try {
    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object') return fallback;
    const preset: PcNowBarDockPreset =
      parsed.dockPreset === 'taskbar-right' ||
      parsed.dockPreset === 'taskbar-left' ||
      parsed.dockPreset === 'top-right' ||
      parsed.dockPreset === 'custom'
        ? parsed.dockPreset
        : 'taskbar-right';
    const shapeStyle: NowBarShapeStyle =
      parsed.shapeStyle === 'single-line' ||
      parsed.shapeStyle === 'card-2row' ||
      parsed.shapeStyle === 'pill-dock' ||
      parsed.shapeStyle === 'ultra-mini'
        ? parsed.shapeStyle
        : parsed.shapeStyle === 'titlebar-only'
        ? 'ultra-mini'
        : 'single-line';
    const cleanDim = (val: unknown, min: number, max: number): number | null => {
      if (typeof val !== 'number' || !Number.isFinite(val)) return null;
      return Math.max(min, Math.min(max, Math.round(val)));
    };
    const cleanOpacity =
      typeof parsed.opacity === 'number' && Number.isFinite(parsed.opacity)
        ? Math.max(0.15, Math.min(1, Math.round(parsed.opacity * 100) / 100))
        : 0.95;

    // Preserve multi-monitor coordinates (including negative coordinates when Monitor 2 is left/above Monitor 1),
    // while ignoring bogus (0, 0) or (-32000, -32000) window teardown coordinates.
    const rawSx = typeof parsed.screenX === 'number' && Number.isFinite(parsed.screenX) ? Math.round(parsed.screenX) : null;
    const rawSy = typeof parsed.screenY === 'number' && Number.isFinite(parsed.screenY) ? Math.round(parsed.screenY) : null;
    const isBogusZeroOrMinimized =
      (rawSx === 0 && rawSy === 0) ||
      (rawSx !== null && (rawSx <= -10000 || rawSx >= 20000)) ||
      (rawSy !== null && (rawSy <= -10000 || rawSy >= 20000));

    return {
      isOpen: Boolean(parsed.isOpen),
      isPipPreferred: Boolean(parsed.isPipPreferred),
      dockPreset: preset,
      shapeStyle,
      x: typeof parsed.x === 'number' && Number.isFinite(parsed.x) ? Math.round(parsed.x) : null,
      y: typeof parsed.y === 'number' && Number.isFinite(parsed.y) ? Math.round(parsed.y) : null,
      width: cleanDim(parsed.width, 100, 1400),
      height: cleanDim(parsed.height, 0, 360),
      opacity: cleanOpacity,
      screenX: isBogusZeroOrMinimized ? null : rawSx,
      screenY: isBogusZeroOrMinimized ? null : rawSy,
      pipWidth: cleanDim(parsed.pipWidth, 100, 1400),
      pipHeight: cleanDim(parsed.pipHeight, 0, 400),
    };
  } catch {
    return fallback;
  }
}

export function clampPcNowBarCoordinates(
  x: number,
  y: number,
  viewportWidth: number,
  viewportHeight: number,
  barWidth = 360,
  barHeight = 36
): { x: number; y: number } {
  const maxX = Math.max(8, viewportWidth - barWidth - 8);
  const maxY = Math.max(8, viewportHeight - barHeight - 4);
  return {
    x: Math.max(8, Math.min(maxX, Math.round(x))),
    y: Math.max(8, Math.min(maxY, Math.round(y))),
  };
}

export function clampPcNowBarDimensions(
  width: number,
  height: number,
  viewportWidth = 1920,
  viewportHeight = 1080,
  shapeStyle: NowBarShapeStyle = 'single-line'
): { width: number; height: number } {
  const minWidth =
    shapeStyle === 'ultra-mini'
      ? 160
      : shapeStyle === 'card-2row'
      ? 240
      : 220;
  const minHeight =
    shapeStyle === 'card-2row'
      ? 64
      : shapeStyle === 'pill-dock'
      ? 36
      : 26;
  const maxWidth = Math.max(minWidth, Math.min(1200, viewportWidth - 16));
  const maxHeight = Math.max(minHeight, Math.min(320, viewportHeight - 16));
  return {
    width: Math.max(minWidth, Math.min(maxWidth, Math.round(width))),
    height: Math.max(minHeight, Math.min(maxHeight, Math.round(height))),
  };
}

export interface DailyLogGroup {
  /** Logical work-day date string in YYYY-MM-DD (anchored at dailyResetTime) */
  dateKey: string;
  /** Entries for this date, newest first */
  logs: CheckLogEntry[];
  /** Number of checks completed on this date */
  totalCount: number;
  /** Cumulative checked minutes on this date */
  totalMinutes: number;
  /** Earliest cycle start epoch ms on this date */
  firstStartedAt: number;
  /** Latest dismissal epoch ms on this date */
  lastDismissedAt: number;
}

/**
 * Groups overtime check logs by logical work-day (`dailyResetTime`, default 03:00),
 * sorted from most recent date to oldest date, and newest entry first within each date.
 */
export function groupLogsByLogicalDate(
  logs: CheckLogEntry[],
  dailyResetTime = '03:00',
  tzOffsetMinutes?: number
): DailyLogGroup[] {
  const byDate = new Map<string, CheckLogEntry[]>();

  for (const entry of logs) {
    const anchorMs = entry.alarmTriggeredAt || entry.dismissedAt || entry.cycleStartedAt;
    const dateKey = getLogicalDateString(anchorMs, dailyResetTime, tzOffsetMinutes);
    const bucket = byDate.get(dateKey);
    if (bucket) {
      bucket.push(entry);
    } else {
      byDate.set(dateKey, [entry]);
    }
  }

  return Array.from(byDate.entries())
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([dateKey, entries]) => {
      const sorted = [...entries].sort((a, b) => b.dismissedAt - a.dismissedAt);
      const totalMinutes = sorted.reduce((acc, cur) => acc + (cur.scheduledMinutes || 50), 0);
      const firstStartedAt = sorted.reduce(
        (min, cur) => Math.min(min, cur.cycleStartedAt),
        sorted[0].cycleStartedAt
      );
      const lastDismissedAt = sorted.reduce(
        (max, cur) => Math.max(max, cur.dismissedAt),
        sorted[0].dismissedAt
      );
      return {
        dateKey,
        logs: sorted,
        totalCount: sorted.length,
        totalMinutes,
        firstStartedAt,
        lastDismissedAt,
      };
    });
}

const KOREAN_WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'] as const;

/**
 * Formats a YYYY-MM-DD dateKey into a readable Korean label like `2026년 12월 08일 (화)`.
 */
export function formatKoreanDateHeader(dateKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return dateKey;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  const weekday = KOREAN_WEEKDAYS[utcDate.getUTCDay()] ?? '';
  return `${year}년 ${String(month).padStart(2, '0')}월 ${String(day).padStart(2, '0')}일 (${weekday})`;
}




