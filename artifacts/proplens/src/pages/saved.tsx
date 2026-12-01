import { useState } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { FolderOpen, Pencil, Trash2, RefreshCw } from "lucide-react";
import { useListSavedResearch, useUpdateSavedResearch, useDeleteSavedResearch, getListSavedResearchQueryKey, type SavedResearch } from "@workspace/api-client-react";
import { PageHead } from "@/components/shell";
import { Empty } from "@/components/research";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { useResearch } from "@/lib/research-context";
import { useGetPlayerProfile, getGetPlayerProfileQueryKey } from "@workspace/api-client-react";

export default function SavedPage() {
  const { data = [], isLoading, isError, refetch } = useListSavedResearch();
  const { setSettings } = useResearch();
  const [, nav] = useLocation();
  const qc = useQueryClient();
  const { toast } = useToast();
  const upd = useUpdateSavedResearch();
  const del = useDeleteSavedResearch();
  const [edit, setEdit] = useState<SavedResearch | null>(null);
  const [form, setForm] = useState({ title: "", hypothesis: "", outcome: "" });
  const [toDelete, setToDelete] = useState<SavedResearch | null>(null);
  const inval = () => qc.invalidateQueries({ queryKey: getListSavedResearchQueryKey() });
  const open = (r: SavedResearch) => { setSettings(r.settings); toast({ title: "Research restored", description: r.title }); nav("/research"); };
  const startEdit = (r: SavedResearch) => { setEdit(r); setForm({ title: r.title, hypothesis: r.hypothesis, outcome: r.outcome }); };
  const saveEdit = () => edit && upd.mutate({ id: edit.id, data: { title: form.title.trim() || edit.title, hypothesis: form.hypothesis, outcome: form.outcome } },
    { onSuccess: () => { inval(); setEdit(null); toast({ title: "Updated" }); }, onError: () => toast({ title: "Update failed", variant: "destructive" }) });
  const confirmDel = () => toDelete && del.mutate({ id: toDelete.id }, { onSuccess: () => { inval(); toast({ title: "Deleted" }); setToDelete(null); }, onError: () => toast({ title: "Delete failed", variant: "destructive" }) });

  return (
    <>
      <PageHead kicker="Saved research" title="Hypotheses on file" sub="Every entry stores the full configuration: player, stat, line and filters. Record what actually happened in the outcome field." />
      {isLoading ? <div className="grid md:grid-cols-2 gap-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-48 rounded-xl" />)}</div> :
        isError ? <Empty title="Could not load saved research" body="Your notebook is unreachable." action={<button className="btn-o" onClick={() => refetch()} data-testid="button-retry-saved"><RefreshCw className="h-4 w-4" />Retry</button>} /> :
        !data.length ? <Empty title="Nothing saved yet" body="Configure a study in Player Research and hit Save. It will appear here with its full settings." action={<button className="btn-g" onClick={() => nav("/research")} data-testid="button-goto-lab">Open Player Research</button>} /> :
        <div className="grid md:grid-cols-2 gap-4">
          {data.map((r, i) => <SavedCard key={r.id} r={r} i={i} onOpen={open} onEdit={startEdit} onDelete={setToDelete} />)}
        </div>}

      <Dialog open={!!edit} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent className="bg-popover border-popover-border">
          <DialogHeader><DialogTitle className="font-display">Edit research</DialogTitle><DialogDescription>Settings are fixed; reopen and resave to change them.</DialogDescription></DialogHeader>
          <div className="space-y-3">
            <label className="block"><div className="label-xs mb-1.5">Title</div><input className="ctl" maxLength={120} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} data-testid="input-edit-title" /></label>
            <label className="block"><div className="label-xs mb-1.5">Hypothesis</div><textarea className="ctl !h-24 py-2" maxLength={4000} value={form.hypothesis} onChange={(e) => setForm({ ...form, hypothesis: e.target.value })} data-testid="input-edit-hypothesis" /></label>
            <label className="block"><div className="label-xs mb-1.5">Outcome</div><textarea className="ctl !h-24 py-2" maxLength={4000} placeholder="What happened?" value={form.outcome} onChange={(e) => setForm({ ...form, outcome: e.target.value })} data-testid="input-edit-outcome" /></label>
            <div className="flex justify-end gap-2"><button className="btn-o" onClick={() => setEdit(null)} data-testid="button-cancel-edit">Cancel</button>
              <button className="btn-g" onClick={saveEdit} disabled={upd.isPending} data-testid="button-confirm-edit">{upd.isPending ? "Saving…" : "Save changes"}</button></div>
          </div>
        </DialogContent>
      </Dialog>
      <AlertDialog open={!!toDelete} onOpenChange={(o) => !o && setToDelete(null)}>
        <AlertDialogContent className="bg-popover border-popover-border">
          <AlertDialogHeader><AlertDialogTitle>Delete "{toDelete?.title}"?</AlertDialogTitle><AlertDialogDescription>This removes the hypothesis, outcome and settings permanently.</AlertDialogDescription></AlertDialogHeader>
          <AlertDialogFooter><AlertDialogCancel data-testid="button-cancel-delete">Keep</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={confirmDel} data-testid="button-confirm-delete">Delete</AlertDialogAction></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function SavedCard({ r, i, onOpen, onEdit, onDelete }: { r: SavedResearch; i: number; onOpen: (r: SavedResearch) => void; onEdit: (r: SavedResearch) => void; onDelete: (r: SavedResearch) => void }) {
  const params = { id: r.settings.playerId };
  const { data: p, isError, isLoading } = useGetPlayerProfile(params, { query: { queryKey: getGetPlayerProfileQueryKey(params), retry: false } });
  const legacy = isError;
  const label = p?.groups.flatMap((g) => g.stats).find((d) => d.key === r.settings.stat)?.label ?? r.settings.stat.replace(/_/g, " ");
  return (
    <article className="panel p-5 rise flex flex-col group hover:border-primary/40 transition-colors" style={{ animationDelay: `${i * 40}ms` }} data-testid={`card-saved-${r.id}`}>
      <div className="flex justify-between gap-2"><div className="label-xs">{new Date(r.createdAt).toLocaleDateString()} · NFL</div>
        {legacy && <span className="text-[9px] font-mono uppercase text-[hsl(38_95%_62%)]">legacy data</span>}</div>
      <h3 className="font-display text-xl font-semibold mt-1.5">{r.title}</h3>
      <div className="tnum text-xs text-muted-foreground mt-1">{p?.player.name ?? (isLoading ? "…" : r.settings.playerId)} · {label} {r.settings.line}{r.settings.filters?.season ? ` · ${r.settings.filters.season}` : ""}{r.settings.filters?.lastN ? ` · last ${r.settings.filters.lastN}` : ""}</div>
      {legacy && <p className="text-[11px] mt-2 text-[hsl(38_95%_65%)]" data-testid={`text-legacy-${r.id}`}>Saved against the earlier 2024 snapshot. This player is not in the new database under that ID, so the study cannot be reopened. Your notes are kept.</p>}
      <p className="text-sm mt-3 text-muted-foreground line-clamp-3">{r.hypothesis || "No hypothesis recorded."}</p>
      <div className="mt-3 rounded-lg bg-background/50 border border-border p-2.5 text-sm"><span className="label-xs block mb-1">Outcome</span>{r.outcome || <span className="text-muted-foreground">Pending</span>}</div>
      <div className="flex gap-2 mt-4 pt-1">
        <button className="btn-g" onClick={() => onOpen(r)} disabled={legacy || isLoading} data-testid={`button-open-${r.id}`}><FolderOpen className="h-4 w-4" /> Reopen</button>
        <button className="btn-o" onClick={() => onEdit(r)} data-testid={`button-edit-${r.id}`}><Pencil className="h-4 w-4" /> Edit</button>
        <button className="btn-o ml-auto hover:!border-destructive/60" onClick={() => onDelete(r)} data-testid={`button-delete-${r.id}`}><Trash2 className="h-4 w-4" /></button>
      </div>
    </article>
  );
}
