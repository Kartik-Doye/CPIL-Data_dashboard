import React from 'react';
import { AlertTriangle, RotateCcw, Home } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  scopeLabel?: string;
  onResetToOverview?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

/**
 * React error boundary preventing unexpected render/lifecycle errors from white-screening the suite.
 */
export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[UI ErrorBoundary]', this.props.scopeLabel || 'App', error.message, info.componentStack);
  }

  private handleReloadView = () => {
    this.setState({ hasError: false, message: '' });
  };

  private handleGoOverview = () => {
    this.setState({ hasError: false, message: '' });
    this.props.onResetToOverview?.();
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="my-8 mx-auto max-w-xl rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-white dark:bg-slate-900 p-6 shadow-lg text-center">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400">
          <AlertTriangle className="h-6 w-6" />
        </div>
        <h2 className="text-base font-bold text-slate-900 dark:text-white">
          Unable to render {this.props.scopeLabel || 'this view'}
        </h2>
        <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 break-words">
          {this.state.message}
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={this.handleReloadView}
            className="inline-flex items-center gap-1.5 rounded-lg bg-orange-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-orange-500 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reload View
          </button>
          {this.props.onResetToOverview && (
            <button
              type="button"
              onClick={this.handleGoOverview}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
            >
              <Home className="h-3.5 w-3.5" />
              Return to Overview
            </button>
          )}
        </div>
      </div>
    );
  }
}
