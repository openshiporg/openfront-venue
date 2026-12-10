'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '../lib/api';
import { btn, input, label } from '../lib/ui';

/** Confirm the day sheet by typing a full name. The content on screen must still be the current revision. */
export function AdvanceConfirm({ token, contentHash }: { token: string; contentHash: string }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const confirm = async (e: React.FormEvent) => {
    e.preventDefault(); setPending(true); setError('');
    try {
      await api('mutation($token: String!, $name: String!, $contentHash: String, $key: String!) { confirmAdvance(token: $token, name: $name, contentHash: $contentHash, idempotencyKey: $key) }', { token, name, contentHash, key });
      router.refresh();
    } catch (err: any) { setError(err.message); } finally { setPending(false); }
  };
  return (
    <form onSubmit={confirm} className="space-y-3 rounded-lg border border-black/15 bg-white p-4">
      <div><label htmlFor="confirm-name" className={label}>Type your full name to confirm this day sheet</label>
        <input id="confirm-name" className={input} value={name} onChange={e => setName(e.target.value)} autoComplete="name" required minLength={2} /></div>
      <button className={btn} disabled={pending || name.trim().length < 2}>{pending ? 'Confirming…' : 'Confirm the day sheet'}</button>
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
    </form>
  );
}
