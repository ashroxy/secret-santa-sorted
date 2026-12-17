import { useEffect, useState } from 'react';
import { generateParticipantKeys } from '@sss/core';
import { Users } from 'lucide-react';
import { api } from '../api';
import { saveAdminToken, saveKeyBundle } from '../vault';
import { OrganizerView } from './OrganizerView';
import { RevealView } from './RevealView';

interface DemoParticipant {
  name: string;
  participantId: string;
}

interface DemoSandboxViewProps {
  onGroupReady: (groupId: string) => void;
  onEnvelopeLoaded: (env: string | null) => void;
  onOpenJoin: (groupId: string, token: string) => void;
  onOpenReveal: (groupId: string, participantId: string) => void;
}

const DEMO_ROSTER = [
  { name: 'Alice', wishlist: 'PBT keycaps & pour-over coffee dripper' },
  { name: 'Bob', wishlist: 'Sci-fi paperbacks & dark chocolate' },
  { name: 'Carol', wishlist: 'Fountain pen ink & grid notebook' },
  { name: 'Dave', wishlist: 'Ceramic matcha whisk & sencha tea' },
  { name: 'Eve', wishlist: 'Braided USB-C cables & desk mat' },
];

export function DemoSandboxView({
  onGroupReady,
  onEnvelopeLoaded,
  onOpenJoin,
  onOpenReveal,
}: DemoSandboxViewProps) {
  const [groupId, setGroupId] = useState<string | null>(null);
  const [inviteToken, setInviteToken] = useState('');
  const [adminToken, setAdminToken] = useState('');
  const [participants, setParticipants] = useState<DemoParticipant[]>([]);
  const [activeTab, setActiveTab] = useState<'organizer' | string>('organizer');
  const [error, setError] = useState<string | null>(null);
  const [bootstrapping, setBootstrapping] = useState(true);

  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      try {
        const created = await api.createGroup({
          name: 'Winter Hacks 5-Person Demo',
          budget: '₹500',
          forbiddenPairs: [{ giverName: 'Alice', recipientName: 'Bob', mutual: true }],
        });
        if (cancelled) return;
        saveAdminToken(created.groupId, created.adminToken);

        const joined: DemoParticipant[] = [];
        for (const person of DEMO_ROSTER) {
          const bundle = await generateParticipantKeys();
          const res = await api.joinGroup(created.groupId, {
            inviteToken: created.inviteToken,
            displayName: person.name,
            wishlist: person.wishlist,
            encPublicKey: bundle.encPublicKeySpki,
            signPublicKey: bundle.signPublicKeySpki,
          });
          saveKeyBundle(created.groupId, res.participantId, bundle);
          joined.push({ name: person.name, participantId: res.participantId });
        }

        await api.drawGroup(created.groupId, created.adminToken);
        if (cancelled) return;

        setGroupId(created.groupId);
        setInviteToken(created.inviteToken);
        setAdminToken(created.adminToken);
        setParticipants(joined);
        onGroupReady(created.groupId);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to initialize demo sandbox.');
        }
      } finally {
        if (!cancelled) {
          setBootstrapping(false);
        }
      }
    }

    bootstrap();
    return () => {
      cancelled = true;
    };
  }, [onGroupReady]);

  if (bootstrapping) {
    return (
      <div className="rounded-lg border border-[#e5e2dc] bg-white p-8 text-sm text-[#4b5563]">
        Generating 5 real RSA-OAEP + ECDSA P-256 keypairs and running blind draw...
      </div>
    );
  }

  if (error || !groupId) {
    return (
      <div role="alert" className="rounded-lg border border-[#fecaca] bg-[#fef2f2] p-6 text-sm text-[#991b1b]">
        {error || 'Demo initialization failed.'}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-[#bbf7d0] bg-[#f0fdf4] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#14532d]">
            <Users className="h-4 w-4" />
            Interactive 5-Person Demo (Real Web Crypto + Live API)
          </div>
          <span className="font-mono text-[11px] text-[#14532d]">Rule: Alice ↔ Bob excluded</span>
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5" role="tablist" aria-label="Perspective Switcher">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'organizer'}
            onClick={() => {
              onEnvelopeLoaded(null);
              setActiveTab('organizer');
            }}
            className={`rounded-md px-3 py-1.5 text-xs font-medium ${
              activeTab === 'organizer'
                ? 'bg-[#14532d] text-white'
                : 'border border-[#bbf7d0] bg-white text-[#14532d] hover:bg-[#f0fdf4]'
            }`}
          >
            Organizer
          </button>
          {participants.map((p) => (
            <button
              key={p.participantId}
              type="button"
              role="tab"
              aria-selected={activeTab === p.participantId}
              onClick={() => setActiveTab(p.participantId)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                activeTab === p.participantId
                  ? 'bg-[#14532d] text-white'
                  : 'border border-[#bbf7d0] bg-white text-[#14532d] hover:bg-[#f0fdf4]'
              }`}
            >
              {p.name}
            </button>
          ))}
        </div>
      </div>

      {activeTab === 'organizer' ? (
        <OrganizerView
          groupId={groupId}
          inviteToken={inviteToken}
          adminToken={adminToken}
          onOpenJoin={onOpenJoin}
          onOpenReveal={onOpenReveal}
        />
      ) : (
        <RevealView
          key={activeTab}
          groupId={groupId}
          participantId={activeTab}
          onEnvelopeLoaded={onEnvelopeLoaded}
        />
      )}
    </div>
  );
}
