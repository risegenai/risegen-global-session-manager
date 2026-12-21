// @lakenbeach/gsm-live-client — public surface (ABG #3701).
export { GsmMuxTransport, MOUNT_ROUTES, DaemonTransport } from './GsmMuxTransport.js';
export type { AcpMessage, MuxEnvelope, GsmMuxTransportOptions, MountRoute } from './GsmMuxTransport.js';
export { SideChannelKind, encodeSideFrame, decodeSideFrame, encodeLEB128, decodeLEB128 } from './sidechannels.js';
export type { SideFrame } from './sidechannels.js';
export { ResumeState } from './resume.js';
export type { ReplayFrame, ReplayResult } from './resume.js';
export { GenWorkspaceProvider, useGenWorkspace } from './react/GenWorkspaceProvider.js';
export type { GenWorkspaceProviderProps, GenWorkspaceContextValue, WorkspaceProps } from './react/GenWorkspaceProvider.js';
export { useWorkspaceState } from './react/useWorkspaceState.js';
export type { UseWorkspaceStateOptions, WorkspaceState, DiffMode } from './react/useWorkspaceState.js';
export { appendUpdate, planFrom, commandsFrom, updateOf } from './workspace/feed.js';
export type { BlockKind, TranscriptBlock, PlanItem, PaletteCommand } from './workspace/feed.js';
export { mapTree, mapMachines, mapChanges, mapDiff, mapHealth } from './workspace/panels.js';
export type { TreeMachine, TreeInstance, TreeWorkspace, TreeSession, ChangeFile, DiffView, MachineView, InstanceHealth, InstanceCapacity } from './workspace/panels.js';
export { permissionFrom, resolveDecision, resolveDecisionByOption, decisionReply } from './workspace/permission.js';
export type { PendingPermission, PermissionOption, DecisionState, DecisionAction } from './workspace/permission.js';
export { Rpc } from './workspace/rpc.js';
export type { RpcTransport } from './workspace/rpc.js';
