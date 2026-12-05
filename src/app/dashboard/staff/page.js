"use client";
import { useEffect, useState } from "react";
import { collection, onSnapshot, query, orderBy, doc, deleteDoc, setDoc, addDoc, updateDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useCurrentUser } from "@/lib/currentUser";
import {
  INR, ROLES,
  staffOverallStatus, staffStatusForMonth, staffLeavesInMonth,
  staffBillingInPeriod, lastMonthData, proRataSalary, makeFilterPrefix, periodLabel,
  getStaffSalaryForMonth
} from "@/lib/calculations";
import { MONTHS } from "@/lib/constants";
import { Icon, IconBtn, Pill, Card, PeriodWidget, TH, TD, StatCard, ProgressBar, Modal, BranchSelect, SearchSelect, Combobox, useConfirm, useToast, useSort } from "@/components/ui";
import AttendanceCalendarModal from "@/components/AttendanceCalendarModal";


const NOW = new Date();
const toTitleCase = (s) => (s || "").toLowerCase().replace(/(?:^|\s)\S/g, c => c.toUpperCase());

export default function StaffPage() {
  const [staff, setStaff] = useState([]);
  const [branches, setBranches] = useState([]);
  const [entries, setEntries] = useState([]);
  const [leaves, setLeaves] = useState([]);
  const [salaryHistory, setSalaryHistory] = useState([]);
  const [statusLog, setStatusLog] = useState([]);
  const [transfers, setTransfers] = useState([]);
  const [globalSettings, setGlobalSettings] = useState(null);
  const [loading, setLoading] = useState(true);
  const [historyModal, setHistoryModal] = useState(null); // staff object
  const [monthlyLogModal, setMonthlyLogModal] = useState(null); // staff object for yearly breakdown
  const [transferModal, setTransferModal] = useState(null); // staff object being transferred
  const [transferForm, setTransferForm] = useState({ to_branch_id: "", start_date: "", end_date: "", reason: "" });

  // Period filter state
  const [filterMode, setFilterMode] = useState("month");
  const [filterYear, setFilterYear] = useState(NOW.getFullYear());
  const [filterMonth, setFilterMonth] = useState(NOW.getMonth() + 1);
  const filterPrefix = makeFilterPrefix(filterYear, filterMonth);

  // UI state
  const [branchFilter, setBranchFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("active");
  const [branchTypeFilter, setBranchTypeFilter] = useState("all"); // all | mens | unisex â€” based on branch.type
  // Attendance shape filter â€” splits the active period into:
  //   whole         â†’ status === "active" for the period (worked every day they were eligible)
  //   partial-on    â†’ partial coverage AND staff still active overall (mid-month join, current month, etc.)
  //   partial-off   â†’ partial coverage AND staff has exited (worked some days, no longer working)
  // "all" disables this filter.
  const [attendanceFilter, setAttendanceFilter] = useState("all");
  const [staffSearch, setStaffSearch] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState(null);

  // Attendance calendar (per-staff, per-month) â€” modal is a shared component.
  const [attendanceModal, setAttendanceModal] = useState(null); // { staff, month: "YYYY-MM" }

  // Form state
  const [form, setForm] = useState({ name: "", branch_id: "", role: "", mobile: "", gender: "", salary: "", incentive_pct: "10", target: "", join: "", exit_date: "" });
  const [increment, setIncrement] = useState("");
  const [incDate, setIncDate] = useState(""); // editable effective date of the increment (YYYY-MM-DD)
  const [leaveForm, setLeaveForm] = useState({ emp: "", from: "", to: "", type: "Paid", reason: "" });

  // Status toggle pending state
  const [pendingStatus, setPendingStatus] = useState({}); // { staffId: { open: bool, date: string, newStatus: bool } }

  const { confirm, ConfirmDialog } = useConfirm();
  const { toast, ToastContainer } = useToast();
  const currentUser = useCurrentUser() || {};
  const isAdmin = currentUser?.role === "admin";
  const isAccountant = currentUser?.role === "accountant";
  const canEdit = currentUser?.role === "admin" || currentUser?.role === "accountant";

  useEffect(() => {
    if (!db) return;
    const unsubs = [
      onSnapshot(collection(db, "branches"), sn => setBranches(sn.docs.map(d => ({ ...d.data(), id: d.id })))),
      onSnapshot(collection(db, "staff"), sn => setStaff(sn.docs.map(d => ({ ...d.data(), id: d.id })))),
      onSnapshot(query(collection(db, "entries"), orderBy("date", "desc")), sn => setEntries(sn.docs.map(d => ({ ...d.data(), id: d.id })))),
      onSnapshot(collection(db, "leaves"), sn => setLeaves(sn.docs.map(d => ({ ...d.data(), id: d.id })))),
      onSnapshot(doc(db, "settings", "global"), sn => setGlobalSettings(sn.data())),
      onSnapshot(query(collection(db, "staff_status_log"), orderBy("at", "desc")), sn => setStatusLog(sn.docs.map(d => ({ ...d.data(), id: d.id })))),
      onSnapshot(query(collection(db, "staff_transfers"), orderBy("start_date", "desc")), sn => setTransfers(sn.docs.map(d => ({ ...d.data(), id: d.id })))),
      onSnapshot(query(collection(db, "salary_history"), orderBy("effective_from", "asc")), sn => {
        setSalaryHistory(sn.docs.map(d => ({ ...d.data(), id: d.id })));
        setLoading(false);
      }),
    ];
    return () => unsubs.forEach(u => u());
  }, []);


  // Deep-link from Payroll's "fix branch" action: ?edit=<staffId> opens that
  // staff's edit form once the roster has loaded (one-shot).
  const [editLinkDone, setEditLinkDone] = useState(false);
  useEffect(() => {
    if (editLinkDone || loading || !canEdit || staff.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const id = params.get("edit");
    if (!id) { setEditLinkDone(true); return; }
    const s = staff.find(x => x.id === id);
    if (s) {
      setForm({
        name: s.name || "", branch_id: s.branch_id || "", role: s.role || "", mobile: s.mobile || "", gender: s.gender || "",
        salary: s.salary || "", incentive_pct: s.incentive_pct ?? 10, target: s.target || "",
        join: s.join || "", exit_date: s.exit_date || "",
      });
      setEditId(s.id);
      setIncrement("");
      setShowForm(true);
    }
    setEditLinkDone(true);
    // Strip the param so a refresh doesn't re-open the form.
    window.history.replaceState(null, "", window.location.pathname);
  }, [loading, staff, canEdit, editLinkDone]);

  const statusRefMon = filterMode === "month" ? filterPrefix : filterYear + "-" + String(NOW.getMonth() + 1).padStart(2, "0");

  // Filtered list
  let filtered = branchFilter ? staff.filter(s => s.branch_id === branchFilter) : [...staff];
  if (statusFilter === "active") filtered = filtered.filter(s => staffOverallStatus(s, statusRefMon) === "active");
  else if (statusFilter === "inactive") filtered = filtered.filter(s => staffOverallStatus(s, statusRefMon) !== "active");
  // Attendance filter â€” period-aware. Uses staffStatusForMonth (capped to
  // yesterday so the current month doesn't falsely mark today as a missed
  // day) for monthly view; in yearly view we treat any partial month across
  // the active months as "partial".
  if (attendanceFilter !== "all") {
    const checkMon = filterMode === "month" ? filterPrefix : `${filterYear}-${String(NOW.getMonth() + 1).padStart(2, "0")}`;
    filtered = filtered.filter(s => {
      const mon = staffStatusForMonth(s, checkMon, { capToYesterday: true });
      const overall = staffOverallStatus(s, statusRefMon);
      if (attendanceFilter === "whole") return mon.status === "active";
      if (attendanceFilter === "partial-on") return mon.status === "partial" && overall === "active";
      if (attendanceFilter === "partial-off") return mon.status === "partial" && overall !== "active";
      return true;
    });
  }
  if (branchTypeFilter !== "all") {
    const branchById = new Map(branches.map(b => [b.id, b]));
    filtered = filtered.filter(s => {
      const t = (branchById.get(s.branch_id)?.type || "").toLowerCase();
      return branchTypeFilter === "unisex" ? t === "unisex" : t !== "unisex"; // mens = everything that isn't unisex
    });
  }
  // For admin, hide pending-setup staff from the main table (they appear in the Pending Setup section above)
  if (isAdmin) filtered = filtered.filter(s => !s.pending_setup);
  // Text search by name or mobile
  if (staffSearch.trim()) {
    const q = staffSearch.trim().toLowerCase();
    filtered = filtered.filter(s => (s.name || "").toLowerCase().includes(q) || (s.mobile || "").includes(q));
  }

  const sort = useSort("name");

  const totalActive = staff.filter(s => staffOverallStatus(s, statusRefMon) === "active").length;
  const totalInactive = staff.filter(s => staffOverallStatus(s, statusRefMon) !== "active").length;

  // Last month label
  const lmDate = new Date(NOW.getFullYear(), NOW.getMonth() - 1, 1);
  const lmLabel = lmDate.toLocaleString("default", { month: "long", year: "numeric" });

  const handleSave = async (e) => {
    e.preventDefault();
    if (!form.name || !form.branch_id) { confirm({ title: "Missing Fields", message: "Name and Branch are required.", confirmText: "OK", cancelText: "Close", type: "warning", onConfirm: () => {} }); return; }
    if (!form.join) { confirm({ title: "Joining Date Required", message: "Please select the joining date before saving.", confirmText: "OK", cancelText: "Close", type: "warning", onConfirm: () => {} }); return; }

    // Accountant adding a new staff member: auto-apply default salary of â‚¹15,000 (they cannot edit salary).
    // For edits, accountant must never change salary â€” preserve the existing value.
    let effectiveSalary = Number(form.salary) || 0;
    if (isAccountant) {
      if (editId) {
        const existing = staff.find(x => x.id === editId);
        effectiveSalary = Number(existing?.salary) || 0;
      } else {
        effectiveSalary = 15000;
      }
    }

    const payload = {
      name: form.name.trim(),
      branch_id: form.branch_id,
      role: form.role,
      mobile: form.mobile,
      gender: form.gender || null,
      salary: effectiveSalary,
      incentive_pct: Number(form.incentive_pct) || 10,
      target: Number(form.target) || 50000,
      join: form.join || null,
      exit_date: form.exit_date || null,
    };

    // Mark accountant-added new staff as pending admin setup; admin clears it on save
    if (isAccountant && !editId) {
      payload.pending_setup = true;
      payload.added_by_role = "accountant";
    }
    if (isAdmin && editId) {
      payload.pending_setup = false;
    }
    // Auto-capture the increment date on the staff record when an admin applies
    // an increment, so the date is stamped without a manual field.
    const incAmt = Number(increment) || 0;
    const incEffectiveDate = incDate || new Date().toISOString().split("T")[0];
    if (editId && isAdmin && incAmt > 0) {
      payload.last_increment_date = incEffectiveDate;
      payload.last_increment_amount = incAmt;
    }
    try {
      if (editId) {
        const existing = staff.find(x => x.id === editId);
        await updateDoc(doc(db, "staff", editId), payload);
        // Log salary change if salary was modified
        if (existing && Number(existing.salary) !== Number(payload.salary)) {
          // If this is the admin's first setup of an accountant-added staff, backdate the
          // effective date to the joining date so salary calculations start from day 1.
          const isInitialAdminSetup = isAdmin && existing.pending_setup;
          const effectiveFrom = isInitialAdminSetup
            ? (payload.join || existing.join || new Date().toISOString().split("T")[0])
            : incEffectiveDate;
          // Fire-and-forget: the salary-history log must not hold up the save/modal.
          addDoc(collection(db, "salary_history"), {
            staff_id: editId,
            staff_name: payload.name,
            old_salary: isInitialAdminSetup ? 0 : (Number(existing.salary) || 0),
            salary: Number(payload.salary) || 0,
            effective_from: effectiveFrom,
            changed_by: currentUser?.name || "admin",
            changed_at: new Date().toISOString(),
            // Firestore rejects `undefined` — only include note when there's one.
            note: isInitialAdminSetup ? "Initial salary set by admin (backdated to joining date)" : null,
          }).catch((err) => console.error("salary_history log failed:", err));
        }
      } else {
        await addDoc(collection(db, "staff"), payload);
      }
      const wasEdit = !!editId;
      const savedName = payload.name;
      setShowForm(false);
      setEditId(null);
      setForm({ name: "", branch_id: "", role: "", mobile: "", gender: "", salary: "", incentive_pct: "10", target: "", join: "", exit_date: "" });
      toast({ title: wasEdit ? "Record Updated" : "Employee Added", message: `${savedName} has been ${wasEdit ? 'updated' : 'added'} successfully.`, type: "success" });
    } catch (err) {
      confirm({ title: "Save Failed", message: err.message, confirmText: "OK", cancelText: "Close", type: "danger", onConfirm: () => {} });
    }
  };

  // Mark an employee off for a date range → one approved leave doc per day
  // (the existing per-day model), so attendance + pro-rata salary update.
  const applyLeaveRange = async () => {
    const emp = staff.find(s => s.id === (leaveForm.emp || editId));
    if (!emp) { confirm({ title: "No Employee", message: "Open an employee's record to mark their off period.", confirmText: "OK", cancelText: "Close", type: "warning", onConfirm: () => {} }); return; }
    if (!leaveForm.from || !leaveForm.to) { confirm({ title: "Dates Required", message: "Select both From and To dates for the off period.", confirmText: "OK", cancelText: "Close", type: "warning", onConfirm: () => {} }); return; }
    if (leaveForm.to < leaveForm.from) { confirm({ title: "Invalid Range", message: "The To date is before the From date.", confirmText: "OK", cancelText: "Close", type: "warning", onConfirm: () => {} }); return; }

    // Build YYYY-MM-DD for each day in the inclusive range, using local parts
    // (avoids a UTC off-by-one).
    const [fy, fm, fd] = leaveForm.from.split("-").map(Number);
    const [ty, tm, td] = leaveForm.to.split("-").map(Number);
    const dates = [];
    for (let d = new Date(fy, fm - 1, fd); d <= new Date(ty, tm - 1, td); d.setDate(d.getDate() + 1)) {
      dates.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
    }
    const already = new Set(leaves.filter(l => l.staff_id === emp.id).map(l => l.date));
    const toAdd = dates.filter(dt => !already.has(dt));
    if (!toAdd.length) { confirm({ title: "Already Recorded", message: `${emp.name} already has leave on every day in that range.`, confirmText: "OK", cancelText: "Close", type: "warning", onConfirm: () => {} }); return; }

    try {
      await Promise.all(toAdd.map(dt => addDoc(collection(db, "leaves"), {
        staff_id: emp.id,
        staff_name: emp.name,
        date: dt,
        days: 1,
        type: leaveForm.type || "Paid",
        reason: leaveForm.reason || "Off period",
        status: "approved",
        created_by: currentUser?.name || "admin",
        created_at: new Date().toISOString(),
        source: "staff_modal",
      })));
      toast({ title: "Leave Recorded", message: `${emp.name}: ${toAdd.length} day(s) marked off (${leaveForm.type}).`, type: "success" });
      setLeaveForm(f => ({ ...f, from: "", to: "", reason: "" }));
    } catch (err) {
      confirm({ title: "Save Failed", message: err.message, confirmText: "OK", cancelText: "Close", type: "danger", onConfirm: () => {} });
    }
  };

  const handleEdit = (s) => {
    setForm({
      name: s.name || "", branch_id: s.branch_id || "", role: s.role || "", mobile: s.mobile || "", gender: s.gender || "",
      salary: s.salary || "", incentive_pct: s.incentive_pct ?? 10, target: s.target || "",
      join: s.join || "", exit_date: s.exit_date || "",
    });
    setEditId(s.id);
    setIncrement("");
    setIncDate(s.last_increment_date || "");
    setLeaveForm({ emp: s.id, from: "", to: "", type: "Paid", reason: "" });
    setShowForm(true);
  };

  const handleDelete = (sid) => {
    const s = staff.find(x => x.id === sid);
    confirm({
      title: "Delete Employee",
      message: `<strong>${s?.name || 'this employee'}</strong>, are you sure you want to permanently delete this record? This action cannot be undone.`,
      confirmText: "Yes, Delete",
      cancelText: "No, Keep",
      type: "danger",
      onConfirm: async () => {
        try { await deleteDoc(doc(db, "staff", sid)); toast({ title: "Deleted", message: `${s?.name || 'Employee'} has been removed.`, type: "success" }); }
        catch (err) { confirm({ title: "Error", message: err.message, confirmText: "OK", type: "warning", onConfirm: () => {} }); }
      }
    });
  };

  const handleToggleStatus = (s, checked) => {
    const dateVal = new Date().toISOString().slice(0, 10);
    setPendingStatus(prev => ({ ...prev, [s.id]: { open: true, date: dateVal, goingActive: checked } }));
  };

  const confirmStatusChange = async (sid) => {
    const pending = pendingStatus[sid];
    if (!pending) return;
    try {
      const s = staff.find(x => x.id === sid);
      const update = pending.goingActive ? { exit_date: null } : { exit_date: pending.date };
      await updateDoc(doc(db, "staff", sid), update);
      // Non-blocking log
      addDoc(collection(db, "staff_status_log"), {
        staff_id: sid,
        staff_name: s?.name,
        date: pending.date,
        action: pending.goingActive ? "activated" : "deactivated",
        by: currentUser?.name || "user",
        at: new Date().toISOString(),
      }).catch(() => {});
      toast({ title: pending.goingActive ? "Activated" : "Deactivated", message: `${s?.name} has been ${pending.goingActive ? 'activated' : 'deactivated'}.`, type: pending.goingActive ? "success" : "warning" });
    } catch (err) { confirm({ title: "Error", message: err.message, confirmText: "OK", cancelText: "Close", type: "danger", onConfirm: () => {} }); }
    setPendingStatus(prev => { const n = { ...prev }; delete n[sid]; return n; });
  };

  // Active transfer for a staff member = status 'active' and today within start..end (or no end)
  const todayStr = new Date().toISOString().slice(0, 10);
  const getActiveTransfer = (sid) => transfers.find(t =>
    t.staff_id === sid && t.status === "active" &&
    (!t.start_date || t.start_date <= todayStr) &&
    (!t.end_date || t.end_date >= todayStr)
  );

  const openTransfer = (s) => {
    setTransferForm({ to_branch_id: "", start_date: todayStr, end_date: "", reason: "" });
    setTransferModal(s);
  };

  const handleSaveTransfer = async (e) => {
    e.preventDefault();
    if (!transferModal) return;
    if (!transferForm.to_branch_id) { confirm({ title: "Missing Destination", message: "Please select the branch to transfer to.", confirmText: "OK", cancelText: "Close", type: "warning", onConfirm: () => {} }); return; }
    if (transferForm.to_branch_id === transferModal.branch_id) { confirm({ title: "Same Branch", message: "Destination must differ from current branch.", confirmText: "OK", cancelText: "Close", type: "warning", onConfirm: () => {} }); return; }
    if (!transferForm.start_date) { confirm({ title: "Start Date Required", message: "Please select a start date.", confirmText: "OK", cancelText: "Close", type: "warning", onConfirm: () => {} }); return; }
    if (transferForm.end_date && transferForm.end_date < transferForm.start_date) { confirm({ title: "Invalid Date Range", message: "End date cannot be before start date.", confirmText: "OK", cancelText: "Close", type: "warning", onConfirm: () => {} }); return; }

    const toBranch = branches.find(b => b.id === transferForm.to_branch_id);
    try {
      // End any active transfer before creating a new one
      const existingTransfer = getActiveTransfer(transferModal.id);
      if (existingTransfer) {
        await updateDoc(doc(db, "staff_transfers", existingTransfer.id), {
          status: "completed",
          end_date: todayStr,
          ended_by: currentUser?.name || "user",
          ended_at: new Date().toISOString(),
        });
      }
      await addDoc(collection(db, "staff_transfers"), {
        staff_id: transferModal.id,
        staff_name: transferModal.name,
        from_branch_id: transferModal.branch_id || null,
        from_branch_name: branches.find(b => b.id === transferModal.branch_id)?.name || null,
        to_branch_id: transferForm.to_branch_id,
        to_branch_name: toBranch?.name || null,
        start_date: transferForm.start_date,
        end_date: transferForm.end_date || null,
        reason: transferForm.reason.trim() || null,
        status: "active",
        created_by: currentUser?.name || "user",
        created_at: new Date().toISOString(),
      });
      toast({ title: "Transfer Created", message: `${transferModal.name} â†’ ${toBranch?.name}${transferForm.end_date ? ` until ${transferForm.end_date}` : ""}.`, type: "success" });
      setTransferModal(null);
    } catch (err) {
      confirm({ title: "Transfer Failed", message: err.message, confirmText: "OK", cancelText: "Close", type: "danger", onConfirm: () => {} });
    }
  };

  const handleEndTransfer = (t) => {
    confirm({
      title: "Return Staff to Home Branch",
      message: `Return <strong>${t.staff_name}</strong> to <strong>${t.from_branch_name || "home branch"}</strong>? This will end the current transfer today.`,
      confirmText: "Yes, Return",
      cancelText: "Cancel",
      type: "warning",
      onConfirm: async () => {
        try {
          await updateDoc(doc(db, "staff_transfers", t.id), {
            status: "completed",
            end_date: todayStr,
            ended_by: currentUser?.name || "user",
            ended_at: new Date().toISOString(),
          });
          toast({ title: "Transfer Ended", message: `${t.staff_name} returned to ${t.from_branch_name || "home branch"}.`, type: "success" });
        } catch (err) {
          confirm({ title: "Error", message: err.message, confirmText: "OK", cancelText: "Close", type: "danger", onConfirm: () => {} });
        }
      },
    });
  };

  if (loading) return <VLoader fullscreen label="Loading Staff" />;

  // Yearly salary helper â€” sum pro-rata across all months (honors approved leaves)
  const yearlyStaffSalary = (s) => {
    if (filterMode !== 'year') return proRataSalary(s, filterPrefix, branches, salaryHistory, staff, globalSettings, leaves, entries);
    const limit = filterYear === NOW.getFullYear() ? NOW.getMonth() + 1 : 12;
    let total = 0;
    for (let m = 1; m <= limit; m++) total += proRataSalary(s, `${filterYear}-${String(m).padStart(2,'0')}`, branches, salaryHistory, staff, globalSettings, leaves, entries);
    return total;
  };

  // Totals
  const totalTarget = filtered.reduce((s, x) => s + ((x.target || 0) * (filterMode === 'year' ? (filterYear === NOW.getFullYear() ? NOW.getMonth() + 1 : 12) : 1)), 0);
  const totalAchieved = filtered.reduce((s, x) => s + staffBillingInPeriod(x.id, entries, filterPrefix, filterMode, filterYear), 0);
  const totalSalary = filtered.reduce((s, x) => s + yearlyStaffSalary(x), 0);

  return (
    <div>
      {/* Page Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 20, flexWrap: "wrap", gap: 12 }}>
        <div className="page-title" style={{ fontSize: 24, fontWeight: 800, color: "var(--gold)", letterSpacing: 1, textTransform: "capitalize" }}>Staff</div>
        <button onClick={() => { location.reload(); }} className="refresh-btn" style={{ width: 36, height: 36, borderRadius: "50%", background: "var(--bg3)", border: "1px solid var(--border2)", color: "var(--text2)", cursor: "pointer", fontSize: 16 }}>â†»</button>
      </div>

      {/* Period Widget */}
      <PeriodWidget filterMode={filterMode} setFilterMode={setFilterMode} filterYear={filterYear} setFilterYear={setFilterYear} filterMonth={filterMonth} setFilterMonth={setFilterMonth} />

      {/* Summary Metrics */}
      <div style={{ display: "flex", gap: 16, marginBottom: 24, flexWrap: "wrap" }}>
        <StatCard label="Total Staff" value={filtered.length} subtext={`${totalActive} Active / ${totalInactive} Inactive`} icon={<Icon name="log" size={24} />} color="blue" />
        <StatCard label={filterMode === 'year' ? "Yearly Billing" : "Monthly Billing"} value={INR(totalAchieved)} subtext={`Target: ${INR(totalTarget)}`} icon={<Icon name="check" size={24} />} trend={`${Math.round((totalAchieved / (totalTarget || 1)) * 100)}% of goal`} color="green" />
        {!isAccountant && <StatCard label={filterMode === 'year' ? "Est. Yearly Payroll" : "Est. Payroll"} value={INR(totalSalary)} subtext="Pro-rata basis" icon={<Icon name="plus" size={24} />} color="gold" />}
      </div>

      {/* Filters & Controls */}
      <div style={{ background: "rgba(255,255,255,0.02)", border: "1px solid var(--border)", borderRadius: 16, padding: 12, marginBottom: 16, display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <div style={{ position: "relative", minWidth: 200 }}>
          <input type="text" placeholder="Search staff name or mobileâ€¦" value={staffSearch} onChange={e => setStaffSearch(e.target.value)}
            style={{ padding: "8px 12px 8px 32px", border: "1px solid var(--border2)", borderRadius: 10, fontSize: 13, background: "var(--bg3)", color: "var(--text)", width: "100%", outline: "none" }} />
          <span style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--text3)", fontSize: 14, pointerEvents: "none" }}>ðŸ”</span>
        </div>
        <BranchSelect value={branchFilter} onChange={setBranchFilter} branches={branches} placeholder="All Branches" />

        <div style={{ display: "inline-flex", background: "var(--bg3)", border: "1.5px solid var(--border2)", borderRadius: 12, padding: 3, gap: 2 }}>
          {[["all", "All"], ["active", "Active"], ["inactive", "Inactive"]].map(([val, label]) => (
            <button key={val} onClick={() => setStatusFilter(val)}
              style={{ padding: "6px 16px", fontSize: 11, fontWeight: 700, color: statusFilter === val ? "#000" : "var(--text3)", background: statusFilter === val ? (val === "active" ? "var(--green)" : val === "inactive" ? "var(--red)" : "var(--accent)") : "transparent", border: "none", borderRadius: 9, cursor: "pointer", transition: "all 0.2s", textTransform: "uppercase" }}>
              {label}
            </button>
          ))}
        </div>

        {/* Branch-type filter â€” filters by the staff's branch.type (mens / unisex) */}
        <div style={{ display: "inline-flex", background: "var(--bg3)", border: "1.5px solid var(--border2)", borderRadius: 12, padding: 3, gap: 2 }}>
          {[["all", "All"], ["mens", "Mens"], ["unisex", "Unisex"]].map(([val, label]) => (
            <button key={val} onClick={() => setBranchTypeFilter(val)}
              style={{ padding: "6px 16px", fontSize: 11, fontWeight: 700, color: branchTypeFilter === val ? "#000" : "var(--text3)", background: branchTypeFilter === val ? "var(--accent)" : "transparent", border: "none", borderRadius: 9, cursor: "pointer", transition: "all 0.2s", textTransform: "uppercase" }}>
              {label}
            </button>
          ))}
        </div>

        {/* Attendance shape filter â€” full month / partial still active / partial exited */}
        <div style={{ display: "inline-flex", background: "var(--bg3)", border: "1.5px solid var(--border2)", borderRadius: 12, padding: 3, gap: 2 }} title="Attendance pattern in the selected period">
          {[
            ["all", "All", "var(--accent)"],
            ["whole", "Whole Month", "var(--green)"],
            ["partial-on", "Partial Â· Active", "var(--blue, #60a5fa)"],
            ["partial-off", "Partial Â· Exited", "var(--orange)"],
          ].map(([val, label, color]) => (
            <button key={val} onClick={() => setAttendanceFilter(val)}
              style={{ padding: "6px 14px", fontSize: 11, fontWeight: 700, color: attendanceFilter === val ? "#000" : "var(--text3)", background: attendanceFilter === val ? color : "transparent", border: "none", borderRadius: 9, cursor: "pointer", transition: "all 0.2s", textTransform: "uppercase", letterSpacing: 0.4 }}>
              {label}
            </button>
          ))}
        </div>

        <div style={{ marginLeft: "auto", display: "flex", gap: 12 }}>
          {canEdit && (
            <button onClick={() => { setShowForm(true); setEditId(null); setForm({ name: "", branch_id: "", role: "", mobile: "", gender: "", salary: "", incentive_pct: "10", target: "", join: new Date().toISOString().split("T")[0], exit_date: "" }); }}
              style={{ padding: "8px 20px", fontSize: 13, borderRadius: 10, background: "var(--accent)", color: "#000", border: "none", cursor: "pointer", fontWeight: 800, display: "flex", alignItems: "center", gap: 8, boxShadow: "var(--accent-glow)" }}>
              <Icon name="plus" size={16} /> Add Staff Member
            </button>
          )}
        </div>
      </div>

      <Modal isOpen={showForm} onClose={() => setShowForm(false)} title={editId ? "Edit Staff Details" : "Register New Staff"}>
        {!isAdmin && <div style={{ fontSize: 11, color: "var(--red)", marginBottom: 16 }}>âš ï¸ Salary & Incentive % require Admin.</div>}
        <form onSubmit={handleSave} style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <SectionLabel>Identity</SectionLabel>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <label style={{ fontSize: 12, color: "var(--text2)", fontWeight: 700, textTransform: "capitalize", letterSpacing: 1 }}>Full Name</label>
            <Combobox
              value={form.name}
              onChange={(v) => setForm({ ...form, name: v })}
              options={staff.map(s => ({ value: s.id, label: s.name }))}
              placeholder="Type or pick a name…"
              ariaLabel="Staff full name"
            />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, justifyContent: "flex-end" }}>
              <label style={{ fontSize: 12, color: "var(--text2)", fontWeight: 700, textTransform: "capitalize", letterSpacing: 1 }}>Branch</label>
              <BranchSelect value={form.branch_id} onChange={(v) => setForm({ ...form, branch_id: v })} branches={branches} placeholder="Select..." allowEmpty={false} minWidth={0} />
            </div>
            <FormField label="Role">
              <SearchSelect
                value={form.role}
                onChange={(v) => setForm({ ...form, role: v })}
                options={ROLES.map(r => ({ value: r, label: r }))}
                placeholder="Select..."
                minWidth={0}
              />
            </FormField>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
            <FormField label="Mobile Number"><input value={form.mobile} onChange={e => setForm({ ...form, mobile: e.target.value })} placeholder="9999999999" /></FormField>
            <FormField label="Gender">
              <div style={{ display: "flex", gap: 8 }}>
                {[["male", "Male"], ["female", "Female"]].map(([val, lbl]) => {
                  const on = form.gender === val;
                  return (
                    <button key={val} type="button" onClick={() => setForm({ ...form, gender: on ? "" : val })}
                      style={{ flex: 1, padding: "10px 12px", borderRadius: 10, border: `1px solid ${on ? "var(--accent)" : "var(--border)"}`, background: on ? "rgba(var(--accent-rgb),0.12)" : "var(--bg3)", color: on ? "var(--accent)" : "var(--text2)", fontSize: 12, fontWeight: 700, cursor: "pointer", letterSpacing: 0.3 }}>
                      {lbl}
                    </button>
                  );
                })}
              </div>
            </FormField>
          </div>

          {isAdmin && (
            <>
              <SectionLabel>Compensation</SectionLabel>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                <FormField label="Monthly Salary (â‚¹)"><input type="number" value={form.salary} onChange={e => { setForm({ ...form, salary: e.target.value }); setIncrement(""); }} placeholder="30000" /></FormField>
                <FormField label="Incentive %"><input type="number" value={form.incentive_pct} onChange={e => setForm({ ...form, incentive_pct: e.target.value })} placeholder="10" /></FormField>
              </div>
              {editId && (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, alignItems: "start" }}>
                  <FormField label="Increment Amount (â‚¹)">
                    <input type="number" value={increment} placeholder="e.g. 2000" onChange={e => {
                      const inc = e.target.value;
                      setIncrement(inc);
                      if (inc) {
                        const existing = staff.find(x => x.id === editId);
                        const base = Number(existing?.salary) || 0;
                        setForm(f => ({ ...f, salary: String(base + Number(inc)) }));
                        setIncDate(prev => prev || new Date().toISOString().split("T")[0]); // default today, still editable
                      }
                    }} />
                  </FormField>
                  <div>
                    <FormField label="Increment Date">
                      <input
                        type="date"
                        value={incDate}
                        onChange={e => setIncDate(e.target.value)}
                      />
                    </FormField>
                    {increment && Number(increment) ? (
                      <div style={{ fontSize: 12, color: "var(--text3)", marginTop: 6 }}>
                        New Salary: <strong style={{ color: "var(--green)" }}>{INR(Number(form.salary))}</strong> · effective {incDate ? new Date(incDate).toLocaleDateString("en-GB") : "today"}
                      </div>
                    ) : null}
                  </div>
                </div>
              )}
            </>
          )}
          
          <SectionLabel>Target &amp; Dates</SectionLabel>
          <FormField label="Monthly Billing Target (â‚¹)"><input type="number" value={form.target} onChange={e => setForm({ ...form, target: e.target.value })} placeholder="60000" /></FormField>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
            <FormField label="Joining Date *"><input type="date" required value={form.join} onChange={e => setForm({ ...form, join: e.target.value })} /></FormField>
            <FormField label="Exit Date (Opt)"><input type="date" value={form.exit_date} onChange={e => setForm({ ...form, exit_date: e.target.value })} /></FormField>
          </div>

          {editId && canEdit && (
            <div style={{ border: "1px solid var(--border)", borderRadius: 12, padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: "var(--text2)", letterSpacing: 0.5 }}>Leave / Off Period <span style={{ fontWeight: 600, color: "var(--text3)" }}>· {form.name || "this employee"}</span></div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                <FormField label="From"><input type="date" value={leaveForm.from} onChange={e => setLeaveForm(f => ({ ...f, from: e.target.value }))} /></FormField>
                <FormField label="To"><input type="date" value={leaveForm.to} onChange={e => setLeaveForm(f => ({ ...f, to: e.target.value }))} /></FormField>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                <FormField label="Type">
                  <SearchSelect
                    value={leaveForm.type}
                    onChange={v => setLeaveForm(f => ({ ...f, type: v || "Paid" }))}
                    options={[{ value: "Paid", label: "Paid" }, { value: "Unpaid", label: "Unpaid" }]}
                    allowEmpty={false}
                    ariaLabel="Leave type"
                  />
                </FormField>
                <FormField label="Reason"><input type="text" value={leaveForm.reason} placeholder="optional" onChange={e => setLeaveForm(f => ({ ...f, reason: e.target.value }))} /></FormField>
              </div>
              <button type="button" onClick={applyLeaveRange} style={{ padding: "12px", borderRadius: 10, background: "var(--bg3)", color: "var(--text)", border: "1px solid var(--accent)", fontWeight: 700, cursor: "pointer" }}>Mark Off / Apply Leave</button>
            </div>
          )}

          <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
            <button type="submit" style={{ flex: 1, padding: "14px", borderRadius: 12, background: "var(--accent)", color: "#000", border: "none", fontWeight: 800, cursor: "pointer" }}>Save Employee</button>
            <button type="button" onClick={() => setShowForm(false)} style={{ padding: "14px 24px", borderRadius: 12, background: "var(--bg3)", color: "var(--text2)", border: "1px solid var(--border)", cursor: "pointer", fontWeight: 600 }}>Cancel</button>
          </div>
        </form>
      </Modal>

      {/* Status Confirmation Modal */}
      {Object.keys(pendingStatus).length > 0 && (() => {
        const sid = Object.keys(pendingStatus)[0];
        const pending = pendingStatus[sid];
        const s = staff.find(x => x.id === sid);
        return (
          <Modal isOpen={true} onClose={() => setPendingStatus({})} title="Change Employee Status">
            <div style={{ fontSize: 13, color: "var(--text2)", marginBottom: 20 }}>
              You are changing the status for <strong>{s?.name}</strong> to <strong>{pending.goingActive ? "Active" : "Inactive"}</strong>.
              Please select the effective date for this change.
            </div>
            <FormField label="Effective Date">
              <input type="date" value={pending.date} onChange={e => setPendingStatus({ [sid]: { ...pending, date: e.target.value } })} />
            </FormField>
            <div style={{ display: "flex", gap: 12, marginTop: 24 }}>
              <button onClick={() => confirmStatusChange(sid)} style={{ flex: 1, padding: "14px", borderRadius: 12, background: pending.goingActive ? "var(--green)" : "var(--red)", color: "#fff", border: "none", fontWeight: 800, cursor: "pointer" }}>
                Confirm {pending.goingActive ? "Activation" : "Deactivation"}
              </button>
              <button onClick={() => setPendingStatus({})} style={{ padding: "14px 24px", borderRadius: 12, background: "var(--bg3)", color: "var(--text2)", border: "1px solid var(--border)", cursor: "pointer", fontWeight: 600 }}>Cancel</button>
            </div>
          </Modal>
        );
      })()}

      {/* Attendance Calendar Modal — shared component (per-staff, per-month) */}
      <AttendanceCalendarModal target={attendanceModal} onClose={() => setAttendanceModal(null)} entries={entries} leaves={leaves} branches={branches} canEdit={canEdit} currentUser={currentUser} />

      {/* Transfer Modal */}
      <Modal isOpen={!!transferModal} onClose={() => setTransferModal(null)} title={`Transfer Staff â€” ${transferModal?.name || ''}`}>
        {transferModal && (
          <form onSubmit={handleSaveTransfer} style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            <div style={{ background: "var(--bg4)", padding: 12, borderRadius: 10, fontSize: 12, color: "var(--text2)" }}>
              Temporarily reassigning <strong>{transferModal.name}</strong> from{" "}
              <strong>{branches.find(b => b.id === transferModal.branch_id)?.name || "â€”"}</strong>.
              This does not change their home branch.
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, justifyContent: "flex-end" }}>
              <label style={{ fontSize: 12, color: "var(--text2)", fontWeight: 700, textTransform: "capitalize", letterSpacing: 1 }}>Transfer To Branch</label>
              <BranchSelect
                value={transferForm.to_branch_id}
                onChange={(v) => setTransferForm({ ...transferForm, to_branch_id: v })}
                branches={branches.filter(b => b.id !== transferModal.branch_id)}
                placeholder="Select..."
                allowEmpty={false}
                minWidth={0}
              />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
              <FormField label="Start Date *">
                <input type="date" required value={transferForm.start_date} onChange={e => setTransferForm({ ...transferForm, start_date: e.target.value })} />
              </FormField>
              <FormField label="End Date (Opt)">
                <input type="date" value={transferForm.end_date} onChange={e => setTransferForm({ ...transferForm, end_date: e.target.value })} />
              </FormField>
            </div>
            <FormField label="Reason">
              <input value={transferForm.reason} onChange={e => setTransferForm({ ...transferForm, reason: e.target.value })} placeholder="e.g. Covering staff shortage at destination branch" />
            </FormField>
            <div style={{ display: "flex", gap: 12, marginTop: 12 }}>
              <button type="submit" style={{ flex: 1, padding: "14px", borderRadius: 12, background: "var(--accent)", color: "#000", border: "none", fontWeight: 800, cursor: "pointer" }}>Confirm Transfer</button>
              <button type="button" onClick={() => setTransferModal(null)} style={{ padding: "14px 24px", borderRadius: 12, background: "var(--bg3)", color: "var(--text2)", border: "1px solid var(--border)", cursor: "pointer", fontWeight: 600 }}>Cancel</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Pending Setup Table (admin only) */}
      {isAdmin && (() => {
        const pending = staff.filter(s => s.pending_setup);
        if (pending.length === 0) return null;
        return (
          <div style={{ marginBottom: 20 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
              <span style={{ padding: "4px 10px", borderRadius: 999, background: "rgba(251,146,60,0.15)", color: "var(--orange)", fontSize: 10, fontWeight: 900, textTransform: "uppercase", letterSpacing: 1 }}>Action Needed</span>
              <h4 style={{ fontSize: 14, fontWeight: 800, color: "var(--orange)", margin: 0 }}>Pending Setup â€” {pending.length} new staff added by accountant</h4>
            </div>
            <Card style={{ border: "1px solid rgba(251,146,60,0.35)" }}>
              <table style={{ width: "100%", borderCollapse: "separate", borderSpacing: 0, fontSize: 13 }}>
                <thead>
                  <tr>
                    <TH>Name</TH><TH>Branch</TH><TH>Role</TH><TH>Mobile</TH><TH>Joined</TH>
                    <TH right>Default Salary</TH><TH right>Default Inc %</TH><TH right sticky>Action</TH>
                  </tr>
                </thead>
                <tbody>
                  {pending.map(s => {
                    const b = branches.find(x => x.id === s.branch_id);
                    return (
                      <tr key={s.id} style={{ background: "rgba(251,146,60,0.03)" }}>
                        <TD style={{ fontWeight: 700 }}>{toTitleCase(s.name)}</TD>
                        <TD>{b?.name || "â€”"}</TD>
                        <TD>{s.role || "â€”"}</TD>
                        <TD style={{ color: "var(--text3)" }}>{s.mobile || "â€”"}</TD>
                        <TD style={{ color: "var(--text3)" }}>{s.join || "â€”"}</TD>
                        <TD right style={{ color: "var(--orange)", fontWeight: 700 }}>{INR(s.salary || 0)}</TD>
                        <TD right style={{ color: "var(--orange)", fontWeight: 700 }}>{s.incentive_pct || 10}%</TD>
                        <TD sticky right>
                          <div style={{ display: "inline-flex", gap: 6, justifyContent: "flex-end" }}>
                            <button onClick={() => handleEdit(s)}
                              title="Open the staff form to fill in the missing fields and accept this entry"
                              style={{ padding: "6px 14px", borderRadius: 8, background: "linear-gradient(135deg,var(--accent),var(--gold2))", color: "#000", border: "none", fontWeight: 800, fontSize: 11, textTransform: "uppercase", letterSpacing: 0.5, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 6 }}>
                              <Icon name="edit" size={12} /> Setup Now
                            </button>
                            <button
                              onClick={() => confirm({
                                title: "Reject Staff Entry",
                                message: `Reject <strong>${toTitleCase(s.name)}</strong> added by the accountant? The record will be deleted and the accountant will need to re-add the employee.`,
                                confirmText: "Reject & Delete",
                                cancelText: "Keep",
                                type: "danger",
                                onConfirm: async () => {
                                  try {
                                    await deleteDoc(doc(db, "staff", s.id));
                                    toast({ title: "Rejected", message: `${toTitleCase(s.name)} removed.`, type: "warning" });
                                  } catch (err) {
                                    confirm({ title: "Error", message: err.message, confirmText: "OK", type: "danger", onConfirm: () => {} });
                                  }
                                },
                              })}
                              title="Delete this pending staff entry â€” accountant will need to re-add"
                              style={{ padding: "6px 14px", borderRadius: 8, background: "rgba(248,113,113,0.1)", color: "var(--red)", border: "1px solid rgba(248,113,113,0.4)", fontWeight: 800, fontSize: 11, textTransform: "uppercase", letterSpacing: 0.5, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 6 }}>
                              <Icon name="close" size={12} /> Reject
                            </button>
                          </div>
                        </TD>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </Card>
          </div>
        );
      })()}

      {/* Staff Table */}
      <Card>
        <table style={{ width: "100%", borderCollapse: "separate", borderSpacing: 0, fontSize: 13 }}>
          <thead>
            <tr style={{ background: "linear-gradient(135deg, var(--bg4) 0%, rgba(0,188,212,0.08) 50%, var(--bg4) 100%)" }}>
              {(() => { const hs = { fontWeight: 900, fontSize: 12, letterSpacing: 1.5, color: "var(--text2)" }; return (<>
              <TH style={hs} sort={sort} sortKey="name">Staff Identity</TH>
              <TH style={hs} sort={sort} sortKey="role">Role & Status</TH>
              <TH style={hs} sort={sort} sortKey="goal">Goal Progress</TH>
              {!isAccountant && <TH right style={hs} sort={sort} sortKey="incentive">Incentive %</TH>}
              {!isAccountant && <TH right style={hs} sort={sort} sortKey="salary">{filterMode === 'year' ? 'Yearly Salary' : 'Monthly Salary'}</TH>}
              {canEdit && <TH sticky style={{ ...hs, textAlign: "center" }}>Actions</TH>}
              </>); })()}
            </tr>
          </thead>
          <tbody>
            {sort.sortRows(filtered, {
              name:   s => (s.name || "").toLowerCase(),
              role:   s => (s.role || "").toLowerCase(),
              goal:   s => {
                const monthsInView = filterMode === 'year' ? (filterYear === NOW.getFullYear() ? NOW.getMonth() + 1 : 12) : 1;
                const tgt = (s.target || 50000) * monthsInView || 1;
                return staffBillingInPeriod(s.id, entries, filterPrefix, filterMode, filterYear) / tgt;
              },
              salary: s => yearlyStaffSalary(s),
              // Sort by the resolved effective rate (per-staff override â†’ branch-type
              // global â†’ 10% default) so the Incentive column groups consistently.
              incentive: s => {
                if (s.incentive_pct !== undefined && s.incentive_pct !== null && s.incentive_pct !== "") return Number(s.incentive_pct) || 0;
                const br = branches.find(x => x.id === s.branch_id);
                if (br && globalSettings) {
                  return br.type === "unisex"
                    ? Number(globalSettings.unisex_inc ?? 10) || 10
                    : Number(globalSettings.mens_inc ?? 10) || 10;
                }
                return 10;
              },
            }).map((s, i) => {
              const b = branches.find(x => x.id === s.branch_id);
              const ach = staffBillingInPeriod(s.id, entries, filterPrefix, filterMode, filterYear);
              const monthsInView = filterMode === 'year' ? (filterYear === NOW.getFullYear() ? NOW.getMonth() + 1 : 12) : 1;
              const tgt = (s.target || 50000) * monthsInView;
              const overall = staffOverallStatus(s, statusRefMon);
              const checkMon = filterMode === "month" ? filterPrefix : filterYear + "-" + String(NOW.getMonth() + 1).padStart(2, "0");
              // Cap to yesterday for display â€” current-month "22 working days" is misleading
              // when today's entry hasn't been captured yet. Payroll/targets still use the full-month view.
              const monthSt = staffStatusForMonth(s, checkMon, { capToYesterday: true });
              const sal = yearlyStaffSalary(s);
              const isPending = pendingStatus[s.id];
              const activeTransfer = getActiveTransfer(s.id);

              return (
                <tr key={s.id} style={{ opacity: overall === "inactive" ? 0.55 : 1, transition: "background 0.2s", background: i % 2 ? "rgba(255,255,255,0.018)" : "transparent" }}>
                  <TD>
                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                      <div style={{ width: 40, height: 40, borderRadius: 12, background: "var(--bg4)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16, fontWeight: 800, color: "var(--accent)", border: "1px solid var(--border)" }}>{(s.name || "?")[0].toUpperCase()}</div>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 14, display: "flex", alignItems: "center", gap: 7 }}>
                          <span title={overall === "active" ? "Active" : "Inactive"} style={{ width: 10, height: 10, borderRadius: "50%", background: overall === "active" ? "#4ade80" : "#f87171", flexShrink: 0, boxShadow: overall === "active" ? "0 0 6px rgba(74,222,128,0.5)" : "0 0 6px rgba(248,113,113,0.5)" }} />
                          {toTitleCase(s.name)}
                        </div>
                        <div style={{ fontSize: 11, color: "var(--text3)", display: "flex", alignItems: "center", gap: 5 }}>
                          <Icon name="log" size={10} /> {b?.name || "No Branch"} â€¢ {s.mobile || "No Mobile"}
                        </div>
                        {activeTransfer && (
                          <div style={{ marginTop: 4, display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 8px", borderRadius: 999, background: "rgba(96,165,250,0.12)", border: "1px solid rgba(96,165,250,0.3)", fontSize: 10, fontWeight: 700, color: "var(--blue, #60a5fa)" }}>
                            <span>â†ª Temp @ {activeTransfer.to_branch_name}</span>
                            {activeTransfer.end_date && <span style={{ opacity: 0.8 }}>until {activeTransfer.end_date}</span>}
                          </div>
                        )}
                      </div>
                    </div>
                  </TD>
                  <TD>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <Pill label={s.role || "Trainee"} color={s.role === 'Captain' ? 'purple' : 'blue'} />
                      </div>
                      {(monthSt.status === 'partial' || monthSt.status === 'active') && (
                        <span style={{ fontSize: 10, color: monthSt.status === 'partial' ? "var(--orange)" : "var(--text3)", fontWeight: 700 }}>
                          {monthSt.status === 'partial' ? "Partial Â· " : ""}{monthSt.daysWorked} working day{monthSt.daysWorked === 1 ? "" : "s"}{monthSt.toDate ? " Â· to date" : ""}
                        </span>
                      )}
                    </div>
                  </TD>
                  <TD style={{ minWidth: 200 }}>
                    <ProgressBar value={ach} max={tgt} label={`${INR(ach)} / ${INR(tgt)}`} color={ach >= tgt ? "green" : "accent"} />
                  </TD>
                  {!isAccountant && (() => {
                    // Resolve effective incentive rate with the same fallback chain
                    // as entry/page.js + computeIncentiveExpense, so what's shown
                    // here matches what actually gets applied at billing time.
                    let effectiveRate;
                    let source;
                    if (s.incentive_pct !== undefined && s.incentive_pct !== null && s.incentive_pct !== "") {
                      effectiveRate = Number(s.incentive_pct) || 0;
                      source = effectiveRate === 0 ? "explicit-zero" : "explicit";
                    } else if (b && globalSettings) {
                      effectiveRate = b.type === "unisex"
                        ? Number(globalSettings.unisex_inc ?? 10) || 10
                        : Number(globalSettings.mens_inc ?? 10) || 10;
                      source = "fallback";
                    } else {
                      effectiveRate = 10;
                      source = "default";
                    }
                    const color = source === "explicit-zero" ? "var(--red)"
                      : source === "explicit" ? "var(--accent)"
                      : "var(--orange)";
                    const note = source === "explicit-zero" ? "Set to 0 â€” no incentive earned"
                      : source === "explicit" ? "Set on staff profile"
                      : source === "fallback" ? `Falls back to ${b?.type === "unisex" ? "unisex" : "mens"} global rate`
                      : "Default â€” no branch type resolved";
                    return (
                      <TD right>
                        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 2 }} title={note}>
                          <div style={{ fontSize: 14, fontWeight: 800, color }}>{effectiveRate}%</div>
                          <div style={{ fontSize: 10, color: "var(--text3)", textTransform: "uppercase", letterSpacing: 0.5 }}>
                            {source === "explicit" ? "set" : source === "explicit-zero" ? "zero" : source === "fallback" ? "fallback" : "default"}
                          </div>
                        </div>
                      </TD>
                    );
                  })()}
                  {!isAccountant && (
                    <TD right>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, justifyContent: "flex-end" }}>
                        <div>
                          <div style={{ fontSize: 14, fontWeight: 800, color: "var(--accent)" }}>{INR(sal)}</div>
                          <div style={{ fontSize: 10, color: "var(--text3)" }}>{filterMode === 'year' ? 'Yearly payroll' : 'Pro-rata payroll'}</div>
                        </div>
                        {filterMode === 'year' && (
                          <button onClick={() => setMonthlyLogModal(s)} title="Monthly Breakdown"
                            style={{ padding: "4px 6px", borderRadius: 6, background: "var(--bg4)", border: "1px solid var(--border)", cursor: "pointer", display: "inline-flex", alignItems: "center" }}>
                            <Icon name="log" size={14} style={{ color: "var(--accent)" }} />
                          </button>
                        )}
                      </div>
                    </TD>
                  )}
                  {canEdit && (
                    <TD sticky>
                      {/* Uniform 32Ã—32 icon buttons â€” one flat row so every staff
                          line reads the same regardless of transfer state. */}
                      <div style={{ display: "flex", alignItems: "center", gap: 5, justifyContent: "flex-end", flexWrap: "nowrap" }}>
                        <IconBtn name="edit" onClick={() => handleEdit(s)} variant="secondary" title="Edit Staff" />
                        {(monthSt.status === 'partial' || monthSt.status === 'active') && (
                          <button type="button"
                            onClick={() => setAttendanceModal({ staff: s, month: filterMode === "month" ? filterPrefix : `${filterYear}-${String(NOW.getMonth() + 1).padStart(2, "0")}` })}
                            title="Attendance calendar"
                            style={{ width: 32, height: 32, borderRadius: 10, background: "rgba(var(--accent-rgb),0.1)", border: "1px solid rgba(var(--accent-rgb),0.35)", color: "var(--accent)", cursor: "pointer", fontSize: 14, lineHeight: 1, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>ðŸ“…</button>
                        )}
                        {!isAccountant && <IconBtn name="log" onClick={() => setHistoryModal(s)} variant="secondary" title="History Log" />}
                        {overall === 'active' && (
                          <button onClick={() => openTransfer(s)} title={activeTransfer ? `On transfer @ ${activeTransfer.to_branch_name}` : "Transfer to another branch"}
                            style={{ width: 32, height: 32, borderRadius: 10, background: "rgba(96,165,250,0.12)", border: `1px solid rgba(96,165,250,${activeTransfer ? 0.6 : 0.3})`, color: "var(--blue, #60a5fa)", fontSize: 15, fontWeight: 800, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>â†ª</button>
                        )}
                        {overall === 'active' && activeTransfer && (
                          <button onClick={() => handleEndTransfer(activeTransfer)} title="Return to home branch"
                            style={{ width: 32, height: 32, borderRadius: 10, background: "var(--green-bg)", border: "1px solid rgba(74,222,128,0.3)", color: "var(--green)", fontSize: 15, fontWeight: 800, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>â†©</button>
                        )}
                        <IconBtn name={overall === 'active' ? 'close' : 'check'} onClick={() => handleToggleStatus(s, !(overall === 'active'))} variant={overall === 'active' ? 'danger' : 'success'} title={overall === 'active' ? "Mark as Exited" : "Activate"} />
                        {!isAccountant && <IconBtn name="del" onClick={() => handleDelete(s.id)} variant="danger" title="Delete" />}
                      </div>
                    </TD>
                  )}
                </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr><td colSpan={13} style={{ textAlign: "center", padding: 24, color: "var(--text3)" }}>No staff found for this filter</td></tr>
            )}
          </tbody>
          <tfoot>
            <tr style={{ background: "var(--bg3)", fontWeight: 800, color: "var(--accent)", borderTop: "2px solid var(--border2)" }}>
              <td colSpan={2} style={{ padding: "16px 20px" }}>NETWORK TOTALS ({filtered.length} staff)</td>
              <td style={{ padding: "16px 20px" }}>
                <ProgressBar value={totalAchieved} max={totalTarget} label={`${INR(totalAchieved)} / ${INR(totalTarget)}`} color="accent" />
              </td>
              {!isAccountant && <td style={{ padding: "16px 20px", textAlign: "right", fontSize: 18 }}>{INR(totalSalary)}</td>}
              {canEdit && <td style={{ position: "sticky", right: 0, background: "var(--bg3)" }}></td>}
            </tr>
          </tfoot>
        </table>
      </Card>

      {/* Employee History Log Modal */}
      <Modal isOpen={!!historyModal} onClose={() => setHistoryModal(null)} title={`Employee Log â€” ${historyModal?.name || ''}`} width={620}>
        {historyModal && (() => {
          const sHist = salaryHistory.filter(h => h.staff_id === historyModal.id);
          const sLog = statusLog.filter(l => l.staff_id === historyModal.id);
          const sTransfers = transfers.filter(t => t.staff_id === historyModal.id);
          const b = branches.find(x => x.id === historyModal.branch_id);
          // Merge all events into a single timeline
          const timeline = [
            ...sHist.map(h => ({
              date: h.effective_from,
              type: 'salary',
              action: 'Salary Changed',
              details: `${INR(h.old_salary || 0)} â†’ ${INR(h.salary)}${h.old_salary != null && h.salary > h.old_salary ? ` (+${INR(h.salary - h.old_salary)} increment)` : ''}`,
              by: h.changed_by || 'â€”',
              color: 'accent',
            })),
            ...sLog.map(l => ({
              date: l.date,
              type: 'status',
              action: l.action === 'activated' ? 'Activated' : l.action === 'deactivated' ? 'Deactivated' : l.action,
              details: l.action === 'deactivated' ? `Exit date set: ${l.date}` : 'Rejoined / Reactivated',
              by: l.by || 'â€”',
              color: l.action === 'activated' ? 'green' : 'red',
            })),
            ...sTransfers.map(t => ({
              date: t.start_date,
              type: 'transfer',
              action: t.status === 'active' ? 'Transferred' : 'Transfer Ended',
              details: `${t.from_branch_name || 'â€”'} â†’ ${t.to_branch_name || 'â€”'}${t.end_date ? ` (until ${t.end_date})` : ''}${t.reason ? ` â€¢ ${t.reason}` : ''}`,
              by: t.created_by || 'â€”',
              color: t.status === 'active' ? 'blue' : 'accent',
            })),
          ].sort((a, b) => (b.date || '').localeCompare(a.date || ''));

          return (
            <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
              {/* Employee Info Card */}
              <div style={{ background: "var(--bg4)", padding: 16, borderRadius: 10 }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, fontSize: 12 }}>
                  <div><span style={{ color: "var(--text3)" }}>Branch:</span> <strong>{b?.name || 'â€”'}</strong></div>
                  <div><span style={{ color: "var(--text3)" }}>Role:</span> <strong>{historyModal.role || 'â€”'}</strong></div>
                  <div><span style={{ color: "var(--text3)" }}>Joined:</span> <strong>{historyModal.join || 'â€”'}</strong></div>
                  <div><span style={{ color: "var(--text3)" }}>Status:</span> <strong style={{ color: historyModal.exit_date ? "var(--red)" : "var(--green)" }}>{historyModal.exit_date ? `Exited ${historyModal.exit_date}` : 'Active'}</strong></div>
                  <div><span style={{ color: "var(--text3)" }}>Current Salary:</span> <strong style={{ color: "var(--accent)" }}>{INR(historyModal.salary)}</strong></div>
                  <div><span style={{ color: "var(--text3)" }}>Mobile:</span> <strong>{historyModal.mobile || 'â€”'}</strong></div>
                </div>
              </div>

              {/* Unified Activity Log Table */}
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--text3)", textTransform: "uppercase", letterSpacing: 1.5, marginBottom: 10 }}>Activity Log</div>
                {timeline.length > 0 ? (
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                    <thead>
                      <tr style={{ borderBottom: "1px solid var(--border)" }}>
                        <th style={{ padding: "8px 10px", textAlign: "left", fontSize: 9, fontWeight: 700, color: "var(--text3)", textTransform: "uppercase", letterSpacing: 1 }}>Date</th>
                        <th style={{ padding: "8px 10px", textAlign: "left", fontSize: 9, fontWeight: 700, color: "var(--text3)", textTransform: "uppercase", letterSpacing: 1 }}>Action</th>
                        <th style={{ padding: "8px 10px", textAlign: "left", fontSize: 9, fontWeight: 700, color: "var(--text3)", textTransform: "uppercase", letterSpacing: 1 }}>Details</th>
                        <th style={{ padding: "8px 10px", textAlign: "right", fontSize: 9, fontWeight: 700, color: "var(--text3)", textTransform: "uppercase", letterSpacing: 1 }}>By</th>
                      </tr>
                    </thead>
                    <tbody>
                      {timeline.map((t, i) => (
                        <tr key={i} style={{ borderBottom: "1px solid rgba(72,72,71,0.08)" }}>
                          <td style={{ padding: "10px 10px", color: "var(--text3)", whiteSpace: "nowrap" }}>{t.date}</td>
                          <td style={{ padding: "10px 10px" }}><Pill label={t.action} color={t.color} /></td>
                          <td style={{ padding: "10px 10px", color: "var(--text2)", fontWeight: 600 }}>{t.details}</td>
                          <td style={{ padding: "10px 10px", textAlign: "right", color: "var(--text3)", fontSize: 11 }}>{t.by}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : <div style={{ fontSize: 12, color: "var(--text3)", padding: "16px 0", textAlign: "center" }}>No activity recorded yet.</div>}
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Monthly Breakdown Modal (yearly view) */}
      <Modal isOpen={!!monthlyLogModal} onClose={() => setMonthlyLogModal(null)} title={`Monthly Breakdown â€” ${monthlyLogModal?.name || ''}`} width={520}>
        {monthlyLogModal && (() => {
          const MONTH_NAMES = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
          const limit = filterYear === NOW.getFullYear() ? NOW.getMonth() + 1 : 12;
          const rows = [];
          let yearTotal = 0;
          for (let m = 1; m <= limit; m++) {
            const mp = `${filterYear}-${String(m).padStart(2,'0')}`;
            const mSal = proRataSalary(monthlyLogModal, mp, branches, salaryHistory, staff, globalSettings, leaves, entries);
            const mBill = staffBillingInPeriod(monthlyLogModal.id, entries, mp, 'month', filterYear);
            const mStatus = staffStatusForMonth(monthlyLogModal, mp);
            yearTotal += mSal;
            rows.push({ month: MONTH_NAMES[m-1], prefix: mp, salary: mSal, billing: mBill, status: mStatus.status, days: mStatus.daysWorked });
          }
          return (
            <div>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid var(--border)" }}>
                    <th style={{ padding: "8px 10px", textAlign: "left", fontSize: 9, fontWeight: 700, color: "var(--text3)", textTransform: "uppercase", letterSpacing: 1 }}>Month</th>
                    <th style={{ padding: "8px 10px", textAlign: "center", fontSize: 9, fontWeight: 700, color: "var(--text3)", textTransform: "uppercase", letterSpacing: 1 }}>Status</th>
                    <th style={{ padding: "8px 10px", textAlign: "right", fontSize: 9, fontWeight: 700, color: "var(--text3)", textTransform: "uppercase", letterSpacing: 1 }}>Days</th>
                    <th style={{ padding: "8px 10px", textAlign: "right", fontSize: 9, fontWeight: 700, color: "var(--text3)", textTransform: "uppercase", letterSpacing: 1 }}>Billing</th>
                    <th style={{ padding: "8px 10px", textAlign: "right", fontSize: 9, fontWeight: 700, color: "var(--text3)", textTransform: "uppercase", letterSpacing: 1 }}>Salary</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i} style={{ borderBottom: "1px solid rgba(72,72,71,0.08)" }}>
                      <td style={{ padding: "10px 10px", fontWeight: 600 }}>{r.month} {filterYear}</td>
                      <td style={{ padding: "10px 10px", textAlign: "center" }}>
                        <Pill label={r.status === 'active' ? 'Full' : r.status === 'partial' ? 'Partial' : 'N/A'} color={r.status === 'active' ? 'green' : r.status === 'partial' ? 'orange' : 'red'} />
                      </td>
                      <td style={{ padding: "10px 10px", textAlign: "right", color: "var(--text3)" }}>{r.days}</td>
                      <td style={{ padding: "10px 10px", textAlign: "right", color: "var(--text2)", fontWeight: 600 }}>{INR(r.billing)}</td>
                      <td style={{ padding: "10px 10px", textAlign: "right", color: "var(--accent)", fontWeight: 700 }}>{INR(r.salary)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr style={{ borderTop: "2px solid var(--border)" }}>
                    <td colSpan={3} style={{ padding: "12px 10px", fontWeight: 800, fontSize: 13 }}>TOTAL</td>
                    <td style={{ padding: "12px 10px", textAlign: "right", fontWeight: 800, fontSize: 13, color: "var(--text)" }}>{INR(rows.reduce((s,r) => s + r.billing, 0))}</td>
                    <td style={{ padding: "12px 10px", textAlign: "right", fontWeight: 800, fontSize: 13, color: "var(--accent)" }}>{INR(yearTotal)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          );
        })()}
      </Modal>

      {ConfirmDialog}
      {ToastContainer}
    </div>
  );
}

// â”€â”€ Sub-components â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
function SectionLabel({ children }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 2, marginBottom: -8 }}>
      <span style={{ fontSize: 11, fontWeight: 800, color: "var(--text3)", letterSpacing: 1.4, textTransform: "uppercase", whiteSpace: "nowrap" }}>{children}</span>
      <span style={{ flex: 1, height: 1, background: "var(--border)" }} />
    </div>
  );
}

function FormField({ label, children }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, justifyContent: "flex-end" }}>
      <label style={{ fontSize: 12, color: "var(--text2)", fontWeight: 700, textTransform: "capitalize", letterSpacing: 1 }}>{label}</label>
      {children && <div style={{ display: "contents" }}>
        {React.cloneElement(children, {
          style: { padding: "12px 16px", border: "2px solid var(--input-border)", borderRadius: 10, fontSize: 15, background: "var(--bg2)", color: "var(--text)", fontFamily: "var(--font-outfit)", width: "100%", transition: "all .3s", ...(children.props.style || {}) }
        })}
      </div>}
    </div>
  );
}

import React from "react";
import VLoader from "@/components/VLoader";

