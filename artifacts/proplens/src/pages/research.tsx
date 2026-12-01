import { PageHead } from "@/components/shell";
import { ControlBar, FilterPanel, AnalysisBody } from "@/components/research";

export default function ResearchPage() {
  return (
    <>
      <PageHead kicker="Player research" title="Find the player, then interrogate the number" sub="Search any NFL player, pick a statistic and a line, then see how often the player went over it under the conditions you choose. Averages use only games the player appeared in." />
      <ControlBar />
      <div className="grid grid-cols-1 xl:grid-cols-[320px_minmax(0,1fr)] gap-5 items-start">
        <div className="xl:sticky xl:top-6"><FilterPanel /></div>
        <AnalysisBody />
      </div>
    </>
  );
}
