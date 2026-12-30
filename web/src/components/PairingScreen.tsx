import React, { useState } from 'react';
import { Lock } from 'lucide-react';
import { verifyLanPin } from '../lib/api';

interface PairingScreenProps {
  onPaired: () => void;
}

function suggestDeviceName(): string {
  if (typeof navigator === 'undefined') return 'Phone';
  const ua = navigator.userAgent || '';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? 'Android phone' : 'Android tablet';
  return 'Phone';
}

export const PairingScreen: React.FC<PairingScreenProps> = ({ onPaired }) => {
  const [pin, setPin] = useState('');
  const [deviceName, setDeviceName] = useState(suggestDeviceName);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await verifyLanPin(pin.trim(), deviceName.trim() || 'Phone');
      onPaired();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not pair this device.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="pond-shell pairing-shell">
      <div className="pond-caustics" aria-hidden="true" />
      <form className="pairing-card" onSubmit={handleSubmit}>
        <div className="pairing-mark">
          <img src="/marimo-logo.png" alt="My Marimo" />
        </div>
        <h1>Pair with My Marimo</h1>
        <p className="muted-text">
          Enter the 6-digit code shown in <strong>Settings → Phone Access</strong> on your computer.
        </p>

        <label className="field-label" htmlFor="pair-pin">
          <Lock size={14} aria-hidden="true" /> Pairing code
        </label>
        <input
          id="pair-pin"
          className="text-input pin-input"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          placeholder="000000"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
          autoFocus
        />

        <label className="field-label" htmlFor="pair-name">
          Device name
        </label>
        <input
          id="pair-name"
          className="text-input"
          placeholder="Phone, tablet..."
          value={deviceName}
          onChange={(e) => setDeviceName(e.target.value)}
        />

        {error && <p className="form-error" role="alert">{error}</p>}

        {typeof navigator !== 'undefined' && /iPhone|iPad/i.test(navigator.userAgent || '') && (
          <details className="advanced-details">
            <summary>Installing the Home Screen app shows &quot;untrusted&quot;?</summary>
            <p className="muted-text">
              Install the local trust profile once before adding My Marimo to your Home Screen:
            </p>
            <ol className="cert-steps">
              <li>
                <a href="/api/lan/ca.mobileconfig">Download the My Marimo trust profile</a> and allow it.
              </li>
              <li>Install it in <strong>Settings → General → VPN &amp; Device Management</strong>.</li>
              <li>Enable full trust in <strong>Settings → General → About → Certificate Trust Settings</strong>.</li>
              <li>Reopen Safari, load My Marimo, pair, then add it to the Home Screen.</li>
            </ol>
          </details>
        )}

        <button
          type="submit"
          className="btn-primary pairing-submit"
          disabled={submitting || pin.length < 6}
        >
          {submitting ? 'Pairing…' : 'Connect device'}
        </button>
      </form>
    </div>
  );
};
