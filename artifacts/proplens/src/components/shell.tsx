import { type ReactNode } from "react";
import { Link, useLocation } from "wouter";

/**
 * Compact horizontal navigation. Kept to a single row on desktop and horizontally scrollable on
 * mobile, so the whole product is reachable without a sidebar. The five research tabs are the whole
 * product; sources and licensing stay reachable from the footer.
 */
const NAV: { href: string; label: string }[] = [
  { href: "/", label: "Projection Lab" },
  { href: "/research", label: "Player Research" },
  { href: "/teams", label: "Team Research" },
  { href: "/lab", label: "Performance Lab" },
  { href: "/how-it-works", label: "How It Works" },
];

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2.5 shrink-0" data-testid="link-brand">
      <div className="flex h-7 w-7 items-end justify-center gap-[3px] pb-[5px]" aria-hidden="true">
        <span className="h-2 w-[4px] rounded-t-sm bg-primary" />
        <span className="h-3.5 w-[4px] rounded-t-sm bg-primary" />
        <span className="h-[18px] w-[4px] rounded-t-sm bg-primary" />
      </div>
      <div className="leading-none">
        <div className="font-display font-extrabold text-[16px] text-foreground">
          PropLens<span className="text-primary"> AI</span>
        </div>
        <div className="hidden sm:block text-[10px] text-muted-foreground mt-0.5">Go Beyond the Box Score.</div>
      </div>
    </Link>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const [loc] = useLocation();
  const active = (href: string) => (href === "/" ? loc === "/" : loc.startsWith(href));
  return (
    <div className="min-h-[100dvh] flex flex-col">
      <header className="sticky top-0 z-40 border-b border-border bg-background/95 backdrop-blur">
        <div className="max-w-[1480px] w-full mx-auto px-4 md:px-6 h-14 flex items-center gap-4 md:gap-6">
          <Brand />
          <nav className="flex items-center gap-0.5 overflow-x-auto no-scrollbar flex-1 min-w-0">
            {NAV.map((n) => (
              <Link
                key={n.href}
                href={n.href}
                data-testid={`link-nav-${n.label.toLowerCase().replace(/\s/g, "-")}`}
                className={`h-full whitespace-nowrap border-b-2 px-3 py-1.5 text-[13px] transition-colors ${
                  active(n.href) ? "border-primary text-primary font-semibold" : "border-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                {n.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>
      <main className="flex-1 w-full max-w-[1480px] mx-auto px-4 md:px-6 py-5 md:py-7">{children}</main>
      <footer className="border-t border-border mt-6">
        <div className="max-w-[1480px] mx-auto px-4 md:px-6 py-4 text-[11.5px] text-muted-foreground flex flex-wrap gap-x-6 gap-y-1 justify-between">
          <span>
            PropLens AI is a research instrument. Projections are conditional statistical estimates, not guarantees. Statistics: nflverse contributors, CC BY 4.0.
          </span>
          <Link href="/sources" className="text-primary hover:underline" data-testid="link-footer-sources">
            Data sources and licensing
          </Link>
        </div>
      </footer>
    </div>
  );
}

export function PageHead({ kicker, title, sub, right }: { kicker: string; title: string; sub?: string; right?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
      <div>
        <div className="label-xs !text-primary">{kicker}</div>
        <h1 className="font-display text-3xl md:text-[40px] font-extrabold mt-1.5 leading-[1.05]">{title}</h1>
        {sub && <p className="text-muted-foreground mt-2 max-w-2xl text-sm">{sub}</p>}
      </div>
      {right}
    </div>
  );
}
