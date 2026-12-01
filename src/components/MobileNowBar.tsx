import React from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  Volume2,
  VolumeX,
  CheckCircle2,
  Smartphone,
  PictureInPicture2,
  Bell,
  Radio,
} from 'lucide-react';
import { NowBarShapeStyle, OvertimeMetricsSummary, RoomTimerState } from '../utils/overtimeEngine';

interface MobileNowBarProps {
  roomState: RoomTimerState;
  summary: OvertimeMetricsSummary;
  progressPercentage: number;
  isMediaNowBarEnabled: boolean;
  isTextNotifEnabled: boolean;
  isPcMiniBarOpen: boolean;
  isCompactTaskbarOpen?: boolean;
  shapeStyle?: NowBarShapeStyle;
  onToggleMediaNowBar: () => void;
  onToggleTextNotif: () => void;
  onTogglePcMiniBar: () => void;
  onToggleSound: () => void;
  onToggleVibration: () => void;
  onPrimaryAction: () => void;
  onRestartImmediate?: () => void;
}

/**
 * Compact Now Bar (나우바) Dock:
 * - On Mobile (< lg): No 50m restart button inside the pill so remaining time & next alarm text are never pushed out.
 * - Supports `ultra-mini` (초소형 나우바) mode for minimal screen footprint.
 * - On Desktop (lg): Single-line readout (`남은 시간 00분00초 | 다음 알림 00시 00분 · 총 0시간 00분`).
 */
export const MobileNowBar: React.FC<MobileNowBarProps> = ({
  roomState,
  summary,
  progressPercentage,
  isMediaNowBarEnabled,
  isTextNotifEnabled,
  isPcMiniBarOpen,
  isCompactTaskbarOpen = false,
  shapeStyle = 'single-line',
  onToggleMediaNowBar,
  onToggleTextNotif,
  onTogglePcMiniBar,
  onToggleSound,
  onToggleVibration,
  onPrimaryAction,
  onRestartImmediate,
}) => {
  const isRinging = roomState.status === 'RINGING';
  const isRunning = roomState.status === 'RUNNING';
  const vibOn = roomState.vibrationEnabled !== false;
  const intervalLabel =
    roomState.intervalSeconds >= 60 && roomState.intervalSeconds % 60 === 0
      ? `${roomState.intervalSeconds / 60}분`
      : `${roomState.intervalSeconds}초`;

  if (shapeStyle === 'ultra-mini') {
    return (
      <aside
        aria-label="초소형 미니 나우바"
        data-testid="mobile-now-bar"
        data-shape="ultra-mini"
        className={`fixed bottom-2.5 right-3 z-40 ${isCompactTaskbarOpen ? 'lg:hidden' : ''}`}
      >
        <div
          className={`h-10 rounded-full px-2.5 flex items-center gap-2 shadow-xl border transition-colors ${
            isRinging
              ? 'bg-red-600 border-red-400 text-white'
              : 'bg-slate-950/95 border-slate-700/90 text-white backdrop-blur-md'
          }`}
        >
          <button
            type="button"
            onClick={onPrimaryAction}
            aria-label={isRinging ? '알림 끄기' : isRunning ? '일시정지' : '시작'}
            className={`h-7 w-7 rounded-full flex items-center justify-center shrink-0 cursor-pointer ${
              isRinging
                ? 'bg-white text-red-600'
                : isRunning
                ? 'bg-blue-600 text-white'
                : 'bg-slate-800 text-slate-200'
            }`}
          >
            {isRinging ? (
              <CheckCircle2 className="h-4 w-4" />
            ) : isRunning ? (
              <Pause className="h-3.5 w-3.5 fill-current" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" />
            )}
          </button>

          <div className="flex items-baseline gap-1.5 whitespace-nowrap">
            <span
              data-testid="nowbar-remaining-time"
              className="text-sm font-extrabold font-mono-tabular tracking-tight text-white"
            >
              {isRinging ? '00분00초 🔔' : summary.remainingCompactText}
            </span>
            <span className="text-[11px] font-mono-tabular text-slate-300">
              ({summary.nextAlarmColonTimeText})
            </span>
          </div>

          <button
            type="button"
            onClick={onToggleSound}
            aria-label={roomState.soundEnabled ? '알림 소리 끄기' : '알림 소리 켜기'}
            className="h-7 w-7 rounded-full bg-slate-800 text-slate-200 flex items-center justify-center shrink-0 cursor-pointer"
          >
            {roomState.soundEnabled ? (
              <Volume2 className="h-3.5 w-3.5 text-blue-400" />
            ) : (
              <VolumeX className="h-3.5 w-3.5 text-amber-300" />
            )}
          </button>

          <button
            type="button"
            onClick={onToggleMediaNowBar}
            className={`h-7 px-2 rounded-full text-[10px] font-bold flex items-center gap-1 shrink-0 cursor-pointer ${
              isMediaNowBarEnabled ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300'
            }`}
          >
            <Radio className="h-2.5 w-2.5" />
            <span>나우바</span>
          </button>
        </div>
      </aside>
    );
  }

  return (
    <aside
      aria-label="실시간 미니 나우바 및 알림 개별 제어"
      data-testid="mobile-now-bar"
      data-shape={shapeStyle}
      className={`fixed bottom-3 left-3 right-3 z-40 mx-auto max-w-xl lg:static lg:max-w-7xl lg:w-full lg:px-8 lg:mt-2 lg:mb-6 ${
        isCompactTaskbarOpen ? 'lg:hidden' : ''
      }`}
    >
      <div
        className={`h-14 lg:h-12 rounded-full lg:rounded-xl px-3 flex items-center justify-between gap-2 shadow-lg border transition-colors ${
          isRinging
            ? 'bg-red-600 border-red-400 text-white'
            : 'bg-slate-900/95 border-slate-700/80 text-white backdrop-blur-md'
        }`}
      >
        {/* Left: Action Trigger + Remaining Time (Single-line on PC lg, clean 2-line on Phone without extra button) */}
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <button
            type="button"
            onClick={onPrimaryAction}
            aria-label={
              isRinging
                ? '나우바에서 알림 끄고 다음 50분 시작'
                : isRunning
                ? '나우바에서 타이머 일시정지'
                : '나우바에서 타이머 시작'
            }
            className={`h-9 w-9 lg:h-8 lg:w-8 rounded-full flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
              isRinging
                ? 'bg-white text-red-600'
                : isRunning
                ? 'bg-blue-600 text-white hover:bg-blue-500'
                : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            {isRinging ? (
              <CheckCircle2 className="h-5 w-5" />
            ) : isRunning ? (
              <Pause className="h-4 w-4 fill-current" />
            ) : (
              <Play className="h-4 w-4 fill-current" />
            )}
          </button>

          {/* Desktop-only (lg:) 50m immediate restart button — hidden on Phone so mobile text is never pushed out */}
          {onRestartImmediate && (
            <button
              type="button"
              onClick={onRestartImmediate}
              data-testid="nowbar-restart-50m-button"
              title={`진행 중인 타이머를 정지하고 ${intervalLabel}부터 즉시 다시 시작`}
              className="hidden lg:inline-flex h-8 px-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5 shrink-0" />
              <span>{intervalLabel} 즉시 시작</span>
            </button>
          )}

          <div className="min-w-0 flex-1 overflow-hidden lg:flex lg:items-center lg:gap-2.5">
            <div className="flex items-center gap-1.5 text-xs sm:text-sm font-bold tracking-tight whitespace-nowrap shrink-0">
              <span className="text-slate-300 font-semibold shrink-0">남은 시간</span>
              <span
                data-testid="nowbar-remaining-time"
                className="font-mono-tabular text-white lg:text-base lg:font-extrabold"
              >
                {isRinging ? '00분00초 🔔' : summary.remainingCompactText}
              </span>
            </div>
            <span aria-hidden="true" className="hidden lg:inline-block h-3.5 w-px bg-slate-700 shrink-0" />
            <div className="flex items-center gap-1 text-[11px] lg:text-xs text-slate-300 font-mono-tabular whitespace-nowrap overflow-hidden text-ellipsis">
              <span className="shrink-0">다음 알림 {summary.nextAlarmHourMinuteText}</span>
              <span aria-hidden="true" className="shrink-0">·</span>
              <span className="truncate">총 {summary.totalOvertimeHoursMinutesText}</span>
            </div>
          </div>
        </div>

        {/* Right Controls: Progress + Sound + Vibration + Independent Toggles for ① 나우바 & ② 알림창 */}
        <div className="flex items-center gap-1 shrink-0">
          {/* Mini progress bar on wider screens */}
          <div className="hidden md:flex flex-col items-end mr-1">
            <span className="text-[10px] text-slate-300 font-mono-tabular">
              {roomState.cycleNumber}회차 ({Math.round(progressPercentage)}%)
            </span>
            <div className="w-20 h-1.5 rounded-full bg-slate-700 overflow-hidden mt-0.5">
              <div
                className="h-full bg-blue-400 origin-left transition-transform duration-200"
                style={{ transform: `scaleX(${progressPercentage / 100})` }}
              />
            </div>
          </div>

          {/* Sound ON/OFF */}
          <button
            type="button"
            onClick={onToggleSound}
            aria-label={roomState.soundEnabled ? '알림 소리 끄기' : '알림 소리 켜기'}
            className={`h-8 w-8 sm:h-9 sm:w-auto sm:px-2.5 rounded-full text-xs font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              roomState.soundEnabled
                ? 'bg-slate-800 text-slate-100 hover:bg-slate-700'
                : 'bg-amber-500/20 text-amber-300 border border-amber-400/30'
            }`}
          >
            {roomState.soundEnabled ? (
              <Volume2 className="h-4 w-4 text-blue-400 shrink-0" />
            ) : (
              <VolumeX className="h-4 w-4 text-amber-300 shrink-0" />
            )}
            <span className="hidden sm:inline">
              {roomState.soundEnabled ? '소리' : '무음'}
            </span>
          </button>

          {/* Vibration ON/OFF */}
          <button
            type="button"
            onClick={onToggleVibration}
            aria-label={vibOn ? '스마트폰 진동 끄기' : '스마트폰 진동 켜기'}
            className={`hidden sm:flex h-9 px-2.5 rounded-full text-xs font-medium items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              vibOn
                ? 'bg-slate-800 text-emerald-300 hover:bg-slate-700'
                : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
            }`}
          >
            <Smartphone className="h-3.5 w-3.5 shrink-0" />
            <span>{vibOn ? '진동' : '진동꺼짐'}</span>
          </button>

          {/* ① Media Now Bar Toggle */}
          <button
            type="button"
            onClick={onToggleMediaNowBar}
            className={`h-8 px-2 sm:h-9 sm:px-2.5 rounded-full text-[11px] sm:text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              isMediaNowBarEnabled
                ? 'bg-blue-600 text-white'
                : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            <Radio className="h-3 w-3 shrink-0" />
            <span>{isMediaNowBarEnabled ? '나우바 ON' : '나우바'}</span>
          </button>

          {/* ② Standard Text Notification Toggle */}
          <button
            type="button"
            onClick={onToggleTextNotif}
            className={`h-8 px-2 sm:h-9 sm:px-2.5 rounded-full text-[11px] sm:text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              isTextNotifEnabled
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
            }`}
          >
            <Bell className="h-3 w-3 shrink-0" />
            <span>{isTextNotifEnabled ? '알림창 ON' : '알림창'}</span>
          </button>

          {/* PC Always-On-Top Mini Taskbar Bar Button */}
          <button
            type="button"
            onClick={onTogglePcMiniBar}
            className={`hidden sm:flex h-9 px-3 rounded-full text-xs font-semibold items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              isPcMiniBarOpen
                ? 'bg-blue-600 text-white'
                : 'bg-blue-500/20 text-blue-300 border border-blue-400/30 hover:bg-blue-500/30'
            }`}
          >
            <PictureInPicture2 className="h-3.5 w-3.5 shrink-0" />
            <span>{isPcMiniBarOpen ? '항상 위 닫기' : 'PC 미니바'}</span>
          </button>
        </div>
      </div>
    </aside>
  );
};
