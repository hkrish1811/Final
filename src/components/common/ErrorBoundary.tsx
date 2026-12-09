import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
  fallbackTitle?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Top-level React ErrorBoundary catching unexpected render errors
 * without crashing the entire DEOC command workspace.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error.message || 'An unexpected rendering error occurred.',
    };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Structured error state is surfaced safely in the fallback panel without exposing stack traces.
  }

  private handleRecover = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <section
          role="alert"
          aria-live="assertive"
          className="tile !border-[#FF5C7A] !bg-[#2A0A12]"
        >
          <h2 className="font-display text-lg font-bold text-[#FFB3C0]">
            {this.props.fallbackTitle ?? 'Workspace Module Interrupted'}
          </h2>
          <p className="mt-1.5 font-mono text-xs text-[#EAF1F8]">
            {this.state.errorMessage}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={this.handleRecover}
              className="btn !border-[#FFD166] !bg-[#FFD166] !text-[#111111]"
            >
              Retry module
            </button>
          </div>
        </section>
      );
    }

    return this.props.children;
  }
}
