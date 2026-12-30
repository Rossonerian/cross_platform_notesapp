import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface ErrorBoundaryProps {
  onExportBackup: () => Promise<boolean>;
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  exporting: boolean;
  exportStatus: string | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = {
    hasError: false,
    exporting: false,
    exportStatus: null,
  };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return {
      hasError: true,
      exporting: false,
      exportStatus: null,
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Unhandled render error:', error, info.componentStack);
  }

  handleExport = async (): Promise<void> => {
    if (this.state.exporting) {
      return;
    }
    this.setState({ exporting: true, exportStatus: null });
    try {
      const exported = await this.props.onExportBackup();
      this.setState({
        exporting: false,
        exportStatus: exported ? 'Backup exported.' : null,
      });
    } catch {
      this.setState({
        exporting: false,
        exportStatus: 'Could not export the backup.',
      });
    }
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const { exporting, exportStatus } = this.state;

    return (
      <div
        className="view-container"
        role="alert"
        style={{
          maxWidth: '520px',
          margin: '48px auto',
          padding: '28px 24px',
          backgroundColor: 'var(--surface-card, #ffffff)',
          color: 'var(--text-primary, #1e293b)',
          border: '1px solid var(--border-subtle, #cbd5e1)',
          borderRadius: 'var(--radius-md, 8px)',
          gap: '16px',
        }}
      >
        <h1
          className="view-title"
          style={{
            margin: 0,
            color: 'var(--text-primary, #1e293b)',
          }}
        >
          Something went wrong
        </h1>
        <p
          className="view-subtitle"
          style={{
            margin: 0,
            color: 'var(--text-secondary, #475569)',
          }}
        >
          Your notes are saved on this device.
        </p>
        <div className="view-toolbar" style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
          <button
            type="button"
            className="btn btn-primary"
            style={{
              backgroundColor: 'var(--accent, #6750a4)',
              color: 'var(--on-accent, #ffffff)',
              border: '1px solid var(--accent, #6750a4)',
              borderRadius: 'var(--radius-sm, 6px)',
              padding: '8px 14px',
            }}
            onClick={() => window.location.reload()}
          >
            Reload
          </button>
          <button
            type="button"
            className="btn"
            disabled={exporting}
            style={{
              backgroundColor: 'var(--surface-elevated, #f8fafc)',
              color: 'var(--text-primary, #1e293b)',
              border: '1px solid var(--border-strong, #94a3b8)',
              borderRadius: 'var(--radius-sm, 6px)',
              padding: '8px 14px',
            }}
            onClick={() => void this.handleExport()}
          >
            Export backup
          </button>
        </div>
        {exportStatus !== null && (
          <p
            role="status"
            aria-live="polite"
            style={{
              margin: 0,
              fontSize: '0.875rem',
              color: 'var(--text-secondary, #475569)',
            }}
          >
            {exportStatus}
          </p>
        )}
      </div>
    );
  }
}
