import { useState } from "react";
import { Sparkles, ArrowUp } from "lucide-react";
import { useGetResearchInsights, type Insight } from "@workspace/api-client-react";
import { PageHead } from "@/components/shell";
import { ControlBar, Panel, Provenance, Empty } from "@/components/research";
import { Skeleton } from "@/components/ui/skeleton";
import { useResearch, fmt } from "@/lib/research-context";

const PRESETS = [
  "How does the filtered sample differ from the whole season?",
  "Which games pull the average up or down the most?",
  "How consistent is this statistic from game to game?",
  "What are the limits of this sample size?",
];

export default function AiPage() {
  const { settings, analysis: a, player, labelFor } = useResearch();
  const ask = useGetResearchInsights();
  const [q, setQ] = useState("");
  const [log, setLog] = useState<{ q: string; r: Insight }[]>([]);
  const submit = (question: string) => {
    if (!question.trim() || !settings.playerId) return;
    ask.mutate({ data: { settings, question: question.trim().slice(0, 2000) } }, { onSuccess: (r) => { setLog((l) => [{ q: question, r }, ...l]); setQ(""); } });
  };
  return (
    <>
      <PageHead kicker="AI analysis" title="Ask questions of the evidence" sub="Answers are grounded in the exact calculated settings below. The assistant explains the sample; it does not predict outcomes or quote probabilities." />
      <ControlBar />
      <div className="grid lg:grid-cols-[1fr_320px] gap-5 items-start">
        <div className="space-y-5">
          <Panel>
            <textarea className="ctl !h-24 py-2.5 resize-none" maxLength={2000} placeholder={`Ask about ${player?.name ?? "this player"}'s ${labelFor(settings.stat)} against ${settings.line}…`}
              value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit(q); }} data-testid="input-question" />
            <div className="flex flex-wrap justify-between items-center gap-2 mt-3">
              <span className="text-[11px] text-muted-foreground tnum">{q.length}/2000 · Ctrl+Enter to send</span>
              <button className="btn-g" disabled={!q.trim() || ask.isPending} onClick={() => submit(q)} data-testid="button-ask"><ArrowUp className="h-4 w-4" /> Ask</button>
            </div>
            <div className="flex flex-wrap gap-1.5 mt-4">{PRESETS.map((p, i) => <span key={i} className="chip" onClick={() => submit(p)} data-testid={`chip-preset-${i}`}>{p}</span>)}</div>
          </Panel>
          {ask.isPending && <Panel><Skeleton className="h-4 w-1/3 mb-3" /><Skeleton className="h-3 w-full mb-2" /><Skeleton className="h-3 w-5/6 mb-2" /><Skeleton className="h-3 w-2/3" /></Panel>}
          {ask.isError && <div className="panel p-4 text-sm border-destructive/50 text-[hsl(4_86%_72%)]" data-testid="text-ai-error">The insight service failed. <button className="underline" onClick={() => ask.reset()}>Dismiss</button></div>}
          {!log.length && !ask.isPending ? <Empty title="No questions yet" body="Pick a prompt or write your own. Every answer cites the configured sample, not outside knowledge." /> :
            log.map((e, i) => (
              <Panel key={log.length - i}>
                <div className="flex gap-2 text-sm font-medium"><span className="label-xs !text-primary mt-0.5">Q</span>{e.q}</div>
                <div className="mt-3 pl-5 border-l border-primary/40 text-sm leading-relaxed whitespace-pre-wrap" data-testid={`text-answer-${i}`}>{e.r.answer}</div>
                <div className="mt-3 flex items-center gap-1.5 text-[11px] text-muted-foreground"><Sparkles className="h-3 w-3" /> {e.r.provider} · research context only, not a prediction</div>
              </Panel>
            ))}
        </div>
        <Panel kicker="Grounding" title="Context sent">
          <Provenance analysis={a} />
          <dl className="text-[13px] space-y-2 tnum">
            {[["Player", player?.name ?? "—"], ["Stat", labelFor(settings.stat)], ["Line", settings.line], ["Last N", settings.filters?.lastN ?? "All"],
              ["Season", settings.filters?.season ?? "All"], ["Average", fmt(a?.summary.average)], ["Over rate", a ? `${fmt(a.summary.hitRate)}%` : "—"], ["Sample (games)", a?.summary.sampleSize ?? "—"]]
              .map(([k, v]) => <div key={k as string} className="flex justify-between border-b border-border/50 pb-1.5"><dt className="text-muted-foreground">{k}</dt><dd className="capitalize">{v}</dd></div>)}
          </dl>
        </Panel>
      </div>
    </>
  );
}
