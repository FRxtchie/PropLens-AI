import { type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import { Route, Switch, Redirect, useLocation, Router as WouterRouter } from 'wouter';
import { ResearchProvider } from '@/lib/research-context';
import { ParlayProvider } from '@/lib/parlay-context';
import { Shell } from '@/components/shell';
import Home from '@/pages/home';
import HowItWorksPage from '@/pages/how-it-works';
import PlayersPage from '@/pages/players';
import TeamsPage from '@/pages/teams';
import ResearchPage from '@/pages/research';
import LabPage from '@/pages/lab';
import AiPage from '@/pages/ai';
import SavedPage from '@/pages/saved';
import SourcesPage from '@/pages/sources';

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, staleTime: 60_000 } } });

/**
 * Retired features redirect to the Projection Lab rather than rendering a broken page. Our Best Bets
 * and Parlay Builder were removed from the interface; their read-only backend routes are untouched.
 */
function Router() {
  return (
    <RoutedErrorBoundary>
      <Switch>
        <Route path="/" component={Home} />
        <Route path="/best-bets"><Redirect to="/" /></Route>
        <Route path="/parlay"><Redirect to="/" /></Route>
        <Route path="/how-it-works" component={HowItWorksPage} />
        <Route path="/players" component={PlayersPage} />
        <Route path="/players/:id" component={PlayersPage} />
        <Route path="/teams" component={TeamsPage} />
        <Route path="/teams/:abbr" component={TeamsPage} />
        <Route path="/research" component={ResearchPage} />
        <Route path="/lab" component={LabPage} />
        <Route path="/ai" component={AiPage} />
        <Route path="/saved" component={SavedPage} />
        <Route path="/sources" component={SourcesPage} />
        <Route component={NotFound} />
      </Switch>
    </RoutedErrorBoundary>
  );
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <ParlayProvider>
            <ResearchProvider>
              <Shell><Router /></Shell>
            </ResearchProvider>
          </ParlayProvider>
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
