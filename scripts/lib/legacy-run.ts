import { openStore } from '../../src/storage.ts';
import { createRuntime } from '../../src/runtime.ts';
import { Budget } from '../../src/budget.ts';
import type { AgentRequest } from '../../src/agent.ts';
import type { EventSink } from '../../src/agent.ts';

// R2 evaluation scripts run the legacy single-source flow in-process against the same SQLite configuration the
// server uses. The chat page no longer exposes this flow over HTTP (R3-C moved it to POST /api/chat/rounds).
// Each call opens the store, runs once with the given budget and closes; nothing is written except the usual run report.
export async function legacyRun(request: AgentRequest, emit: EventSink = () => {}, limits: {totalMs: number} = {totalMs: 60000}) {
  const store=await openStore();
  try {
    const runtime=await createRuntime({snapshot:()=>store.snapshot(),sources:store.sources});
    const budget=new Budget(limits);
    try {return await runtime.run(request,budget,emit);} finally {budget.close();}
  } finally {store.close();}
}
