import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialRoomState,
  startImmediateCycle,
  startFromDesignatedTime,
  evaluateTimerTick,
  dismissAlarmAndStartNext,
  pauseTimer,
  resumeTimer,
  resetTimer,
  updateTimerSettings,
  formatDurationMs,
  formatCompactMinSec,
  calculateOvertimeSummary,
  setOvertimeStartTimeOnly,
  getLocalDateString,
  getLogicalDateString,
  parsePcNowBarLayout,
  clampPcNowBarCoordinates,
  clampPcNowBarDimensions,
  formatWindowTitleBarText,
  groupLogsByLogicalDate,
  formatKoreanDateHeader,
} from './overtimeEngine';

test('default room state initializes with 50-minute (3000s) interval, dailyResetTime=03:00, soundEnabled=true, and IDLE status', () => {
  const now = 1700000000000;
  const state = createInitialRoomState('SYNC-50', now);
  assert.equal(state.status, 'IDLE');
  assert.equal(state.intervalSeconds, 3000);
  assert.equal(state.designatedStartTime, '18:00');
  assert.equal(state.overtimeStartTime, '18:00');
  assert.equal(state.dailyResetTime, '03:00');
  assert.equal(state.initialTimeConfiguredDate, null);
  assert.equal(state.cycleNumber, 1);
  assert.equal(state.soundEnabled, true);
});

test('startImmediateCycle sets status to RUNNING and schedules alarm 50 minutes later', () => {
  const now = 1700000000000;
  const initial = createInitialRoomState('SYNC-50', now);
  const running = startImmediateCycle(initial, '데스크탑 PC', now);

  assert.equal(running.status, 'RUNNING');
  assert.equal(running.cycleStartedAtEpochMs, now);
  assert.equal(running.targetEndEpochMs, now + 50 * 60 * 1000);
});

test('evaluateTimerTick transitions RUNNING -> RINGING at targetEndEpochMs and waits for dismissal', () => {
  const now = 1700000000000;
  const initial = createInitialRoomState('SYNC-50', now);
  const running = startImmediateCycle(initial, '데스크탑 PC', now);

  // 49 minutes later: still RUNNING
  const beforeEnd = evaluateTimerTick(running, now + 49 * 60 * 1000);
  assert.equal(beforeEnd.transitioned, false);
  assert.equal(beforeEnd.state.status, 'RUNNING');

  // 50 minutes later: transitions to RINGING
  const atEnd = evaluateTimerTick(running, now + 50 * 60 * 1000);
  assert.equal(atEnd.transitioned, true);
  assert.equal(atEnd.transitionType, 'ALARM_TRIGGERED');
  assert.equal(atEnd.state.status, 'RINGING');

  // 52 minutes later while still not dismissed: stays RINGING
  const afterEndStillRinging = evaluateTimerTick(atEnd.state, now + 52 * 60 * 1000);
  assert.equal(afterEndStillRinging.state.status, 'RINGING');
  assert.equal(afterEndStillRinging.state.cycleNumber, 1);
});

test('dismissAlarmAndStartNext from Mobile immediately stops alarm, logs check, and starts Cycle #2 for 50 minutes', () => {
  const startMs = 1700000000000;
  const alarmMs = startMs + 50 * 60 * 1000;
  const dismissMs = alarmMs + 25 * 1000;

  const initial = createInitialRoomState('SYNC-50', startMs);
  const running = startImmediateCycle(initial, '사무실 PC', startMs);
  const ringing = evaluateTimerTick(running, alarmMs).state;

  const afterDismiss = dismissAlarmAndStartNext(
    ringing,
    {
      deviceId: 'phone-1',
      deviceName: '내 스마트폰',
      deviceType: 'mobile',
    },
    '1회차 지문/초과근무 체크 완료',
    dismissMs
  );

  assert.equal(afterDismiss.status, 'RUNNING');
  assert.equal(afterDismiss.cycleNumber, 2);
  assert.equal(afterDismiss.cycleStartedAtEpochMs, dismissMs);
  assert.equal(afterDismiss.targetEndEpochMs, dismissMs + 50 * 60 * 1000);
  assert.equal(afterDismiss.ringingStartedAtEpochMs, null);
  assert.equal(afterDismiss.logs.length, 1);
  assert.equal(afterDismiss.logs[0].cycleNumber, 1);
  assert.equal(afterDismiss.logs[0].responseDelaySec, 25);
  assert.equal(afterDismiss.logs[0].dismissedByDeviceType, 'mobile');
  assert.equal(afterDismiss.logs[0].dismissedByDeviceName, '내 스마트폰');
});

test('calculateOvertimeSummary computes next alarm hour/minute, remaining 00분00초, and total overtime hours', () => {
  const baseDate = new Date();
  baseDate.setHours(18, 0, 0, 0);
  const startMs = baseDate.getTime();

  const initial = createInitialRoomState('SYNC-50', startMs);
  const running = startImmediateCycle(initial, '사무실 PC', startMs);

  // 20 minutes into Cycle #1 (18:20)
  const at1820 = startMs + 20 * 60 * 1000;
  const summary1 = calculateOvertimeSummary(running, at1820);
  assert.equal(summary1.nextAlarmHourMinuteText, '18시 50분');
  assert.equal(summary1.remainingCompactText, '30분00초');
  assert.equal(summary1.remainingMinutesSecondsText, '30분 00초');
  assert.equal(summary1.remainingMinutesOnlyText, '30분00초');
  assert.ok(summary1.totalOvertimeHoursMinutesText.includes('20분'));
  assert.equal(summary1.totalOvertimeCompactHoursMinutesText, '0시간 20분');

  // Complete Cycle #1 at 18:50 and dismiss, then 30 minutes into Cycle #2 (total 50 + 30 = 80 mins = 1시간 20분)
  const ringing = evaluateTimerTick(running, startMs + 50 * 60 * 1000).state;
  const cycle2 = dismissAlarmAndStartNext(
    ringing,
    { deviceId: 'pc-1', deviceName: '사무실 PC', deviceType: 'desktop' },
    '1회차 완료',
    startMs + 50 * 60 * 1000
  );
  const summary2 = calculateOvertimeSummary(cycle2, startMs + 80 * 60 * 1000);
  assert.equal(summary2.totalOvertimeHoursMinutesText, '1시간 20분');
  assert.equal(summary2.totalOvertimeCompactHoursMinutesText, '1시간 20분');
  assert.equal(summary2.completedCyclesCount, 1);
});

test('startFromDesignatedTime handles future scheduled start and transitions to RUNNING at designated time', () => {
  const baseDate = new Date();
  baseDate.setHours(17, 30, 0, 0);
  const nowMs = baseDate.getTime();

  const initial = createInitialRoomState('SYNC-50', nowMs);
  const scheduled = startFromDesignatedTime(initial, '18:00', '사무실 PC', nowMs);

  assert.equal(scheduled.status, 'SCHEDULED_WAITING');
  assert.ok(scheduled.scheduledStartEpochMs! > nowMs);

  const target1800 = scheduled.scheduledStartEpochMs!;
  const ticked = evaluateTimerTick(scheduled, target1800);
  assert.equal(ticked.transitioned, true);
  assert.equal(ticked.transitionType, 'STARTED_FROM_SCHEDULE');
  assert.equal(ticked.state.status, 'RUNNING');
  assert.equal(ticked.state.targetEndEpochMs, target1800 + 50 * 60 * 1000);
});

test('daily initial time entry sets both overtimeStartTime and designatedStartTime, and subsequent entries calculate total overtime from overtimeStartTime', () => {
  const d = new Date(2026, 10, 9, 19, 10, 0, 0); // 19:10
  const nowMs = d.getTime();
  const todayStr = getLogicalDateString(nowMs, '03:00');

  const initial = createInitialRoomState('SYNC-50', nowMs);
  assert.equal(initial.initialTimeConfiguredDate, null);

  // 1) First time entry on this date ("18:00"): sets BOTH overtimeStartTime and designatedStartTime to "18:00"
  const afterFirstEntry = startFromDesignatedTime(initial, '18:00', '사무실 PC', nowMs);
  assert.equal(afterFirstEntry.initialTimeConfiguredDate, todayStr);
  assert.equal(afterFirstEntry.overtimeStartTime, '18:00');
  assert.equal(afterFirstEntry.designatedStartTime, '18:00');

  // At 19:10, total overtime since 18:00 is 1 hour 10 minutes
  const summaryAfterFirst = calculateOvertimeSummary(afterFirstEntry, nowMs);
  assert.equal(summaryAfterFirst.totalOvertimeHoursMinutesText, '1시간 10분');

  // 2) Subsequent entry on the same day: change alarm start time (designatedStartTime) to "19:00" while keeping overtimeStartTime at "18:00"
  const afterSecondAlarmChange = startFromDesignatedTime(afterFirstEntry, '19:00', '사무실 PC', nowMs);
  assert.equal(afterSecondAlarmChange.overtimeStartTime, '18:00');
  assert.equal(afterSecondAlarmChange.designatedStartTime, '19:00');

  const summaryAfterSecond = calculateOvertimeSummary(afterSecondAlarmChange, nowMs);
  // Next alarm is 19:50 (40m remaining from 19:10), while total overtime is STILL calculated from overtimeStartTime (18:00 -> 19:10 = 1시간 10분)
  assert.equal(summaryAfterSecond.nextAlarmHourMinuteText, '19시 50분');
  assert.equal(summaryAfterSecond.remainingCompactText, '40분00초');
  assert.equal(summaryAfterSecond.totalOvertimeHoursMinutesText, '1시간 10분');

  // 3) Independently change overtimeStartTime to "17:30": total overtime becomes 1시간 40분 while next alarm stays 19:50
  const afterOvertimeChange = setOvertimeStartTimeOnly(afterSecondAlarmChange, '17:30', '사무실 PC', nowMs);
  assert.equal(afterOvertimeChange.overtimeStartTime, '17:30');
  assert.equal(afterOvertimeChange.designatedStartTime, '19:00');
  const summaryAfterThird = calculateOvertimeSummary(afterOvertimeChange, nowMs);
  assert.equal(summaryAfterThird.nextAlarmHourMinuteText, '19시 50분');
  assert.equal(summaryAfterThird.totalOvertimeHoursMinutesText, '1시간 40분');
});

test('pauseTimer, resumeTimer, updateTimerSettings, and resetTimer preserve cumulative cycleNumber within the same day', () => {
  const now = new Date(2026, 10, 9, 18, 0, 0, 0).getTime();
  const initial = createInitialRoomState('SYNC-50', now);
  const running = startImmediateCycle(initial, 'PC', now);

  // Complete Cycle 1 -> Cycle 2
  const ringing1 = evaluateTimerTick(running, now + 50 * 60 * 1000).state;
  const cycle2 = dismissAlarmAndStartNext(
    ringing1,
    { deviceId: 'pc', deviceName: 'PC', deviceType: 'desktop' },
    '1회차 완료',
    now + 50 * 60 * 1000
  );
  assert.equal(cycle2.cycleNumber, 2);

  const paused = pauseTimer(cycle2, '모바일', now + 60 * 60 * 1000);
  assert.equal(paused.status, 'PAUSED');
  assert.equal(paused.remainingMsWhenPaused, 40 * 60 * 1000);

  const resumeTime = now + 65 * 60 * 1000;
  const resumed = resumeTimer(paused, 'PC', resumeTime);
  assert.equal(resumed.status, 'RUNNING');
  assert.equal(resumed.targetEndEpochMs, resumeTime + 40 * 60 * 1000);

  const updated = updateTimerSettings(
    resumed,
    { intervalSeconds: 10, soundEnabled: false, vibrationEnabled: true },
    'PC',
    resumeTime
  );
  assert.equal(updated.intervalSeconds, 10);
  assert.equal(updated.soundEnabled, false);
  assert.equal(updated.vibrationEnabled, true);

  // Resetting on the same day keeps cycleNumber at 2!
  const reset = resetTimer(updated, 'PC', resumeTime);
  assert.equal(reset.status, 'IDLE');
  assert.equal(reset.cycleNumber, 2);

  // Starting immediate 50m timer again on the same day still keeps cycleNumber at 2!
  const restartedSameDay = startImmediateCycle(reset, 'PC', resumeTime + 60 * 1000);
  assert.equal(restartedSameDay.status, 'RUNNING');
  assert.equal(restartedSameDay.cycleNumber, 2);
});

test('cycleNumber accumulates past midnight until dailyResetTime (default 03:00 AM) and resets to 1 after dailyResetTime', () => {
  // Day 1 at 22:00
  const day1At2200 = new Date(2026, 10, 9, 22, 0, 0, 0).getTime();
  let state = createInitialRoomState('SYNC-50', day1At2200);
  state = startImmediateCycle(state, 'PC', day1At2200);
  assert.equal(state.cycleNumber, 1);

  // Complete Cycle 1 at 22:50 -> Cycle 2
  state = evaluateTimerTick(state, day1At2200 + 50 * 60 * 1000).state;
  state = dismissAlarmAndStartNext(
    state,
    { deviceId: 'pc', deviceName: 'PC', deviceType: 'desktop' },
    '1회차 완료',
    day1At2200 + 50 * 60 * 1000
  );
  assert.equal(state.cycleNumber, 2);

  // Complete Cycle 2 at 23:40 -> Cycle 3
  state = evaluateTimerTick(state, day1At2200 + 100 * 60 * 1000).state;
  state = dismissAlarmAndStartNext(
    state,
    { deviceId: 'pc', deviceName: 'PC', deviceType: 'desktop' },
    '2회차 완료',
    day1At2200 + 100 * 60 * 1000
  );
  assert.equal(state.cycleNumber, 3);

  // Past midnight at 01:30 AM (still before 03:00 AM reset time!): should still be same logical day and keep Cycle 3
  const nextDay0130 = new Date(2026, 10, 10, 1, 30, 0, 0).getTime();
  state = resetTimer(state, 'PC', nextDay0130);
  assert.equal(state.cycleNumber, 3);
  state = startImmediateCycle(state, 'PC', nextDay0130 + 1000);
  assert.equal(state.cycleNumber, 3);

  // At 03:05 AM (past 03:00 AM dailyResetTime): evaluateTimerTick or startImmediateCycle resets cycleNumber to 1!
  const nextDay0305 = new Date(2026, 10, 10, 3, 5, 0, 0).getTime();
  const tickedAt0305 = evaluateTimerTick(state, nextDay0305);
  assert.equal(tickedAt0305.transitioned, true);
  assert.equal(tickedAt0305.state.cycleNumber, 1);
  assert.equal(tickedAt0305.state.initialTimeConfiguredDate, null);

  // User can customize dailyResetTime (e.g., to 04:00)
  const customReset = updateTimerSettings(
    tickedAt0305.state,
    { dailyResetTime: '04:00' },
    'PC',
    nextDay0305
  );
  assert.equal(customReset.dailyResetTime, '04:00');
});

test('formatDurationMs and formatCompactMinSec format MM:SS and 00분00초 cleanly', () => {
  assert.equal(formatDurationMs(50 * 60 * 1000), '50:00');
  assert.equal(formatDurationMs(9 * 60 * 1000 + 5 * 1000), '09:05');
  assert.equal(formatDurationMs(75 * 60 * 1000), '01:15:00');
  assert.equal(formatCompactMinSec(50 * 60 * 1000), '50분00초');
  assert.equal(formatCompactMinSec(9 * 60 * 1000 + 5 * 1000), '09분05초');
  assert.equal(formatCompactMinSec(0), '00분00초');
});

test('parsePcNowBarLayout, clampPcNowBarCoordinates, and clampPcNowBarDimensions persist and bound taskbar Now Bar size, opacity & dual-monitor position', () => {
  const defaultLayout = parsePcNowBarLayout(null);
  assert.equal(defaultLayout.isOpen, false);
  assert.equal(defaultLayout.dockPreset, 'taskbar-right');
  assert.equal(defaultLayout.shapeStyle, 'single-line');
  assert.equal(defaultLayout.width, null);
  assert.equal(defaultLayout.height, null);
  assert.equal(defaultLayout.opacity, 0.95);
  assert.equal(defaultLayout.pipWidth, null);
  assert.equal(defaultLayout.pipHeight, null);

  const savedJson = JSON.stringify({
    isOpen: true,
    isPipPreferred: true,
    dockPreset: 'custom',
    shapeStyle: 'ultra-mini',
    x: 920,
    y: 840,
    width: 340,
    height: 52,
    opacity: 0.65,
    screenX: -1480,
    screenY: 990,
    pipWidth: 380,
    pipHeight: 60,
  });
  const restored = parsePcNowBarLayout(savedJson);
  assert.equal(restored.isOpen, true);
  assert.equal(restored.isPipPreferred, true);
  assert.equal(restored.dockPreset, 'custom');
  assert.equal(restored.shapeStyle, 'ultra-mini');
  assert.equal(restored.x, 920);
  assert.equal(restored.y, 840);
  assert.equal(restored.width, 340);
  assert.equal(restored.height, 52);
  assert.equal(restored.opacity, 0.65);
  assert.equal(restored.screenX, -1480);
  assert.equal(restored.screenY, 990);
  assert.equal(restored.pipWidth, 380);
  assert.equal(restored.pipHeight, 60);

  // Bogus (0, 0) teardown coordinates should not overwrite with 0
  const bogusZero = parsePcNowBarLayout(JSON.stringify({ screenX: 0, screenY: 0 }));
  assert.equal(bogusZero.screenX, null);
  assert.equal(bogusZero.screenY, null);

  const clamped = clampPcNowBarCoordinates(2500, 1200, 1440, 900, 440, 44);
  assert.equal(clamped.x, 1440 - 440 - 8);
  assert.equal(clamped.y, 900 - 44 - 4);

  const clampedDims = clampPcNowBarDimensions(180, 20, 1440, 900, 'single-line');
  assert.equal(clampedDims.width, 220);
  assert.equal(clampedDims.height, 26);

  const ultraMiniDims = clampPcNowBarDimensions(80, 5, 1440, 900, 'ultra-mini');
  assert.equal(ultraMiniDims.width, 160);
  assert.equal(ultraMiniDims.height, 26);

  // Legacy saved 'titlebar-only' falls back safely to 'ultra-mini'
  const parsedLegacy = parsePcNowBarLayout(
    JSON.stringify({ shapeStyle: 'titlebar-only', pipWidth: 250, pipHeight: 42 })
  );
  assert.equal(parsedLegacy.shapeStyle, 'ultra-mini');
  assert.equal(parsedLegacy.pipWidth, 250);
  assert.equal(parsedLegacy.pipHeight, 42);
});

test('formatWindowTitleBarText formats Remaining Time, Next Alarm, and Total Overtime for PC titlebar-only window', () => {
  const baseNow = new Date(2025, 4, 20, 19, 10, 0).getTime(); // 19:10
  let state = createInitialRoomState('TITLE-TEST', baseNow);
  state = startImmediateCycle(state, 'PC', baseNow); // 50m remaining, next alarm 20:00
  const summary0 = calculateOvertimeSummary(state, baseNow);
  assert.equal(formatWindowTitleBarText(state, summary0), '남은 50분00초 | 다음 20:00 | 총 0시간 00분');

  const after20m = baseNow + 20 * 60 * 1000;
  const summary20 = calculateOvertimeSummary(state, after20m);
  assert.equal(formatWindowTitleBarText(state, summary20), '남은 30분00초 | 다음 20:00 | 총 0시간 20분');
});

test('groupLogsByLogicalDate groups logs by dailyResetTime work-day newest first and aggregates daily totals', () => {
  const kstOffset = -540; // UTC+9
  const day1Evening = Date.UTC(2026, 11, 7, 10, 50, 0); // 2026-12-07 19:50 KST
  const day1LateNight = Date.UTC(2026, 11, 7, 16, 20, 0); // 2026-12-08 01:20 KST -> still 2026-12-07 before 03:00 reset
  const day2Evening = Date.UTC(2026, 11, 8, 9, 50, 0); // 2026-12-08 18:50 KST

  const logs = [
    {
      id: 'l1',
      cycleNumber: 1,
      scheduledMinutes: 50,
      cycleStartedAt: day1Evening - 50 * 60 * 1000,
      alarmTriggeredAt: day1Evening,
      dismissedAt: day1Evening + 5000,
      responseDelaySec: 5,
      dismissedByDeviceId: 'pc1',
      dismissedByDeviceName: '사무실 PC',
      dismissedByDeviceType: 'desktop' as const,
      memo: '1회차',
    },
    {
      id: 'l2',
      cycleNumber: 2,
      scheduledMinutes: 50,
      cycleStartedAt: day1LateNight - 50 * 60 * 1000,
      alarmTriggeredAt: day1LateNight,
      dismissedAt: day1LateNight + 3000,
      responseDelaySec: 3,
      dismissedByDeviceId: 'm1',
      dismissedByDeviceName: '스마트폰',
      dismissedByDeviceType: 'mobile' as const,
      memo: '새벽 1시 20분 체크',
    },
    {
      id: 'l3',
      cycleNumber: 1,
      scheduledMinutes: 30,
      cycleStartedAt: day2Evening - 30 * 60 * 1000,
      alarmTriggeredAt: day2Evening,
      dismissedAt: day2Evening + 2000,
      responseDelaySec: 2,
      dismissedByDeviceId: 'pc1',
      dismissedByDeviceName: '사무실 PC',
      dismissedByDeviceType: 'desktop' as const,
      memo: '다음날 1회차',
    },
  ];

  const groups = groupLogsByLogicalDate(logs, '03:00', kstOffset);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].dateKey, '2026-12-08');
  assert.equal(groups[0].totalCount, 1);
  assert.equal(groups[0].totalMinutes, 30);
  assert.equal(groups[1].dateKey, '2026-12-07');
  assert.equal(groups[1].totalCount, 2);
  assert.equal(groups[1].totalMinutes, 100);
  assert.equal(groups[1].logs[0].id, 'l2'); // newest first within the same day
  assert.equal(groups[1].logs[1].id, 'l1');

  assert.equal(formatKoreanDateHeader('2026-12-08'), '2026년 12월 08일 (화)');
});



