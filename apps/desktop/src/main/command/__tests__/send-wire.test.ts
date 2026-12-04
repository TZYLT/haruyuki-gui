/**
 * The wire half of the mod command send: a real WebSocket, a real channel, one
 * exact request id.
 *
 * Why this exists beside the unit tests
 *   `send.test.ts` proves `CommandService.send` hands the caller's request to
 *   `Channel.send` unchanged. That leaves the channel's own job untested here:
 *   putting that id on the wire, matching the answer to it, and returning the
 *   untouched frame. A synthetic local engine speaks the same framing as the
 *   real one, so this probe answers the question the unit test cannot -- whether
 *   the request that left carried `requestId` and whether the reply that came
 *   back is attributed to that same id.
 *
 * What it deliberately does not do
 *   No child process, no real bundle, no Electron and no user data: the server
 *   lives in this process on a free loopback port and says only what the framing
 *   needs. The real-bundle probe is a separate opt-in file; this one runs in the
 *   ordinary suite because it is fast and self-contained.
 */

import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";

import {
  buildFrame,
  createChannel,
  createFrameReader,
  createStats,
  openTransport,
  type Channel,
  type ChannelPool,
  type CommandRequest,
  type Endpoint,
  type EventMerger,
  type EventMergerOptions,
  type ModCatalog,
  type ModCommandEngineFacts,
} from "@haruyuki/core";
import { describe, expect, it } from "vitest";

import {
  MOD_COMMAND_RUN_CHANNEL,
  registerModCommandIpc,
  type ModCommandClaimRegistry,
  type ModCommandIpcMain,
  type ModCommandSenderLedger,
} from "../../runtime/mod-command-ipc.js";
import { createCommandService } from "../service.js";

/** The one socket shape this probe uses; `ws`'s full typings are not needed. */
interface ProbeSocket {
  on(event: "message", handler: (raw: Buffer) => void): void;
  send(data: string): void;
}

/** The one server shape this probe uses. */
interface ProbeServer {
  on(event: "connection", handler: (socket: ProbeSocket) => void): void;
  readonly clients: Set<{ terminate(): void }>;
  close(callback: () => void): void;
}

/** `ws` belongs to `packages/core`; anchor the require where it is declared. */
const coreRequire = createRequire(
  new URL("../../../../../../packages/core/package.json", import.meta.url),
);
const { WebSocketServer } = coreRequire("ws") as {
  WebSocketServer: new (options: { server: unknown }) => ProbeServer;
};

/**
 * The response wire, read from the contract snapshot rather than spelled here.
 *
 * The wire-vocabulary rule keeps engine message names out of the shell, and this
 * file only needs "a response type that the frame reader recognises".
 */
const RESPONSE_WIRE = ((): string => {
  const snapshot = JSON.parse(
    readFileSync(
      new URL("../../../../../../packages/protocol/src/contract/snapshot.json", import.meta.url),
      "utf8",
    ),
  ) as { messages: { wire: string }[] };
  const wire = snapshot.messages
    .map((message) => message.wire)
    .find((name) => name.endsWith("_response"));

  if (wire === undefined) throw new Error("the contract snapshot names no response wire");

  return wire;
})();

/** One synthetic engine on loopback: it answers every request by its id. */
async function startEngine(): Promise<{
  readonly url: string;
  readonly frames: Record<string, unknown>[];
  stop(): Promise<void>;
}> {
  const server = createServer();
  const wss = new WebSocketServer({ server });
  const frames: Record<string, unknown>[] = [];

  wss.on("connection", (socket) => {
    socket.on("message", (raw: Buffer) => {
      let parsed: Record<string, unknown>;

      try {
        parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      } catch {
        return;
      }

      frames.push(parsed);

      const requestId = parsed["request_id"];

      if (typeof requestId !== "string") return;

      socket.send(
        JSON.stringify({
          type: RESPONSE_WIRE,
          request_id: requestId,
          success: true,
          output: "probe-output",
        }),
      );
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });

  const address = server.address();

  return {
    url: `ws://127.0.0.1:${String(typeof address === "object" && address ? address.port : 0)}/ws`,
    frames,
    async stop() {
      for (const client of wss.clients) client.terminate();

      await new Promise<void>((resolve) => {
        wss.close(() => {
          server.close(() => {
            resolve();
          });
        });
      });
    },
  };
}

/** A quiet merger: this probe is about the wire, not about event folding. */
function quietMergerFactory(): (options: EventMergerOptions) => EventMerger {
  const stats = createStats();

  return () =>
    ({
      ingest: () => [],
      subscribe: () => () => undefined,
      stats: () => stats.snapshot(),
      reset: () => undefined,
      watermark: () => null,
    }) satisfies EventMerger;
}

/** A pool over exactly the one connected channel. */
function oneChannelPool(channel: Channel): ChannelPool {
  return {
    getChannel: () => channel,
    channels: () => [channel],
    closeChannel: () => undefined,
    closeAll: () => undefined,
  };
}

/** A ready engine facade over the given endpoint. */
function readyEngine(endpoint: Endpoint): {
  readonly endpoint: Endpoint;
  onState(callback: (state: "ready") => void): () => void;
} {
  return {
    endpoint,
    onState: () => () => undefined,
  };
}

describe("mod command send over the wire", () => {
  it("puts the caller's request id on the wire and attributes the answer to it", async () => {
    const engine = await startEngine();
    const transport = await openTransport(engine.url, "probe-token");
    const channel = createChannel({
      agentId: "agent-a",
      write: (request, requestId) => {
        transport.send(buildFrame(request, {}, requestId).raw);

        return { ok: true };
      },
      reader: createFrameReader(),
      readiness: () => ({ ready: transport.isOpen, everReady: true }),
    });

    const offFrame = transport.onFrame((frame) => {
      channel.ingest(frame.raw);
    });
    const offClose = transport.onClose(() => {
      channel.close();
    });

    const service = createCommandService({
      engine: readyEngine({ url: engine.url, token: "probe-token" }),
      send: () => undefined,
      createPool: () => oneChannelPool(channel),
      createMerger: quietMergerFactory(),
    });

    const request: CommandRequest = {
      capability: "slash.exec",
      body: { command: "deploy", args: "probe" },
      requestId: "wire-probe-1",
      runtime: { agent_id: "agent-a", conversation_id: "conv-a" },
    };

    try {
      const result = await service.send(request);

      expect(result).toMatchObject({ ok: true });

      const sent = engine.frames[0];

      expect(sent?.["request_id"]).toBe("wire-probe-1");
      expect(sent?.["runtime"]).toMatchObject({ agent_id: "agent-a", conversation_id: "conv-a" });

      if (!result.ok) throw new Error("the synthetic engine did not answer");

      expect(result.raw).toMatchObject({ request_id: "wire-probe-1", success: true });
    } finally {
      service.dispose();
      offFrame();
      offClose();
      transport.close();
      await engine.stop();
    }
  }, 15_000);
});

/* ------------------------------------------------------------------------- */
/* The route over the same wire                                              */
/* ------------------------------------------------------------------------- */

/** A registration map the mod route can be driven through. */
function ipcRig(): {
  readonly ipc: ModCommandIpcMain;
  call(event: unknown, payload: unknown): Promise<unknown>;
} {
  const handlers = new Map<string, (event: unknown, payload?: unknown) => unknown>();

  return {
    ipc: {
      handle(channel, listener) {
        handlers.set(channel, listener);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    },
    call(event, payload) {
      const handler = handlers.get(MOD_COMMAND_RUN_CHANNEL);

      if (handler === undefined) throw new Error("the mod command route is not registered");

      return Promise.resolve(handler(event, payload));
    },
  };
}

/** The catalog one pair declares command `deploy` on connection 1. */
function catalogWith(connection = 1): ModCatalog {
  return {
    connection,
    snapshotOf(agentId, conversationId) {
      return {
        target: { agentId, conversationId },
        connection,
        commands: [{ id: "deploy", description: "Deploy the workspace", usage: null }],
        blocked: [],
        repeated: [],
      };
    },
    subscribe() {
      return () => undefined;
    },
  };
}

/** The live engine facts, with the receipt capability the caller chooses. */
function engineFacts(advertised: boolean): ModCommandEngineFacts {
  return {
    ready: () => true,
    appServerInfo: () => ({
      protocolVersion: 1,
      engineVersion: "0.7.0",
      backend: "local",
      raw: { capabilities: { mod_command_receipts: advertised } },
    }),
  };
}

/**
 * Compose the production route over a real channel and the real service.
 *
 * This is the chain the shell runs: the route's shared actions mint the request
 * id and read the engine facts, the service puts the exact request on the agent's
 * channel, and the channel writes it and matches the answer. Nothing between
 * them is a stand-in except the engine on the other end.
 */
async function composeRoute(options: {
  readonly advertised: boolean;
  readonly connection?: number;
}): Promise<{
  readonly call: (event: unknown, payload: unknown) => Promise<unknown>;
  readonly takeRequest: () => unknown;
  close(): Promise<void>;
}> {
  const engine = await startEngine();
  const transport = await openTransport(engine.url, "probe-token");
  const channel = createChannel({
    agentId: "agent-a",
    write: (request, requestId) => {
      transport.send(buildFrame(request, {}, requestId).raw);

      return { ok: true };
    },
    reader: createFrameReader(),
    readiness: () => ({ ready: transport.isOpen, everReady: true }),
  });

  const offFrame = transport.onFrame((frame) => {
    channel.ingest(frame.raw);
  });
  const offClose = transport.onClose(() => {
    channel.close();
  });

  const service = createCommandService({
    engine: readyEngine({ url: engine.url, token: "probe-token" }),
    send: () => undefined,
    createPool: () => oneChannelPool(channel),
    createMerger: quietMergerFactory(),
  });

  const ledger: ModCommandSenderLedger = {
    keyOf: (sender) => (sender === null ? null : "sender-1"),
    generationOf: () => 0,
  };
  const bindings: ModCommandClaimRegistry = {
    resolve: () => ({ agentId: "agent-a", conversationId: "conv-a" }),
  };

  const rig = ipcRig();
  const dispose = registerModCommandIpc({
    ipc: rig.ipc,
    ledger,
    bindings,
    catalog: () => catalogWith(options.connection ?? 1),
    engine: engineFacts(options.advertised),
    send: (request) => service.send(request),
  });

  return {
    call: rig.call,
    takeRequest: () => engine.frames[0],
    async close() {
      dispose();
      service.dispose();
      offFrame();
      offClose();
      transport.close();
      await engine.stop();
    },
  };
}

/** The payload a page sends for `deploy` on connection 1. */
const RUN_PAYLOAD = {
  token: "claim-1",
  agentId: "agent-a",
  conversationId: "conv-a",
  connection: 1,
  declaration: { id: "deploy", description: "Deploy the workspace", usage: null },
  args: "staging",
};

describe("the mod command route over the real send", () => {
  it("completes with the request id the actions minted, and the wire carried it", async () => {
    const chain = await composeRoute({ advertised: true });

    try {
      const reply = (await chain.call({ sender: {} }, RUN_PAYLOAD)) as {
        ok: boolean;
        outcome?: { state: string; requestId?: string; output?: string };
        claim?: string;
      };

      expect(reply.ok).toBe(true);
      expect(reply.claim).toBe("held");
      expect(reply.outcome).toMatchObject({ state: "completed", output: "probe-output" });

      const sent = chain.takeRequest() as Record<string, unknown>;

      expect(sent["request_id"]).toBe(reply.outcome?.requestId);
      expect(sent["runtime"]).toMatchObject({ agent_id: "agent-a", conversation_id: "conv-a" });
    } finally {
      await chain.close();
    }
  }, 15_000);

  it("refuses before any byte when the handshake does not advertise receipts", async () => {
    const chain = await composeRoute({ advertised: false });

    try {
      const reply = (await chain.call({ sender: {} }, RUN_PAYLOAD)) as {
        ok: boolean;
        outcome?: { state: string; code?: string };
      };

      expect(reply.ok).toBe(true);
      expect(reply.outcome).toMatchObject({ state: "refused", code: "RECEIPTS_UNAVAILABLE" });
      expect(chain.takeRequest()).toBeUndefined();
    } finally {
      await chain.close();
    }
  }, 15_000);
});
