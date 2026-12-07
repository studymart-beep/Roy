/**
 * Knowledge/memory unit tests (mocked Supabase client).
 * Run: node tests/knowledge-unit.mjs
 */
import { runKnowledgeTool } from '../mcp-server/lib/knowledge.mjs';

let passed = 0, failed = 0;
function assert(name, cond, detail='') {
  if (cond) { passed++; console.log('PASS', name); }
  else { failed++; console.error('FAIL', name, detail); }
}

function mockSb({ data=null, error=null, count=null } = {}) {
  const q = {
    select() { return q; },
    insert() { return q; },
    update() { return q; },
    delete() { return q; },
    eq() { return q; },
    in() { return q; },
    is() { return q; },
    contains() { return q; },
    or() { return q; },
    order() { return q; },
    limit() { return q; },
    range() { return q; },
    maybeSingle: async () => ({ data, error, count }),
    single: async () => ({ data, error, count }),
    then: undefined,
  };
  // make awaitable for list queries
  q[Symbol.for('nodejs.util.inspect.custom')] = () => '[mockSb]';
  return { from() { return q; } };
}

const ctx = { sb: mockSb({ data: { id:'m1', title:'T', content:'C', tags:[], notes:'', source_url:'', folder_id:'root', metadata:{project:'p1',scope:'project'}, created_at:1, updated_at:2, item_type:'memory' } }), user: { id: 'u1' } };

// unknown tool returns null
{
  const r = await runKnowledgeTool('not_a_tool', {}, ctx);
  assert('unknown tool returns null', r === null, r);
}

// save_memory validates required fields
{
  let err = null;
  try { await runKnowledgeTool('save_memory', { title:'', content:'x' }, ctx); } catch (e) { err = e; }
  assert('save_memory requires title', err && err.code === 'VALIDATION_ERROR', err?.message);
}

// get_memory validates id
{
  let err = null;
  try { await runKnowledgeTool('get_memory', {}, ctx); } catch (e) { err = e; }
  assert('get_memory requires id', err && err.code === 'VALIDATION_ERROR', err?.message);
}

// add_research_evidence requires approval
{
  const r = await runKnowledgeTool('add_research_evidence', { content:'raw' }, ctx);
  assert('evidence requires approval', r && r.approval_required === true, JSON.stringify(r));
}

// find_duplicate_knowledge validates input
{
  let err = null;
  try { await runKnowledgeTool('find_duplicate_knowledge', {}, ctx); } catch (e) { err = e; }
  assert('dedupe requires title/content', err && err.code === 'VALIDATION_ERROR', err?.message);
}

console.log(`\nKNOWLEDGE UNIT RESULTS`);
console.log(`TOTAL: ${passed+failed}`);
console.log(`PASSED: ${passed}`);
console.log(`FAILED: ${failed}`);
process.exit(failed ? 1 : 0);
