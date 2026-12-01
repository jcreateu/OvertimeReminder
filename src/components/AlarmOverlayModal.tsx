import React, { useState, useEffect } from 'react';
import { BellRing, CheckCircle2, Smartphone, Monitor, Clock, Volume2, VolumeX } from 'lucide-react';
import { RoomTimerState, OvertimeMetricsSummary, formatDurationMs } from '../utils/overtimeEngine';

interface AlarmOverlayModalProps {
  roomState: RoomTimerState;
  summary: OvertimeMetricsSummary;
  currentNowMs: number;
  deviceName: string;
  onToggleSound: () => void;
  onToggleVibration: () => void;
  onDismissAndStartNext: (memo: string) => void;
  onStopCompletely: () => void;
}

export const AlarmOverlayModal: React.FC<AlarmOverlayModalProps> = ({
  roomState,
  summary,
  currentNowMs,
  deviceName,
  onToggleSound,
  onToggleVibration,
  onDismissAndStartNext,
  onStopCompletely,
}) => {
  const [memo, setMemo] = useState('');

  useEffect(() => {
    if (roomState.status === 'RINGING') {
      setMemo('');
    }
  }, [roomState.status, roomState.cycleNumber]);

  if (roomState.status !== 'RINGING') {
    return null;
  }

  const ringingElapsedMs = Math.max(
    0,
    currentNowMs - (roomState.ringingStartedAtEpochMs ?? currentNowMs)
  );
  const intervalLabel =
    roomState.intervalSeconds >= 60 && roomState.intervalSeconds % 60 === 0
      ? `${roomState.intervalSeconds / 60}분`
      : `${roomState.intervalSeconds}초`;

  const triggeredTimeStr = roomState.ringingStartedAtEpochMs
    ? new Date(roomState.ringingStartedAtEpochMs).toLocaleTimeString('ko-KR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
    : '--:--:--';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="alarm-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white border border-red-200 shadow-2xl overflow-hidden">
        {/* Top high-visibility header bar */}
        <div className="bg-red-600 px-6 py-5 text-white">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white/15">
                <BellRing className="h-6 w-6 text-white" />
              </div>
              <div>
                <p className="text-xs font-medium text-red-100">
                  PC · 모바일 동시 초과근무 체크 알림 · {roomState.roomCode}
                </p>
                <h2 id="alarm-modal-title" className="text-xl font-bold tracking-tight">
                  {roomState.cycleNumber}회차 ({intervalLabel}) 초과근무 체크 시간입니다!
                </h2>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onToggleSound}
                className="min-h-[36px] px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-semibold text-white flex items-center gap-1 shrink-0 cursor-pointer whitespace-nowrap"
              >
                {roomState.soundEnabled ? (
                  <>
                    <Volume2 className="h-3.5 w-3.5" />
                    <span>소리 켜짐</span>
                  </>
                ) : (
                  <>
                    <VolumeX className="h-3.5 w-3.5" />
                    <span>무음</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={onToggleVibration}
                className="min-h-[36px] px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-semibold text-white flex items-center gap-1 shrink-0 cursor-pointer whitespace-nowrap"
              >
                <Smartphone className="h-3.5 w-3.5" />
                <span>{roomState.vibrationEnabled !== false ? '진동 ON' : '진동 OFF'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5">
          {/* Elapsed wait counter & total overtime summary */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl bg-red-50/70 border border-red-100 px-4 py-3.5">
            <div className="space-y-0.5">
              <div className="text-xs text-slate-600">
                알림 도달 시각 <span className="mx-1">·</span>
                <span className="font-mono-tabular font-semibold text-slate-900">
                  {triggeredTimeStr}
                </span>
              </div>
              <div className="text-xs text-slate-700">
                현재 총 초과근무 시간:{' '}
                <strong className="font-mono-tabular text-slate-900">
                  {summary.totalOvertimeHoursMinutesText}
                </strong>
              </div>
              <p className="text-[11px] text-slate-500">
                알림창을 끌 때까지 다음 {intervalLabel} 카운트다운은 대기합니다
              </p>
            </div>
            <div className="text-left sm:text-right">
              <span className="text-xs text-red-700 font-medium block">알림 경과 시간</span>
              <span className="text-2xl font-bold font-mono-tabular text-red-600">
                +{formatDurationMs(ringingElapsedMs)}
              </span>
            </div>
          </div>

          {/* Connected devices notice */}
          <div className="flex items-center gap-2.5 text-xs text-slate-600 bg-slate-50 rounded-xl px-4 py-3 border border-slate-200/80">
            <Smartphone className="h-4 w-4 text-blue-600 shrink-0" />
            <Monitor className="h-4 w-4 text-blue-600 shrink-0" />
            <span>
              현재 조작 기기: <strong className="text-slate-900">{deviceName}</strong> — 폰이나 PC 중{' '}
              <strong className="text-blue-700">한 곳에서만 끄면</strong> 모든 기기에서 즉시 알림이 꺼지고{' '}
              <strong className="text-slate-900">{roomState.cycleNumber + 1}회차 타이머</strong>가 시작됩니다.
            </span>
          </div>

          {/* Optional memo input */}
          <div>
            <label
              htmlFor="alarm-check-memo"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              체크 메모 (선택사항)
            </label>
            <input
              id="alarm-check-memo"
              type="text"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onDismissAndStartNext(memo);
                }
              }}
              placeholder={`${roomState.cycleNumber}회차 초과근무 체크 완료 (예: 지문/그룹웨어 확인)`}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
            />
          </div>

          {/* Primary huge touch/click button to dismiss alarm & immediately start next 50m cycle */}
          <div className="space-y-2.5 pt-1">
            <button
              type="button"
              onClick={() => onDismissAndStartNext(memo)}
              className="w-full min-h-[56px] flex items-center justify-center gap-2.5 rounded-xl bg-blue-600 px-6 py-3.5 text-base font-bold text-white shadow-sm hover:bg-blue-700 active:scale-[0.99] transition-all cursor-pointer whitespace-nowrap"
            >
              <CheckCircle2 className="h-5 w-5 shrink-0" />
              <span>알림 끄기 · 다음 {intervalLabel} 시작 ({roomState.cycleNumber + 1}회차)</span>
            </button>

            <button
              type="button"
              onClick={onStopCompletely}
              className="w-full min-h-[44px] flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Clock className="h-3.5 w-3.5 shrink-0" />
              <span>오늘 초과근무 종료 (알림 끄고 타이머 정지)</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
