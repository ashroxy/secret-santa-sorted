import { useState } from 'react';
import { Lock } from 'lucide-react';
import { ProtocolInspector } from './components/ProtocolInspector';
import { loadAdminToken, saveAdminToken } from './vault';
import { CreateGroupView } from './views/CreateGroupView';
import { DemoSandboxView } from './views/DemoSandboxView';
import { JoinView } from './views/JoinView';
import { OrganizerView } from './views/OrganizerView';
import { RevealView } from './views/RevealView';

type RouteState =
  | { view: 'create' }
  | { view: 'demo' }
  | { view: 'organizer'; groupId: string; token: string; adminToken: string }
  | { view: 'join'; groupId: string; token: string }
  | { view: 'reveal'; groupId: string; participantId: string };

function parseInitialRoute(): RouteState {
  const params = new URLSearchParams(window.location.search);
  const view = params.get('view');
  const groupId = params.get('group') ?? '';
  const token = params.get('token') ?? '';
  const adminToken = params.get('admin') ?? (groupId ? loadAdminToken(groupId) ?? '' : '');
  const participantId = params.get('participant') ?? '';

  if (view === 'demo') return { view: 'demo' };
  if (view === 'join' && groupId) return { view: 'join', groupId, token };
  if (view === 'reveal' && groupId && participantId) {
    return { view: 'reveal', groupId, participantId };
  }
  if (view === 'organizer' && groupId) return { view: 'organizer', groupId, token, adminToken };
  return { view: 'create' };
}

export function App() {
  const [route, setRoute] = useState<RouteState>(parseInitialRoute);
  const [activeEnvelope, setActiveEnvelope] = useState<string | null>(null);
  const [demoGroupId, setDemoGroupId] = useState<string | null>(null);

  function navigate(next: RouteState) {
    const params = new URLSearchParams();
    if (next.view === 'demo') {
      params.set('view', 'demo');
    } else if (next.view === 'organizer') {
      params.set('view', 'organizer');
      params.set('group', next.groupId);
      if (next.token) params.set('token', next.token);
    } else if (next.view === 'join') {
      params.set('view', 'join');
      params.set('group', next.groupId);
      if (next.token) params.set('token', next.token);
    } else if (next.view === 'reveal') {
      params.set('view', 'reveal');
      params.set('group', next.groupId);
      params.set('participant', next.participantId);
    }
    const qs = params.toString();
    window.history.pushState({}, '', qs ? `/?${qs}` : '/');
    setActiveEnvelope(null);
    if (next.view !== 'demo') setDemoGroupId(null);
    setRoute(next);
  }

  const activeGroupId =
    route.view === 'create' ? null : route.view === 'demo' ? demoGroupId : route.groupId;

  return (
    <div className="min-h-screen bg-[#faf8f5] text-[#111827]">
      <header className="border-b border-[#e5e2dc] bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3.5 sm:px-6">
          <button
            type="button"
            onClick={() => navigate({ view: 'create' })}
            className="flex items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-[#14532d]"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded bg-[#14532d] text-white">
              <Lock className="h-3.5 w-3.5" />
            </span>
            <span className="text-sm font-semibold tracking-tight">Secret Santa, Sorted</span>
          </button>
          <span className="font-mono text-xs text-[#6b7280]">
            Server-Zero-Knowledge · Web Crypto
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className={activeGroupId ? 'grid gap-6 lg:grid-cols-12' : 'mx-auto max-w-3xl'}>
          <div className={activeGroupId ? 'min-w-0 lg:col-span-8' : ''}>
            {route.view === 'create' && (
              <CreateGroupView
                onLaunchDemo={() => navigate({ view: 'demo' })}
                onCreated={(created) => {
                  saveAdminToken(created.groupId, created.adminToken);
                  navigate({
                    view: 'organizer',
                    groupId: created.groupId,
                    token: created.inviteToken,
                    adminToken: created.adminToken,
                  });
                }}
              />
            )}

            {route.view === 'demo' && (
              <DemoSandboxView
                onGroupReady={setDemoGroupId}
                onEnvelopeLoaded={setActiveEnvelope}
                onOpenJoin={(groupId, token) => navigate({ view: 'join', groupId, token })}
                onOpenReveal={(groupId, participantId) =>
                  navigate({ view: 'reveal', groupId, participantId })
                }
              />
            )}

            {route.view === 'organizer' && (
              <OrganizerView
                groupId={route.groupId}
                inviteToken={route.token}
                adminToken={route.adminToken}
                onOpenJoin={(groupId, token) => navigate({ view: 'join', groupId, token })}
                onOpenReveal={(groupId, participantId) =>
                  navigate({ view: 'reveal', groupId, participantId })
                }
              />
            )}

            {route.view === 'join' && (
              <JoinView
                groupId={route.groupId}
                inviteToken={route.token}
                onJoined={(groupId, participantId) =>
                  navigate({ view: 'reveal', groupId, participantId })
                }
              />
            )}

            {route.view === 'reveal' && (
              <RevealView
                groupId={route.groupId}
                participantId={route.participantId}
                onEnvelopeLoaded={setActiveEnvelope}
              />
            )}
          </div>

          {activeGroupId && (
            <div className="min-w-0 lg:col-span-4">
              <ProtocolInspector groupId={activeGroupId} activeEnvelopeBase64={activeEnvelope} />
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

export default App;
