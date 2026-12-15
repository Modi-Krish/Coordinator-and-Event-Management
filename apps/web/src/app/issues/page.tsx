"use client";

import { useEffect, useState } from "react";
import { fetchAPI } from "@/lib/api";
import { upsertIssue } from "@/lib/issueList";
import { useSocket } from "@/components/SocketProvider";
import { 
  AlertCircle, 
  Clock, 
  CheckCircle2, 
  Search, 
  Filter, 
  Trash2,
  RefreshCw,
  Eye,
  ImageIcon
} from "lucide-react";
import { 
  useCurrentUser, 
  isSupervisorOrAdmin, 
  canVerifyIssues 
} from "@/lib/useCurrentUser";
import { IssueDetailModal } from "@/components/IssueDetailModal";

export default function IssuesPage() {
  const [issues, setIssues] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const currentUser = useCurrentUser();

  useEffect(() => {
    loadIssues();
  }, []);

  const { socket, isConnected } = useSocket();

  useEffect(() => {
    if (!socket || !isConnected) return;
    
    const handleIssueChanged = (issue: any) => {
      if (issue.type === 'TASK') return;
      setIssues(prev => upsertIssue(prev, issue));
    };
    // Deleted, or reassigned to someone else so that this user may no longer see it.
    const handleIssueDeleted = (issueId: string) => {
      setIssues(prev => prev.filter(i => i.id !== issueId));
    };

    socket.on('issue:new', handleIssueChanged);
    socket.on('issue:updated', handleIssueChanged);
    socket.on('issue:deleted', handleIssueDeleted);

    return () => {
      socket.off('issue:new', handleIssueChanged);
      socket.off('issue:updated', handleIssueChanged);
      socket.off('issue:deleted', handleIssueDeleted);
    };
  }, [socket, isConnected]);

  async function loadIssues() {
    try {
      setIsLoading(true);
      setLoadError(null);
      const data = await fetchAPI('/issues?type=ISSUE');
      setIssues(data);
    } catch (err: any) {
      console.error("Failed to load issues", err);
      setLoadError(err.message || "Failed to load issues from server");
    } finally {
      setIsLoading(false);
    }
  }

  async function updateStatus(id: string, newStatus: string) {
    try {
      await fetchAPI(`/issues/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: newStatus })
      });
      loadIssues();
    } catch (err: any) {
      console.error("Failed to update status", err);
      alert("Failed to update status: " + err.message);
    }
  }

  async function updatePriority(id: string, newPriority: string) {
    try {
      await fetchAPI(`/issues/${id}/priority`, {
        method: 'PATCH',
        body: JSON.stringify({ priority: newPriority })
      });
      loadIssues();
    } catch (err: any) {
      console.error("Failed to update priority", err);
      alert("Failed to update priority: " + err.message);
    }
  }

  async function deleteIssue(id: string) {
    if (!confirm('Are you sure you want to delete this issue?')) return;
    try {
      await fetchAPI(`/issues/${id}`, { method: 'DELETE' });
      loadIssues();
    } catch (err: any) {
      console.error("Failed to delete issue", err);
      alert("Failed to delete issue: " + err.message);
    }
  }

  const filteredIssues = issues.filter(issue => 
    issue.title?.toLowerCase().includes(searchTerm.toLowerCase()) || 
    issue.category?.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const getStatusColor = (status: string) => {
    switch(status) {
      case 'REPORTED':
      case 'ASSIGNED': return 'text-[#EA580C] bg-[#EA580C]/10 border-[#EA580C]/20 shadow-[0_0_10px_rgba(234,88,12,0.2)]';
      case 'ACCEPTED':
      case 'IN_PROGRESS': return 'text-[#F7931A] bg-[#F7931A]/10 border-[#F7931A]/20 shadow-[0_0_10px_rgba(247,147,26,0.2)]';
      case 'RESOLVED': return 'text-[#FFD600] bg-[#FFD600]/10 border-[#FFD600]/20 shadow-[0_0_10px_rgba(255,214,0,0.2)]';
      case 'VERIFIED':
      case 'CLOSED': return 'text-[#94A3B8] bg-[#1E293B] border-transparent opacity-60';
      case 'ESCALATED': return 'text-red-500 bg-red-500/10 border-red-500/20 shadow-[0_0_15px_rgba(239,68,68,0.4)]';
      default: return 'text-[#94A3B8] bg-[#1E293B] border-transparent';
    }
  };

  const getPriorityColor = (priority: string) => {
    switch(priority) {
      case 'HIGH': return 'text-[#EA580C]';
      case 'MEDIUM': return 'text-[#F7931A]';
      case 'LOW': return 'text-[#FFD600]';
      default: return 'text-[#94A3B8]';
    }
  };

  const isSupervisor = isSupervisorOrAdmin(currentUser);
  const canVerify = canVerifyIssues(currentUser);

  return (
    <div className="max-w-7xl mx-auto pb-12 min-w-0">
      <header className="mb-6 sm:mb-10 flex flex-col md:flex-row md:items-end justify-between gap-4 sm:gap-6 min-w-0">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-4xl font-heading font-bold text-white tracking-tight break-words">
            Issues <span className="text-gradient">Tracker</span>
          </h1>
          <p className="text-[#94A3B8] font-mono text-xs sm:text-sm mt-1 sm:mt-2 tracking-wide uppercase">
            Manage and resolve reported problems
            {currentUser && (
              <span className="ml-2 text-[#F7931A]">
                — {currentUser.designations?.[0] || currentUser.roles?.[0]}
              </span>
            )}
          </p>
        </div>
        
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 sm:gap-4 w-full md:w-auto">
          <div className="relative group flex-1 sm:flex-initial w-full sm:w-auto min-w-[200px]">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#F7931A] group-focus-within:text-[#FFD600] transition-colors" size={17} />
            <input 
              type="text" 
              placeholder="Search active issues..." 
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="crypto-input !pl-11 pr-4 w-full sm:w-64 md:w-72 rounded-lg text-xs sm:text-sm"
            />
          </div>
          <button onClick={loadIssues} className="btn-outline text-xs sm:text-[13px] flex items-center justify-center gap-1.5 py-2 px-3 sm:px-4 min-h-[40px] shrink-0" title="Refresh">
            <RefreshCw size={15} /> Refresh
          </button>
          <button className="btn-outline text-xs sm:text-[13px] flex items-center justify-center gap-1.5 py-2 px-3 sm:px-4 min-h-[40px] shrink-0">
            <Filter size={15} /> Filter
          </button>
        </div>
      </header>

      {loadError && (
        <div className="p-4 mb-6 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-sm flex items-center justify-between">
          <span>{loadError}</span>
          <button onClick={loadIssues} className="btn-outline text-xs py-1 px-3">Retry</button>
        </div>
      )}

      {isLoading ? (
        <div className="text-center py-20 font-mono text-[#F7931A] animate-pulse uppercase tracking-widest text-sm">
          Synchronizing ledger...
        </div>
      ) : filteredIssues.length === 0 ? (
        <div className="crypto-card p-12 text-center text-white/50">
          <p className="font-heading text-lg text-white/70 mb-1">No issues found.</p>
          <p className="text-xs text-[#94A3B8]">
            {currentUser?.designations?.[0] === 'COORDINATOR'
              ? "You currently have no issues assigned to your queue."
              : "No active issues match the current filter criteria."}
          </p>
        </div>
      ) : (
        <>
          {/* ─── Mobile Card View (< 768px) ─── */}
          <div className="block md:hidden space-y-3.5">
            {filteredIssues.map((issue) => (
              <div 
                key={issue.id} 
                onClick={() => setSelectedIssueId(issue.id)}
                className="crypto-card !p-4 space-y-3 relative group cursor-pointer hover:border-[#F7931A]/40 transition-all"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className={`text-[9px] font-mono uppercase tracking-widest px-2.5 py-1 rounded-full border ${getStatusColor(issue.status)} font-medium shrink-0`}>
                      {issue.status?.replace('_', ' ') || 'OPEN'}
                    </span>
                    <span className="text-[10px] font-mono text-[#94A3B8] uppercase tracking-wider truncate">
                      {issue.category || 'General'}
                    </span>
                    {issue.attachments?.length > 0 && (
                      <span className="text-[9px] font-mono text-[#FFD600] bg-[#FFD600]/10 px-2 py-0.5 rounded border border-[#FFD600]/30 flex items-center gap-1 font-semibold shrink-0">
                        <ImageIcon size={10} /> {issue.attachments.length} {issue.attachments.length === 1 ? 'Photo' : 'Photos'}
                      </span>
                    )}
                  </div>

                  {isSupervisor ? (
                    <select 
                      className={`bg-white/5 border border-white/10 rounded-lg px-2 py-1 text-[10px] font-mono uppercase tracking-widest font-bold outline-none cursor-pointer ${getPriorityColor(issue.priority)} shrink-0`}
                      value={issue.priority || 'MEDIUM'}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        e.stopPropagation();
                        updatePriority(issue.id, e.target.value);
                      }}
                    >
                      <option value="LOW" className="bg-[#030304] text-[#FFD600]">LOW</option>
                      <option value="MEDIUM" className="bg-[#030304] text-[#F7931A]">MEDIUM</option>
                      <option value="HIGH" className="bg-[#030304] text-[#EA580C]">HIGH</option>
                      <option value="CRITICAL" className="bg-[#030304] text-red-500">CRITICAL</option>
                    </select>
                  ) : (
                    <span className={`text-[10px] font-mono uppercase tracking-widest font-bold flex items-center gap-1.5 px-2 py-0.5 rounded bg-white/5 ${getPriorityColor(issue.priority)} shrink-0`}>
                      <span className="w-1.5 h-1.5 rounded-full bg-current shadow-[0_0_8px_currentColor]"></span>
                      {issue.priority || 'MEDIUM'}
                    </span>
                  )}
                </div>

                <div>
                  <h3 className="font-heading font-semibold text-white text-base tracking-wide group-hover:text-[#F7931A] transition-colors">{issue.title}</h3>
                  <p className="text-xs text-[#94A3B8] mt-1 line-clamp-2">{issue.description}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1 text-[10px] font-mono text-[#94A3B8]/70 uppercase tracking-widest">
                  <span>Reported {new Date(issue.createdAt).toLocaleDateString()}</span>
                  {issue.assignedTo && (
                    <span className="text-[#F7931A] font-semibold">
                      • Assignee: {issue.assignedTo.name}
                    </span>
                  )}
                </div>

                {/* Mobile Actions Toolbar */}
                <div className="pt-2 border-t border-[#1E293B] flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                  <button
                    onClick={() => setSelectedIssueId(issue.id)}
                    className="btn-outline !py-2 !px-3 text-xs flex items-center gap-1.5 text-[#F7931A] border-[#F7931A]/30 shrink-0"
                    title="View Full Status & Photos"
                  >
                    <Eye size={14} /> View
                  </button>

                  <select 
                    className="flex-1 bg-[#030304] border border-[#1E293B] rounded-lg px-3 py-2.5 text-xs font-mono uppercase tracking-wider text-white outline-none focus:border-[#F7931A] min-h-[44px]"
                    value={issue.status}
                    onChange={(e) => updateStatus(issue.id, e.target.value)}
                  >
                    <option value="ASSIGNED" className="bg-[#030304]" disabled>Assigned</option>
                    <option value="ACCEPTED" className="bg-[#030304]">Accept</option>
                    <option value="IN_PROGRESS" className="bg-[#030304]">In Progress</option>
                    <option value="RESOLVED" className="bg-[#030304]">Resolve</option>
                    
                    {canVerify && (
                      <>
                        <option value="VERIFIED" className="bg-[#030304] text-[#FFD600]">Verify ✓</option>
                        <option value="CLOSED" className="bg-[#030304] text-[#94A3B8]">Close</option>
                        <option value="ESCALATED" className="bg-[#030304] text-red-500">Escalate</option>
                        <option value="REJECTED" className="bg-[#030304] text-[#EA580C]">Reject</option>
                      </>
                    )}
                  </select>

                  {(isSupervisor || issue.reportedById === currentUser?.id) && (
                    <button 
                      onClick={() => deleteIssue(issue.id)}
                      className="p-2.5 text-[#94A3B8] hover:text-[#EA580C] hover:bg-[#EA580C]/10 rounded-lg transition-colors border border-[#1E293B] hover:border-[#EA580C]/30 min-h-[44px] min-w-[44px] flex items-center justify-center shrink-0"
                      title="Delete Issue"
                      aria-label="Delete Issue"
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* ─── Desktop Table View (>= 768px) ─── */}
          <div className="hidden md:block crypto-card !p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#1E293B] bg-[#030304]">
                    <th className="p-5 font-mono text-[10px] text-[#94A3B8] uppercase tracking-widest">Issue Details</th>
                    <th className="p-5 font-mono text-[10px] text-[#94A3B8] uppercase tracking-widest">Category</th>
                    <th className="p-5 font-mono text-[10px] text-[#94A3B8] uppercase tracking-widest">Priority</th>
                    <th className="p-5 font-mono text-[10px] text-[#94A3B8] uppercase tracking-widest">Status</th>
                    <th className="p-5 font-mono text-[10px] text-[#94A3B8] uppercase tracking-widest text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {filteredIssues.map((issue) => (
                    <tr 
                      key={issue.id} 
                      onClick={() => setSelectedIssueId(issue.id)}
                      className="hover:bg-white/5 transition-colors group cursor-pointer"
                    >
                      <td className="p-5 border-t border-[#1E293B]">
                        <div className="flex items-start gap-4">
                          <div className="mt-1 p-2 rounded-lg bg-[#030304] border border-[#1E293B] group-hover:border-[#F7931A]/30 transition-colors">
                            {issue.status === 'RESOLVED' ? (
                              <CheckCircle2 size={16} className="text-[#FFD600]" />
                            ) : issue.status === 'IN_PROGRESS' ? (
                              <Clock size={16} className="text-[#F7931A]" />
                            ) : (
                              <AlertCircle size={16} className="text-[#EA580C]" />
                            )}
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <p className="font-heading font-semibold text-white tracking-wide group-hover:text-[#F7931A] transition-colors">{issue.title}</p>
                              {issue.attachments?.length > 0 && (
                                <span className="text-[9px] font-mono text-[#FFD600] bg-[#FFD600]/10 px-1.5 py-0.5 rounded border border-[#FFD600]/30 inline-flex items-center gap-1 font-semibold" title={`${issue.attachments.length} photo(s) attached`}>
                                  <ImageIcon size={10} /> {issue.attachments.length}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[#94A3B8] mt-1 line-clamp-1 max-w-xs">{issue.description}</p>
                            <div className="flex items-center gap-2 mt-2 text-[10px] font-mono text-[#94A3B8]/60 uppercase tracking-widest">
                              <span>Reported {new Date(issue.createdAt).toLocaleDateString()}</span>
                              {issue.assignedTo && (
                                <span className="text-[#F7931A]">
                                  • Assignee: {issue.assignedTo.name}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="p-5 border-t border-[#1E293B]">
                        <span className="text-[11px] font-mono text-[#94A3B8] uppercase tracking-wider">{issue.category || 'General'}</span>
                      </td>
                      <td className="p-5 border-t border-[#1E293B]" onClick={(e) => e.stopPropagation()}>
                        {isSupervisor ? (
                          <select 
                            className={`bg-transparent border border-transparent rounded-lg px-2 py-1 text-[10px] font-mono uppercase tracking-widest font-bold outline-none cursor-pointer transition-all hover:bg-white/5 ${getPriorityColor(issue.priority)}`}
                            value={issue.priority || 'MEDIUM'}
                            onChange={(e) => updatePriority(issue.id, e.target.value)}
                          >
                            <option value="LOW" className="bg-[#030304] text-[#FFD600]">LOW</option>
                            <option value="MEDIUM" className="bg-[#030304] text-[#F7931A]">MEDIUM</option>
                            <option value="HIGH" className="bg-[#030304] text-[#EA580C]">HIGH</option>
                            <option value="CRITICAL" className="bg-[#030304] text-red-500">CRITICAL</option>
                          </select>
                        ) : (
                          <span className={`text-[10px] font-mono uppercase tracking-widest font-bold flex items-center gap-2 px-2 ${getPriorityColor(issue.priority)}`}>
                            <div className={`w-1.5 h-1.5 rounded-full bg-current shadow-[0_0_10px_currentColor]`}></div>
                            {issue.priority || 'MEDIUM'}
                          </span>
                        )}
                      </td>
                      <td className="p-5 border-t border-[#1E293B]">
                        <span className={`text-[10px] font-mono uppercase tracking-widest px-3 py-1.5 rounded-full border ${getStatusColor(issue.status)} font-medium`}>
                          {issue.status?.replace('_', ' ') || 'OPEN'}
                        </span>
                      </td>
                      <td className="p-5 border-t border-[#1E293B] text-right" onClick={(e) => e.stopPropagation()}>
                        <button
                          onClick={() => setSelectedIssueId(issue.id)}
                          className="p-2 mr-2 text-[#94A3B8] hover:text-[#F7931A] hover:bg-[#F7931A]/10 rounded-lg transition-colors inline-flex align-middle border border-transparent hover:border-[#F7931A]/30"
                          title="View Full Status & Photos"
                        >
                          <Eye size={16} />
                        </button>
                        <select 
                          className="bg-[#030304] border border-[#1E293B] rounded-lg px-3 py-2 text-[11px] font-mono uppercase tracking-wider text-white outline-none focus:border-[#F7931A] focus:shadow-[0_0_15px_-5px_rgba(247,147,26,0.3)] cursor-pointer transition-all"
                          value={issue.status}
                          onChange={(e) => updateStatus(issue.id, e.target.value)}
                        >
                          <option value="ASSIGNED" className="bg-[#030304]" disabled>Assigned</option>
                          <option value="ACCEPTED" className="bg-[#030304]">Accept</option>
                          <option value="IN_PROGRESS" className="bg-[#030304]">In Progress</option>
                          <option value="RESOLVED" className="bg-[#030304]">Resolve</option>
                          
                          {canVerify && (
                            <>
                              <option value="VERIFIED" className="bg-[#030304] text-[#FFD600]">Verify</option>
                              <option value="CLOSED" className="bg-[#030304] text-[#94A3B8]">Close</option>
                              <option value="ESCALATED" className="bg-[#030304] text-red-500">Escalate</option>
                              <option value="REJECTED" className="bg-[#030304] text-[#EA580C]">Reject</option>
                            </>
                          )}
                        </select>
                        {(isSupervisor || issue.reportedById === currentUser?.id) && (
                          <button 
                            onClick={() => deleteIssue(issue.id)}
                            className="p-2 ml-3 text-[#94A3B8] hover:text-[#EA580C] hover:bg-[#EA580C]/10 rounded-lg transition-colors inline-flex align-middle border border-transparent hover:border-[#EA580C]/30"
                            title="Delete Issue"
                          >
                            <Trash2 size={16} />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Full Status & Image Evidence Modal */}
      {selectedIssueId && (
        <IssueDetailModal
          issueId={selectedIssueId}
          onClose={() => setSelectedIssueId(null)}
          onUpdated={loadIssues}
        />
      )}
    </div>
  );
}
