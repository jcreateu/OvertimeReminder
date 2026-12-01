import React, { useState, useMemo } from 'react';
import { Download, Trash2, Search, Smartphone, Monitor, BellPlus } from 'lucide-react';
import { CheckLogEntry } from '../utils/overtimeEngine';

interface OvertimeLogSectionProps {
  logs: CheckLogEntry[];
  onDeleteLog: (logId: string) => void;
  onClearLogs: () => void;
  onTriggerTestAlarm: () => void;
}

export const OvertimeLogSection: React.FC<OvertimeLogSectionProps> = ({
  logs,
  onDeleteLog,
  onClearLogs,
  onTriggerTestAlarm,
}) => {
  const [deviceFilter, setDeviceFilter] = useState<'all' | 'desktop' | 'mobile'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const filteredLogs = useMemo(() => {
    return logs.filter((entry) => {
      if (deviceFilter !== 'all' && entry.dismissedByDeviceType !== deviceFilter) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchDevice = entry.dismissedByDeviceName.toLowerCase().includes(q);
        const matchMemo = entry.memo.toLowerCase().includes(q);
        const matchCycle = `${entry.cycleNumber}회차`.includes(q);
        return matchDevice || matchMemo || matchCycle;
      }
      return true;
    });
  }, [logs, deviceFilter, searchQuery]);

  const totalCheckedMinutes = useMemo(() => {
    return logs.reduce((acc, cur) => acc + (cur.scheduledMinutes || 50), 0);
  }, [logs]);

  const handleExportCsv = () => {
    if (logs.length === 0) return;
    const header = ['회차', '주기(분)', '시작시각', '알림시각', '해제시각', '응답지연(초)', '해제기기', '기기유형', '메모'];
    const rows = logs.map((l) => [
      `${l.cycleNumber}회차`,
      String(l.scheduledMinutes),
      new Date(l.cycleStartedAt).toLocaleString('ko-KR'),
      new Date(l.alarmTriggeredAt).toLocaleString('ko-KR'),
      new Date(l.dismissedAt).toLocaleString('ko-KR'),
      String(l.responseDelaySec),
      `"${l.dismissedByDeviceName.replace(/"/g, '""')}"`,
      l.dismissedByDeviceType === 'mobile' ? '모바일' : 'PC',
      `"${l.memo.replace(/"/g, '""')}"`,
    ]);
    const csvContent =
      '\uFEFF' + [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `overtime-check-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const formatTimeShort = (epochMs: number) => {
    return new Date(epochMs).toLocaleTimeString('ko-KR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  };

  return (
    <section aria-labelledby="overtime-log-heading" className="rounded-2xl bg-white border border-slate-200 p-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-200">
        <div>
          <h2 id="overtime-log-heading" className="text-lg font-bold text-slate-900">
            초과근무 50분 체크 및 기기 해제 기록
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            총 {logs.length}회 체크 완료 <span className="mx-1">·</span> 누적 체크 시간{' '}
            <span className="font-mono-tabular font-medium text-slate-700">
              {Math.floor(totalCheckedMinutes / 60)}시간 {totalCheckedMinutes % 60}분
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={logs.length === 0}
            className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>CSV 내보내기</span>
          </button>
          {logs.length > 0 && (
            <button
              type="button"
              onClick={onClearLogs}
              className="min-h-[40px] px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:text-red-600 hover:border-red-200 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>기록 비우기</span>
            </button>
          )}
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="mt-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setDeviceFilter('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              deviceFilter === 'all'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            전체 기기 ({logs.length})
          </button>
          <button
            type="button"
            onClick={() => setDeviceFilter('desktop')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              deviceFilter === 'desktop'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            PC에서 해제 ({logs.filter((l) => l.dismissedByDeviceType === 'desktop').length})
          </button>
          <button
            type="button"
            onClick={() => setDeviceFilter('mobile')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              deviceFilter === 'mobile'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            모바일에서 해제 ({logs.filter((l) => l.dismissedByDeviceType === 'mobile').length})
          </button>
        </div>

        <div className="relative flex-1 max-w-xs">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            aria-label="체크 기록 검색"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="기기명, 회차, 메모 검색..."
            className="w-full rounded-lg border border-slate-200 pl-9 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
          />
        </div>
      </div>

      {/* Table / Empty state */}
      {filteredLogs.length === 0 ? (
        <div className="mt-6 rounded-xl border border-dashed border-slate-200 px-6 py-10 text-center">
          <p className="text-sm font-medium text-slate-700">
            표시할 초과근무 50분 체크 기록이 없습니다.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            50분 알림이 울린 뒤 폰이나 PC에서 알림창을 끄면 해제 시각과 기기 정보가 이곳에 자동 기록됩니다.
          </p>
          <button
            type="button"
            onClick={onTriggerTestAlarm}
            className="mt-4 min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <BellPlus className="h-3.5 w-3.5" />
            <span>첫 알림 울림 테스트 실행하기</span>
          </button>
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                <th className="py-2.5 pr-4 whitespace-nowrap">회차 · 주기</th>
                <th className="py-2.5 px-4 whitespace-nowrap">주기 구간 (시작 → 알림)</th>
                <th className="py-2.5 px-4 whitespace-nowrap">알림 끔 (해제 시각)</th>
                <th className="py-2.5 px-4 whitespace-nowrap">알림 끈 기기</th>
                <th className="py-2.5 px-4">체크 메모</th>
                <th className="py-2.5 pl-4 text-right whitespace-nowrap">관리</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredLogs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50/80 transition-colors">
                  <td className="py-3 pr-4 whitespace-nowrap font-medium text-slate-900">
                    <span className="font-mono-tabular font-semibold">{log.cycleNumber}회차</span>
                    <span className="mx-1.5 text-slate-300">·</span>
                    <span className="text-slate-500 font-mono-tabular">{log.scheduledMinutes}분</span>
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap font-mono-tabular text-slate-600">
                    {formatTimeShort(log.cycleStartedAt)} → {formatTimeShort(log.alarmTriggeredAt)}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    <span className="font-mono-tabular font-medium text-slate-900">
                      {formatTimeShort(log.dismissedAt)}
                    </span>
                    <span className="mx-1 text-slate-300">·</span>
                    <span className="font-mono-tabular text-slate-500">+{log.responseDelaySec}초</span>
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    <div className="flex items-center gap-1.5 text-slate-800">
                      {log.dismissedByDeviceType === 'mobile' ? (
                        <Smartphone className="h-3.5 w-3.5 text-blue-600 shrink-0" />
                      ) : (
                        <Monitor className="h-3.5 w-3.5 text-slate-600 shrink-0" />
                      )}
                      <span className="font-medium">{log.dismissedByDeviceName}</span>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-slate-600 max-w-xs truncate">{log.memo}</td>
                  <td className="py-3 pl-4 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onDeleteLog(log.id)}
                      aria-label={`${log.cycleNumber}회차 기록 삭제`}
                      className="min-h-[32px] px-2 py-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                    >
                      삭제
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
