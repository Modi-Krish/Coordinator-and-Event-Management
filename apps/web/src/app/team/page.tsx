"use client";

import { useState, useEffect, useCallback } from "react";
import { Search, Filter, PhoneCall, Mail, Shield, Plus, X, Copy, Check, AlertTriangle } from "lucide-react";
import { fetchAPI } from "@/lib/api";
import { useCall } from "@/components/CallProvider";
import { useCurrentUser } from "@/lib/useCurrentUser";

type RoleFilter = "ALL" | "ADMIN" | "SUPERVISOR" | "STAFF" | "CITIZEN";

const ROLE_LABELS: Record<string, string> = {
  ADMIN: "Admin",
  SUPERVISOR: "Supervisor",
  STAFF: "Staff",
  CITIZEN: "Citizen",
};

/**
 * Only STAFF with the COORDINATOR designation receive new issues automatically. A
 * supervisor with that designation would lose the right to assign issues.
 */
const DEFAULT_DESIGNATION: Record<string, string> = { STAFF: "COORDINATOR", CITIZEN: "STUDENT" };

function primaryRole(roles: string[]): string {
  for (const r of ["ADMIN", "SUPERVISOR", "STAFF", "CITIZEN"]) {
    if (roles.includes(r)) return r;
  }
  return roles[0] || "CITIZEN";
}

export default function TeamPage() {
  const [searchTerm, setSearchTerm] = useState("");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("ALL");
  const [teamMembers, setTeamMembers] = useState<any[]>([]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [createdCredentials, setCreatedCredentials] = useState<{ email: string; temporaryPassword: string } | null>(null);
  const [copiedPassword, setCopiedPassword] = useState(false);
  const { initiateCall } = useCall();
  const currentUser = useCurrentUser();

  const currentRoles = currentUser?.roles ?? [];
  const isAdmin = currentRoles.includes("ADMIN");
  const isSupervisor = currentRoles.includes("SUPERVISOR");
  const canAddUsers = isAdmin || isSupervisor;

  // Form state
  const [formData, setFormData] = useState({
    name: "",
    email: "",
    phone: "",
    role: "STAFF",
    designation: "COORDINATOR",
    reportingManagerId: "",
  });

  const loadTeam = useCallback(async () => {
    try {
      const data = await fetchAPI("/users/team");
      const formatted = (Array.isArray(data) ? data : []).map((u: any) => {
        const roles: string[] = Array.isArray(u.roles) ? u.roles : u.role ? [u.role] : [];
        const designations: string[] = Array.isArray(u.designations) ? u.designations : [];
        return {
          id: u.id,
          name: u.name || "Unknown",
          roles,
          role: primaryRole(roles),
          designations,
          email: u.email || "",
          phone: u.phone || "",
          isActive: u.isActive ?? true,
          status: (u.status || "OFFLINE").toLowerCase(),
        };
      });
      setTeamMembers(formatted);
    } catch (err) {
      console.error(err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTeam();
  }, [loadTeam]);

  const openAddModal = () => {
    setFormError(null);
    setCreatedCredentials(null);
    setCopiedPassword(false);
    setFormData({
      name: "",
      email: "",
      phone: "",
      role: "STAFF",
      designation: "COORDINATOR",
      reportingManagerId: "",
    });
    setShowAddModal(true);
  };

  async function handleAddUser(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setIsSubmitting(true);

    try {
      const payload: Record<string, unknown> = {
        name: formData.name,
        email: formData.email,
        roles: [formData.role],
        designations: formData.designation ? [formData.designation] : [],
      };
      if (formData.phone.trim()) {
        payload.phone = formData.phone.trim();
      }
      if (isAdmin && formData.reportingManagerId) {
        payload.reportingManagerId = formData.reportingManagerId;
      }

      const result = await fetchAPI("/users", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      setCreatedCredentials({
        email: result?.user?.email || formData.email,
        temporaryPassword: result?.temporaryPassword || "",
      });
      setFormData({
        name: "",
        email: "",
        phone: "",
        role: "STAFF",
        designation: "COORDINATOR",
        reportingManagerId: "",
      });
      loadTeam();
    } catch (err: any) {
      setFormError(err?.message || "Failed to add user");
    } finally {
      setIsSubmitting(false);
    }
  }

  const copyTemporaryPassword = async () => {
    if (!createdCredentials?.temporaryPassword) return;
    try {
      await navigator.clipboard.writeText(createdCredentials.temporaryPassword);
      setCopiedPassword(true);
      setTimeout(() => setCopiedPassword(false), 2000);
    } catch {}
  };

  const cycleRoleFilter = () => {
    const order: RoleFilter[] = ["ALL", "ADMIN", "SUPERVISOR", "STAFF", "CITIZEN"];
    setRoleFilter((prev) => order[(order.indexOf(prev) + 1) % order.length]);
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case "online":
      case "available":
        return "bg-[#FFD600] shadow-[0_0_10px_rgba(255,214,0,0.8)]";
      case "busy":
        return "bg-[#EA580C] shadow-[0_0_10px_rgba(234,88,12,0.8)]";
      case "on_task":
      case "task":
        return "bg-[#F7931A] shadow-[0_0_10px_rgba(247,147,26,0.8)]";
      default:
        return "bg-[#1E293B]";
    }
  };

  const filteredMembers = teamMembers.filter((member) => {
    if (roleFilter !== "ALL" && !member.roles.includes(roleFilter)) {
      return false;
    }
    const q = searchTerm.trim().toLowerCase();
    if (!q) return true;
    return (
      member.name.toLowerCase().includes(q) ||
      member.email.toLowerCase().includes(q) ||
      member.roles.some((r: string) => r.toLowerCase().includes(q)) ||
      member.designations.some((d: string) => d.toLowerCase().includes(q))
    );
  });

  const availableDesignations = isAdmin
    ? ["COORDINATOR", "STUDENT", "INTERN", "CORE", "FACULTY", "MANAGER"]
    : ["COORDINATOR", "INTERN", "STUDENT"];

  return (
    <div className="max-w-7xl mx-auto pb-12 min-w-0">
      <header className="mb-6 sm:mb-10 flex flex-col md:flex-row md:items-end justify-between gap-4 sm:gap-6 min-w-0">
        <div>
          <h1 className="text-2xl sm:text-4xl font-heading font-bold text-white tracking-tight break-words">
            Team <span className="text-gradient">Directory</span>
          </h1>
          <p className="text-[#94A3B8] font-mono text-xs sm:text-sm mt-1 sm:mt-2 tracking-wide uppercase">Manage and communicate with your coordinators</p>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 sm:gap-4 w-full md:w-auto">
          <div className="relative group flex-1 sm:flex-initial w-full sm:w-auto min-w-[200px]">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#F7931A] group-focus-within:text-[#FFD600] transition-colors" size={17} />
            <input
              type="text"
              placeholder="Search team..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="crypto-input !pl-11 pr-4 w-full sm:w-64 md:w-72 rounded-lg text-xs sm:text-sm"
            />
          </div>

          <button
            onClick={cycleRoleFilter}
            className="btn-outline text-xs sm:text-[13px] min-h-[40px] flex items-center justify-center py-2 px-3 sm:px-4 shrink-0"
            title="Cycle role filter"
          >
            <Filter size={15} className="mr-1.5" /> {roleFilter === "ALL" ? "All Roles" : ROLE_LABELS[roleFilter]}
          </button>

          {canAddUsers && (
            <button
              onClick={openAddModal}
              className="btn-primary text-xs sm:text-[13px] flex items-center justify-center gap-1.5 min-h-[40px] py-2 px-3 sm:px-4 shrink-0"
            >
              <Plus size={16} /> Add User
            </button>
          )}
        </div>
      </header>

      {isLoading ? (
        <div className="text-center py-20 font-mono text-[#F7931A] animate-pulse uppercase tracking-widest text-sm">Loading team directory...</div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-6">
          {filteredMembers.map((member) => {
            const badgeText = member.designations[0]
              ? `${ROLE_LABELS[member.role] || member.role} · ${member.designations[0]}`
              : ROLE_LABELS[member.role] || member.role;
            return (
              <div key={member.id} className="crypto-card flex flex-col items-center text-center group hover:-translate-y-1 transition-transform duration-300">
                <div className="relative mb-4 sm:mb-5 mt-2">
                  <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-gradient-to-tr from-[#EA580C] to-[#F7931A] flex items-center justify-center shadow-[0_0_20px_rgba(247,147,26,0.4)] group-hover:scale-105 transition-transform">
                    <span className="text-2xl sm:text-3xl font-heading font-bold text-white">{member.name.substring(0, 2).toUpperCase()}</span>
                  </div>
                  <div className={`absolute bottom-0 right-1 sm:right-2 w-4 h-4 sm:w-5 sm:h-5 rounded-full border-3 sm:border-4 border-[#0F1115] ${getStatusColor(member.status)}`}></div>
                </div>

                <h3 className="text-base sm:text-lg font-heading font-bold text-white mb-1 group-hover:text-[#F7931A] transition-colors truncate max-w-full px-2">{member.name}</h3>

                <span className="text-[10px] font-mono font-bold text-[#F7931A] bg-[#EA580C]/10 border border-[#EA580C]/30 px-3 py-1 rounded-full mb-4 sm:mb-5 flex items-center gap-1.5 uppercase tracking-widest max-w-full truncate">
                  {(member.role === "ADMIN" || member.role === "SUPERVISOR") && <Shield size={12} className="shrink-0" />}
                  <span className="truncate">{badgeText}</span>
                </span>

                <div className="w-full space-y-2.5 mb-5 bg-[#030304] p-3 sm:p-4 rounded-lg border border-[#1E293B]">
                  <div className="flex items-center justify-center gap-2 text-xs font-mono text-[#94A3B8] overflow-hidden">
                    <Mail size={13} className="text-[#EA580C] shrink-0" />
                    <span className="truncate">{member.email}</span>
                  </div>
                  {member.phone && (
                    <div className="flex items-center justify-center gap-2 text-xs font-mono text-[#94A3B8]">
                      <PhoneCall size={13} className="text-[#EA580C] shrink-0" />
                      <span className="truncate">{member.phone}</span>
                    </div>
                  )}
                </div>

                {!member.isActive && <p className="text-xs text-[#94A3B8] mt-auto py-2">Account deactivated</p>}
                {member.isActive && member.id !== currentUser?.id && <div className="flex gap-2.5 w-full mt-auto">
                  <button
                    onClick={() => initiateCall(member.id, member.name, false)}
                    className="flex-1 btn-primary py-2 sm:py-2.5 text-[11px] sm:text-xs tracking-wider flex items-center justify-center gap-1.5 min-h-[40px]"
                  >
                    <PhoneCall size={14} /> Call
                  </button>
                </div>}
              </div>
            );
          })}

          {filteredMembers.length === 0 && (
            <div className="col-span-full text-center py-12 font-mono text-[11px] text-[#94A3B8] uppercase tracking-widest">
              {teamMembers.length === 0 ? "No team members found in your hierarchy." : "No team members match your search or role filter."}
            </div>
          )}
        </div>
      )}

      {/* Add User Modal */}
      {showAddModal && (
        <div role="dialog" aria-modal="true" aria-label="Add user" className="fixed inset-0 bg-black/80 backdrop-blur-md z-50 flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="crypto-card w-full max-w-md my-auto max-h-[90dvh] overflow-y-auto relative animate-in zoom-in duration-200 !p-0 rounded-2xl">
            <button
              onClick={() => setShowAddModal(false)}
              className="absolute right-4 top-4 text-[#94A3B8] hover:text-[#F7931A] z-10 p-1"
              aria-label="Close modal"
            >
              <X size={20} />
            </button>

            <div className="p-4 sm:p-6 border-b border-[#1E293B] bg-black/40">
              <h2 className="text-lg sm:text-xl font-heading font-bold text-white tracking-wide">
                {createdCredentials ? "User Account Created" : "Add Team Member"}
              </h2>
              <p className="text-[10px] sm:text-[11px] font-mono text-[#94A3B8] uppercase tracking-widest mt-1">
                {createdCredentials ? "Save the one-time password before closing" : "Create a new user under your hierarchy"}
              </p>
            </div>

            {createdCredentials ? (
              <div className="p-4 sm:p-6 space-y-4">
                <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 space-y-3">
                  <div>
                    <p className="text-[10px] font-mono uppercase tracking-widest text-emerald-300">Email</p>
                    <p className="text-sm font-mono text-white mt-0.5 break-all">{createdCredentials.email}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-mono uppercase tracking-widest text-emerald-300">Temporary Password (Shown Once)</p>
                    <div className="flex items-center gap-2 mt-1">
                      <code className="flex-1 bg-black/60 border border-[#1E293B] rounded-lg px-3 py-2 text-sm font-mono text-[#FFD600] select-all">
                        {createdCredentials.temporaryPassword}
                      </code>
                      <button
                        type="button"
                        onClick={copyTemporaryPassword}
                        className="btn-outline px-3 py-2 text-xs flex items-center gap-1.5 shrink-0"
                      >
                        {copiedPassword ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                        {copiedPassword ? "Copied" : "Copy"}
                      </button>
                    </div>
                  </div>
                </div>
                <p className="text-xs text-[#94A3B8]">
                  Share this temporary password securely with the user. It is not stored and cannot be retrieved after closing this dialog.
                </p>
                <div className="flex gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCreatedCredentials(null);
                      setFormError(null);
                    }}
                    className="flex-1 btn-outline min-h-[44px]"
                  >
                    Add Another
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    className="flex-1 btn-primary min-h-[44px]"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleAddUser} className="p-4 sm:p-6 space-y-4 sm:space-y-5">
                {formError && (
                  <div role="alert" className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-300 flex items-start gap-2">
                    <AlertTriangle size={14} className="text-red-400 shrink-0 mt-0.5" />
                    <span>{formError}</span>
                  </div>
                )}

                <div>
                  <label className="block text-[10px] font-mono font-bold text-[#F7931A] uppercase tracking-widest mb-1.5">Full Name</label>
                  <input
                    type="text"
                    required
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    className="crypto-input w-full text-xs sm:text-sm"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-mono font-bold text-[#F7931A] uppercase tracking-widest mb-1.5">Email Address</label>
                  <input
                    type="email"
                    required
                    value={formData.email}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    className="crypto-input w-full text-xs sm:text-sm"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-mono font-bold text-[#F7931A] uppercase tracking-widest mb-1.5">Phone (Optional)</label>
                  <input
                    type="tel"
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    className="crypto-input w-full text-xs sm:text-sm"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-mono font-bold text-[#F7931A] uppercase tracking-widest mb-1.5">Role</label>
                    <select
                      value={formData.role}
                      onChange={(e) => {
                        const nextRole = e.target.value;
                        setFormData({
                          ...formData,
                          role: nextRole,
                          designation: DEFAULT_DESIGNATION[nextRole] ?? "",
                        });
                      }}
                      className="crypto-input w-full text-xs sm:text-sm"
                    >
                      {isAdmin && <option value="SUPERVISOR" className="bg-[#030304]">Supervisor</option>}
                      <option value="STAFF" className="bg-[#030304]">Staff</option>
                      <option value="CITIZEN" className="bg-[#030304]">Citizen</option>
                      {isAdmin && <option value="ADMIN" className="bg-[#030304]">Admin</option>}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-mono font-bold text-[#F7931A] uppercase tracking-widest mb-1.5">Designation</label>
                    <select
                      value={formData.designation}
                      onChange={(e) => setFormData({ ...formData, designation: e.target.value })}
                      className="crypto-input w-full text-xs sm:text-sm"
                    >
                      <option value="" className="bg-[#030304]">None</option>
                      {availableDesignations.map((d) => (
                        <option key={d} value={d} className="bg-[#030304]">{d}</option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Hierarchy Assignment */}
                {isAdmin && formData.role === "STAFF" && (
                  <div>
                    <label className="block text-[10px] font-mono font-bold text-[#F7931A] uppercase tracking-widest mb-1.5">Reporting Manager</label>
                    <select
                      value={formData.reportingManagerId}
                      onChange={(e) => setFormData({ ...formData, reportingManagerId: e.target.value })}
                      className="crypto-input w-full text-xs sm:text-sm"
                    >
                      <option value="" className="bg-[#030304]">Directly to Me</option>
                      <optgroup label="Supervisors & Managers" className="bg-[#030304]">
                        {teamMembers
                          .filter((m) => m.roles.includes("SUPERVISOR") || m.roles.includes("ADMIN") || m.designations.includes("MANAGER"))
                          .map((manager) => (
                            <option key={manager.id} value={manager.id} className="bg-[#030304]">{manager.name}</option>
                          ))}
                      </optgroup>
                    </select>
                  </div>
                )}

                <div className="pt-3 sm:pt-4 flex gap-3">
                  <button
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    className="flex-1 btn-outline min-h-[44px]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="flex-1 btn-primary min-h-[44px] disabled:opacity-60"
                  >
                    {isSubmitting ? "Creating..." : "Create User"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
