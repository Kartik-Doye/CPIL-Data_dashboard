import React, { useState, useEffect, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import { QRCodeSVG } from 'qrcode.react';
import productConfig from '../../../product-config.json';
import {
  X,
  CheckCircle,
  AlertTriangle,
  RefreshCw,
  Send,
  ShieldCheck,
  History,
  QrCode,
  Clock,
  Sparkles,
  Smartphone,
} from 'lucide-react';

interface WhatsAppLog {
  id: string;
  timestamp: string;
  type: 'briefing' | 'dispatch' | 'test';
  recipientCount: number;
  recipients: string[];
  status: 'sent' | 'failed';
  summary: string;
  error?: string;
}

interface WhatsAppModalProps {
  isOpen: boolean;
  onClose: () => void;
}

function isUnsupportedLoginError(message: string): boolean {
  return /unsupported login page/i.test(message);
}

function getDisplayConnectionError(error: string): string {
  if (!isUnsupportedLoginError(error)) return error;
  return 'WhatsApp Web changed its login page. The installed client cannot generate a QR yet. Your saved login was preserved; pairing will be available when a compatible client release is available.';
}

export const WhatsAppModal: React.FC<WhatsAppModalProps> = ({ isOpen, onClose }) => {
  const [status, setStatus] = useState<string>('');
  const [qrCodeData, setQrCodeData] = useState<string>('');
  const [showQr, setShowQr] = useState<boolean>(false);
  const [pairingLoading, setPairingLoading] = useState<boolean>(false);
  const [connectionError, setConnectionError] = useState<string>('');
  const [recipientNumbers, setRecipientNumbers] = useState<string[]>([]);
  const [recipientDraft, setRecipientDraft] = useState('');
  const [message, setMessage] = useState<string>('');
  const [scheduledTime, setScheduledTime] = useState<string>('');
  const [saveStatus, setSaveStatus] = useState<string>('');
  const [saveStatusIsError, setSaveStatusIsError] = useState<boolean>(false);
  const [broadcastLoading, setBroadcastLoading] = useState<boolean>(false);
  const [broadcastResult, setBroadcastResult] = useState<{ message: string; success: boolean } | null>(null);
  const [activeTab, setActiveTab] = useState<'portal' | 'logs'>('portal');
  const [logs, setLogs] = useState<WhatsAppLog[]>([]);
  const [socketHealthInfo, setSocketHealthInfo] = useState<{
    socketState?: string;
    socketHealthy?: boolean;
    lastSocketHealthyAt?: string;
    hasSavedSession?: boolean;
  }>({});
  const unsupportedLoginPage = useRef(false);
  const connectionErrorActive = useRef(false);

  const updateConnectionError = (error: string) => {
    unsupportedLoginPage.current = false;
    connectionErrorActive.current = Boolean(error);
    setConnectionError(getDisplayConnectionError(error));
    if (connectionErrorActive.current) {
      setStatus('Connection error');
    }
  };

  useEffect(() => {
    if (!isOpen) return;

    // Load initial config from REST API
    fetch('/api/whatsapp/config')
      .then((res) => res.json())
      .then((data) => {
        setRecipientNumbers(
          typeof data.targetPhoneNumber === 'string'
            ? data.targetPhoneNumber.split(',').map((number: string) => number.trim()).filter(Boolean)
            : []
        );
        if (data.dailyMessageText) setMessage(data.dailyMessageText);
        if (data.scheduledTime) setScheduledTime(data.scheduledTime);
        setSocketHealthInfo({
          socketState: data.socketState,
          socketHealthy: data.socketHealthy,
          lastSocketHealthyAt: data.lastSocketHealthyAt,
          hasSavedSession: data.hasSavedSession,
        });
        const error = data.connectionError || '';
        updateConnectionError(error);
        if (data.connectionStatus) setStatus(data.connectionStatus);
        const currentQrCode = data.connectionStatus === 'Ready'
          ? ''
          : data.qrCodeData || '';
        setQrCodeData(currentQrCode);
        if (currentQrCode || (data.connectionStatus && data.connectionStatus.includes('Scan'))) {
          setShowQr(true);
        }
      })
      .catch((err) => console.warn('[WhatsApp] Config load warning:', err));

    // Load audit logs
    fetch('/api/whatsapp/logs')
      .then((res) => res.json())
      .then((data) => setLogs(data.logs || []))
      .catch((err) => console.warn('[WhatsApp] Logs load warning:', err));

    // Connect to Socket.IO real-time stream
    const socket: Socket = io({ path: '/socket.io' });

    socket.on('status-update', (latestStatus: string) => {
      setStatus(latestStatus);
      if (latestStatus === 'Ready') {
        setQrCodeData(''); // Wipe QR code once authenticated
        setShowQr(false);
        updateConnectionError('');
      } else if (latestStatus.includes('Scan') || latestStatus.includes('Restoring') || latestStatus.includes('Linking')) {
        updateConnectionError('');
      }
    });

    socket.on('qr-code', (qrCodeString: string) => {
      setQrCodeData(qrCodeString);
      if (qrCodeString) {
        updateConnectionError('');
        setShowQr(true);
      }
    });

    socket.on('connection-error', (error: string) => {
      updateConnectionError(error);
    });

    socket.on('broadcast-success', (payload: any) => {
      setBroadcastResult({
        message: `Automated broadcast delivered to ${payload.recipient} at ${new Date(payload.timestamp).toLocaleTimeString()}`,
        success: true,
      });
      // Refresh logs
      fetch('/api/whatsapp/logs')
        .then((res) => res.json())
        .then((data) => setLogs(data.logs || []))
        .catch(() => {});
    });

    // Periodically sync status from /api/whatsapp/config while modal is open in case a socket event was missed
    const statusPoll = setInterval(() => {
      fetch('/api/whatsapp/config')
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!data) return;
          const error = data.connectionError || '';
          updateConnectionError(error);
          setSocketHealthInfo({
            socketState: data.socketState,
            socketHealthy: data.socketHealthy,
            lastSocketHealthyAt: data.lastSocketHealthyAt,
            hasSavedSession: data.hasSavedSession,
          });
          if (data.connectionStatus) {
            setStatus(data.connectionStatus);
            if (data.connectionStatus === 'Ready') {
              setQrCodeData('');
              setShowQr(false);
              updateConnectionError('');
            }
          }
          if (data.connectionStatus !== 'Ready' && data.qrCodeData) {
            setQrCodeData(data.qrCodeData);
            setShowQr(true);
          }
        })
        .catch(() => {});
    }, 10_000);

    return () => {
      clearInterval(statusPoll);
      socket.disconnect();
    };
  }, [isOpen]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (recipientNumbers.length === 0) {
      setSaveStatusIsError(true);
      setSaveStatus('Add at least one recipient number before saving.');
      return;
    }
    try {
      const response = await fetch('/api/whatsapp/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ number: recipientNumbers.join(','), message }),
      });
      const data = await response.json();
      if (response.ok && data.success) {
        setRecipientNumbers(
          typeof data.config?.targetPhoneNumber === 'string'
            ? data.config.targetPhoneNumber.split(',').map((number: string) => number.trim()).filter(Boolean)
            : recipientNumbers
        );
        setSaveStatusIsError(false);
        setSaveStatus('Configuration saved for this server session.');
        setTimeout(() => setSaveStatus(''), productConfig.ui.saveStatusDurationMs);
      } else {
        setSaveStatusIsError(true);
        setSaveStatus(data.error || 'Error saving configurations.');
      }
    } catch {
      setSaveStatusIsError(true);
      setSaveStatus('Error saving configurations.');
    }
  };

  const handleAddRecipient = () => {
    const normalized = recipientDraft.trim().replace(/[\s()-]/g, '');
    const valid = normalized.startsWith('+')
      ? /^\+[1-9]\d{9,14}$/.test(normalized)
      : /^[1-9]\d{10,14}$/.test(normalized);

    if (!valid) {
      setSaveStatusIsError(true);
      setSaveStatus('Enter a valid phone number with its country code.');
      return;
    }
    if (recipientNumbers.includes(normalized)) {
      setSaveStatusIsError(true);
      setSaveStatus('That recipient is already in the list.');
      return;
    }

    setRecipientNumbers((current) => [...current, normalized]);
    setRecipientDraft('');
    setSaveStatus('');
  };

  const handleRunBroadcastNow = async () => {
    setBroadcastLoading(true);
    setBroadcastResult(null);
    try {
      const res = await fetch('/api/whatsapp/broadcast-now', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Failed to dispatch broadcast');
      setBroadcastResult({ message: data.message, success: true });
    } catch (err: any) {
      setBroadcastResult({ message: err.message, success: false });
    } finally {
      setBroadcastLoading(false);
    }
  };

  const handlePairDirectly = async () => {
    setPairingLoading(true);
    setShowQr(true);
    updateConnectionError('');
    try {
      const res = await fetch('/api/whatsapp/pair', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.connectionError || data.error || 'Could not start WhatsApp pairing.');
      }
      if (data.connectionStatus) setStatus(data.connectionStatus);
      updateConnectionError(data.connectionError || '');
      if (data.qrCodeData || data.qr) setQrCodeData(data.qrCodeData || data.qr);
    } catch (err) {
      updateConnectionError(err instanceof Error ? err.message : String(err));
    } finally {
      setPairingLoading(false);
    }
  };

  const handleRefreshQr = async () => {
    setPairingLoading(true);
    setShowQr(true);
    setQrCodeData('');
    updateConnectionError('');
    try {
      const res = await fetch('/api/whatsapp/refresh-qr', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.connectionError || data.error || 'Could not refresh the WhatsApp QR code.');
      }
      setQrCodeData(data.qrCodeData || data.qr || '');
      if (data.connectionStatus || data.status) setStatus(data.connectionStatus || data.status);
      updateConnectionError(data.connectionError || '');
    } catch (err) {
      updateConnectionError(err instanceof Error ? err.message : String(err));
    } finally {
      setPairingLoading(false);
    }
  };

  const handleGenerateNewQr = async () => {
    setPairingLoading(true);
    setShowQr(true);
    setQrCodeData('');
    updateConnectionError('');
    try {
      const res = await fetch('/api/whatsapp/new-qr', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.connectionError || data.error || 'Could not generate a new WhatsApp QR code.');
      }
      setQrCodeData(data.qrCodeData || data.qr || '');
      if (data.connectionStatus || data.status) setStatus(data.connectionStatus || data.status);
      updateConnectionError(data.connectionError || '');
    } catch (err) {
      updateConnectionError(err instanceof Error ? err.message : String(err));
    } finally {
      setPairingLoading(false);
    }
  };

  const handleDisconnect = async () => {
    setPairingLoading(true);
    setShowQr(true);
    setQrCodeData('');
    updateConnectionError('');
    try {
      const res = await fetch('/api/whatsapp/disconnect', { method: 'POST' });
      const data = await res.json();
      if (data.connectionStatus || data.status) setStatus(data.connectionStatus || data.status);
      setQrCodeData(data.qrCodeData || data.qr || '');
      updateConnectionError(data.error || '');
    } catch (err) {
      updateConnectionError(err instanceof Error ? err.message : String(err));
    } finally {
      setPairingLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/50">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 flex items-center justify-center">
              <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                <path d="M12.031 6.172c-3.181 0-5.767 2.586-5.768 5.766-.001 1.298.38 2.27 1.019 3.287l-.711 2.598 2.664-.698c.97.534 1.769.813 2.796.813h.005c3.18 0 5.767-2.586 5.768-5.766 0-3.18-2.587-5.767-5.77-5.771zm3.392 8.244c-.144.405-.837.774-1.17.824-.312.045-.634.072-1.802-.411-.979-.406-1.636-1.393-1.685-1.458-.048-.065-.399-.533-.399-1.018 0-.485.253-.724.343-.823.09-.099.196-.124.262-.124.066 0 .132.001.19.004.061.003.143-.023.223.17.082.198.28.684.305.733.025.049.041.107.008.172-.033.065-.05.105-.099.163-.049.058-.103.13-.147.175-.049.049-.1.102-.043.2.057.098.256.422.548.683.376.335.693.438.791.488.098.049.156.041.214-.025.058-.066.246-.288.312-.386.066-.099.132-.082.222-.049.09.033.57.269.668.318.098.049.164.074.188.115.024.041.024.239-.12.644z" />
              </svg>
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <span>WhatsApp Web Automation</span>
                <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-500/30">
                  Node.js + Socket.IO
                </span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Sends through your linked WhatsApp Web account. Keep this server running for scheduled delivery.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {connectionError && (
          <p className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">
            WhatsApp connection error: {connectionError}
          </p>
        )}

        {/* Tab Switcher */}
        <div className="flex border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 px-6">
          <button
            onClick={() => setActiveTab('portal')}
            className={`py-2.5 px-3 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              activeTab === 'portal'
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-slate-400'
            }`}
          >
            Automation Settings & QR
          </button>
          <button
            onClick={() => setActiveTab('logs')}
            className={`py-2.5 px-3 text-xs font-semibold border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 ${
              activeTab === 'logs'
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                : 'border-transparent text-slate-500 hover:text-slate-700 dark:text-slate-400'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Dispatch Log ({logs.length})</span>
          </button>
        </div>

        {/* Body Content */}
        <div className="p-6 overflow-y-auto space-y-5 text-xs text-slate-600 dark:text-slate-300">
          {activeTab === 'portal' ? (
            <>
              {/* Connection Status Box */}
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-2.5 h-2.5 rounded-full ${
                        status === 'Ready'
                          ? 'bg-emerald-500 animate-pulse'
                          : status.includes('Scan') || status.includes('Linking') || status.includes('Connecting')
                          ? 'bg-amber-500 animate-pulse'
                          : 'bg-rose-500'
                      }`}
                    />
                    <span className="font-semibold text-slate-900 dark:text-white text-sm">
                      System Status:{' '}
                      <span
                        className={
                          status === 'Ready'
                            ? 'text-emerald-600 dark:text-emerald-400 font-bold'
                            : status.includes('Scan') || status.includes('Linking') || status.includes('Connecting')
                            ? 'text-amber-500 font-bold'
                            : 'text-rose-500 font-bold'
                        }
                      >
                        {status}
                      </span>
                    </span>
                  </div>
                  {status.includes('Restoring') && (
                    <p className="text-emerald-600 dark:text-emerald-400 text-[11px]">
                      Restoring your saved WhatsApp session from device... Connecting automatically.
                    </p>
                  )}
                  {status.includes('Linking') && (
                    <p className="text-amber-600 dark:text-amber-400 text-[11px]">
                      QR scanned. Keep WhatsApp open on your phone until it finishes linking (can take 1–3 minutes). Do not refresh the QR.
                    </p>
                  )}
                  <p className="text-slate-500 dark:text-slate-400 text-[11px] flex items-center gap-1.5">
                    <Clock className="w-3 h-3 text-orange-400" />
                    <span>Daily Schedule: <strong>{scheduledTime}</strong></span>
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {status === 'Ready' ? (
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold border ${
                          socketHealthInfo.socketHealthy !== false
                            ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700'
                            : 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-700'
                        }`}
                      >
                        <ShieldCheck className="w-3 h-3" />
                        <span>
                          Socket: {socketHealthInfo.socketState || 'CONNECTED'}
                          {socketHealthInfo.lastSocketHealthyAt
                            ? ` • Active ${new Date(socketHealthInfo.lastSocketHealthyAt).toLocaleTimeString()}`
                            : ''}
                        </span>
                      </span>
                    ) : socketHealthInfo.hasSavedSession ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-300 dark:border-indigo-700">
                        <Smartphone className="w-3 h-3" />
                        <span>Saved Device Profile Present (Auto-Restores on Boot)</span>
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {status !== 'Ready' && !status.includes('Linking') && (
                    <button
                      type="button"
                      onClick={handlePairDirectly}
                      disabled={pairingLoading}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white font-semibold transition-colors cursor-pointer text-xs flex items-center gap-1 shadow-xs"
                      title="Pair session directly to enable automated daily delivery"
                    >
                      <QrCode className="w-3.5 h-3.5" />
                      <span>{pairingLoading ? 'Connecting…' : 'Show Pairing QR'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleGenerateNewQr}
                    disabled={pairingLoading}
                    className="px-2.5 py-1.5 rounded-lg border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 disabled:opacity-60 transition-colors text-xs cursor-pointer"
                    title="Remove the saved product session and generate a new pairing QR"
                  >
                    New QR
                  </button>
                  <button
                    type="button"
                    onClick={handleDisconnect}
                    disabled={pairingLoading}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors text-xs cursor-pointer"
                    title="Unlink current WhatsApp session and generate a fresh QR code"
                  >
                    Unlink
                  </button>
                  <button
                    type="button"
                    onClick={handleRefreshQr}
                    disabled={pairingLoading}
                    className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60 transition-colors cursor-pointer"
                    title="Restart WhatsApp while preserving the saved session"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
                  {status !== 'Ready' && qrCodeData && (
                    <button
                      type="button"
                      onClick={() => setShowQr((visible) => !visible)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors text-xs cursor-pointer"
                    >
                      {showQr ? 'Hide QR' : 'Show QR'}
                    </button>
                  )}
                </div>
              </div>

              {/* Dynamic QR Code Box */}
              {showQr && status !== 'Ready' && (
                <div className="text-center p-5 rounded-xl border border-dashed border-emerald-400/60 dark:border-emerald-500/40 bg-emerald-50/30 dark:bg-emerald-950/20 space-y-3">
                  {qrCodeData ? (
                    <>
                      <div className="flex items-center justify-center gap-2 font-semibold text-slate-900 dark:text-white text-sm">
                        <QrCode className="w-4 h-4 text-emerald-500" />
                        <span>Scan QR Code to Link WhatsApp Account</span>
                      </div>

                      <div className="inline-block p-3 bg-white rounded-xl shadow-md border border-slate-200">
                        <QRCodeSVG value={qrCodeData} size={220} level="M" />
                      </div>

                      <p className="text-[11px] text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                        Open WhatsApp on your mobile phone &gt; <strong>Linked Devices</strong> &gt; <strong>Link a Device</strong> and scan this code.
                        {socketHealthInfo.hasSavedSession && (
                          <span className="block mt-1 text-amber-700 dark:text-amber-400 font-medium">
                            Note: Your earlier session from Nov 25 expired on WhatsApp&apos;s servers (your phone may still list that old inactive Chrome entry — you can remove the old entry on your phone and scan this fresh QR once).
                          </span>
                        )}
                      </p>
                    </>
                  ) : (
                    <div className="space-y-2 py-4">
                      <p className="font-semibold text-slate-900 dark:text-white">
                        {pairingLoading || status.includes('Scan') ? 'Waiting for WhatsApp QR code…' : 'QR code is not available yet.'}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Keep this window open. If the code does not appear, select Refresh QR to try again.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* Broadcast Message Settings Form */}
              <form onSubmit={handleSaveConfig} className="space-y-4">
                <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
                  <h4 className="font-semibold text-slate-800 dark:text-slate-200 text-sm">
                    Daily Broadcast Settings
                  </h4>
                  <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                    Auto-sends: {scheduledTime}
                  </span>
                </div>

                <div className="space-y-2">
                  <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                    <span>Recipient Phone Numbers (include country code):</span>
                  </span>
                  <div className="flex gap-2">
                    <input
                      type="tel"
                      inputMode="tel"
                      placeholder="+919876543210"
                      value={recipientDraft}
                      onChange={(e) => setRecipientDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddRecipient();
                        }
                      }}
                      className="min-w-0 flex-1 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs font-mono focus:border-emerald-500 outline-none"
                      aria-label="Phone number with country code"
                    />
                    <button
                      type="button"
                      onClick={handleAddRecipient}
                      className="px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                    >
                      Add
                    </button>
                  </div>
                  {recipientNumbers.length > 0 && (
                    <ul className="flex flex-wrap gap-2" aria-label="Recipients to receive the broadcast">
                      {recipientNumbers.map((number) => (
                        <li
                          key={number}
                          className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-2.5 py-1 text-[11px] font-mono text-emerald-800 dark:text-emerald-200"
                        >
                          {number}
                          <button
                            type="button"
                            onClick={() => setRecipientNumbers((current) => current.filter((entry) => entry !== number))}
                            className="rounded-full hover:bg-emerald-200 dark:hover:bg-emerald-800 p-0.5"
                            aria-label={`Remove ${number}`}
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="text-[10px] text-slate-500">
                    Add each recipient separately, then save. Scheduled broadcasts go to every saved number. A server restart reloads the environment-file list.
                  </p>
                </div>

                <label className="block space-y-1">
                  <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center justify-between">
                    <span>Executive WhatsApp Message Preview (Single Message, Max 100 Words):</span>
                    <span
                      className={`text-[10px] font-mono ${
                        message.trim().split(/\s+/).filter(Boolean).length > 100
                          ? 'text-rose-600 dark:text-rose-400 font-bold'
                          : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      {message.trim() ? message.trim().split(/\s+/).filter(Boolean).length : 0} / 100 words
                    </span>
                  </span>
                  <textarea
                    rows={5}
                    placeholder="Write your polite, concise executive update here (max 100 words)..."
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-xs focus:border-emerald-500 outline-none resize-y"
                    required
                  />
                  <p className="text-[10px] text-slate-500">
                    One and only one polite, executive-grade message (strictly under 100 words) is dispatched per broadcast.
                  </p>
                </label>

                <div className="flex flex-col sm:flex-row items-center gap-3 pt-1">
                  <button
                    type="submit"
                    className="w-full sm:w-auto px-5 py-2.5 rounded-lg bg-[#25D366] hover:bg-[#20bd5a] text-white font-bold transition-colors cursor-pointer text-xs shadow-xs"
                  >
                    Save Configuration
                  </button>

                  <button
                    type="button"
                    onClick={handleRunBroadcastNow}
                    disabled={broadcastLoading || status !== 'Ready'}
                    className="w-full sm:w-auto px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-white font-semibold transition-colors cursor-pointer text-xs flex items-center justify-center gap-2"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{broadcastLoading ? 'Dispatching...' : 'Broadcast Now (Test)'}</span>
                  </button>
                </div>
              </form>

              {saveStatus && (
                <p className={`text-center text-xs font-bold p-2.5 rounded-lg border ${
                  saveStatusIsError
                    ? 'text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800'
                    : 'text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800'
                }`}>
                  {saveStatus}
                </p>
              )}

              {broadcastResult && (
                <div
                  className={`p-3 rounded-lg text-xs flex items-center gap-2 ${
                    broadcastResult.success
                      ? 'bg-emerald-500/10 border border-emerald-500/20 text-emerald-600 dark:text-emerald-400'
                      : 'bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {broadcastResult.success ? (
                    <CheckCircle className="w-4 h-4 shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                  )}
                  <span>{broadcastResult.message}</span>
                </div>
              )}
            </>
          ) : (
            /* Audit Log View */
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Delivery History & Timestamped Logs
                </span>
                <span className="text-[10px] text-slate-400">Past 25 Dispatches</span>
              </div>

              {logs.length > 0 ? (
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden max-h-72 overflow-y-auto">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-slate-100 dark:bg-slate-950 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-3">Time</th>
                        <th className="py-2.5 px-2">Type</th>
                        <th className="py-2.5 px-2">Target</th>
                        <th className="py-2.5 px-3">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800 font-mono">
                      {logs.map((log) => (
                        <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-2 px-3 font-sans text-slate-500">
                            {new Date(log.timestamp).toLocaleString([], {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </td>
                          <td className="py-2 px-2 font-sans font-semibold capitalize text-slate-800 dark:text-slate-200">
                            {log.type}
                          </td>
                          <td className="py-2 px-2 text-slate-600 dark:text-slate-300">
                            {log.recipients.join(', ') || '1 number'}
                          </td>
                          <td className="py-2 px-3 font-sans">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                                log.status === 'sent'
                                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                                  : 'bg-rose-500/10 text-rose-500'
                              }`}
                            >
                              {log.status === 'sent' ? 'Delivered' : 'Failed'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-slate-400 text-center py-8 bg-slate-50 dark:bg-slate-950/40 rounded-xl border border-slate-200 dark:border-slate-800">
                  No automated broadcasts logged yet.
                </p>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex items-center justify-between text-[11px] text-slate-400">
          <span>WhatsApp Web Automation</span>
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 font-medium transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
