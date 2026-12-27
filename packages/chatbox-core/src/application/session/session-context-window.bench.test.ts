import { afterEach, it } from 'vitest'
import { type NodeSessionRowSqlDatabase, openNodeSessionRowDatabase } from '../../persistence/node-sqlite.test-support'
import { SqlSessionRowStore } from '../../persistence/session-row-sql'
import { runContextWindowBenchmark } from '../../ports/testing/session-context-window-bench'
import { InMemorySessionRowStore } from '../../persistence/memory-session-row-store'

/** Opt-in: `CONTEXT_WINDOW_BENCH=/path/out.jsonl vitest run <this file>`. */
const output = process.env.CONTEXT_WINDOW_BENCH
const databases: NodeSessionRowSqlDatabase[] = []
afterEach(() => {
  while (databases.length) databases.pop()?.close()
})

it.runIf(output)('benchmarks context reads on the memory store', { timeout: 600_000 }, async () => {
  await runContextWindowBenchmark({ label: 'memory', create: async () => new InMemorySessionRowStore() }, output!)
})

for (const budget of ['none', 'bounded'] as const)
  it.runIf(output)(`benchmarks context reads on SQLite (${budget})`, { timeout: 1_200_000 }, async () => {
    let rows = 0
    let database: NodeSessionRowSqlDatabase
    await runContextWindowBenchmark(
      {
        label: budget === 'none' ? 'sqlite-node (RN native transport)' : 'sqlite-node (bounded bridge transport)',
        create: async () => {
          database = openNodeSessionRowDatabase()
          databases.push(database)
          const query = database.query.bind(database)
          database.query = (async (...args: Parameters<typeof query>) => {
            const result = await query(...args)
            rows += result.length
            return result
          }) as typeof database.query
          return new SqlSessionRowStore(database, undefined, { readByteBudget: budget })
        },
        reopen: async () => new SqlSessionRowStore(database, undefined, { readByteBudget: budget }),
        storageReads: () => rows,
      },
      output!
    )
  })
