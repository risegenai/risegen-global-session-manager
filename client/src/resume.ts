// Durable resume (contracts/mux-frame.md): send `_gen/resume` with
// params.from = last_seq; GSM replays seq > last_seq in order, 0 duplicates /
// 0 gaps; beyond the window -> {snapshot_required: true}.

export interface ReplayFrame {
  s: number;
}

export interface ReplayResult {
  duplicates: number;
  gaps: number;
  snapshotRequired: boolean;
}

export class ResumeState {
  lastSeq = 0;
  snapshotRequired = false;

  buildResume(from: number): string {
    return JSON.stringify({ jsonrpc: '2.0', method: '_gen/resume', params: { from } });
  }

  applyReplay(frames: ReplayFrame[]): ReplayResult {
    let duplicates = 0;
    let gaps = 0;
    let snapshotRequired = false;
    for (const frame of frames) {
      if (frame.s <= this.lastSeq) {
        duplicates += 1;
        continue;
      }
      if (frame.s > this.lastSeq + 1) {
        if (frame.s - this.lastSeq > 1024) snapshotRequired = true;
        gaps += 1;
      }
      this.lastSeq = frame.s;
    }
    this.snapshotRequired = snapshotRequired;
    return { duplicates, gaps, snapshotRequired };
  }

  onBehind(params: { last_seq: number; window: number }): void {
    // Backpressure: the relay is ahead of us; resume from the window edge.
    this.lastSeq = Math.max(this.lastSeq, params.last_seq - params.window);
  }
}
