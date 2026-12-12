import React, { useEffect, useState } from 'react';
import { Users, Shield, History, X, Plus, Loader2, CheckCircle, AlertTriangle, RefreshCw } from 'lucide-react';
import type { FrontendUserRole } from '../lib/apiClient';

interface AdminUserRow {
  id: number;
  username: string;
  displayName: string;
  email: string | null;
  role: FrontendUserRole;
  assignedStates: string[];
  assignedTm: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
}

interface AuditLogRow {
  id: number;
  occurred_at: string;
  username: string | null;
  user_role: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  ip_address: string | null;
  details: Record<string, any>;
}

interface UserManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  availableStates: string[];
  availableTms: string[];
}

const ROLES: FrontendUserRole[] = ['ADMIN', 'EXECUTIVE', 'STATE_HEAD', 'TM', 'LOGISTICS'];

export const UserManagementModal: React.FC<UserManagementModalProps> = ({
  isOpen,
  onClose,
  availableStates,
  availableTms,
}) => {
  const [activeTab, setActiveTab] = useState<'users' | 'audit'>('users');
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const [auditFilter, setAuditFilter] = useState('');

  // New user form
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<FrontendUserRole>('TM');
  const [assignedStatesInput, setAssignedStatesInput] = useState('');
  const [assignedTm, setAssignedTm] = useState('');

  const loadData = async () => {
    setLoading(true);
    try {
      const [uRes, aRes] = await Promise.all([
        fetch('/api/admin/users'),
        fetch('/api/admin/audit-logs?limit=150'),
      ]);
      if (uRes.ok) {
        const uJson = await uRes.json();
        setUsers(uJson.users || []);
      }
      if (aRes.ok) {
        const aJson = await aRes.json();
        setAuditLogs(aJson.logs || []);
      }
    } catch {
      // ignore fetch error
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      void loadData();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      const assignedStates = assignedStatesInput
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: username.trim(),
          displayName: displayName.trim() || username.trim(),
          email: email.trim() || null,
          password,
          role,
          assignedStates,
          assignedTm: role === 'TM' ? assignedTm.trim() : null,
          mustChangePassword: false,
        }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload?.error || 'Failed to create user.');
      setUsername('');
      setDisplayName('');
      setEmail('');
      setPassword('');
      setAssignedStatesInput('');
      setAssignedTm('');
      setNotice({ text: `Created user "${payload.user.username}" (${payload.user.role}).`, ok: true });
      await loadData();
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : String(err), ok: false });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (u: AdminUserRow) => {
    setNotice(null);
    try {
      const res = await fetch(`/api/admin/users/${u.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !u.isActive }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload?.error || 'Failed to update user.');
      setNotice({
        text: `User "${u.username}" is now ${!u.isActive ? 'Active' : 'Disabled'}.`,
        ok: true,
      });
      await loadData();
    } catch (err) {
      setNotice({ text: err instanceof Error ? err.message : String(err), ok: false });
    }
  };

  const filteredLogs = auditLogs.filter((l) => {
    if (!auditFilter.trim()) return true;
    const q = auditFilter.trim().toLowerCase();
    return (
      (l.username || '').toLowerCase().includes(q) ||
      l.action.toLowerCase().includes(q) ||
      (l.target_id || '').toLowerCase().includes(q) ||
      (l.user_role || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
      <div className="w-full max-w-4xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden my-8">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <Shield className="w-5 h-5 text-orange-600 dark:text-orange-400" />
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Multi-User Access Control & Audit Center
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Manage RBAC accounts (ADMIN, EXECUTIVE, STATE_HEAD, TM, LOGISTICS) and inspect audit logs
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadData()}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-800 dark:hover:text-white cursor-pointer"
              title="Refresh"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-white cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex border-b border-slate-200 dark:border-slate-800 px-6 bg-slate-50 dark:bg-slate-950/50">
          <button
            type="button"
            onClick={() => setActiveTab('users')}
            className={`flex items-center gap-1.5 px-4 py-3 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              activeTab === 'users'
                ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            Users & Roles ({users.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('audit')}
            className={`flex items-center gap-1.5 px-4 py-3 text-xs font-semibold border-b-2 transition-colors cursor-pointer ${
              activeTab === 'audit'
                ? 'border-orange-500 text-orange-600 dark:text-orange-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            Security Audit Log ({auditLogs.length})
          </button>
        </div>

        <div className="p-6 max-h-[75vh] overflow-y-auto space-y-5">
          {notice && (
            <div
              className={`rounded-xl border p-3 text-xs flex items-center gap-2 ${
                notice.ok
                  ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                  : 'border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
              }`}
            >
              {notice.ok ? <CheckCircle className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
              <span>{notice.text}</span>
            </div>
          )}

          {activeTab === 'users' ? (
            <>
              <form
                onSubmit={handleCreateUser}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 p-4 space-y-3"
              >
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                  <Plus className="w-3.5 h-3.5 text-orange-500" /> Create User Account
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="text"
                    placeholder="Username (e.g. elango.r)"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white"
                    required
                  />
                  <input
                    type="text"
                    placeholder="Display Name"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white"
                  />
                  <input
                    type="password"
                    placeholder="Initial Password (min 8 chars)"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white"
                    required
                  />
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value as FrontendUserRole)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white"
                  >
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                  <input
                    type="email"
                    placeholder="Email (optional)"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white"
                  />
                  {(role === 'STATE_HEAD' || role === 'LOGISTICS') && (
                    <input
                      type="text"
                      placeholder={`States CSV (e.g. ${availableStates.slice(0, 3).join(',') || 'TN,KA'})`}
                      value={assignedStatesInput}
                      onChange={(e) => setAssignedStatesInput(e.target.value)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white"
                    />
                  )}
                  {role === 'TM' && (
                    <select
                      value={assignedTm}
                      onChange={(e) => setAssignedTm(e.target.value)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs text-slate-900 dark:text-white"
                      required
                    >
                      <option value="">Select Territory Manager...</option>
                      {availableTms.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-orange-600 hover:bg-orange-500 text-white px-4 py-2 text-xs font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    Create User
                  </button>
                </div>
              </form>

              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300">
                    <tr>
                      <th className="px-3 py-2.5 font-semibold">User</th>
                      <th className="px-3 py-2.5 font-semibold">Role</th>
                      <th className="px-3 py-2.5 font-semibold">Scope</th>
                      <th className="px-3 py-2.5 font-semibold">Last Login</th>
                      <th className="px-3 py-2.5 font-semibold text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {users.map((u) => (
                      <tr key={u.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                        <td className="px-3 py-2.5">
                          <div className="font-semibold text-slate-900 dark:text-white">{u.displayName}</div>
                          <div className="text-[11px] font-mono text-slate-500">{u.username}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                            {u.role}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300">
                          {u.role === 'TM'
                            ? `TM: ${u.assignedTm || 'Unassigned'}`
                            : u.assignedStates?.length
                              ? `States: ${u.assignedStates.join(', ')}`
                              : 'Network-wide'}
                        </td>
                        <td className="px-3 py-2.5 text-[11px] text-slate-500">
                          {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString('en-IN') : 'Never'}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => void handleToggleActive(u)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                              u.isActive
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                                : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800'
                            }`}
                          >
                            {u.isActive ? 'Active' : 'Disabled'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <input
                type="text"
                placeholder="Filter logs by username, role, action, or target..."
                value={auditFilter}
                onChange={(e) => setAuditFilter(e.target.value)}
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white"
              />
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Timestamp</th>
                      <th className="px-3 py-2 font-semibold">User</th>
                      <th className="px-3 py-2 font-semibold">Action</th>
                      <th className="px-3 py-2 font-semibold">Target</th>
                      <th className="px-3 py-2 font-semibold">IP</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {filteredLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-500">
                          {new Date(log.occurred_at).toLocaleString('en-IN')}
                        </td>
                        <td className="px-3 py-2">
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            {log.username || 'anonymous'}
                          </span>
                          {log.user_role && (
                            <span className="ml-1.5 text-[10px] text-slate-500">({log.user_role})</span>
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-orange-700 dark:text-orange-300">
                          {log.action}
                        </td>
                        <td className="px-3 py-2 text-[11px] text-slate-600 dark:text-slate-400">
                          {log.target_id || log.target_type || '-'}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-500">{log.ip_address || '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
