// @lakenbeach/gsm-live-client — public surface (ABG #3701).
export { GsmMuxTransport, MOUNT_ROUTES, DaemonTransport } from './GsmMuxTransport.js';
export type { AcpMessage, MuxEnvelope, GsmMuxTransportOptions, MountRoute } from './GsmMuxTransport.js';
export { SideChannelKind, encodeSideFrame, decodeSideFrame, encodeLEB128, decodeLEB128 } from './sidechannels.js';
export type { SideFrame } from './sidechannels.js';
export { ResumeState } from './resume.js';
export type { ReplayFrame, ReplayResult } from './resume.js';
export { GenWorkspaceProvider, useGenWorkspace } from './react/GenWorkspaceProvider.js';
export type { GenWorkspaceProviderProps, GenWorkspaceContextValue, WorkspaceProps } from './react/GenWorkspaceProvider.js';
