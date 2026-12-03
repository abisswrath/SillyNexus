import { Component, type ErrorInfo, type ReactNode } from 'react';

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('SillyNexus render error', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" style={{ maxWidth: 560, margin: '15vh auto', padding: 24, fontFamily: 'system-ui, sans-serif', color: '#e8e2d4' }}>
        <h1 style={{ fontSize: 22, marginBottom: 8 }}>Something broke while drawing the screen.</h1>
        <p style={{ opacity: 0.8 }}>Your stories are saved locally and were not changed. Try again; if it repeats, reload the page.</p>
        <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, opacity: 0.7, margin: '16px 0' }}>{this.state.error.message}</pre>
        <button type="button" onClick={() => this.setState({ error: null })}>Try again</button>{' '}
        <button type="button" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}
