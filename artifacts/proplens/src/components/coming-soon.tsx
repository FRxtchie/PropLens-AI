import { PageHead } from "@/components/shell";
import { CircleDashed } from "lucide-react";

/**
 * A reserved page for a feature that is scheduled but not built. It states plainly that it is empty
 * rather than showing placeholder numbers that could be mistaken for real output.
 */
export function ComingSoon({ kicker, title, sub, phase, points }: { kicker: string; title: string; sub: string; phase: string; points: string[] }) {
  return (
    <>
      <PageHead kicker={kicker} title={title} sub={sub} />
      <div className="panel p-5 max-w-2xl" data-testid="panel-coming-soon">
        <div className="flex items-center gap-2 text-primary">
          <CircleDashed className="h-4 w-4" />
          <span className="label-xs !text-primary">Scheduled for {phase}</span>
        </div>
        <p className="text-sm text-muted-foreground mt-3">
          This page is a reserved layout. It is not functional yet, so it shows no projections, no lines and no
          recommendations. Nothing on the rest of the site depends on it.
        </p>
        <ul className="mt-4 space-y-2">
          {points.map((p) => (
            <li key={p} className="flex gap-2 text-[13px] text-muted-foreground">
              <span className="mt-[7px] h-1.5 w-1.5 rounded-full bg-primary/60 shrink-0" />
              {p}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
