// React binding (ABG #3701): GenWorkspaceProvider owns a GsmMuxTransport,
// exposes hooks -> props, and renders the surfaces-core Workspace.
// surfaces-core is a peer/dev reference: type-only import, resolved per channel.

import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { GsmMuxTransport, MOUNT_ROUTES, type AcpMessage } from '../GsmMuxTransport.js';
import type { SideFrame, SideChannelKind } from '../sidechannels.js';

export interface WorkspaceProps {
  transport: GsmMuxTransport;
  routes: readonly string[];
  children?: ReactNode;
}

type WorkspaceComponent = (props: WorkspaceProps) => ReactNode;

export interface GenWorkspaceContextValue {
  transport: GsmMuxTransport;
  connected: boolean;
  lastSeq: number;
  send: (m: AcpMessage) => void;
  sendSideFrame: (kind: SideChannelKind, payload: Uint8Array, channel?: number) => void;
  onMessage: (h: (m: AcpMessage) => void) => () => void;
  onSideFrame: (h: (f: SideFrame) => void) => () => void;
}

const GenWorkspaceContext = createContext<GenWorkspaceContextValue | null>(null);

export function useGenWorkspace(): GenWorkspaceContextValue {
  const ctx = useContext(GenWorkspaceContext);
  if (!ctx) throw new Error('useGenWorkspace must be used inside <GenWorkspaceProvider>');
  return ctx;
}

export interface GenWorkspaceProviderProps {
  instanceId: string;
  url: string;
  Workspace: WorkspaceComponent;
  children?: ReactNode;
}

export function GenWorkspaceProvider({ instanceId, url, Workspace, children }: GenWorkspaceProviderProps) {
  const transportRef = useRef<GsmMuxTransport | null>(null);
  if (!transportRef.current) transportRef.current = new GsmMuxTransport({ instanceId, url });
  const transport = transportRef.current;
  const [connected, setConnected] = useState(false);
  const [lastSeq, setLastSeq] = useState(0);

  useEffect(() => {
    let retry: ReturnType<typeof setTimeout> | null = null;
    const offOpen = transport.onOpen(() => setConnected(true));
    const offClosed = transport.onClosed(() => {
      setConnected(false);
      // Delayed, or an unreachable relay spins a synchronous reconnect loop.
      retry = setTimeout(() => transport.connect(), 1000);
    });
    transport.connect();
    const tick = setInterval(() => setLastSeq(transport.lastSeq), 1000);
    return () => {
      clearInterval(tick);
      if (retry) clearTimeout(retry);
      offOpen();
      offClosed();
      transport.dispose();
    };
  }, [transport]);

  const value = useMemo<GenWorkspaceContextValue>(
    () => ({
      transport,
      connected,
      lastSeq,
      send: (m) => transport.send(m),
      sendSideFrame: (kind, payload, channel) => transport.sendSideFrame(kind, payload, channel),
      onMessage: (h) => transport.onMessage(h),
      onSideFrame: (h) => transport.onSideFrame(h),
    }),
    [transport, connected, lastSeq],
  );

  return (
    <GenWorkspaceContext.Provider value={value}>
      <Workspace transport={transport} routes={MOUNT_ROUTES} />
      {children}
    </GenWorkspaceContext.Provider>
  );
}
