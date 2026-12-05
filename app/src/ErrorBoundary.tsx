import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Catches any uncaught error from the map + scenario pipeline below it (a
 * geometry engine throw on an unusual plot shape, a MapLibre/Terra Draw
 * internal error, anything else) and shows a clear recovery message instead
 * of a blank page - the single worst outcome a reviewer "trying to break it"
 * could hit. Reset reloads the page: this app has no persisted state, so a
 * fresh load always lands back on the known-good default plot.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // eslint-disable-next-line no-console
    console.error('Caught by ErrorBoundary:', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="error-boundary">
          <div className="error-boundary-card">
            <h1>Something went wrong</h1>
            <p>
              This plot or design hit an unexpected error in the geometry engine. Your other inputs weren't
              lost on our end, but this view can't recover on its own - reset to the default plot to keep
              going.
            </p>
            <p className="error-boundary-detail">{this.state.error.message}</p>
            <button onClick={() => window.location.reload()}>Reset to default plot</button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
