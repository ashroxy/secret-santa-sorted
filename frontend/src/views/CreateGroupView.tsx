import { useState, type FormEvent } from 'react';
import { Plus, Trash2, ArrowRight } from 'lucide-react';
import { api, type CreateGroupResponse, type ForbiddenPairInput } from '../api';

interface CreateGroupViewProps {
  onCreated: (group: CreateGroupResponse) => void;
  onLaunchDemo: () => void;
}

export function CreateGroupView({ onCreated, onLaunchDemo }: CreateGroupViewProps) {
  const [name, setName] = useState('');
  const [budget, setBudget] = useState('₹500');
  const [pairs, setPairs] = useState<ForbiddenPairInput[]>([]);
  const [giverName, setGiverName] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [mutual, setMutual] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function addPair() {
    const g = giverName.trim();
    const r = recipientName.trim();
    if (!g || !r) return;
    if (g.toLowerCase() === r.toLowerCase()) {
      setError('A participant cannot be paired with themselves.');
      return;
    }
    setError(null);
    setPairs((prev) => [...prev, { giverName: g, recipientName: r, mutual }]);
    setGiverName('');
    setRecipientName('');
  }

  function removePair(index: number) {
    setPairs((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const created = await api.createGroup({
        name,
        budget,
        forbiddenPairs: pairs,
      });
      onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create group.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="rounded-lg border border-[#e5e2dc] bg-white p-6 sm:p-8">
      <div className="mb-6 border-b border-[#e5e2dc] pb-4">
        <h1 className="text-2xl font-semibold tracking-tight text-[#111827]">
          Create a Blind Gift Exchange
        </h1>
        <p className="mt-1.5 max-w-[65ch] text-sm text-[#4b5563]">
          Set your group budget and exclusion rules. Participant matches are encrypted with their own
          public keys so neither the organizer nor the database can read them.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="group-name" className="block text-sm font-medium text-[#111827]">
              Group Name
            </label>
            <input
              id="group-name"
              type="text"
              required
              placeholder="e.g. Amrita CSE Secret Santa"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1.5 w-full rounded-md border border-[#d1cdc4] bg-[#faf8f5] px-3 py-2 text-sm text-[#111827] placeholder:text-[#9ca3af] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#14532d]"
            />
          </div>

          <div>
            <label htmlFor="group-budget" className="block text-sm font-medium text-[#111827]">
              Gift Budget
            </label>
            <input
              id="group-budget"
              type="text"
              required
              placeholder="e.g. ₹500"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              className="mt-1.5 w-full rounded-md border border-[#d1cdc4] bg-[#faf8f5] px-3 py-2 text-sm text-[#111827] placeholder:text-[#9ca3af] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#14532d]"
            />
          </div>
        </div>

        <div className="rounded-md border border-[#e5e2dc] bg-[#faf8f5] p-4">
          <h2 className="text-sm font-medium text-[#111827]">Forbidden Pairs (Optional)</h2>
          <p className="mt-0.5 text-xs text-[#6b7280]">
            Match exact display names participants will enter when joining.
          </p>

          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              type="text"
              aria-label="Giver name"
              placeholder="Alice"
              value={giverName}
              onChange={(e) => setGiverName(e.target.value)}
              className="flex-1 rounded-md border border-[#d1cdc4] bg-white px-3 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-[#14532d]"
            />
            <span className="text-xs font-medium text-[#6b7280]">cannot draw</span>
            <input
              type="text"
              aria-label="Recipient name"
              placeholder="Bob"
              value={recipientName}
              onChange={(e) => setRecipientName(e.target.value)}
              className="flex-1 rounded-md border border-[#d1cdc4] bg-white px-3 py-1.5 text-sm focus-visible:outline-2 focus-visible:outline-[#14532d]"
            />
            <label className="flex items-center gap-1.5 text-xs text-[#374151]">
              <input
                type="checkbox"
                checked={mutual}
                onChange={(e) => setMutual(e.target.checked)}
                className="rounded border-[#d1cdc4] accent-[#14532d]"
              />
              Mutual
            </label>
            <button
              type="button"
              onClick={addPair}
              className="inline-flex items-center justify-center gap-1 rounded-md border border-[#d1cdc4] bg-white px-3 py-1.5 text-xs font-medium text-[#111827] hover:bg-[#f3f0ea] focus-visible:outline-2 focus-visible:outline-[#14532d]"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Rule
            </button>
          </div>

          {pairs.length > 0 && (
            <ul className="mt-3 space-y-1.5">
              {pairs.map((pair, idx) => (
                <li
                  key={`${pair.giverName}-${pair.recipientName}-${idx}`}
                  className="flex items-center justify-between rounded border border-[#e5e2dc] bg-white px-3 py-1.5 text-xs"
                >
                  <span>
                    <strong>{pair.giverName}</strong> {pair.mutual ? '↔' : '→'}{' '}
                    <strong>{pair.recipientName}</strong>
                    <span className="ml-2 text-[#6b7280]">
                      ({pair.mutual ? 'mutual exclusion' : 'one-way exclusion'})
                    </span>
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove rule ${pair.giverName} and ${pair.recipientName}`}
                    onClick={() => removePair(idx)}
                    className="text-[#991b1b] hover:text-[#7f1d1d]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-md border border-[#fecaca] bg-[#fef2f2] px-4 py-3 text-sm text-[#991b1b]"
          >
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onLaunchDemo}
            className="rounded-md border border-[#14532d] bg-white px-4 py-2 text-sm font-medium text-[#14532d] hover:bg-[#f0fdf4] focus-visible:outline-2 focus-visible:outline-[#14532d]"
          >
            Launch 5-Person Interactive Demo
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-2 rounded-md bg-[#14532d] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#166534] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#14532d]"
          >
            {submitting ? 'Creating Group...' : 'Create Group & Get Invite Link'}
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </form>
    </section>
  );
}
