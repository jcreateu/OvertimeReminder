import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { QrCode, Copy, Check, Smartphone, Monitor, X, RefreshCw } from 'lucide-react';
import { ConnectedDevice, DeviceType } from '../utils/overtimeEngine';

interface DevicePairModalProps {
  isOpen: boolean;
  onClose: () => void;
  roomCode: string;
  onChangeRoomCode: (newCode: string) => void;
  deviceName: string;
  deviceType: DeviceType;
  onChangeDeviceInfo: (name: string, type: DeviceType) => void;
  connectedDevices: ConnectedDevice[];
  publicAppUrl: string;
}

export const DevicePairModal: React.FC<DevicePairModalProps> = ({
  isOpen,
  onClose,
  roomCode,
  onChangeRoomCode,
  deviceName,
  deviceType,
  onChangeDeviceInfo,
  connectedDevices,
  publicAppUrl,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [roomInput, setRoomInput] = useState(roomCode);
  const [nameInput, setNameInput] = useState(deviceName);
  const [typeInput, setTypeInput] = useState<DeviceType>(deviceType);

  useEffect(() => {
    setRoomInput(roomCode);
  }, [roomCode]);

  useEffect(() => {
    setNameInput(deviceName);
    setTypeInput(deviceType);
  }, [deviceName, deviceType]);

  const baseOrigin =
    publicAppUrl && publicAppUrl.startsWith('http')
      ? publicAppUrl.replace(/\/$/, '')
      : typeof window !== 'undefined'
      ? window.location.origin
      : 'http://localhost:3000';

  const syncUrl = `${baseOrigin}/?room=${encodeURIComponent(roomCode)}`;

  useEffect(() => {
    if (!isOpen) return;
    QRCode.toDataURL(syncUrl, {
      width: 220,
      margin: 1,
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    })
      .then((url) => setQrDataUrl(url))
      .catch(() => setQrDataUrl(''));
  }, [isOpen, syncUrl]);

  if (!isOpen) return null;

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(syncUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback
    }
  };

  const handleSaveSettings = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedRoom = roomInput.trim().toUpperCase() || 'SYNC-50';
    onChangeRoomCode(cleanedRoom);
    onChangeDeviceInfo(nameInput.trim() || '내 기기', typeInput);
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="pair-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
    >
      <div className="w-full max-w-xl rounded-2xl bg-white border border-slate-200 shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2.5">
            <QrCode className="h-5 w-5 text-blue-600" />
            <h2 id="pair-modal-title" className="text-base font-bold text-slate-900">
              PC · 스마트폰 실시간 연동 및 QR 연결
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="연동 설정 창 닫기"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-6 space-y-6 max-h-[85vh] overflow-y-auto">
          {/* QR Code & Direct URL Section */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-5 items-center bg-slate-50 rounded-xl p-4 border border-slate-200">
            <div className="sm:col-span-5 flex flex-col items-center justify-center">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt="스마트폰 연동 QR 코드"
                  referrerPolicy="no-referrer"
                  className="w-40 h-40 rounded-xl border border-slate-200 bg-white p-2"
                />
              ) : (
                <div className="w-40 h-40 rounded-xl border border-slate-200 bg-white flex items-center justify-center text-xs text-slate-400">
                  QR 생성 중...
                </div>
              )}
              <span className="mt-2 text-xs text-slate-500">스마트폰 카메라로 스캔</span>
            </div>

            <div className="sm:col-span-7 space-y-3">
              <div className="text-xs text-slate-500">
                동일한 동기화 코드(<strong className="text-slate-900 font-mono-tabular">{roomCode}</strong>)로 접속한
                PC와 스마트폰은 타이머 시작, 일시정지, 50분 알림 울림 및 알림창 끄기가 0.1초 내에 하나로 연동됩니다.
              </div>

              <div>
                <label htmlFor="sync-url-read" className="block text-xs font-medium text-slate-700 mb-1">
                  스마트폰 · PC 공통 접속 주소
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="sync-url-read"
                    type="text"
                    readOnly
                    value={syncUrl}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono-tabular text-slate-700"
                  />
                  <button
                    type="button"
                    onClick={handleCopyUrl}
                    className="min-h-[40px] px-3 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copied ? '복사됨' : '주소 복사'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Step-by-Step Guide: How to run on PC and Phone respectively */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5 text-xs text-slate-600">
            <div className="font-bold text-slate-900">PC와 스마트폰(폰)에서 각각 실행하는 방법</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div className="rounded-lg bg-slate-50 p-3 space-y-1">
                <div className="font-semibold text-slate-900">1. PC에서 실행하기</div>
                <p className="leading-relaxed">
                  크롬·엣지 브라우저에서 이 주소를 열어두거나, 주소창 오른쪽 <strong>앱 설치(바탕화면 추가)</strong> 아이콘을 눌러 독립 창으로 띄워두세요.
                </p>
              </div>
              <div className="rounded-lg bg-slate-50 p-3 space-y-1">
                <div className="font-semibold text-slate-900">2. 스마트폰(폰)에서 실행하기</div>
                <p className="leading-relaxed">
                  폰 기본 카메라로 위 <strong>QR코드를 스캔</strong>하거나 복사한 주소를 카카오톡 나와의 채팅으로 보내 터치하세요. 브라우저 메뉴에서 <strong>홈 화면에 추가</strong>를 누르면 일반 앱처럼 실행됩니다.
                </p>
              </div>
            </div>
          </div>

          {/* Device & Room Channel Form */}
          <form onSubmit={handleSaveSettings} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="room-code-input" className="block text-xs font-medium text-slate-700 mb-1">
                  동기화 채널 코드 (PC·폰 동일하게 입력)
                </label>
                <input
                  id="room-code-input"
                  type="text"
                  value={roomInput}
                  onChange={(e) => setRoomInput(e.target.value.toUpperCase())}
                  placeholder="SYNC-50"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono-tabular text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="device-name-input" className="block text-xs font-medium text-slate-700 mb-1">
                  현재 기기 표시 이름
                </label>
                <input
                  id="device-name-input"
                  type="text"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="예: 사무실 PC / 내 스마트폰"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-700 mb-1.5">현재 기기 유형</span>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setTypeInput('desktop')}
                  className={`min-h-[44px] flex items-center justify-center gap-2 rounded-lg border px-4 py-2 text-xs font-medium transition-colors cursor-pointer ${
                    typeInput === 'desktop'
                      ? 'border-blue-600 bg-blue-50/70 text-blue-700'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Monitor className="h-4 w-4" />
                  <span>PC / 데스크탑</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTypeInput('mobile')}
                  className={`min-h-[44px] flex items-center justify-center gap-2 rounded-lg border px-4 py-2 text-xs font-medium transition-colors cursor-pointer ${
                    typeInput === 'mobile'
                      ? 'border-blue-600 bg-blue-50/70 text-blue-700'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Smartphone className="h-4 w-4" />
                  <span>스마트폰 / 모바일</span>
                </button>
              </div>
            </div>

            {/* Active Connected Devices List */}
            <div className="pt-2">
              <div className="text-xs font-medium text-slate-700 mb-2">
                현재 채널({roomCode})에 연결된 기기 목록 ({connectedDevices.length}대)
              </div>
              <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
                {connectedDevices.length === 0 ? (
                  <div className="px-4 py-3 text-xs text-slate-500">연결된 기기 정보를 불러오는 중...</div>
                ) : (
                  connectedDevices.map((dev) => (
                    <div key={dev.deviceId} className="flex items-center justify-between px-4 py-2.5 text-xs">
                      <div className="flex items-center gap-2">
                        {dev.deviceType === 'mobile' ? (
                          <Smartphone className="h-4 w-4 text-blue-600" />
                        ) : (
                          <Monitor className="h-4 w-4 text-slate-700" />
                        )}
                        <span className="font-medium text-slate-900">{dev.deviceName}</span>
                        <span className="text-slate-400">·</span>
                        <span className="text-slate-500">
                          {dev.deviceType === 'mobile' ? '모바일' : 'PC'}
                        </span>
                      </div>
                      <span className="text-emerald-700 font-medium">실시간 동기화 중</span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                취소
              </button>
              <button
                type="submit"
                className="min-h-[40px] px-5 py-2 rounded-lg bg-blue-600 text-xs font-semibold text-white hover:bg-blue-700 flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>동기화 설정 저장</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
