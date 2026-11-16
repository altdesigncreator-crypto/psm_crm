import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { usePageHeader } from '@/contexts/PageHeaderContext';
import { useTranslation } from '@/contexts/TranslationContext';
import { useDepartments } from '@/hooks/useDepartments';
import { useTeams } from '@/hooks/useTeams';
import { useProfiles } from '@/hooks/useProfiles';
import { hasPermission, getDepartmentLabel } from '@/lib/permissions';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  AlertTriangle, ArrowLeft, Loader2, MoreHorizontal, Pencil, Plus, Search, ShieldAlert, Trash2, UserMinus, UserPlus, Users, X,
} from 'lucide-react';
import { toast } from 'sonner';
import type { Profile, Team } from '@/types';

// =============================================================================
// Team Management
//
//   [Department ▾]                                        [+ New team]
//   3 teams · 14 members · ⚠ 2 not in a team
//   ┌ Team ──────────── ⋯ ┐   one card per team: manager, member list,
//   │ (KM) Ko Min Manager │   "Add members". Removing a member is an
//   │ Members · 5         │   explicit × with Undo; adding happens in a
//   │ (AK) Aung Ko     ×  │   dialog with search and checkboxes, so a
//   │ [+ Add members]     │   stray tap can't change a team.
//   └─────────────────────┘
//   Not in a team · 2  — everyone left out, with "Add to team".
// =============================================================================

const NO_MANAGER = '__none__';
const MEMBERS_PREVIEW = 6;

function initialsOf(name: string) {
  return name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() || '').join('') || '?';
}

function Avatar({ name, tone = 'primary' }: { name: string; tone?: 'primary' | 'muted' }) {
  return (
    <span
      aria-hidden
      className={`w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-semibold shrink-0 ${
        tone === 'primary' ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
      }`}
    >
      {initialsOf(name)}
    </span>
  );
}

export default function TeamManagement() {
  const navigate = useNavigate();
  const { role, department } = useAuth();
  const { departments } = useDepartments();
  const { profiles } = useProfiles();
  const { teams, createTeam, updateTeam, deleteTeam, deactivateTeam, addMember, removeMember, membersOf } = useTeams();
  const { t } = useTranslation();
  usePageHeader(t('teamManagement.pageTitle'), t('teamManagement.subtitle'));

  const isBoss = hasPermission(role, 'teams.manage', 'all');
  const [selectedDept, setSelectedDept] = useState('');

  useEffect(() => {
    if (isBoss) {
      if (!selectedDept && departments.length > 0) setSelectedDept(departments[0].code);
    } else if (department) {
      setSelectedDept(department);
    }
  }, [isBoss, department, departments, selectedDept]);

  const managersInDept = useMemo(
    () => profiles.filter((p) => hasPermission(p.role, 'teams.lead') && p.department_code === selectedDept && p.status === 'active'),
    [profiles, selectedDept],
  );
  const salesInDept = useMemo(
    () => profiles.filter((p) => hasPermission(p.role, 'teams.join') && p.department_code === selectedDept && p.status === 'active')
      .sort((a, b) => a.name.localeCompare(b.name)),
    [profiles, selectedDept],
  );
  // Active teams first, then by name.
  const teamsInDept = useMemo(
    () => teams.filter((tm) => tm.department_code === selectedDept)
      .sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.name.localeCompare(b.name)),
    [teams, selectedDept],
  );
  const nameOf = (id: string | null | undefined) => profiles.find((p) => p.id === id)?.name ?? '—';

  // Who's in which (active) team — for "not in a team" and the add dialog.
  const teamsOfPerson = useMemo(() => {
    const m = new Map<string, Team[]>();
    for (const team of teamsInDept) {
      if (!team.is_active) continue;
      for (const id of membersOf(team.id)) m.set(id, [...(m.get(id) ?? []), team]);
    }
    return m;
  }, [teamsInDept, membersOf]);
  const notInTeam = salesInDept.filter((p) => !teamsOfPerson.has(p.id));
  const memberCount = new Set(teamsInDept.filter((tm) => tm.is_active).flatMap((tm) => membersOf(tm.id))).size;

  // ---- Dialog state ----
  const [teamDialog, setTeamDialog] = useState<{ mode: 'create' } | { mode: 'edit'; team: Team } | null>(null);
  const [addMembersTeam, setAddMembersTeam] = useState<Team | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Team | null>(null);
  const [deleting, setDeleting] = useState(false);

  if (!selectedDept && !isBoss) {
    return (
      <div className="flex flex-col items-center justify-center h-[60dvh] text-center px-4 animate-fade-in">
        <div className="w-16 h-16 rounded-full bg-destructive/10 flex items-center justify-center text-destructive mb-4"><ShieldAlert className="w-8 h-8" /></div>
        <h2 className="text-lg font-semibold text-foreground">{t('teamManagement.noDeptAssigned')}</h2>
        <p className="text-sm text-muted-foreground max-w-sm mt-1">{t('teamManagement.noDeptAssignedDesc')}</p>
      </div>
    );
  }

  const removeFromTeam = async (team: Team, person: Profile) => {
    const error = await removeMember(team.id, person.id);
    if (error) { toast.error(error.message || t('teamManagement.updateMembershipError')); return; }
    toast.success(t('teamManagement.removedToast').replace('{name}', person.name).replace('{team}', team.name), {
      action: {
        label: t('pipeline.undo'),
        onClick: async () => {
          const undoError = await addMember(team.id, person.id);
          if (undoError) toast.error(undoError.message || t('teamManagement.updateMembershipError'));
        },
      },
    });
  };

  const addToTeam = async (team: Team, person: Profile) => {
    const error = await addMember(team.id, person.id);
    if (error) { toast.error(error.message || t('teamManagement.updateMembershipError')); return; }
    toast.success(t('teamManagement.addedToast').replace('{name}', person.name).replace('{team}', team.name));
  };

  const handleDeleteTeam = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const error = await deleteTeam(deleteTarget.id);
      if (error) {
        // Leads still filed under the team: keep it, but switch it off.
        if ((error as { code?: string }).code === '23503') {
          const softErr = await deactivateTeam(deleteTarget.id);
          if (softErr) { toast.error(softErr.message || t('teamManagement.removeTeamError')); return; }
          toast.success(`${deleteTarget.name} ${t('teamManagement.deactivatedToastSuffix')}`);
        } else {
          toast.error(error.message || t('teamManagement.deleteTeamError'));
          return;
        }
      } else {
        toast.success(`${deleteTarget.name} ${t('teamManagement.deletedToastSuffix')}`);
      }
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
    }
  };

  const activeTeams = teamsInDept.filter((tm) => tm.is_active);

  return (
    <div className="space-y-5 animate-fade-in-up pb-12">
      {/* Toolbar: department (Boss / Super Admin) and the one primary action. */}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0" onClick={() => navigate(-1)} aria-label={t('common.back')}>
          <ArrowLeft className="w-5 h-5" />
        </Button>
        <h1 className="md:hidden text-xl font-semibold text-foreground mr-auto">{t('teamManagement.pageTitle')}</h1>
        {isBoss && (
          <Select value={selectedDept} onValueChange={setSelectedDept}>
            <SelectTrigger className="h-11 w-full sm:w-60 order-last sm:order-none rounded-full bg-card" aria-label={t('leads.filter.department')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>{departments.map((d) => (<SelectItem key={d.code} value={d.code}>{getDepartmentLabel(d.code)}</SelectItem>))}</SelectContent>
          </Select>
        )}
        <Button onClick={() => setTeamDialog({ mode: 'create' })} className="h-11 rounded-full gap-1.5 px-4 md:ml-auto">
          <Plus className="w-4 h-4" /> {t('teamManagement.newTeam')}
        </Button>
      </div>

      {/* At a glance */}
      <div className="grid grid-cols-3 gap-2 md:gap-3">
        <Stat label={t('teamManagement.statTeams')} value={activeTeams.length} />
        <Stat label={t('teamManagement.statMembers')} value={memberCount} />
        <Stat
          label={t('teamManagement.statNotInTeam')} value={notInTeam.length} warn={notInTeam.length > 0}
          onClick={notInTeam.length > 0 ? () => document.getElementById('not-in-team')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) : undefined}
        />
      </div>

      {/* Teams */}
      {teamsInDept.length === 0 ? (
        <Card className="shadow-card rounded-2xl border-0">
          <CardContent className="flex flex-col items-center justify-center text-center py-12 px-6">
            <div className="w-14 h-14 rounded-2xl bg-primary/10 text-primary flex items-center justify-center mb-3"><Users className="w-7 h-7" /></div>
            <p className="text-base font-semibold text-foreground">{t('teamManagement.emptyTitle').replace('{dept}', getDepartmentLabel(selectedDept))}</p>
            <p className="text-sm text-muted-foreground mt-1 max-w-sm">{t('teamManagement.emptyBody')}</p>
            <Button onClick={() => setTeamDialog({ mode: 'create' })} className="mt-4 rounded-full gap-1.5"><Plus className="w-4 h-4" /> {t('teamManagement.newTeam')}</Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-4 items-start">
          {teamsInDept.map((team) => (
            <TeamCard
              key={team.id}
              team={team}
              members={membersOf(team.id).map((id) => profiles.find((p) => p.id === id)).filter((p): p is Profile => !!p)
                .sort((a, b) => a.name.localeCompare(b.name))}
              managerName={team.manager_id ? nameOf(team.manager_id) : null}
              onEdit={() => setTeamDialog({ mode: 'edit', team })}
              onAddMembers={() => setAddMembersTeam(team)}
              onDelete={() => setDeleteTarget(team)}
              onRemove={(person) => removeFromTeam(team, person)}
              canAdd={salesInDept.length > 0}
            />
          ))}
        </div>
      )}

      {/* Everyone in this department who isn't in an active team */}
      {notInTeam.length > 0 && activeTeams.length > 0 && (
        <section id="not-in-team" className="scroll-mt-20">
          <Card className="shadow-card rounded-2xl border-0 overflow-hidden">
            <div className="px-5 py-4 border-b border-border/60 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-warning" />
              <h2 className="text-sm font-semibold text-foreground">{t('teamManagement.notInTeamTitle')}</h2>
              <span className="text-xs text-muted-foreground tabular-nums">· {notInTeam.length}</span>
              <p className="hidden sm:block ml-auto text-xs text-muted-foreground">{t('teamManagement.notInTeamHint')}</p>
            </div>
            <ul className="divide-y divide-border/60">
              {notInTeam.map((person) => (
                <li key={person.id} className="flex items-center gap-3 px-5 py-2.5">
                  <Avatar name={person.name} tone="muted" />
                  <span className="flex-1 min-w-0 truncate text-sm font-medium text-foreground">{person.name}</span>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" size="sm" className="h-9 rounded-full gap-1.5 shrink-0">
                        <UserPlus className="w-3.5 h-3.5" /> <span className="hidden sm:inline">{t('teamManagement.addToTeam')}</span>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-56">
                      <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">{t('teamManagement.addToTeam')}</DropdownMenuLabel>
                      {activeTeams.map((team) => (
                        <DropdownMenuItem key={team.id} onSelect={() => addToTeam(team, person)}>{team.name}</DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </li>
              ))}
            </ul>
          </Card>
        </section>
      )}

      {salesInDept.length === 0 && teamsInDept.length > 0 && (
        <p className="text-xs text-muted-foreground px-1">{t('teamManagement.noSalesInDept')}</p>
      )}

      <TeamDialog
        state={teamDialog}
        onClose={() => setTeamDialog(null)}
        managers={managersInDept}
        departmentLabel={getDepartmentLabel(selectedDept)}
        onSave={async (name, managerId) => {
          if (!teamDialog) return false;
          if (teamDialog.mode === 'create') {
            const error = await createTeam(name, selectedDept, managerId);
            if (error) { toast.error(error.message || t('teamManagement.createTeamError')); return false; }
            toast.success(`${name} ${t('teamManagement.createdToastSuffix')}`);
            return true;
          }
          const error = await updateTeam(teamDialog.team.id, { name, manager_id: managerId });
          if (error) { toast.error(error.message || t('teamManagement.renameTeamError')); return false; }
          toast.success(t('teamManagement.savedToast'));
          return true;
        }}
      />

      <AddMembersDialog
        team={addMembersTeam}
        onClose={() => setAddMembersTeam(null)}
        candidates={salesInDept}
        currentIds={addMembersTeam ? membersOf(addMembersTeam.id) : []}
        otherTeamsOf={(id) => (teamsOfPerson.get(id) ?? []).filter((tm) => tm.id !== addMembersTeam?.id)}
        onSave={async (toAdd, toRemove) => {
          if (!addMembersTeam) return false;
          const results = await Promise.all([
            ...toAdd.map((id) => addMember(addMembersTeam.id, id)),
            ...toRemove.map((id) => removeMember(addMembersTeam.id, id)),
          ]);
          const failed = results.filter(Boolean);
          if (failed.length > 0) { toast.error(failed[0]?.message || t('teamManagement.updateMembershipError')); return false; }
          toast.success(t('teamManagement.membersSavedToast').replace('{team}', addMembersTeam.name));
          return true;
        }}
      />

      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => !open && !deleting && setDeleteTarget(null)}>
        <AlertDialogContent className="max-w-[calc(100%-2rem)] md:max-w-md rounded-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('teamManagement.deleteTitle').replace('{team}', deleteTarget?.name ?? '')}</AlertDialogTitle>
            <AlertDialogDescription>{t('teamManagement.deleteTeamBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction disabled={deleting} onClick={(e) => { e.preventDefault(); handleDeleteTeam(); }} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {deleting ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Trash2 className="w-4 h-4 mr-2" />}
              {deleting ? t('leads.deleting') : t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Stat({ label, value, warn = false, onClick }: { label: string; value: number; warn?: boolean; onClick?: () => void }) {
  const Comp = onClick ? 'button' : 'div';
  return (
    <Comp
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={`rounded-2xl px-3 py-3 md:px-4 text-left shadow-card transition-colors ${
        warn ? 'bg-warning/10 hover:bg-warning/15' : 'bg-card'
      } ${onClick ? 'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary' : ''}`}
    >
      <p className={`text-2xl font-bold tabular-nums ${warn ? 'text-warning' : 'text-foreground'}`}>{value}</p>
      <p className="text-[11px] md:text-xs text-muted-foreground leading-tight mt-0.5">{label}</p>
    </Comp>
  );
}

function TeamCard({ team, members, managerName, onEdit, onAddMembers, onDelete, onRemove, canAdd }: {
  team: Team;
  members: Profile[];
  managerName: string | null;
  onEdit: () => void;
  onAddMembers: () => void;
  onDelete: () => void;
  onRemove: (person: Profile) => void;
  canAdd: boolean;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? members : members.slice(0, MEMBERS_PREVIEW);

  return (
    <Card className={`shadow-card rounded-2xl border-0 overflow-hidden ${team.is_active ? '' : 'opacity-70'}`}>
      <div className="px-5 pt-4 pb-3 flex items-start gap-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-base font-semibold text-foreground truncate">{team.name}</h2>
            {!team.is_active && (
              <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full bg-muted text-muted-foreground">{t('teamManagement.inactive')}</span>
            )}
          </div>
          <div className="mt-2 flex items-center gap-2 min-w-0">
            {managerName ? (
              <>
                <Avatar name={managerName} />
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-foreground truncate">{managerName}</span>
                  <span className="block text-[11px] text-muted-foreground">{t('teamManagement.manager')}</span>
                </span>
              </>
            ) : (
              <button type="button" onClick={onEdit} className="min-h-0 inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full bg-warning/10 text-warning hover:bg-warning/15">
                <AlertTriangle className="w-3.5 h-3.5" /> {t('teamManagement.noManager')}
              </button>
            )}
          </div>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-9 w-9 min-h-0 rounded-full text-muted-foreground shrink-0" aria-label={t('teamManagement.teamActions').replace('{team}', team.name)}>
              <MoreHorizontal className="w-4 h-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onSelect={onEdit} className="gap-2"><Pencil className="w-4 h-4" /> {t('teamManagement.editTeam')}</DropdownMenuItem>
            {canAdd && <DropdownMenuItem onSelect={onAddMembers} className="gap-2"><UserPlus className="w-4 h-4" /> {t('teamManagement.addMembers')}</DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onDelete} className="gap-2 text-destructive focus:text-destructive"><Trash2 className="w-4 h-4" /> {t('teamManagement.deleteTeam')}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="px-5 pb-1 flex items-center justify-between">
        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
          {t('teamManagement.members')} <span className="tabular-nums">· {members.length}</span>
        </p>
      </div>
      {members.length === 0 ? (
        <p className="px-5 py-3 text-sm text-muted-foreground">{t('teamManagement.noMembers')}</p>
      ) : (
        <ul className="px-2">
          {shown.map((person) => (
            <li key={person.id} className="group flex items-center gap-3 px-3 py-1.5 rounded-xl hover:bg-muted/50">
              <Avatar name={person.name} tone="muted" />
              <span className="flex-1 min-w-0 truncate text-sm text-foreground">{person.name}</span>
              <button
                type="button"
                onClick={() => onRemove(person)}
                className="w-9 h-9 md:w-8 md:h-8 min-h-0 rounded-full flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 transition-opacity"
                aria-label={t('teamManagement.removeMember').replace('{name}', person.name)}
                title={t('teamManagement.removeMember').replace('{name}', person.name)}
              >
                <UserMinus className="w-4 h-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {members.length > MEMBERS_PREVIEW && (
        <button type="button" onClick={() => setExpanded((v) => !v)} className="min-h-0 mx-5 mt-1 text-xs font-medium text-primary hover:underline">
          {expanded ? t('teamManagement.showLess') : t('teamManagement.showAll').replace('{n}', String(members.length))}
        </button>
      )}

      <div className="p-4 pt-3">
        <Button variant="outline" onClick={onAddMembers} disabled={!canAdd} className="w-full h-10 rounded-xl gap-1.5">
          <UserPlus className="w-4 h-4" /> {t('teamManagement.addMembers')}
        </Button>
      </div>
    </Card>
  );
}

function TeamDialog({ state, onClose, managers, departmentLabel, onSave }: {
  state: { mode: 'create' } | { mode: 'edit'; team: Team } | null;
  onClose: () => void;
  managers: Profile[];
  departmentLabel: string;
  onSave: (name: string, managerId: string | null) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [manager, setManager] = useState(NO_MANAGER);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!state) return;
    setName(state.mode === 'edit' ? state.team.name : '');
    setManager(state.mode === 'edit' ? (state.team.manager_id ?? NO_MANAGER) : NO_MANAGER);
  }, [state]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { toast.error(t('teamManagement.enterTeamName')); return; }
    setSaving(true);
    const ok = await onSave(name.trim(), manager === NO_MANAGER ? null : manager);
    setSaving(false);
    if (ok) onClose();
  };

  return (
    <Dialog open={!!state} onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-md rounded-2xl">
        <form onSubmit={submit} className="space-y-5">
          <DialogHeader>
            <DialogTitle>{state?.mode === 'edit' ? t('teamManagement.editTeam') : t('teamManagement.newTeam')}</DialogTitle>
            <DialogDescription>{t('teamManagement.dialogDept').replace('{dept}', departmentLabel)}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="team-name">{t('teamManagement.teamName')}</Label>
            <Input id="team-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('teamManagement.teamNamePlaceholder')} className="h-11" autoFocus />
          </div>
          <div className="space-y-2">
            <Label htmlFor="team-manager">{t('teamManagement.manager')}</Label>
            <Select value={manager} onValueChange={setManager}>
              <SelectTrigger id="team-manager" className="h-11"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_MANAGER}>{t('teamManagement.noManager')}</SelectItem>
                {managers.map((m) => (<SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>))}
              </SelectContent>
            </Select>
            {managers.length === 0 && <p className="text-xs text-muted-foreground">{t('teamManagement.noManagersYet')}</p>}
          </div>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
            <Button type="submit" disabled={saving || !name.trim()} className="gap-1.5">
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              {state?.mode === 'edit' ? t('common.saveChanges') : t('teamManagement.createTeam')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AddMembersDialog({ team, onClose, candidates, currentIds, otherTeamsOf, onSave }: {
  team: Team | null;
  onClose: () => void;
  candidates: Profile[];
  currentIds: string[];
  otherTeamsOf: (personId: string) => Team[];
  onSave: (toAdd: string[], toRemove: string[]) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (team) { setSelected(new Set(currentIds)); setQuery(''); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [team?.id]);

  const q = query.trim().toLowerCase();
  const visible = candidates.filter((p) => !q || p.name.toLowerCase().includes(q));
  const toAdd = [...selected].filter((id) => !currentIds.includes(id));
  const toRemove = currentIds.filter((id) => !selected.has(id));
  const changes = toAdd.length + toRemove.length;

  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const save = async () => {
    setSaving(true);
    const ok = await onSave(toAdd, toRemove);
    setSaving(false);
    if (ok) onClose();
  };

  return (
    <Dialog open={!!team} onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-md rounded-2xl p-0 overflow-hidden max-h-[88dvh] flex flex-col">
        <DialogHeader className="px-6 pt-6 pb-3">
          <DialogTitle>{t('teamManagement.membersOf').replace('{team}', team?.name ?? '')}</DialogTitle>
          <DialogDescription>{t('teamManagement.membersDialogBody')}</DialogDescription>
        </DialogHeader>
        <div className="px-6 pb-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('teamManagement.searchPeople')} className="h-10 pl-9 pr-9" aria-label={t('teamManagement.searchPeople')} />
            {query && (
              <button type="button" onClick={() => setQuery('')} aria-label={t('pipeline.clearSearch')} className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center rounded-full text-muted-foreground hover:bg-muted">
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
        <ul className="flex-1 overflow-y-auto px-3 pb-2">
          {visible.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted-foreground">{t('pipeline.noMatches')}</li>}
          {visible.map((p) => {
            const others = otherTeamsOf(p.id);
            return (
              <li key={p.id}>
                <label className="flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-muted/50 cursor-pointer">
                  <Checkbox checked={selected.has(p.id)} onCheckedChange={() => toggle(p.id)} aria-label={p.name} />
                  <Avatar name={p.name} tone="muted" />
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-medium text-foreground truncate">{p.name}</span>
                    {others.length > 0 && (
                      <span className="block text-[11px] text-muted-foreground truncate">{t('teamManagement.alsoIn').replace('{teams}', others.map((o) => o.name).join(', '))}</span>
                    )}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        <DialogFooter className="px-6 py-4 border-t border-border gap-2 sm:gap-2 sm:items-center">
          <p className="text-xs text-muted-foreground sm:mr-auto">{t('teamManagement.selectedCount').replace('{n}', String(selected.size))}</p>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
          <Button type="button" onClick={save} disabled={saving || changes === 0} className="gap-1.5">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />} {t('common.saveChanges')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
