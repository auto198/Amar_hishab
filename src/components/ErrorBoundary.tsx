import React from 'react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || 'অপ্রত্যাশিত ত্রুটি হয়েছে' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="auth">
          <div className="card">
            <h2 className="c ro">কিছু সমস্যা হয়েছে</h2>
            <p className="c mu">অনুগ্রহ করে পেজটি রিলোড করুন অথবা আবার চেষ্টা করুন।</p>
            <button
              type="button"
              className="btn"
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                window.location.reload();
              }}
            >
              আবার চেষ্টা করুন
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
