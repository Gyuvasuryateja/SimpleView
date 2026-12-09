import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error.message || 'An unexpected error occurred.' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface flex items-center justify-center p-gutter-xl">
          <div className="max-w-lg border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low rounded-sm p-gutter-xl flex flex-col gap-gutter-md">
            <span className="font-label text-label-md uppercase text-light-secondary dark:text-dark-secondary">
              Application Notice
            </span>
            <h1 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface">
              Something interrupted this dispatch.
            </h1>
            <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="self-start px-gutter-lg py-gutter-sm bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary rounded-sm font-label text-label-md uppercase cursor-pointer"
            >
              Reload Edition
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
