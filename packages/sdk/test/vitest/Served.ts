import { OfflineReport } from "@measuredintelligence/api/report"
import { Effect, Option, Schema, Stream } from "effect"
import { HttpBody, HttpClientRequest } from "effect/http"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as http from "node:http"
import * as path from "node:path"
import { type FakePlatform, url } from "../Platform.ts"

const vitest = path.join(import.meta.dirname, "../../../../node_modules/vitest/vitest.mjs")

const Sent = Schema.Struct({ reports: Schema.Array(OfflineReport.OfflineReport) })

const decodeSent = Schema.decodeUnknownSync(Schema.fromJsonString(Sent))

export interface Wire {
  readonly reports: Array<{ readonly run: string; readonly report: OfflineReport.OfflineReport }>
  readonly calls: Array<string | undefined>
}

const isText = Schema.decodeUnknownOption(Schema.String)

const decodeAddress = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }))

const REPORTS = /^\/api\/report\/v1\/runs\/([^/]+)\/reports$/

export const serve = Effect.fnUntraced(function*(platform: FakePlatform) {
  const wire: Wire = { reports: [], calls: [] }
  const run = Effect.runPromiseWith(yield* Effect.context<never>())

  const handle = async (incoming: http.IncomingMessage, outgoing: http.ServerResponse) => {
    const chunks: Array<Buffer> = []

    for await (const chunk of incoming) chunks.push(Buffer.from(chunk))

    const body = Buffer.concat(chunks)
    const { pathname } = new URL(incoming.url ?? "/", url)

    if (pathname.startsWith("/gateway/")) {
      // oxlint-disable-next-line ambral/no-restated-constant -- wire contract: the Gateway reads a call's session here
      const session = Option.getOrUndefined(isText(incoming.headers["x-session-id"]))
      wire.calls.push(session)
      outgoing.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ session }))

      return
    }

    const reportedTo = REPORTS.exec(pathname)?.[1]

    if (reportedTo !== undefined) {
      wire.reports.push(...decodeSent(body.toString()).reports.map((report) => ({ run: reportedTo, report })))
    }

    const request = HttpClientRequest.make(incoming.method === "POST" ? "POST" : "GET")(new URL(pathname, url), {
      headers: { authorization: incoming.headers.authorization ?? "" },
      body: HttpBody.uint8Array(body, "application/json")
    })

    const answer = await run(
      Effect.flatMap(
        platform.httpClient.execute(request),
        (response) =>
          Effect.map(response.text, (text) => ({ status: response.status, headers: response.headers, text }))
      )
    )

    outgoing.writeHead(answer.status, answer.headers).end(answer.text)
  }

  const server = http.createServer((incoming, outgoing) => {
    handle(incoming, outgoing).catch((cause: unknown) => outgoing.writeHead(500).end(String(cause)))
  })

  const port = yield* Effect.acquireRelease(
    Effect.callback<number>((resume) => {
      server.listen(0, "127.0.0.1", () => {
        resume(Effect.succeed(decodeAddress(server.address()).port))
      })
    }),
    () =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void))
      })
  )

  return { wire, origin: `http://127.0.0.1:${port}` }
})

export interface Running {
  readonly cwd: string
  readonly args: ReadonlyArray<string>
  readonly env: Record<string, string>
  readonly vitest?: string
}

export const startVitest = Effect.fnUntraced(function*(running: Running) {
  const handle = yield* (yield* ChildProcessSpawner.ChildProcessSpawner).spawn(
    ChildProcess.make(process.execPath, [running.vitest ?? vitest, ...running.args], {
      cwd: running.cwd,
      env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "", ...running.env }
    })
  )

  return { output: Stream.decodeText(Stream.merge(handle.stdout, handle.stderr)), exitCode: handle.exitCode }
})

export const runVitest = Effect.fnUntraced(function*(running: Running) {
  const started = yield* startVitest(running)

  const [output, exitCode] = yield* Effect.all([Stream.mkString(started.output), started.exitCode], {
    concurrency: "unbounded"
  })

  return { exitCode, output }
}, Effect.scoped)
