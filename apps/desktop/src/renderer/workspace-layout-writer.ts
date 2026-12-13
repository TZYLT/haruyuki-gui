import type { LayoutDoc, LayoutSaveAck } from "@haruyuki/protocol";

interface LayoutWriterPorts {
  save(doc: LayoutDoc, baseRevision: number): Promise<LayoutSaveAck>;
  show(doc: LayoutDoc, revision: number): void;
  onFailure(code: string | null): void;
}

interface SaveBatch {
  readonly doc: LayoutDoc;
  readonly settle: ((ok: boolean) => void)[];
}

export function createWorkspaceLayoutWriter(
  initial: { readonly doc: LayoutDoc; readonly revision: number },
  ports: LayoutWriterPorts,
) {
  let local = initial.doc;
  let revision = initial.revision;
  let pending: SaveBatch | null = null;
  let busy = false;
  let failed = false;

  async function drain(): Promise<void> {
    if (busy) return;
    busy = true;
    while (pending !== null) {
      const batch: SaveBatch = pending;
      pending = null;
      let ack: LayoutSaveAck;
      try {
        ack = await ports.save(batch.doc, revision);
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (ack.ok || ack.code !== "LAYOUT_REVISION_STALE") break;
          revision = Math.max(revision, ack.revision);
          ack = await ports.save(batch.doc, revision);
        }
      } catch {
        ack = { ok: false, code: "LAYOUT_IO_ERROR", revision };
      }

      revision = Math.max(revision, ack.revision);
      if (pending === null) {
        failed = !ack.ok;
        if (!ack.ok) {
          console.warn("workspace layout save failed:", ack.code);
        }
        ports.onFailure(ack.ok ? null : ack.code);
        ports.show(local, revision);
      }
      for (const settle of batch.settle) settle(ack.ok);
    }
    busy = false;
  }

  function save(doc: LayoutDoc): Promise<boolean> {
    local = doc;
    ports.show(local, revision);
    const result = new Promise<boolean>((settle) => {
      pending = { doc, settle: [...(pending?.settle ?? []), settle] };
    });
    void drain();
    return result;
  }

  return {
    save,
    // A pushed snapshot also mutates the agent controller. Filter it before
    // either store can notify the frame about a superseded document.
    acceptsSnapshot: (incoming: number) => !busy && !failed && incoming >= revision,
    receive(doc: LayoutDoc, incomingRevision: number) {
      if (incomingRevision < revision) return;
      revision = incomingRevision;
      if (!busy && !failed) {
        local = doc;
        ports.show(doc, revision);
      }
    },
    retry: () => save(local),
  };
}
