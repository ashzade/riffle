import React, { useState } from 'react';
import { ArrowLeft, Lock } from 'lucide-react';
import type { EvalAuthStatus } from '../../types/eval';
import { loginEvalStudio, setupEvalPassword } from '../../services/evalApi';

interface EvalAuthGateProps {
  status: EvalAuthStatus;
  onAuthenticated: () => void;
}

export function EvalAuthGate({ status, onAuthenticated }: EvalAuthGateProps) {
  const [value, setValue] = useState('');
  const [confirm, setConfirm] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isSetup = status.needsSetup;
  const isEnvKey = status.mode === 'env_key';

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (isSetup) {
      if (value.length < 8) {
        setError('Choose a password with at least 8 characters.');
        return;
      }
      if (value !== confirm) {
        setError('Passwords do not match.');
        return;
      }
    } else if (!value.trim()) {
      setError(isEnvKey ? 'Enter your admin key.' : 'Enter your studio password.');
      return;
    }

    setSubmitting(true);
    try {
      if (isSetup) {
        await setupEvalPassword(value);
      } else {
        await loginEvalStudio(value);
      }
      setValue('');
      setConfirm('');
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="h-14 border-b border-slate-200 bg-white px-6 flex items-center justify-between gap-8">
        <div className="flex items-center gap-2 whitespace-nowrap shrink-0">
          <span className="font-display font-semibold text-base tracking-tight text-slate-900">
            Riffle
          </span>
          <span className="text-slate-300" aria-hidden="true">/</span>
          <span className="text-sm font-medium text-slate-600">Topic Evaluation</span>
        </div>
        <a
          href="/"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Feed
        </a>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8">
          <div className="w-10 h-10 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center mb-5">
            <Lock className="w-5 h-5 text-[#18623D]" />
          </div>

          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900 mb-2">
            {isSetup ? 'Set up Eval Studio access' : 'Sign in to Eval Studio'}
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed mb-6">
            {isSetup
              ? 'Create a private password to protect your topic evaluations and LLM judge runs. It is stored hashed on the server.'
              : isEnvKey
                ? 'Enter the configured admin key to review topics and run the LLM judge.'
                : 'Enter your Eval Studio password to continue curating topics and running judgments.'}
          </p>

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div>
              <label
                htmlFor="eval-secret"
                className="block text-sm font-medium text-slate-700 mb-1.5"
              >
                {isSetup ? 'New password' : isEnvKey ? 'Admin key' : 'Password'}
              </label>
              <input
                id="eval-secret"
                type="password"
                autoFocus
                autoComplete={isSetup ? 'new-password' : 'current-password'}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={isSetup ? 'At least 8 characters' : isEnvKey ? 'Enter admin key' : 'Enter password'}
                className="w-full h-11 px-3.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1F7A4D]/30 focus:border-[#18623D]"
              />
            </div>

            {isSetup && (
              <div>
                <label
                  htmlFor="eval-confirm"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Confirm password
                </label>
                <input
                  id="eval-confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full h-11 px-3.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1F7A4D]/30 focus:border-[#18623D]"
                />
              </div>
            )}

            {error && (
              <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2.5">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full h-11 px-4 rounded-lg bg-[#18623D] hover:bg-[#134C2F] disabled:opacity-60 text-white text-sm font-medium transition-colors cursor-pointer whitespace-nowrap"
            >
              {submitting ? 'Verifying…' : isSetup ? 'Save password & enter' : 'Continue'}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
